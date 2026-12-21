#!/usr/bin/env python3
"""Casa Prumo updater agent (B-43, docs/BACKEND.md §18, docs/adr/0015-updater-agent.md).

A small service on the server itself (systemd, as root), next to the panel's Docker Compose stack.
The panel never gets Docker or root: its worker sends this agent one signed command per connection
on a local Unix socket, from a fixed set:

  check            the newest release on GitHub against the version running now
  install VERSION  backup, pull by digest, migrate, restart, 5 minutes of health; rollback if unhealthy
  rollback         back to the version before the last install
  reboot [AT]      restart the server now or at a time in the next 24 hours
  health           version, containers, HTTPS certificate, whether the server asks for a reboot
  status           the current or last install or rollback, step by step, and the recent history

By hand on the server: `sudo python3 /usr/local/lib/casaprumo-updater/casaprumo-updater.py ask health`.

A request is one JSON line: {"cmd", "args" (a JSON object as a string), "ts", "nonce", "mac"}, where
mac = hex HMAC-SHA256(secret, cmd + "\\n" + ts + "\\n" + nonce + "\\n" + args). The answer is one JSON
line: {"ok": true, "result": ...} or {"ok": false, "error": CODE, "message": TEXT}. An install or a
rollback answers at once and goes on in the background (the panel itself restarts during it); the
panel follows it with `status`.

Python 3 standard library only (Ubuntu 24.04 ships Python 3.12): nothing to install on the server.
Settings: /etc/casaprumo-updater/config (KEY=VALUE, root only), see `deploy/updater/setup.sh`.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

AGENT_VERSION = "1"
MAX_REQUEST = 8192
CLOCK_SKEW = 60  # seconds a request's time may differ from the agent's
NONCE_TTL = 2 * CLOCK_SKEW + 10
HISTORY_KEEP = 50

VERSION = re.compile(r"^\d{1,4}\.\d{1,4}\.\d{1,4}$")
DIGEST = r"sha256:[0-9a-f]{64}"
# The two lines a release page gives for deploy/.env (.github/workflows/release.yml).
IMAGE_LINE = re.compile(
    r"^(CP_APP_IMAGE|CP_POSTGRES_IMAGE)=(ghcr\.io/[a-z0-9._/-]+):([A-Za-z0-9._-]+)@(" + DIGEST + r")\s*$",
    re.M,
)
MIGRATIONS_LINE = re.compile(r"^CP_MIGRATIONS=([A-Za-z0-9_,]*)\s*$", re.M)
REBOOT_LINE = re.compile(r"^CP_REQUIRES_REBOOT=(yes|no)\s*$", re.M)

STEPS = ("backup", "pull", "migrate", "restart", "health")


class AgentError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def parse_version(v: str) -> tuple[int, int, int]:
    a, b, c = (int(x) for x in v.split("."))
    return (a, b, c)


# --------------------------------------------------------------------------- settings


class Config:
    """The agent's settings, from the config file; the defaults are the server's."""

    def __init__(self, values: dict[str, str]):
        def get(key: str, default: str) -> str:
            return values.get(key, default)

        self.panel_dir = get("PANEL_DIR", "")
        self.secret = get("SHARED_SECRET", "")
        self.socket_path = get("SOCKET", "/run/casaprumo-updater/agent.sock")
        # The worker's user in its container (node, uid 1000) reaches the socket through this group.
        self.socket_gid = int(get("SOCKET_GID", "1000"))
        self.repo = get("GITHUB_REPO", "iurii-pavlu/CasaPrumo")
        self.token = get("GITHUB_TOKEN", "")
        self.api = get("GITHUB_API", "https://api.github.com").rstrip("/")
        self.state_dir = get("STATE_DIR", "/var/lib/casaprumo-updater")
        self.log_file = get("LOG_FILE", "/var/log/casaprumo-updater.log")
        self.reboot_file = get("REBOOT_REQUIRED_FILE", "/var/run/reboot-required")
        self.reboot_pkgs_file = get("REBOOT_PACKAGES_FILE", "/var/run/reboot-required.pkgs")
        self.docker = get("DOCKER", "docker")
        self.git = get("GIT", "git")
        self.shutdown = get("SHUTDOWN", "shutdown")
        self.health_seconds = float(get("HEALTH_SECONDS", "300"))
        self.health_poll = float(get("HEALTH_POLL_SECONDS", "10"))
        self.health_failures = int(get("HEALTH_FAILURES", "3"))
        self.compose_wait = int(get("COMPOSE_WAIT_SECONDS", "300"))
        self.backup_timeout = int(get("BACKUP_TIMEOUT_SECONDS", "3600"))
        self.tls_host = get("TLS_HOST", "127.0.0.1")
        self.tls_port = int(get("TLS_PORT", "443"))

    def check(self) -> None:
        if not self.panel_dir or not os.path.isfile(os.path.join(self.panel_dir, "deploy", "compose.yml")):
            raise SystemExit("PANEL_DIR must be the panel's folder (with deploy/compose.yml)")
        if len(self.secret) < 32:
            raise SystemExit("SHARED_SECRET must have at least 32 characters")

    @staticmethod
    def read(path: str) -> "Config":
        values: dict[str, str] = {}
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip()
        return Config(values)


# --------------------------------------------------------------------------- the agent


class Agent:
    def __init__(self, config: Config):
        self.c = config
        self.lock = threading.Lock()  # one install, rollback or reboot at a time
        self.nonces: dict[str, float] = {}
        self.nonce_lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.worker: threading.Thread | None = None
        os.makedirs(self.c.state_dir, mode=0o700, exist_ok=True)

    # ---- log and state

    def log(self, message: str) -> None:
        line = f"{now_iso()} {message}\n"
        try:
            with open(self.c.log_file, "a", encoding="utf-8") as f:
                f.write(line)
        except OSError:
            pass
        sys.stderr.write(line)

    def _state_path(self) -> str:
        return os.path.join(self.c.state_dir, "state.json")

    def load_state(self) -> dict:
        try:
            with open(self._state_path(), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {"run": None, "history": [], "previous": None}

    def save_state(self, state: dict) -> None:
        tmp = self._state_path() + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=1)
        os.chmod(tmp, 0o600)
        os.replace(tmp, self._state_path())

    def update_run(self, **changes) -> None:
        with self.state_lock:
            state = self.load_state()
            state["run"].update(changes)
            self.save_state(state)

    def set_step(self, step: str, status: str, detail: str | None = None) -> None:
        with self.state_lock:
            state = self.load_state()
            for s in state["run"]["steps"]:
                if s["step"] == step:
                    if status == "running":
                        s["startedAt"] = now_iso()
                    else:
                        s["endedAt"] = now_iso()
                        if s.get("startedAt"):
                            start = dt.datetime.fromisoformat(s["startedAt"])
                            s["seconds"] = int((dt.datetime.now(dt.timezone.utc) - start).total_seconds())
                    s["status"] = status
                    if detail is not None:
                        s["detail"] = detail[-500:]
            self.save_state(state)
        self.log(f"step {step}: {status}" + (f" ({detail})" if detail else ""))

    # ---- commands run on the server

    def owner_ids(self) -> tuple[int, int]:
        st = os.stat(self.c.panel_dir)
        return st.st_uid, st.st_gid

    def run(self, argv: list[str], timeout: int = 600, as_owner: bool = False) -> subprocess.CompletedProcess:
        """Runs an argument list (no shell) in the panel's folder; never raises on a non-zero exit."""
        env = dict(os.environ)
        env["COMPOSE_FILE"] = "deploy/compose.yml"
        extra: dict = {}
        if as_owner and os.geteuid() == 0:
            uid, gid = self.owner_ids()
            if uid != 0:
                extra = {"user": uid, "group": gid, "extra_groups": []}
                import pwd

                env["HOME"] = pwd.getpwuid(uid).pw_dir
        try:
            return subprocess.run(
                argv,
                cwd=self.c.panel_dir,
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout,
                **extra,
            )
        except subprocess.TimeoutExpired as e:
            return subprocess.CompletedProcess(argv, 124, e.stdout or "", f"timed out after {timeout} s")
        except OSError as e:
            return subprocess.CompletedProcess(argv, 127, "", str(e))

    @staticmethod
    def tail(result: subprocess.CompletedProcess) -> str:
        text = ((result.stdout or "") + "\n" + (result.stderr or "")).strip()
        return "\n".join(text.splitlines()[-5:])

    def compose(self, *args: str, timeout: int = 600) -> subprocess.CompletedProcess:
        return self.run([self.c.docker, "compose", *args], timeout=timeout)

    # ---- deploy/.env

    def env_path(self) -> str:
        return os.path.join(self.c.panel_dir, "deploy", ".env")

    def read_env_lines(self) -> dict[str, str]:
        found: dict[str, str] = {}
        try:
            with open(self.env_path(), encoding="utf-8") as f:
                for line in f:
                    m = re.match(r"^(CP_APP_IMAGE|CP_POSTGRES_IMAGE)=(.*)$", line.rstrip("\n"))
                    if m:
                        found[m.group(1)] = m.group(2).strip()
        except OSError:
            pass
        return found

    def write_env_lines(self, lines: dict[str, str]) -> None:
        """Replaces (or adds) CP_APP_IMAGE and CP_POSTGRES_IMAGE in deploy/.env, keeping the rest,
        the file's owner and its mode."""
        path = self.env_path()
        st = os.stat(path)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        out: list[str] = []
        seen: set[str] = set()
        for line in text.splitlines():
            m = re.match(r"^(CP_APP_IMAGE|CP_POSTGRES_IMAGE)=", line)
            if m and m.group(1) in lines:
                out.append(f"{m.group(1)}={lines[m.group(1)]}")
                seen.add(m.group(1))
            else:
                out.append(line)
        for key, value in lines.items():
            if key not in seen:
                out.append(f"{key}={value}")
        tmp = path + ".updater.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write("\n".join(out) + "\n")
        os.chmod(tmp, st.st_mode & 0o777)
        if os.geteuid() == 0:
            os.chown(tmp, st.st_uid, st.st_gid)
        os.replace(tmp, path)

    def git_ref(self) -> str:
        """The tag the checkout is on (v1.2.3), or its commit."""
        r = self.run([self.c.git, "describe", "--tags", "--exact-match"], as_owner=True, timeout=30)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip()
        r = self.run([self.c.git, "rev-parse", "HEAD"], as_owner=True, timeout=30)
        return r.stdout.strip()

    def current_version(self) -> str | None:
        image = self.read_env_lines().get("CP_APP_IMAGE", "")
        m = re.match(r"^[^:@]+:(\d+\.\d+\.\d+)(@|$)", image)
        if m:
            return m.group(1)
        try:
            with open(os.path.join(self.c.panel_dir, "package.json"), encoding="utf-8") as f:
                v = json.load(f).get("version")
                return v if isinstance(v, str) and VERSION.match(v) else None
        except (OSError, ValueError):
            return None

    # ---- GitHub

    def github(self, path: str) -> dict:
        req = urllib.request.Request(
            f"{self.c.api}/repos/{self.c.repo}{path}",
            headers={
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": f"casaprumo-updater/{AGENT_VERSION}",
                **({"Authorization": f"Bearer {self.c.token}"} if self.c.token else {}),
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise AgentError("NOT_FOUND", "GitHub has no such release")
            raise AgentError("GITHUB", f"GitHub answered {e.code}")
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise AgentError("GITHUB", f"GitHub cannot be reached: {e}")

    def release_info(self, release: dict) -> dict:
        tag = str(release.get("tag_name", ""))
        if not tag.startswith("v") or not VERSION.match(tag[1:]):
            raise AgentError("BAD_RELEASE", f"The release tag {tag!r} is not vX.Y.Z")
        body = str(release.get("body") or "")
        images = {m.group(1): m for m in IMAGE_LINE.finditer(body)}
        migrations = MIGRATIONS_LINE.search(body)
        reboot = REBOOT_LINE.search(body)
        return {
            "version": tag[1:],
            "tag": tag,
            "publishedAt": release.get("published_at"),
            "notes": body[:20000],
            "url": release.get("html_url"),
            "images": {
                k: {"repo": m.group(2), "tag": m.group(3), "digest": m.group(4), "line": f"{m.group(2)}:{m.group(3)}@{m.group(4)}"}
                for k, m in images.items()
            },
            "migrations": [x for x in migrations.group(1).split(",") if x] if migrations else None,
            "requiresReboot": (reboot.group(1) == "yes") if reboot else False,
            "draft": bool(release.get("draft")),
            "prerelease": bool(release.get("prerelease")),
        }

    # ---- check

    def cmd_check(self, args: dict) -> dict:
        info = self.release_info(self.github("/releases/latest"))
        current = self.current_version()
        newer = current is None or parse_version(info["version"]) > parse_version(current)
        info.pop("images")
        self.log(f"check: running {current}, latest {info['version']}")
        return {"current": current, "latest": info, "updateAvailable": newer, "checkedAt": now_iso()}

    # ---- health

    def containers(self) -> list[dict]:
        r = self.compose("ps", "--all", "--format", "json", timeout=30)
        if r.returncode != 0:
            return []
        out: list[dict] = []
        text = r.stdout.strip()
        items: list = []
        if text.startswith("["):
            try:
                items = json.loads(text)
            except ValueError:
                items = []
        else:
            for line in text.splitlines():
                try:
                    items.append(json.loads(line))
                except ValueError:
                    continue
        for item in items:
            out.append(
                {
                    "service": item.get("Service"),
                    "state": item.get("State"),
                    "health": item.get("Health") or None,
                    "exitCode": item.get("ExitCode"),
                }
            )
        return out

    def certificate(self) -> dict | None:
        domain = None
        try:
            with open(self.env_path(), encoding="utf-8") as f:
                for line in f:
                    if line.startswith("CP_DOMAIN="):
                        domain = line.split("=", 1)[1].strip()
        except OSError:
            return None
        if not domain:
            return None
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        try:
            with socket.create_connection((self.c.tls_host, self.c.tls_port), timeout=5) as raw:
                with ctx.wrap_socket(raw, server_hostname=domain) as tls:
                    der = tls.getpeercert(binary_form=True)
        except OSError:
            return {"domain": domain, "notAfter": None}
        not_after = cert_not_after(der) if der else None
        return {"domain": domain, "notAfter": not_after}

    def reboot_required(self) -> dict:
        required = os.path.exists(self.c.reboot_file)
        packages: list[str] = []
        if required:
            try:
                with open(self.c.reboot_pkgs_file, encoding="utf-8") as f:
                    packages = sorted({p.strip() for p in f if p.strip()})[:50]
            except OSError:
                pass
        return {"required": required, "packages": packages}

    def cmd_health(self, args: dict) -> dict:
        state = self.load_state()
        return {
            "agentVersion": AGENT_VERSION,
            "version": self.current_version(),
            "images": self.read_env_lines(),
            "containers": self.containers(),
            "certificate": self.certificate(),
            "reboot": self.reboot_required(),
            "busy": self.lock.locked(),
            "run": summary(state.get("run")),
            "at": now_iso(),
        }

    def cmd_status(self, args: dict) -> dict:
        state = self.load_state()
        return {
            "busy": self.lock.locked(),
            "run": state.get("run"),
            "history": state.get("history", [])[-HISTORY_KEEP:],
            "previous": state.get("previous"),
        }

    def recover_interrupted(self) -> None:
        """The agent stopped during a run (a crash or a reboot): say so instead of leaving it running."""
        state = self.load_state()
        if state.get("run") and state["run"].get("outcome") == "running":
            state["run"].update(outcome="failed", message="The updater stopped during this run; check the panel", endedAt=now_iso())
            state.setdefault("history", []).append(summary(state["run"]))
            self.save_state(state)
            self.log("a run was left running when the updater stopped: marked failed")

    # ---- install

    def new_run(self, kind: str, version: str | None, by: str | None, steps: tuple[str, ...]) -> dict:
        run = {
            "id": secrets.token_hex(8),
            "kind": kind,
            "version": version,
            "from": self.current_version(),
            "by": by,
            "startedAt": now_iso(),
            "endedAt": None,
            "outcome": "running",
            "message": None,
            "steps": [{"step": s, "status": "pending"} for s in steps],
        }
        with self.state_lock:
            state = self.load_state()
            state["run"] = run
            self.save_state(state)
        return run

    def finish_run(self, outcome: str, message: str | None = None, **extra) -> None:
        with self.state_lock:
            state = self.load_state()
            run = state["run"]
            run.update(outcome=outcome, message=message, endedAt=now_iso(), **extra)
            start = dt.datetime.fromisoformat(run["startedAt"])
            run["seconds"] = int((dt.datetime.now(dt.timezone.utc) - start).total_seconds())
            state.setdefault("history", []).append(summary(run))
            state["history"] = state["history"][-HISTORY_KEEP:]
            self.save_state(state)
        self.log(f"{state['run']['kind']} {state['run'].get('version')}: {outcome}" + (f" ({message})" if message else ""))

    def start(self, target, *args) -> None:
        def body() -> None:
            try:
                target(*args)
            except Exception as e:  # never leave a run marked running
                self.log(f"unexpected error: {e!r}")
                try:
                    self.finish_run("failed", f"unexpected error: {e}")
                except Exception:
                    pass
            finally:
                self.lock.release()

        self.worker = threading.Thread(target=body, daemon=True)
        self.worker.start()

    def cmd_install(self, args: dict) -> dict:
        version = args.get("version")
        by = who(args)
        if not isinstance(version, str) or not VERSION.match(version):
            raise AgentError("INVALID", "version must be X.Y.Z")
        current = self.current_version()
        if current is not None and parse_version(version) <= parse_version(current):
            raise AgentError("INVALID", f"{version} is not newer than the running {current}")
        if not self.lock.acquire(blocking=False):
            raise AgentError("BUSY", "Another install, rollback or reboot is running")
        try:
            # The release and its two image lines are read before anything changes.
            info = self.release_info(self.github(f"/releases/tags/v{version}"))
            if info["draft"] or info["prerelease"]:
                raise AgentError("BAD_RELEASE", "The release is a draft or a pre-release")
            for key in ("CP_APP_IMAGE", "CP_POSTGRES_IMAGE"):
                if key not in info["images"]:
                    raise AgentError("BAD_RELEASE", f"The release page has no {key} line pinned by digest")
            if info["images"]["CP_APP_IMAGE"]["tag"] != version:
                raise AgentError("BAD_RELEASE", "The release's panel image is not tagged with its version")
            run = self.new_run("install", version, by, STEPS)
        except BaseException:
            self.lock.release()
            raise
        self.start(self.install, info)
        return {"run": run["id"], "version": version, "from": current}

    def install(self, info: dict) -> None:
        version = info["version"]
        before_lines = self.read_env_lines()
        before_ref = self.git_ref()
        self.update_run(previous={"lines": before_lines, "ref": before_ref, "version": self.current_version()})

        # 1. A fresh backup of the database and the files, verified; nothing changes without it.
        self.set_step("backup", "running")
        for argv, what in (
            (["sh", "deploy/backup.sh"], "base backup"),
            (["sh", "deploy/backup.sh", "verify"], "backup check"),
            (["sh", "deploy/backup.sh", "files"], "files copy"),
        ):
            r = self.run(argv, timeout=self.c.backup_timeout)
            if r.returncode != 0:
                self.set_step("backup", "failed", f"{what}: {self.tail(r)}")
                self.finish_run("aborted", f"The {what} failed, so nothing was changed")
                return
        self.set_step("backup", "done")

        # 2. The release's files and images, each image checked against the digest on the release page.
        self.set_step("pull", "running")
        r = self.run([self.c.git, "fetch", "--tags", "--force", "origin"], as_owner=True, timeout=300)
        if r.returncode != 0:
            return self.abort("pull", f"git fetch: {self.tail(r)}")
        r = self.run([self.c.git, "rev-parse", "--verify", f"refs/tags/{info['tag']}^{{commit}}"], as_owner=True, timeout=30)
        if r.returncode != 0:
            return self.abort("pull", f"the tag {info['tag']} is not in the repository")
        for key in ("CP_APP_IMAGE", "CP_POSTGRES_IMAGE"):
            image = info["images"][key]
            ref = f"{image['repo']}@{image['digest']}"
            r = self.run([self.c.docker, "pull", ref], timeout=1800)
            if r.returncode != 0:
                return self.abort("pull", f"docker pull {ref}: {self.tail(r)}")
            r = self.run([self.c.docker, "image", "inspect", "--format", "{{json .RepoDigests}}", ref], timeout=60)
            try:
                digests = json.loads(r.stdout.strip() or "[]") if r.returncode == 0 else []
            except ValueError:
                digests = []
            if ref not in (digests or []):
                return self.abort("pull", f"the image {image['repo']} does not have the digest of the release")
        self.set_step("pull", "done")

        # 3. The new files and image lines, then the migrations in a one-off container.
        self.set_step("migrate", "running")
        r = self.run([self.c.git, "checkout", "--quiet", info["tag"]], as_owner=True, timeout=120)
        if r.returncode != 0:
            return self.abort("migrate", f"git checkout {info['tag']}: {self.tail(r)}")
        self.write_env_lines({k: v["line"] for k, v in info["images"].items()})
        r = self.compose("run", "--rm", "--no-build", "migrate", timeout=self.c.compose_wait + 600)
        if r.returncode != 0:
            # The migrations run in one transaction: the tables are as they were.
            self.set_step("migrate", "failed", self.tail(r))
            return self.roll_back("The migrations failed; the database is unchanged", migrated=False)
        self.set_step("migrate", "done")

        # 4. The services on the new images.
        self.set_step("restart", "running")
        r = self.compose(
            "up", "-d", "--no-build", "--remove-orphans", "--wait", "--wait-timeout", str(self.c.compose_wait),
            timeout=self.c.compose_wait + 120,
        )
        if r.returncode != 0:
            self.set_step("restart", "failed", self.tail(r))
            return self.roll_back("The new version did not start", migrated=True)
        self.set_step("restart", "done")

        # 5. Five minutes of health.
        self.set_step("health", "running")
        healthy, detail = self.watch_health(self.c.health_seconds)
        if not healthy:
            self.set_step("health", "failed", detail)
            return self.roll_back(f"The new version was unhealthy: {detail}", migrated=True)
        self.set_step("health", "done")
        with self.state_lock:
            state = self.load_state()
            state["previous"] = state["run"].get("previous")
            self.save_state(state)
        self.finish_run("done", f"Updated to {version}", requiresReboot=info["requiresReboot"])

    def abort(self, step: str, detail: str) -> None:
        """A failure before anything on the server changed."""
        self.set_step(step, "failed", detail)
        self.finish_run("aborted", "Nothing was changed: " + detail)

    def unhealthy_now(self) -> str | None:
        """Why the stack is unhealthy now, or None."""
        services = {c["service"]: c for c in self.containers()}
        if not services:
            return "docker compose ps gave no services"
        # These have a health check (the panel's asks its own /api/health).
        for name in ("postgres", "backup-agent", "storage", "app"):
            c = services.get(name)
            if not c or c["state"] != "running" or c["health"] != "healthy":
                if not c:
                    return f"{name} is missing"
                return f"{name} is {c['state']}" + (f" ({c['health']})" if c["health"] else "")
        for name in ("worker", "caddy"):
            c = services.get(name)
            if not c or c["state"] != "running":
                return f"{name} is {c['state'] if c else 'missing'}"
        return None

    def watch_health(self, seconds: int) -> tuple[bool, str]:
        deadline = time.monotonic() + seconds
        failures = 0
        last = ""
        while True:
            why = self.unhealthy_now()
            if why:
                failures += 1
                last = why
                if failures >= self.c.health_failures:
                    return False, why
            else:
                failures = 0
            if time.monotonic() >= deadline:
                return (failures == 0, last if failures else "healthy")
            time.sleep(self.c.health_poll)

    def roll_back(self, why: str, migrated: bool) -> None:
        """Back to the lines and files of before the install; the database is left as it is."""
        with self.state_lock:
            previous = self.load_state()["run"].get("previous") or {}
        lines, ref = previous.get("lines") or {}, previous.get("ref")
        self.log(f"rolling back to {previous.get('version')}: {why}")
        problems: list[str] = []
        if ref:
            r = self.run([self.c.git, "checkout", "--quiet", ref], as_owner=True, timeout=120)
            if r.returncode != 0:
                problems.append(f"git checkout {ref}: {self.tail(r)}")
        if lines:
            self.write_env_lines(lines)
        r = self.compose(
            "up", "-d", "--no-build", "--remove-orphans", "--wait", "--wait-timeout", str(self.c.compose_wait),
            timeout=self.c.compose_wait + 120,
        )
        if r.returncode != 0:
            problems.append(f"the previous version did not start: {self.tail(r)}")
        if problems:
            self.finish_run("failed", f"{why}. The rollback did not finish: " + "; ".join(problems), migrated=migrated)
        else:
            self.finish_run("rolled_back", f"{why}. Back on {previous.get('version')}", migrated=migrated)

    # ---- rollback (by hand, from the panel)

    def cmd_rollback(self, args: dict) -> dict:
        by = who(args)
        if not self.lock.acquire(blocking=False):
            raise AgentError("BUSY", "Another install, rollback or reboot is running")
        try:
            previous = self.load_state().get("previous")
            if not previous or not previous.get("lines"):
                raise AgentError("NOTHING", "There is no earlier version to go back to")
            run = self.new_run("rollback", previous.get("version"), by, ("restart", "health"))
        except BaseException:
            self.lock.release()
            raise
        self.start(self.rollback, previous)
        return {"run": run["id"], "version": previous.get("version")}

    def rollback(self, previous: dict) -> None:
        current = {"lines": self.read_env_lines(), "ref": self.git_ref(), "version": self.current_version()}
        self.set_step("restart", "running")
        if previous.get("ref"):
            r = self.run([self.c.git, "checkout", "--quiet", previous["ref"]], as_owner=True, timeout=120)
            if r.returncode != 0:
                self.set_step("restart", "failed", self.tail(r))
                return self.finish_run("failed", "git checkout failed; nothing was changed")
        self.write_env_lines(previous["lines"])
        r = self.compose(
            "up", "-d", "--no-build", "--remove-orphans", "--wait", "--wait-timeout", str(self.c.compose_wait),
            timeout=self.c.compose_wait + 120,
        )
        if r.returncode != 0:
            self.set_step("restart", "failed", self.tail(r))
            return self.finish_run("failed", "The earlier version did not start")
        self.set_step("restart", "done")
        self.set_step("health", "running")
        healthy, detail = self.watch_health(self.c.health_seconds)
        if not healthy:
            self.set_step("health", "failed", detail)
            return self.finish_run("failed", f"The earlier version is unhealthy: {detail}")
        self.set_step("health", "done")
        with self.state_lock:
            state = self.load_state()
            state["previous"] = current  # a second rollback goes forward again
            self.save_state(state)
        self.finish_run("done", f"Back on {previous.get('version')}")

    # ---- reboot

    def cmd_reboot(self, args: dict) -> dict:
        """Restarts the server now (in a minute, so the answer reaches the panel first) or at an
        ISO-8601 time with its offset in the next 24 hours, counted in minutes from now, so the
        server's own time zone does not matter."""
        at = args.get("at", "now")
        by = who(args)
        if at == "now":
            minutes = 1
        else:
            try:
                when = dt.datetime.fromisoformat(at) if isinstance(at, str) else None
            except ValueError:
                when = None
            if when is None or when.tzinfo is None:
                raise AgentError("INVALID", 'at must be "now" or an ISO-8601 time with its offset')
            minutes = int((when - dt.datetime.now(dt.timezone.utc)).total_seconds() // 60)
            if minutes < 1 or minutes > 24 * 60:
                raise AgentError("INVALID", "The time must be in the next 24 hours")
        if not self.lock.acquire(blocking=False):
            raise AgentError("BUSY", "An install or a rollback is running")
        try:
            r = self.run([self.c.shutdown, "-r", f"+{minutes}", "Casa Prumo: restart from the panel"], timeout=30)
            if r.returncode != 0:
                raise AgentError("FAILED", f"shutdown: {self.tail(r)}")
            with self.state_lock:
                state = self.load_state()
                state.setdefault("history", []).append(
                    {"kind": "reboot", "at": at, "inMinutes": minutes, "by": by, "startedAt": now_iso(), "outcome": "scheduled"}
                )
                state["history"] = state["history"][-HISTORY_KEEP:]
                self.save_state(state)
            self.log(f"reboot in {minutes} min" + (f" by {by}" if by else ""))
            return {"scheduled": at, "inMinutes": minutes}
        finally:
            self.lock.release()

    # ---- requests

    COMMANDS = ("check", "install", "rollback", "reboot", "health", "status")

    def authenticate(self, request: dict) -> tuple[str, dict]:
        cmd, args, ts, nonce, mac = (request.get(k) for k in ("cmd", "args", "ts", "nonce", "mac"))
        if not all(isinstance(x, str) for x in (cmd, args, nonce, mac)) or not isinstance(ts, int):
            raise AgentError("INVALID", "A request has cmd, args, ts, nonce and mac")
        expected = hmac.new(
            self.c.secret.encode("utf-8"), f"{cmd}\n{ts}\n{nonce}\n{args}".encode("utf-8"), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(expected, mac):
            raise AgentError("DENIED", "Wrong signature")
        if abs(time.time() - ts) > CLOCK_SKEW:
            raise AgentError("DENIED", "The request is too old or from the future")
        if not re.match(r"^[0-9a-f]{16,64}$", nonce):
            raise AgentError("INVALID", "Bad nonce")
        with self.nonce_lock:
            now = time.monotonic()
            for n, at in list(self.nonces.items()):
                if now - at > NONCE_TTL:
                    del self.nonces[n]
            if nonce in self.nonces:
                raise AgentError("DENIED", "The request was already used")
            self.nonces[nonce] = now
        if cmd not in self.COMMANDS:
            raise AgentError("UNKNOWN", f"Unknown command {cmd!r}")
        try:
            parsed = json.loads(args)
        except ValueError:
            raise AgentError("INVALID", "args is not JSON")
        if not isinstance(parsed, dict):
            raise AgentError("INVALID", "args is not an object")
        return cmd, parsed

    def handle(self, raw: bytes) -> dict:
        try:
            try:
                request = json.loads(raw.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                raise AgentError("INVALID", "The request is not JSON")
            if not isinstance(request, dict):
                raise AgentError("INVALID", "The request is not an object")
            cmd, args = self.authenticate(request)
            result = getattr(self, f"cmd_{cmd}")(args)
            if cmd in ("install", "rollback", "reboot"):
                self.log(f"accepted {cmd} {json.dumps(args)}")
            return {"ok": True, "result": result}
        except AgentError as e:
            if e.code == "DENIED":
                self.log(f"denied: {e.message}")
            return {"ok": False, "error": e.code, "message": e.message}


def who(args: dict) -> str | None:
    """Who asked (the panel sends the person's e-mail), for the history; at most 200 characters."""
    by = args.get("by")
    return by[:200] if isinstance(by, str) and by else None


def summary(run: dict | None) -> dict | None:
    if not run:
        return None
    return {k: run.get(k) for k in ("id", "kind", "version", "from", "by", "startedAt", "endedAt", "seconds", "outcome", "message", "migrated", "requiresReboot")}


def cert_not_after(der: bytes) -> str | None:
    """The certificate's notAfter, read from its DER without a parser: the second UTCTime/GeneralizedTime."""
    times = re.findall(rb"\x17\x0d(\d{12}Z)|\x18\x0f(\d{14}Z)", der)
    if len(times) < 2:
        return None
    utc, gen = times[1]
    try:
        if utc:
            value = dt.datetime.strptime(utc.decode(), "%y%m%d%H%M%SZ")
        else:
            value = dt.datetime.strptime(gen.decode(), "%Y%m%d%H%M%SZ")
    except ValueError:
        return None
    return value.replace(tzinfo=dt.timezone.utc).isoformat(timespec="seconds")


# --------------------------------------------------------------------------- the socket


class Handler(socketserver.StreamRequestHandler):
    timeout = 10

    def handle(self) -> None:
        agent: Agent = self.server.agent  # type: ignore[attr-defined]
        try:
            raw = self.rfile.readline(MAX_REQUEST + 1)
        except OSError:
            return
        if len(raw) > MAX_REQUEST:
            answer = {"ok": False, "error": "INVALID", "message": "The request is too long"}
        else:
            answer = agent.handle(raw.strip())
        try:
            self.wfile.write((json.dumps(answer) + "\n").encode("utf-8"))
        except OSError:
            pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def serve(agent: Agent) -> Server:
    path = agent.c.socket_path
    folder = os.path.dirname(path)
    # The worker's container mounts this folder: it is kept (never removed and made again, which
    # would leave the container on the old one); only the socket in it is replaced.
    os.makedirs(folder, mode=0o750, exist_ok=True)
    if os.geteuid() == 0:
        os.chown(folder, 0, agent.c.socket_gid)
        os.chmod(folder, 0o750)
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    old = os.umask(0o117)
    try:
        server = Server(path, Handler)
    finally:
        os.umask(old)
    if os.geteuid() == 0:
        os.chown(path, 0, agent.c.socket_gid)
    os.chmod(path, 0o660)
    server.agent = agent  # type: ignore[attr-defined]
    return server


def ask(config: Config, cmd: str, args: str = "{}") -> dict:
    """Sends one signed command to the running agent, as the panel's worker does (for a check by hand
    and for CI): `sudo python3 casaprumo-updater.py ask health`."""
    ts, nonce = int(time.time()), secrets.token_hex(16)
    mac = hmac.new(config.secret.encode("utf-8"), f"{cmd}\n{ts}\n{nonce}\n{args}".encode("utf-8"), hashlib.sha256).hexdigest()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(30)
        s.connect(config.socket_path)
        s.sendall((json.dumps({"cmd": cmd, "args": args, "ts": ts, "nonce": nonce, "mac": mac}) + "\n").encode("utf-8"))
        data = b""
        while not data.endswith(b"\n"):
            chunk = s.recv(65536)
            if not chunk:
                break
            data += chunk
    return json.loads(data.decode("utf-8"))


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "ask":
        if len(sys.argv) < 3:
            raise SystemExit("Usage: casaprumo-updater.py ask COMMAND ['{json args}'] [CONFIG]")
        config = Config.read(sys.argv[4] if len(sys.argv) > 4 else "/etc/casaprumo-updater/config")
        answer = ask(config, sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "{}")
        print(json.dumps(answer, indent=1))
        raise SystemExit(0 if answer.get("ok") else 1)
    config_path = sys.argv[1] if len(sys.argv) > 1 else "/etc/casaprumo-updater/config"
    config = Config.read(config_path)
    config.check()
    agent = Agent(config)
    agent.recover_interrupted()
    server = serve(agent)
    agent.log(f"listening on {config.socket_path} (group {config.socket_gid}); panel in {config.panel_dir}")
    server.serve_forever()


if __name__ == "__main__":
    main()
