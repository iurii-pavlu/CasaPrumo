#!/usr/bin/env python3
"""Casa Prumo updater agent (B-43, docs/BACKEND.md §18, docs/adr/0015-updater-agent.md).

A small service on the server itself (systemd, as root), next to the panel's Docker Compose stack.
The panel never gets Docker or root: its worker sends this agent one signed command per connection
on a local Unix socket, from a fixed set:

  check            the newest release on GitHub, and the version to install next from the running one
  install VERSION  backup, pull by digest, migrate, restart, 5 minutes of health; rollback if unhealthy
  rollback         back to the version the last install replaced
  reboot AT        restart the server now or at a time in the next 24 hours; "cancel" cancels it
  health           versions, containers, HTTPS certificate, whether the server asks for a restart
  status           the current or last install or rollback, step by step, and the recent history

A request is one JSON line: {"cmd", "args" (a JSON object as a string), "ts", "nonce", "mac"}, where
mac = hex HMAC-SHA256(secret, cmd + "\\n" + ts + "\\n" + nonce + "\\n" + args). The answer is one JSON
line: {"ok": true, "result": ...} or {"ok": false, "error": CODE, "message": TEXT}. An install or a
rollback answers at once and goes on in the background (the panel itself restarts during it); the
panel follows it with `status`.

A failed install puts the previous version's files and images back; the database is never restored
by the agent (the owner's decision, 21/12/2026): a release's migrations must keep the previous version
working (BACKEND §18 «Migrations»), and a release with migrations is never skipped.

By hand on the server: `sudo python3 /usr/local/lib/casaprumo-updater/casaprumo-updater.py ask health`.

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
import shutil
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

AGENT_VERSION = "2"
MAX_REQUEST = 8192
MAX_GITHUB_ANSWER = 1024 * 1024
CLOCK_SKEW = 60  # seconds a request's time may differ from the agent's
NONCE_TTL = 2 * CLOCK_SKEW + 10
HISTORY_KEEP = 50
# Longest message and error kept: the panel stores what fits and the history stays readable.
MAX_MESSAGE = 1500
MAX_DETAIL = 500
MIGRATE_CONTAINER = "casaprumo-updater-migrate"

VERSION = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", re.ASCII)
DIGEST = r"sha256:[0-9a-f]{64}"
MIGRATIONS_LINE = re.compile(r"^CP_MIGRATIONS=([A-Za-z0-9_,]*)[ \t]*$", re.M | re.ASCII)
REBOOT_LINE = re.compile(r"^CP_REQUIRES_REBOOT=(yes|no)[ \t]*$", re.M | re.ASCII)
IMAGE_OF = {"CP_APP_IMAGE": "casaprumo-app", "CP_POSTGRES_IMAGE": "casaprumo-postgres"}

STEPS = ("backup", "pull", "migrate", "restart", "health")
# Services with a health check (the app's asks its own /api/health), and the others that must run.
HEALTHY = ("postgres", "backup-agent", "storage", "app")
RUNNING = ("worker", "caddy")


def is_version(value: object) -> bool:
    return isinstance(value, str) and VERSION.fullmatch(value) is not None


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


def clip(text: str, limit: int) -> str:
    """`text` cut to `limit` characters, keeping its end (where Docker and git say what failed)."""
    return text if len(text) <= limit else "…" + text[-(limit - 1):]


def text_of(value: object) -> str:
    """Output of a command as text, also when a timeout gave bytes (TimeoutExpired)."""
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


# deploy/.env names whose values are not secrets: masking them would only make messages unreadable.
NOT_SECRET = {
    "CP_APP_IMAGE", "CP_POSTGRES_IMAGE", "CP_DOMAIN", "POSTGRES_USER", "POSTGRES_DB", "APP_DB_USER",
    "SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "INTER_API_BASE_URL", "INTER_CERT_PATH", "INTER_KEY_PATH",
    "TZ", "NODE_ENV",
    # The panel's own file storage on the server (its access key's name is `casaprumo`, like the
    # images: masked, every message about an image read «***-app»; the update rehearsal, B-43c).
    "S3_ACCESS_KEY_ID", "S3_BUCKET",
}


def env_values(raw: str) -> set[str]:
    """The forms a deploy/.env value can take in output: as written, without quotes, and without
    a trailing comment (`X="value" # note`, `X=value # note`)."""
    raw = raw.strip()
    found = {raw, raw.strip("'\"")}
    if raw[:1] in ("'", '"'):
        end = raw.find(raw[0], 1)
        if end > 0:
            found.add(raw[1:end])
    else:
        found.add(re.split(r"\s+#", raw, maxsplit=1)[0].strip())
    return found


def write_atomic(path: str, data: str, mode: int, owner: tuple[int, int] | None = None) -> None:
    """Writes a file so that a crash leaves either the old or the new one, never half of it."""
    folder = os.path.dirname(path) or "."
    tmp = f"{path}.updater.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        if owner and os.geteuid() == 0:
            os.chown(tmp, owner[0], owner[1])
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    dfd = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(dfd)
    finally:
        os.close(dfd)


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
        self.registry = get("IMAGE_REGISTRY", "ghcr.io")
        self.project = get("COMPOSE_PROJECT", "casa-prumo-prod")
        # The Compose files, relative to the panel's folder and joined by ":" as COMPOSE_FILE takes
        # them. The server has only deploy/compose.yml; CI's update rehearsal adds its own override
        # (the stand-in for Backblaze B2), as deploy/backup.sh and deploy/panel.sh read it.
        self.compose_files = get("COMPOSE_FILES", "deploy/compose.yml")
        self.state_dir = get("STATE_DIR", "/var/lib/casaprumo-updater")
        self.log_file = get("LOG_FILE", "/var/log/casaprumo-updater.log")
        self.reboot_file = get("REBOOT_REQUIRED_FILE", "/var/run/reboot-required")
        self.reboot_pkgs_file = get("REBOOT_PACKAGES_FILE", "/var/run/reboot-required.pkgs")
        self.shutdown_scheduled_file = get("SHUTDOWN_SCHEDULED_FILE", "/run/systemd/shutdown/scheduled")
        self.docker = get("DOCKER", "docker")
        self.git = get("GIT", "git")
        self.shutdown = get("SHUTDOWN", "shutdown")
        self.health_seconds = float(get("HEALTH_SECONDS", "300"))
        self.health_poll = float(get("HEALTH_POLL_SECONDS", "10"))
        self.health_failures = int(get("HEALTH_FAILURES", "3"))
        self.compose_wait = int(get("COMPOSE_WAIT_SECONDS", "300"))
        self.migrate_timeout = int(get("MIGRATE_TIMEOUT_SECONDS", "900"))
        self.backup_timeout = int(get("BACKUP_TIMEOUT_SECONDS", "3600"))
        self.min_free_mb = int(get("MIN_FREE_MB", "2048"))
        self.free_paths = [p for p in get("FREE_SPACE_PATHS", "/var/lib/docker").split(",") if p]
        self.max_connections = int(get("MAX_CONNECTIONS", "8"))
        self.tls_host = get("TLS_HOST", "127.0.0.1")
        self.tls_port = int(get("TLS_PORT", "443"))

    @property
    def owner(self) -> str:
        return self.repo.split("/")[0].lower()

    def check(self) -> None:
        if not self.panel_dir or not os.path.isfile(os.path.join(self.panel_dir, "deploy", "compose.yml")):
            raise SystemExit("PANEL_DIR must be the panel's folder (with deploy/compose.yml)")
        if len(self.secret) < 32:
            raise SystemExit("SHARED_SECRET must have at least 32 characters")
        files = self.compose_files.split(":")
        if files[0] != "deploy/compose.yml" or any(not re.fullmatch(r"[A-Za-z0-9._/-]+\.ya?ml", f) or ".." in f for f in files):
            raise SystemExit("COMPOSE_FILES must start with deploy/compose.yml; each file a plain .yml path")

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
        self.lock = threading.Lock()  # one install, rollback or reboot change at a time
        self.nonces: dict[str, float] = {}
        self.nonce_lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.worker: threading.Thread | None = None
        self.started_at = int(time.time())
        os.makedirs(self.c.state_dir, mode=0o700, exist_ok=True)

    # ---- secrets never leave in output

    def secret_values(self) -> list[str]:
        values = {self.c.secret, self.c.token}
        try:
            with open(self.env_path(), encoding="utf-8") as f:
                for line in f:
                    if "=" not in line or line.lstrip().startswith("#"):
                        continue
                    name, raw = line.split("=", 1)
                    if name.strip().removeprefix("export ").strip() in NOT_SECRET:
                        continue
                    values.update(env_values(raw))
        except OSError:
            pass
        return sorted((v for v in values if len(v) >= 6), key=len, reverse=True)

    def mask(self, text: str) -> str:
        for value in self.secret_values():
            text = text.replace(value, "***")
        return text

    # ---- log and state (a failed write of either never decides an outcome)

    def log(self, message: str) -> None:
        line = f"{now_iso()} {self.mask(message)}\n"
        try:
            with open(self.c.log_file, "a", encoding="utf-8") as f:
                f.write(line)
        except OSError:
            pass
        try:
            sys.stderr.write(line)
        except (OSError, ValueError):
            pass

    def _state_path(self) -> str:
        return os.path.join(self.c.state_dir, "state.json")

    def load_state(self) -> dict:
        try:
            with open(self._state_path(), encoding="utf-8") as f:
                state = json.load(f)
                return state if isinstance(state, dict) else {}
        except (OSError, ValueError):
            return {"run": None, "history": [], "previous": None}

    def save_state(self, state: dict) -> None:
        write_atomic(self._state_path(), json.dumps(state, indent=1), 0o600)

    def change_state(self, change, required: bool = False) -> None:
        """Applies `change(state)` and saves; logs a failure unless `required` (then it raises)."""
        with self.state_lock:
            try:
                state = self.load_state()
                change(state)
                self.save_state(state)
            except Exception as e:
                if required:
                    raise
                self.log(f"could not save the state: {e!r}")

    def update_run(self, required: bool = False, **changes) -> None:
        self.change_state(lambda s: s["run"].update(changes), required=required)

    def set_step(self, step: str, status: str, detail: str | None = None) -> None:
        detail = self.mask(detail) if detail else detail

        def change(state: dict) -> None:
            for s in state["run"]["steps"]:
                if s["step"] != step:
                    continue
                if status == "running":
                    s["startedAt"] = now_iso()
                else:
                    s["endedAt"] = now_iso()
                    if s.get("startedAt"):
                        start = dt.datetime.fromisoformat(s["startedAt"])
                        s["seconds"] = max(0, int((dt.datetime.now(dt.timezone.utc) - start).total_seconds()))
                s["status"] = status
                if detail is not None:
                    s["detail"] = clip(detail, MAX_DETAIL)

        self.change_state(change)
        self.log(f"step {step}: {status}" + (f" ({detail})" if detail else ""))

    # ---- commands run on the server

    def owner_ids(self) -> tuple[int, int]:
        st = os.stat(self.c.panel_dir)
        return st.st_uid, st.st_gid

    def run(self, argv: list[str], timeout: int = 600, as_owner: bool = False, cwd: str | None = None) -> subprocess.CompletedProcess:
        """Runs an argument list (no shell) in the panel's folder; never raises on a non-zero exit."""
        env = dict(os.environ)
        env["COMPOSE_FILE"] = self.c.compose_files
        env["COMPOSE_PROJECT_NAME"] = self.c.project
        extra: dict = {}
        if as_owner and os.geteuid() == 0:
            uid, gid = self.owner_ids()
            if uid != 0:
                import pwd

                extra = {"user": uid, "group": gid, "extra_groups": []}
                env["HOME"] = pwd.getpwuid(uid).pw_dir
        try:
            r = subprocess.run(
                argv, cwd=cwd or self.c.panel_dir, env=env, capture_output=True, text=True, timeout=timeout, **extra
            )
            return subprocess.CompletedProcess(argv, r.returncode, text_of(r.stdout), text_of(r.stderr))
        except subprocess.TimeoutExpired as e:
            return subprocess.CompletedProcess(argv, 124, text_of(e.stdout), text_of(e.stderr) + f"\ntimed out after {timeout} s")
        except OSError as e:
            return subprocess.CompletedProcess(argv, 127, "", str(e))

    def tail(self, result: subprocess.CompletedProcess) -> str:
        text = (text_of(result.stdout) + "\n" + text_of(result.stderr)).strip()
        return self.mask("\n".join(text.split("\n")[-5:]))

    def compose(self, *args: str, timeout: int = 600) -> subprocess.CompletedProcess:
        return self.run([self.c.docker, "compose", *args], timeout=timeout)

    def compose_up(self) -> subprocess.CompletedProcess:
        return self.compose(
            "up", "-d", "--no-build", "--remove-orphans", "--wait", "--wait-timeout", str(self.c.compose_wait),
            timeout=self.c.compose_wait + 120,
        )

    def remove_oneoffs(self) -> None:
        """Stops the one-off containers a command left behind (a timeout kills only the CLI)."""
        self.run([self.c.docker, "rm", "-f", MIGRATE_CONTAINER], timeout=60)
        r = self.run(
            [self.c.docker, "ps", "-aq", "--filter", f"label=com.docker.compose.project={self.c.project}",
             "--filter", "label=com.docker.compose.oneoff=True"],
            timeout=60,
        )
        ids = [i for i in r.stdout.split() if re.fullmatch(r"[0-9a-f]{12,64}", i)]
        if ids:
            self.run([self.c.docker, "rm", "-f", *ids], timeout=120)

    def migration_mark(self) -> str | None:
        """What the database's migrations are now (drizzle's count and pg-boss's version), or None."""
        r = self.compose(
            "exec", "-T", "postgres", "psql", "-tA", "-c",
            "select (select count(*) from drizzle.__drizzle_migrations)::text || ':' || "
            "coalesce((select max(version)::text from pgboss.version), '')",
            timeout=60,
        )
        mark = r.stdout.strip()
        return mark if r.returncode == 0 and re.fullmatch(r"[0-9]+:[0-9]*", mark) else None

    def migrated_since(self, before: str | None) -> bool | None:
        """True when the migrations moved since `before`; None when it cannot be told."""
        if before is None:
            return None
        after = self.migration_mark()
        return None if after is None else after != before

    def free_space_problem(self) -> str | None:
        for path in [self.c.panel_dir, *self.c.free_paths]:
            if not os.path.exists(path):
                continue
            free_mb = shutil.disk_usage(path).free // (1024 * 1024)
            if free_mb < self.c.min_free_mb:
                return f"only {free_mb} MB free on {path} (at least {self.c.min_free_mb} MB needed)"
        return None

    # ---- deploy/.env

    def env_path(self) -> str:
        return os.path.join(self.c.panel_dir, "deploy", ".env")

    def read_env_lines(self) -> dict[str, str]:
        found: dict[str, str] = {}
        try:
            with open(self.env_path(), encoding="utf-8") as f:
                for line in f.read().split("\n"):
                    m = re.match(r"^(CP_APP_IMAGE|CP_POSTGRES_IMAGE)=(.*)$", line)
                    if m:
                        found[m.group(1)] = m.group(2).strip()
        except OSError:
            pass
        return found

    def write_env_lines(self, lines: dict[str, str]) -> None:
        """Sets CP_APP_IMAGE and CP_POSTGRES_IMAGE in deploy/.env to `lines` (a key not in it is
        removed), keeping the rest, the file's owner and its mode."""
        path = self.env_path()
        st = os.stat(path)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        out: list[str] = []
        seen: set[str] = set()
        for line in text.split("\n"):
            m = re.match(r"^(CP_APP_IMAGE|CP_POSTGRES_IMAGE)=", line)
            if m:
                if m.group(1) in lines and m.group(1) not in seen:
                    out.append(f"{m.group(1)}={lines[m.group(1)]}")
                    seen.add(m.group(1))
                continue
            out.append(line)
        while out and out[-1] == "":
            out.pop()
        for key, value in lines.items():
            if key not in seen:
                out.append(f"{key}={value}")
        write_atomic(path, "\n".join(out) + "\n", st.st_mode & 0o777, (st.st_uid, st.st_gid))

    def git_head(self) -> str:
        r = self.run([self.c.git, "rev-parse", "HEAD"], as_owner=True, timeout=30)
        sha = r.stdout.strip()
        if r.returncode != 0 or not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise AgentError("FAILED", f"git rev-parse HEAD: {self.tail(r)}")
        return sha

    def tag_commit(self, tag: str) -> str | None:
        r = self.run([self.c.git, "rev-parse", "--verify", "--quiet", f"refs/tags/{tag}^{{commit}}"], as_owner=True, timeout=30)
        sha = r.stdout.strip()
        return sha if r.returncode == 0 and re.fullmatch(r"[0-9a-f]{40}", sha) else None

    def fetch_tags(self) -> subprocess.CompletedProcess:
        return self.run([self.c.git, "fetch", "--tags", "--force", "--prune-tags", "origin"], as_owner=True, timeout=300)

    def journal_tags(self, ref: str) -> list[str] | None:
        r = self.run([self.c.git, "show", f"{ref}:drizzle/meta/_journal.json"], as_owner=True, timeout=30)
        if r.returncode != 0:
            return None
        try:
            return [str(e["tag"]) for e in json.loads(r.stdout)["entries"]]
        except (ValueError, KeyError, TypeError):
            return None

    def release_tags(self) -> list[str]:
        r = self.run([self.c.git, "tag", "--list", "v*"], as_owner=True, timeout=30)
        tags = [t for t in r.stdout.split() if t.startswith("v") and is_version(t[1:])]
        return sorted(tags, key=lambda t: parse_version(t[1:]))

    def applied_count(self) -> int | None:
        """How many drizzle migrations the database has, or None when it cannot be asked."""
        mark = self.migration_mark()
        return int(mark.split(":", 1)[0]) if mark else None

    def migration_path(self, current: str, target: str, applied: int | None) -> dict:
        """From the running version to `target` (both in the local repository after a fetch): the
        migrations it would run, and the first release in between that brings migrations of its
        own, which must be installed first (the previous version only copes with one release's
        changes). Migrations the database already has (`applied`, drizzle runs the journal in
        order) and releases whose install failed here are left out, so the fix of a failed release
        can be installed (its migrations stay compatible with the last version that worked)."""
        cur_tag, target_tag = f"v{current}", f"v{target}"
        if not self.tag_commit(cur_tag):
            return {"known": False, "migrations": None, "installFirst": None}
        old = self.journal_tags(cur_tag)
        new = self.journal_tags(target_tag)
        if old is None or new is None:
            return {"known": False, "migrations": None, "installFirst": None}
        in_db = set(new[:applied]) if applied is not None and len(old) <= applied <= len(new) else set()
        failed = set(self.load_state().get("failed", []))
        between = [
            t for t in self.release_tags()
            if parse_version(current) < parse_version(t[1:]) < parse_version(target) and t[1:] not in failed
        ]
        known = set(old) | in_db
        migrations = [t for t in new if t not in known]
        for tag in between:
            tags = self.journal_tags(tag)
            if tags is None:
                continue
            if set(tags) - known:
                return {"known": True, "migrations": migrations, "installFirst": tag[1:]}
            known |= set(tags)
        return {"known": True, "migrations": migrations, "installFirst": None}

    def running_version(self) -> str | None:
        """The version of the panel's running container (its image tag), or None."""
        services, _ = self.containers()
        for c in services or []:
            if c["service"] == "app" and c["state"] == "running":
                m = re.match(r"^[^@]*:([0-9]+\.[0-9]+\.[0-9]+)(@|$)", c.get("image") or "")
                if m:
                    return m.group(1)
        return None

    def configured_version(self) -> str | None:
        image = self.read_env_lines().get("CP_APP_IMAGE", "")
        m = re.match(r"^[^:@]+:([0-9]+\.[0-9]+\.[0-9]+)(@|$)", image)
        if m:
            return m.group(1)
        try:
            with open(os.path.join(self.c.panel_dir, "package.json"), encoding="utf-8") as f:
                v = json.load(f).get("version")
                return v if is_version(v) else None
        except (OSError, ValueError):
            return None

    def current_version(self) -> str | None:
        """What runs: the running container's version, else what deploy/.env names."""
        return self.running_version() or self.configured_version()

    # ---- GitHub

    def github(self, path: str) -> dict:
        req = urllib.request.Request(
            f"{self.c.api}/repos/{self.c.repo}{path}",
            headers={
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": f"casaprumo-updater/{AGENT_VERSION}",
            },
        )
        if self.c.token:
            req.add_unredirected_header("Authorization", f"Bearer {self.c.token}")
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read(MAX_GITHUB_ANSWER + 1)
                if len(data) > MAX_GITHUB_ANSWER:
                    raise AgentError("GITHUB", "GitHub's answer is too long")
                return json.loads(data.decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise AgentError("NOT_FOUND", "GitHub has no such release")
            raise AgentError("GITHUB", f"GitHub answered {e.code}")
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise AgentError("GITHUB", f"GitHub cannot be reached: {e}")

    def release_info(self, release: dict) -> dict:
        tag = str(release.get("tag_name", ""))
        if not tag.startswith("v") or not is_version(tag[1:]):
            raise AgentError("BAD_RELEASE", f"The release tag {tag!r} is not vX.Y.Z")
        body = str(release.get("body") or "")
        line = re.compile(
            r"^(CP_APP_IMAGE|CP_POSTGRES_IMAGE)=("
            + re.escape(f"{self.c.registry}/{self.c.owner}/")
            + r"(casaprumo-app|casaprumo-postgres)):([A-Za-z0-9._-]+)@(" + DIGEST + r")[ \t]*$",
            re.M | re.ASCII,
        )
        images: dict[str, dict] = {}
        for m in line.finditer(body):
            key = m.group(1)
            if IMAGE_OF[key] != m.group(3):
                raise AgentError("BAD_RELEASE", f"{key} names the image {m.group(3)}")
            if key in images:
                raise AgentError("BAD_RELEASE", f"The release page has two {key} lines")
            images[key] = {
                "repo": m.group(2), "tag": m.group(4), "digest": m.group(5),
                "line": f"{m.group(2)}:{m.group(4)}@{m.group(5)}",
            }
        migrations = MIGRATIONS_LINE.search(body)
        reboot = REBOOT_LINE.search(body)
        return {
            "version": tag[1:],
            "tag": tag,
            "publishedAt": release.get("published_at"),
            "notes": body[:20000],
            "url": release.get("html_url"),
            "images": images,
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
        path = {"known": False, "migrations": None, "installFirst": None}
        if newer and current is not None:
            r = self.fetch_tags()
            if r.returncode == 0:
                path = self.migration_path(current, info["version"], self.applied_count())
        self.log(f"check: running {current}, latest {info['version']}")
        return {
            "current": current,
            "latest": info,
            "updateAvailable": newer,
            # The release to install next: the latest, unless one in between changes the database.
            "next": path["installFirst"] or (info["version"] if newer else None),
            "migrationsSinceCurrent": path["migrations"],
            "checkedAt": now_iso(),
        }

    # ---- health

    def containers(self) -> tuple[list[dict] | None, str | None]:
        """The stack's own services (not one-off `compose run` containers), or None and why."""
        r = self.compose("ps", "--all", "--format", "json", timeout=30)
        if r.returncode != 0:
            return None, f"docker compose ps: {self.tail(r)}"
        text = r.stdout.strip()
        items: list = []
        try:
            if text.startswith("["):
                items = json.loads(text)
            else:
                items = [json.loads(line) for line in text.split("\n") if line.strip()]
        except ValueError:
            return None, "docker compose ps gave no JSON"
        out: list[dict] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            labels = str(item.get("Labels") or "")
            if "com.docker.compose.oneoff=True" in labels:
                continue
            out.append(
                {
                    "service": item.get("Service"),
                    "state": item.get("State"),
                    "health": item.get("Health") or None,
                    "exitCode": item.get("ExitCode"),
                    "image": item.get("Image"),
                    "id": item.get("ID"),
                }
            )
        return out, None

    def restart_counts(self, services: list[dict]) -> dict[str, int]:
        ids = [c["id"] for c in services if c.get("id") and re.fullmatch(r"[0-9a-f]{12,64}", str(c["id"]))]
        if not ids:
            return {}
        r = self.run([self.c.docker, "inspect", "--format", "{{.Id}} {{.RestartCount}}", *ids], timeout=30)
        counts: dict[str, int] = {}
        if r.returncode != 0:
            return counts
        by_id = {c["id"]: c["service"] for c in services if c.get("id")}
        for line in r.stdout.split("\n"):
            parts = line.split()
            if len(parts) == 2 and parts[1].isdigit():
                for short, service in by_id.items():
                    if parts[0].startswith(str(short)):
                        counts[service] = int(parts[1])
        return counts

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
        return {"domain": domain, "notAfter": cert_not_after(der) if der else None}

    def reboot_required(self) -> dict:
        required = os.path.exists(self.c.reboot_file)
        packages: list[str] = []
        if required:
            try:
                with open(self.c.reboot_pkgs_file, encoding="utf-8") as f:
                    packages = sorted({p.strip() for p in f if p.strip()})[:50]
            except OSError:
                pass
        return {"required": required, "packages": packages, "scheduledFor": self.reboot_scheduled()}

    def reboot_scheduled(self) -> str | None:
        """When a restart is scheduled (systemd's own record first, then ours), or None."""
        try:
            with open(self.c.shutdown_scheduled_file, encoding="utf-8") as f:
                for line in f:
                    if line.startswith("USEC="):
                        usec = int(line.split("=", 1)[1].strip())
                        return dt.datetime.fromtimestamp(usec / 1e6, dt.timezone.utc).isoformat(timespec="seconds")
                return "unknown"
        except (OSError, ValueError):
            pass
        at = self.load_state().get("rebootAt")
        if isinstance(at, str):
            try:
                if dt.datetime.fromisoformat(at) > dt.datetime.now(dt.timezone.utc):
                    return at
            except ValueError:
                pass
        return None

    def cmd_health(self, args: dict) -> dict:
        state = self.load_state()
        services, problem = self.containers()
        running = None
        for c in services or []:
            if c["service"] == "app" and c["state"] == "running":
                m = re.match(r"^[^@]*:([0-9]+\.[0-9]+\.[0-9]+)(@|$)", c.get("image") or "")
                running = m.group(1) if m else None
        return {
            "agentVersion": AGENT_VERSION,
            "version": running or self.configured_version(),
            "runningVersion": running,
            "configuredVersion": self.configured_version(),
            "images": self.read_env_lines(),
            "containers": [{k: c[k] for k in ("service", "state", "health")} for c in services or []],
            "containersError": clip(problem, MAX_DETAIL) if problem else None,
            "certificate": self.certificate(),
            "reboot": self.reboot_required(),
            "busy": self.lock.locked(),
            "run": summary(state.get("run")),
            "at": now_iso(),
        }

    def cmd_status(self, args: dict) -> dict:
        state = self.load_state()
        previous = state.get("previous")
        return {
            "busy": self.lock.locked(),
            "run": state.get("run"),
            "history": state.get("history", [])[-HISTORY_KEEP:],
            "previous": {"version": previous.get("version"), "replacedBy": previous.get("replacedBy")} if previous else None,
        }

    # ---- runs

    def new_run(self, kind: str, version: str | None, by: str | None, steps: tuple[str, ...], **extra) -> dict:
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
            **extra,
        }

        def change(state: dict) -> None:
            state["run"] = run

        self.change_state(change, required=True)
        return run

    def finish_run(self, outcome: str, message: str | None = None, **extra) -> None:
        message = clip(self.mask(message), MAX_MESSAGE) if message else message
        holder: dict = {}

        def change(state: dict) -> None:
            run = state["run"]
            run.update(outcome=outcome, message=message, endedAt=now_iso(), **extra)
            start = dt.datetime.fromisoformat(run["startedAt"])
            # Never negative, also after the clock was corrected during the run.
            run["seconds"] = max(0, int((dt.datetime.now(dt.timezone.utc) - start).total_seconds()))
            state.setdefault("history", []).append(summary(run))
            state["history"] = state["history"][-HISTORY_KEEP:]
            holder["run"] = run

        self.change_state(change)
        run = holder.get("run") or {}
        self.log(f"{run.get('kind')} {run.get('version')}: {outcome}" + (f" ({message})" if message else ""))

    def start(self, target, *args) -> None:
        def body() -> None:
            try:
                target(*args)
            except Exception as e:  # never leave a run marked running
                self.log(f"unexpected error: {e!r}")
                self.finish_run("failed", f"unexpected error: {e}")
            finally:
                self.lock.release()

        self.worker = threading.Thread(target=body, daemon=True)
        self.worker.start()

    def refuse_if_reboot_scheduled(self) -> None:
        at = self.reboot_scheduled()
        if at:
            raise AgentError("BUSY", f"A server restart is scheduled ({at}); cancel it first")

    # ---- install

    def cmd_install(self, args: dict) -> dict:
        version = args.get("version")
        by = who(args)
        if not is_version(version):
            raise AgentError("INVALID", "version must be X.Y.Z")
        if not self.lock.acquire(blocking=False):
            raise AgentError("BUSY", "Another install, rollback or reboot is running")
        try:
            self.refuse_if_reboot_scheduled()
            current = self.current_version()
            if current is not None and parse_version(version) <= parse_version(current):
                raise AgentError("INVALID", f"{version} is not newer than the running {current}")
            lines = self.read_env_lines()
            if "CP_APP_IMAGE" not in lines or "CP_POSTGRES_IMAGE" not in lines:
                raise AgentError("INVALID", "deploy/.env has no CP_APP_IMAGE and CP_POSTGRES_IMAGE lines to go back to")
            # The release and its two image lines are read before anything changes.
            info = self.release_info(self.github(f"/releases/tags/v{version}"))
            if info["draft"] or info["prerelease"]:
                raise AgentError("BAD_RELEASE", "The release is a draft or a pre-release")
            for key in IMAGE_OF:
                if key not in info["images"]:
                    raise AgentError("BAD_RELEASE", f"The release page has no {key} line pinned by digest")
            if info["images"]["CP_APP_IMAGE"]["tag"] != version:
                raise AgentError("BAD_RELEASE", "The release's panel image is not tagged with its version")
            run = self.new_run("install", version, by, STEPS)
        except BaseException:
            self.lock.release()
            raise
        self.start(self.install, info, current, lines)
        return {"run": run["id"], "version": version, "from": current}

    def install(self, info: dict, current: str | None, lines: dict[str, str]) -> None:
        version = info["version"]
        # Steps 1 and 2 change nothing on the server: any failure there aborts.
        previous: dict = {"lines": lines, "sha": None, "version": current, "replacedBy": version}
        try:
            previous["sha"] = self.git_head()
            self.update_run(required=True, previous=previous)
            target_sha = self.prepare(info, current)
        except _Abort as stop:
            return self.abort(stop.step, stop.detail)
        except Exception as e:
            return self.abort("pull", f"unexpected error: {e}")
        # From here the server changes: anything that goes wrong rolls back.
        before: str | None = None
        try:
            self.set_step("migrate", "running")
            before = self.migration_mark()
            self.update_run(migrationMark=before, beforeMigrationAt=now_iso())
            r = self.run([self.c.git, "checkout", "--quiet", "--detach", target_sha], as_owner=True, timeout=120)
            if r.returncode != 0:
                self.set_step("migrate", "failed", f"git checkout {info['tag']}: {self.tail(r)}")
                return self.roll_back("The new files could not be checked out", before, previous, fault=False)
            self.write_env_lines({k: v["line"] for k, v in info["images"].items()})
            r = self.compose("config", "--quiet", timeout=60)
            if r.returncode != 0:
                self.set_step("migrate", "failed", f"the new settings are not valid: {self.tail(r)}")
                return self.roll_back("deploy/.env lacks a setting the new version needs", before, previous, fault=False)
            r = self.compose("run", "--rm", "--no-deps", "--name", MIGRATE_CONTAINER, "migrate", timeout=self.c.migrate_timeout)
            if r.returncode != 0:
                self.remove_oneoffs()
                self.set_step("migrate", "failed", self.tail(r))
                return self.roll_back("The migrations failed", before, previous)
            self.set_step("migrate", "done")

            self.set_step("restart", "running")
            r = self.compose_up()
            if r.returncode != 0:
                self.set_step("restart", "failed", self.tail(r))
                return self.roll_back("The new version did not start", before, previous)
            self.set_step("restart", "done")

            self.set_step("health", "running")
            healthy, detail = self.watch_health(self.c.health_seconds)
            if not healthy:
                self.set_step("health", "failed", detail)
                return self.roll_back(f"The new version was unhealthy: {detail}", before, previous)
            self.set_step("health", "done")
        except Exception as e:
            self.log(f"unexpected error during the install: {e!r}")
            return self.roll_back(f"Unexpected error: {e}", before, previous, fault=False)

        def keep(state: dict) -> None:
            state["previous"] = previous
            state.pop("previousForgotten", None)
            state["failed"] = [v for v in state.get("failed", []) if v != version]

        self.change_state(keep)
        self.finish_run(
            "done", f"Updated to {version}", requiresReboot=info["requiresReboot"],
            migrated=self.migrated_since(before),
        )

    def prepare(self, info: dict, current: str | None) -> str:
        """Steps 1 and 2: space, backup, release files and images checked; the tag's commit."""
        self.set_step("backup", "running")
        problem = self.free_space_problem()
        if problem:
            raise _Abort("backup", problem)
        notes: list[str] = []
        for argv, what in (
            (["sh", "deploy/backup.sh"], "base backup"),
            (["sh", "deploy/backup.sh", "verify"], "backup check"),
            (["sh", "deploy/backup.sh", "files"], "files copy"),
        ):
            r = self.run(argv, timeout=self.c.backup_timeout)
            if r.returncode != 0:
                self.remove_oneoffs()
                raise _Abort("backup", f"{what}: {self.tail(r)}")
            out = text_of(r.stdout).lower()
            if what == "files copy" and ("nothing to copy" in out or "offsite copy: off" in out or "offsite copy is off" in out or "is not set up" in out):
                notes.append("files copy is off (no offsite storage set up)")
        self.set_step("backup", "done", "; ".join(notes) or None)

        self.set_step("pull", "running")
        r = self.fetch_tags()
        if r.returncode != 0:
            raise _Abort("pull", f"git fetch: {self.tail(r)}")
        sha = self.tag_commit(info["tag"])
        if not sha:
            raise _Abort("pull", f"the tag {info['tag']} is not in the repository")
        if current is not None:
            path = self.migration_path(current, info["version"], self.applied_count())
            if not path["known"]:
                raise _Abort("pull", f"the running version v{current} is not a tag of the repository, so its migrations cannot be compared")
            if path["installFirst"]:
                raise _Abort("pull", f"v{path['installFirst']} changes the database: install it first")
            self.update_run(migrations=path["migrations"])
        for key in IMAGE_OF:
            image = info["images"][key]
            ref = f"{image['repo']}@{image['digest']}"
            r = self.run([self.c.docker, "pull", ref], timeout=1800)
            if r.returncode != 0:
                raise _Abort("pull", f"docker pull {ref}: {self.tail(r)}")
            r = self.run(
                [self.c.docker, "image", "inspect", "--format",
                 '{{json .RepoDigests}} {{index .Config.Labels "org.opencontainers.image.revision"}}', ref],
                timeout=60,
            )
            digests, _, revision = r.stdout.strip().partition(" ")
            try:
                known = json.loads(digests) if r.returncode == 0 else []
            except ValueError:
                known = []
            if ref not in (known or []):
                raise _Abort("pull", f"the image {image['repo']} does not have the digest of the release")
            if revision.strip() != sha:
                raise _Abort("pull", f"the image {image['repo']} was not built from {info['tag']} ({revision.strip() or 'no revision'})")
        self.set_step("pull", "done")
        return sha

    def abort(self, step: str, detail: str) -> None:
        """A failure before anything on the server changed."""
        self.set_step(step, "failed", detail)
        self.finish_run("aborted", "Nothing was changed: " + detail, migrated=False)

    def unhealthy_now(self, baseline: dict[str, int], reading: tuple[list[dict] | None, str | None] | None = None) -> str | None:
        """Why the stack is unhealthy now (or in `reading`, from containers()), or None."""
        services, problem = reading or self.containers()
        if services is None:
            return problem
        by_name = {c["service"]: c for c in services}
        for name in HEALTHY:
            c = by_name.get(name)
            if not c:
                return f"{name} is missing"
            if c["state"] != "running" or c["health"] != "healthy":
                return f"{name} is {c['state']}" + (f" ({c['health']})" if c["health"] else "")
        for name in RUNNING:
            c = by_name.get(name)
            if not c or c["state"] != "running":
                return f"{name} is {c['state'] if c else 'missing'}"
        counts = self.restart_counts(services)
        for name, count in counts.items():
            if count > baseline.get(name, count):
                return f"{name} restarted {count - baseline[name]} time(s)"
        return None

    def watch_health(self, seconds: float) -> tuple[bool, str]:
        # Restarts count from the first reading that works, so a failed first one cannot hide them.
        baseline: dict[str, int] | None = None
        deadline = time.monotonic() + seconds
        failures = 0
        last = ""
        while True:
            reading = self.containers()
            if baseline is None and reading[0] is not None:
                baseline = self.restart_counts(reading[0])
            why = self.unhealthy_now(baseline or {}, reading)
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

    def restore_files(self, target: dict) -> list[str]:
        """Puts back the commit and the two image lines of `target` and starts it; the problems.
        A target without its commit and both lines is refused before anything is written."""
        lines = target.get("lines") or {}
        if not re.fullmatch(r"[0-9a-f]{40}", str(target.get("sha") or "")) or any(not lines.get(k) for k in IMAGE_OF):
            return ["the earlier version's commit and image lines are not known (docs/RUNBOOK_UPDATE.md, by hand)"]
        problems: list[str] = []
        if target.get("sha"):
            r = self.run([self.c.git, "checkout", "--quiet", "--detach", target["sha"]], as_owner=True, timeout=120)
            if r.returncode != 0:
                problems.append(f"git checkout: {self.tail(r)}")
        try:
            self.write_env_lines({k: lines[k] for k in IMAGE_OF})
        except OSError as e:
            problems.append(f"deploy/.env could not be written: {e}")
        self.remove_oneoffs()
        r = self.compose_up()
        if r.returncode != 0:
            problems.append(f"the version did not start: {self.tail(r)}")
        return problems

    def roll_back(self, why: str, before: str | None, previous: dict, fault: bool = True) -> None:
        """Back to the files and images of before the install (`previous`, held in memory; read
        from state.json only after a crash); the database is left as it is. `fault`: the release
        itself failed (its migrations, start or health), not the server's setup."""
        self.log(f"rolling back to {previous.get('version')}: {why}")
        try:
            problems = self.restore_files(previous)
        except Exception as e:
            problems = [f"unexpected error: {e}"]
        migrated = self.migrated_since(before)
        failed_version = previous.get("replacedBy")

        def remember(state: dict) -> None:
            # A release that failed here is not asked for again before its fix (migration_path).
            if (fault or migrated) and failed_version and failed_version not in state.get("failed", []):
                state.setdefault("failed", []).append(failed_version)
                state["failed"] = state["failed"][-HISTORY_KEEP:]
            # The version before this one may not work on a schema the failed release changed:
            # a manual rollback to it would land two releases behind (docs/BACKEND.md §18).
            if migrated is not False and state.get("previous"):
                state["previous"] = None
                state["previousForgotten"] = failed_version

        self.change_state(remember)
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
            self.refuse_if_reboot_scheduled()
            state = self.load_state()
            previous = state.get("previous")
            if not previous and state.get("previousForgotten"):
                raise AgentError(
                    "NOTHING",
                    f"The failed install of {state['previousForgotten']} may have changed the database, so the "
                    "version before the running one may not work on it: go back by hand (docs/RUNBOOK_UPDATE.md)",
                )
            if not previous or not previous.get("lines") or not previous.get("sha"):
                raise AgentError("NOTHING", "There is no earlier version to go back to")
            current = self.current_version()
            if previous.get("replacedBy") != current:
                raise AgentError(
                    "NOTHING",
                    f"The earlier version {previous.get('version')} was replaced by {previous.get('replacedBy')}, "
                    f"but {current} runs now: go back by hand (docs/RUNBOOK_UPDATE.md)",
                )
            left = {"lines": self.read_env_lines(), "sha": self.git_head(), "version": current, "replacedBy": previous.get("version")}
            run = self.new_run("rollback", previous.get("version"), by, ("restart", "health"), left=left)
        except BaseException:
            self.lock.release()
            raise
        self.start(self.rollback, previous, left)
        return {"run": run["id"], "version": previous.get("version")}

    def rollback(self, previous: dict, left: dict) -> None:
        try:
            self.set_step("restart", "running")
            problems = self.restore_files(previous)
            if problems:
                self.set_step("restart", "failed", "; ".join(problems))
                return self.return_to(left, "The earlier version did not start")
            self.set_step("restart", "done")
            self.set_step("health", "running")
            healthy, detail = self.watch_health(self.c.health_seconds)
            if not healthy:
                self.set_step("health", "failed", detail)
                return self.return_to(left, f"The earlier version was unhealthy: {detail}")
            self.set_step("health", "done")
        except Exception as e:
            return self.return_to(left, f"Unexpected error: {e}")

        def swap(state: dict) -> None:
            state["previous"] = left  # a second rollback goes forward again
            state.pop("previousForgotten", None)

        self.change_state(swap)
        self.finish_run("done", f"Back on {previous.get('version')}")

    def return_to(self, left: dict, why: str) -> None:
        """A manual rollback that failed goes back to the version it left."""
        try:
            problems = self.restore_files(left)
        except Exception as e:
            problems = [f"unexpected error: {e}"]
        if problems:
            self.finish_run("failed", f"{why}, and going back to {left.get('version')} did not finish: " + "; ".join(problems))
        else:
            self.finish_run("failed", f"{why}; back on {left.get('version')}, which was running before")

    # ---- after a crash or a restart of the agent

    def recover_interrupted(self) -> None:
        """A run the agent did not finish (a crash, a restart of the service or the server): an
        install that had started changing the server goes back to the version before it, a manual
        rollback back to the version it left; an install still in steps 1–2 changed nothing."""
        run = self.load_state().get("run")
        if not run or run.get("outcome") != "running":
            return
        started = {s["step"] for s in run.get("steps", []) if s.get("status") != "pending"}
        self.log(f"the updater stopped during {run.get('kind')} {run.get('version')}: recovering")
        if run.get("kind") == "install" and started & {"migrate", "restart", "health"} and run.get("previous"):
            self.lock.acquire()
            self.start(self.roll_back, "The updater stopped during the install", run.get("migrationMark"), run["previous"], False)
        elif run.get("kind") == "rollback" and run.get("left"):
            self.lock.acquire()
            self.start(self.return_to, run["left"], "The updater stopped during the rollback")
        else:
            self.finish_run("aborted", "The updater stopped before the install changed anything")

    # ---- reboot

    def cmd_reboot(self, args: dict) -> dict:
        """Restarts the server now (in a minute, so the answer reaches the panel first) or at an
        ISO-8601 time with its offset in the next 24 hours, counted in minutes from now, so the
        server's own time zone does not matter. `cancel` cancels a scheduled restart."""
        at = args.get("at", "now")
        by = who(args)
        if at == "cancel":
            r = self.run([self.c.shutdown, "-c"], timeout=30)
            if r.returncode != 0:
                raise AgentError("FAILED", f"shutdown -c: {self.tail(r)}")
            def cancelled(state: dict) -> None:
                state["rebootAt"] = None
                state.setdefault("history", []).append(
                    {"kind": "reboot", "at": "cancel", "by": by, "startedAt": now_iso(), "outcome": "cancelled"}
                )
                state["history"] = state["history"][-HISTORY_KEEP:]

            self.change_state(cancelled)
            self.log("scheduled restart cancelled" + (f" by {by}" if by else ""))
            return {"cancelled": True}
        if at == "now":
            minutes = 1
        else:
            try:
                when = dt.datetime.fromisoformat(at) if isinstance(at, str) else None
            except ValueError:
                when = None
            if when is None or when.tzinfo is None:
                raise AgentError("INVALID", 'at must be "now", "cancel" or an ISO-8601 time with its offset')
            minutes = int((when - dt.datetime.now(dt.timezone.utc)).total_seconds() // 60)
            if minutes < 1 or minutes > 24 * 60:
                raise AgentError("INVALID", "The time must be in the next 24 hours")
        if not self.lock.acquire(blocking=False):
            raise AgentError("BUSY", "An install or a rollback is running")
        try:
            r = self.run([self.c.shutdown, "-r", f"+{minutes}", "Casa Prumo: restart from the panel"], timeout=30)
            if r.returncode != 0:
                raise AgentError("FAILED", f"shutdown: {self.tail(r)}")
            reboot_at = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=minutes)).isoformat(timespec="seconds")

            def change(state: dict) -> None:
                state["rebootAt"] = reboot_at
                state.setdefault("history", []).append(
                    {"kind": "reboot", "at": at, "inMinutes": minutes, "rebootAt": reboot_at, "by": by,
                     "startedAt": now_iso(), "outcome": "scheduled"}
                )
                state["history"] = state["history"][-HISTORY_KEEP:]

            self.change_state(change)
            self.log(f"reboot in {minutes} min" + (f" by {by}" if by else ""))
            return {"scheduled": at, "inMinutes": minutes, "at": reboot_at}
        finally:
            self.lock.release()

    # ---- requests

    COMMANDS = ("check", "install", "rollback", "reboot", "health", "status")

    def authenticate(self, request: dict) -> tuple[str, dict]:
        cmd, args, ts, nonce, mac = (request.get(k) for k in ("cmd", "args", "ts", "nonce", "mac"))
        if not all(isinstance(x, str) for x in (cmd, args, nonce, mac)) or not isinstance(ts, int) or isinstance(ts, bool):
            raise AgentError("INVALID", "A request has cmd, args, ts, nonce and mac")
        expected = hmac.new(
            self.c.secret.encode("utf-8"),
            f"{cmd}\n{ts}\n{nonce}\n{args}".encode("utf-8", "surrogatepass"),
            hashlib.sha256,
        ).hexdigest().encode("ascii")
        if not hmac.compare_digest(expected, mac.encode("utf-8", "surrogatepass")):
            raise AgentError("DENIED", "Wrong signature")
        if abs(time.time() - ts) > CLOCK_SKEW or ts < self.started_at:
            raise AgentError("DENIED", "The request is too old or from the future")
        if not re.fullmatch(r"[0-9a-f]{16,64}", nonce, re.ASCII):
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
            raise AgentError("UNKNOWN", "Unknown command")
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
            return {"ok": False, "error": e.code, "message": self.mask(e.message)}
        except Exception as e:
            self.log(f"error while answering: {e!r}")
            return {"ok": False, "error": "INTERNAL", "message": "The updater could not answer this request"}


class _Abort(Exception):
    def __init__(self, step: str, detail: str):
        super().__init__(detail)
        self.step = step
        self.detail = detail


def who(args: dict) -> str | None:
    """Who asked (the panel sends the person's e-mail), for the history; at most 200 characters."""
    by = args.get("by")
    return by[:200] if isinstance(by, str) and by else None


def summary(run: dict | None) -> dict | None:
    if not run:
        return None
    keys = ("id", "kind", "version", "from", "by", "startedAt", "endedAt", "seconds", "outcome", "message",
            "migrated", "requiresReboot", "beforeMigrationAt")
    return {k: run.get(k) for k in keys}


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
        server = self.server
        agent: Agent = server.agent  # type: ignore[attr-defined]
        slots: threading.BoundedSemaphore = server.slots  # type: ignore[attr-defined]
        if not slots.acquire(blocking=False):
            self._answer({"ok": False, "error": "BUSY", "message": "Too many connections"})
            return
        try:
            try:
                raw = self.rfile.readline(MAX_REQUEST + 1)
            except OSError:
                return
            if len(raw) > MAX_REQUEST:
                answer = {"ok": False, "error": "INVALID", "message": "The request is too long"}
            else:
                answer = agent.handle(raw.strip())
            self._answer(answer)
        finally:
            slots.release()

    def _answer(self, answer: dict) -> None:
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
    server.slots = threading.BoundedSemaphore(agent.c.max_connections)  # type: ignore[attr-defined]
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
    if len(sys.argv) > 1 and sys.argv[1] == "busy":
        # For setup.sh: exit 0 when a run is under way (the service must not be restarted then).
        config = Config.read(sys.argv[2] if len(sys.argv) > 2 else "/etc/casaprumo-updater/config")
        run = Agent(config).load_state().get("run") or {}
        raise SystemExit(0 if run.get("outcome") == "running" else 1)
    config_path = sys.argv[1] if len(sys.argv) > 1 else "/etc/casaprumo-updater/config"
    config = Config.read(config_path)
    config.check()
    agent = Agent(config)
    server = serve(agent)
    agent.log(f"listening on {config.socket_path} (group {config.socket_gid}); panel in {config.panel_dir}")
    agent.recover_interrupted()
    server.serve_forever()


if __name__ == "__main__":
    main()
