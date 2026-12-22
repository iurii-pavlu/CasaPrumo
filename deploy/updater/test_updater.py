"""Tests of the updater agent (B-43a): `python3 -m unittest discover -s deploy/updater -v`.

Real git (a scratch repository with release tags), a fake `docker` and a fake GitHub; the agent runs
in this process and is reached over a real Unix socket, signed as the panel's worker signs. Each
failure the review found has a test of the failure itself. The real Docker CLI is exercised by
test_real_docker.py (CI).
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import http.server
import importlib.util
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("updater", os.path.join(HERE, "casaprumo-updater.py"))
updater = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(updater)

SECRET = "s" * 48
APP = "ghcr.io/iurii-pavlu/casaprumo-app"
PG = "ghcr.io/iurii-pavlu/casaprumo-postgres"
ENV_SECRET = "hunter2-very-secret-value"


def digest(seed: str) -> str:
    return "sha256:" + hashlib.sha256(seed.encode()).hexdigest()


def release(version: str, *, migrations: str | None = "0001_b", reboot: bool = False, body: str | None = None,
            app: str = APP, pg: str = PG, app_tag: str | None = None) -> dict:
    lines = [
        f"## [{version}]",
        "```",
        f"CP_APP_IMAGE={app}:{app_tag or version}@{digest('app' + version)}",
        f"CP_POSTGRES_IMAGE={pg}:17-walg@{digest('pg' + version)}",
        "```",
    ]
    if migrations is not None:
        lines.append(f"CP_MIGRATIONS={migrations}")
    if reboot:
        lines.append("CP_REQUIRES_REBOOT=yes")
    return {
        "tag_name": f"v{version}",
        "body": body if body is not None else "\n".join(lines),
        "published_at": "2026-12-22T10:00:00Z",
        "html_url": f"https://github.com/x/y/releases/tag/v{version}",
        "draft": False,
        "prerelease": False,
    }


# A fake `docker`: records each call and answers from scenario.json next to it.
FAKE_DOCKER = r'''#!/usr/bin/env python3
import hashlib, json, os, re, sys, time
here = os.path.dirname(os.path.abspath(__file__))
scenario = json.load(open(os.path.join(here, "scenario.json")))
args = sys.argv[1:]
with open(os.path.join(here, "calls.log"), "a") as f:
    f.write(json.dumps(args) + "\n")
def env():
    out = {}
    for line in open(os.path.join(os.getcwd(), "deploy", ".env")):
        if "=" in line:
            k, v = line.rstrip("\n").split("=", 1)
            out[k] = v
    return out
def version():
    m = re.match(r"^[^:]+:([^@]+)@", env().get("CP_APP_IMAGE", ""))
    return m.group(1) if m else "local"
mark_file = os.path.join(here, "db_mark")
def mark():
    return open(mark_file).read().strip() if os.path.exists(mark_file) else "1:24"
def bump():
    n, v = mark().split(":")
    open(mark_file, "w").write(f"{int(n) + 1}:{v}")
def counter(name):
    path = os.path.join(here, f"count_{name}")
    n = int(open(path).read()) if os.path.exists(path) else 0
    open(path, "w").write(str(n + 1))
    return n
if args[:1] == ["pull"]:
    sys.exit(1 if args[1] in scenario.get("fail_pull", []) else 0)
if args[:2] == ["image", "inspect"]:
    ref = args[-1]
    shown = ref.replace(ref.split("@")[1], "sha256:" + "0" * 64) if scenario.get("wrong_digest") else ref
    print(json.dumps([shown]) + " " + scenario.get("revision", ""))
    sys.exit(0)
if args[:1] == ["inspect"]:
    bad = version() in scenario.get("crashloop_versions", [])
    for cid in args[3:]:
        count = counter("restarts") if (bad and cid == hashlib.sha256(b"worker").hexdigest()[:16]) else 0
        print(f"{cid}0000 {count}")
    sys.exit(0)
if args[:1] == ["rm"] or args[:1] == ["ps"]:
    sys.exit(0)
if args[:1] == ["compose"]:
    sub = args[1]
    if sub == "config":
        sys.exit(scenario.get("config_exit", 0))
    if sub == "exec":
        if scenario.get("db_unreachable"):
            sys.exit(1)
        print(mark())
        sys.exit(0)
    if sub == "run":
        if scenario.get("migrate_sleep"):
            time.sleep(scenario["migrate_sleep"])
        if scenario.get("migrate_changes", True):
            bump()
        sys.exit(scenario.get("migrate_exit", 0))
    if sub == "up":
        if version() in scenario.get("up_fail_versions", []):
            print("Error: " + env().get("POSTGRES_PASSWORD", "") + " is wrong")
            sys.exit(1)
        sys.exit(0)
    if sub == "ps":
        if scenario.get("ps_fails"):
            print("compose failed", file=sys.stderr)
            sys.exit(1)
        bad = version() in scenario.get("unhealthy_versions", [])
        image = env().get("CP_APP_IMAGE", "casa-prumo-app:local")
        rows = []
        for name in ["postgres", "backup-agent", "storage", "app", "worker", "caddy", "migrate"]:
            health = "healthy" if name in ("postgres", "backup-agent", "storage", "app") else ""
            state = "exited" if name == "migrate" else "running"
            if name == "app" and bad:
                health = "unhealthy"
            cid = hashlib.sha256(name.encode()).hexdigest()[:16]
            rows.append({"Service": name, "State": state, "Health": health, "ExitCode": 0,
                         "Image": image if name == "app" else "x", "ID": cid,
                         "Labels": "com.docker.compose.project=casa-prumo-prod"})
        if scenario.get("oneoff_worker"):
            rows.append({"Service": "worker", "State": "exited", "Health": "", "ExitCode": 1, "Image": image,
                         "ID": "ab" * 8, "Labels": "com.docker.compose.oneoff=True,com.docker.compose.project=casa-prumo-prod"})
        print("\n".join(json.dumps(r) for r in rows))
        sys.exit(0)
sys.exit(2)
'''

FAKE_SHUTDOWN = r'''#!/bin/sh
echo "$@" >> "$(dirname "$0")/shutdown.log"
'''


class GitHub(http.server.BaseHTTPRequestHandler):
    releases: dict[str, dict] = {}
    latest = "0.2.0"

    def do_GET(self) -> None:  # noqa: N802
        if self.path.endswith("/releases/latest"):
            body = self.releases.get(self.latest)
        elif "/releases/tags/v" in self.path:
            body = self.releases.get(self.path.rsplit("/v", 1)[1])
        else:
            body = None
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args) -> None:
        pass


def git(cwd: str, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "advice.detachedHead=false", *args],
        cwd=cwd, check=True, capture_output=True, text=True,
    ).stdout.strip()


def journal(*tags: str) -> str:
    return json.dumps({"entries": [{"tag": t} for t in tags]})


OLD_LINES = {"CP_APP_IMAGE": f"{APP}:0.1.0@{digest('app0.1.0')}", "CP_POSTGRES_IMAGE": f"{PG}:17-walg@{digest('pg0.1.0')}"}
NEW_LINES = {"CP_APP_IMAGE": f"{APP}:0.2.0@{digest('app0.2.0')}", "CP_POSTGRES_IMAGE": f"{PG}:17-walg@{digest('pg0.2.0')}"}


class AgentTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.github = http.server.ThreadingHTTPServer(("127.0.0.1", 0), GitHub)
        threading.Thread(target=cls.github.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.github.shutdown()
        cls.github.server_close()

    def commit_release(self, version: str, migrations: tuple[str, ...]) -> None:
        with open(os.path.join(self.origin, "deploy", "compose.yml"), "w") as f:
            f.write(f"services: {{}}\n# v{version}\n")
        with open(os.path.join(self.origin, "drizzle", "meta", "_journal.json"), "w") as f:
            f.write(journal(*migrations))
        git(self.origin, "add", ".")
        git(self.origin, "commit", "-q", "-m", version)
        git(self.origin, "tag", f"v{version}")

    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="updater-")
        tmp = self.tmp
        origin = self.origin = os.path.join(tmp, "origin")
        os.makedirs(os.path.join(origin, "deploy"))
        os.makedirs(os.path.join(origin, "drizzle", "meta"))
        git(origin, "init", "-q", "-b", "main")
        with open(os.path.join(origin, "deploy", "backup.sh"), "w") as f:
            f.write('echo "backup $*" >> "$(dirname "$0")/../backup.log"\n'
                    '[ "$1" = files ] && [ -n "$FAKE_BACKUP_OUT" ] && echo "$FAKE_BACKUP_OUT"\n'
                    'exit "${FAKE_BACKUP_EXIT:-0}"\n')
        with open(os.path.join(origin, ".gitignore"), "w") as f:
            f.write(".env*\nbackup.log\n")
        self.commit_release("0.1.0", ("0000_a",))
        self.commit_release("0.2.0", ("0000_a", "0001_b"))
        self.panel = os.path.join(tmp, "panel")
        git(tmp, "clone", "-q", origin, self.panel)
        git(self.panel, "checkout", "-q", "v0.1.0")
        with open(os.path.join(self.panel, "deploy", ".env"), "w") as f:
            f.write(
                "CP_DOMAIN=painel.example.com\n"
                f"CP_APP_IMAGE={OLD_LINES['CP_APP_IMAGE']}\n"
                f"CP_POSTGRES_IMAGE={OLD_LINES['CP_POSTGRES_IMAGE']}\n"
                f"POSTGRES_PASSWORD={ENV_SECRET}\n"
            )
        os.chmod(os.path.join(self.panel, "deploy", ".env"), 0o600)
        self.bin = os.path.join(tmp, "bin")
        os.makedirs(self.bin)
        for name, text in (("docker", FAKE_DOCKER), ("shutdown", FAKE_SHUTDOWN)):
            path = os.path.join(self.bin, name)
            with open(path, "w") as f:
                f.write(text)
            os.chmod(path, 0o755)
        self.scenario({})
        GitHub.releases = {"0.2.0": release("0.2.0"), "0.1.0": release("0.1.0")}
        GitHub.latest = "0.2.0"
        os.environ.pop("FAKE_BACKUP_EXIT", None)
        os.environ.pop("FAKE_BACKUP_OUT", None)
        self.values = {
            "PANEL_DIR": self.panel,
            "SHARED_SECRET": SECRET,
            "SOCKET": os.path.join(tmp, "run", "agent.sock"),
            "SOCKET_GID": str(os.getgid()),
            "GITHUB_REPO": "iurii-pavlu/CasaPrumo",
            "GITHUB_API": f"http://127.0.0.1:{self.github.server_address[1]}",
            "STATE_DIR": os.path.join(tmp, "state"),
            "LOG_FILE": os.path.join(tmp, "agent.log"),
            "REBOOT_REQUIRED_FILE": os.path.join(tmp, "reboot-required"),
            "REBOOT_PACKAGES_FILE": os.path.join(tmp, "reboot-required.pkgs"),
            "SHUTDOWN_SCHEDULED_FILE": os.path.join(tmp, "shutdown-scheduled"),
            "DOCKER": os.path.join(self.bin, "docker"),
            "SHUTDOWN": os.path.join(self.bin, "shutdown"),
            "HEALTH_SECONDS": "0.3",
            "HEALTH_POLL_SECONDS": "0.05",
            "HEALTH_FAILURES": "2",
            "MIN_FREE_MB": "0",
            "FREE_SPACE_PATHS": "",
            "TLS_PORT": "1",
        }
        self.devnull = open(os.devnull, "w")
        sys.stderr = self.devnull
        self.start_agent()

    def start_agent(self) -> None:
        self.config = updater.Config(self.values)
        self.agent = updater.Agent(self.config)
        self.agent.started_at -= 5  # requests signed this second count as after the start
        self.server = updater.serve(self.agent)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop_agent(self) -> None:
        if self.agent.worker:
            self.agent.worker.join(30)
        self.server.shutdown()
        self.server.server_close()

    def tearDown(self) -> None:
        self.stop_agent()
        sys.stderr = sys.__stderr__
        self.devnull.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- helpers

    def scenario(self, values: dict) -> None:
        values.setdefault("revision", git(self.origin, "rev-parse", "v0.2.0^{commit}"))
        with open(os.path.join(self.bin, "scenario.json"), "w") as f:
            json.dump(values, f)

    def send(self, cmd: str, args: dict | None = None, *, secret: str = SECRET, ts: int | None = None,
             nonce: str | None = None, raw: bytes | None = None) -> dict:
        if raw is None:
            a = json.dumps(args or {})
            t = int(time.time()) if ts is None else ts
            n = nonce or secrets.token_hex(16)
            mac = hmac.new(secret.encode(), f"{cmd}\n{t}\n{n}\n{a}".encode(), hashlib.sha256).hexdigest()
            raw = (json.dumps({"cmd": cmd, "args": a, "ts": t, "nonce": n, "mac": mac}) + "\n").encode()
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.connect(self.config.socket_path)
            s.sendall(raw)
            data = b""
            while not data.endswith(b"\n"):
                chunk = s.recv(65536)
                if not chunk:
                    break
                data += chunk
        return json.loads(data)

    def wait_run(self) -> dict:
        for _ in range(1500):
            status = self.send("status")["result"]
            if status["run"] and status["run"]["outcome"] != "running" and not status["busy"]:
                return status
            time.sleep(0.02)
        self.fail("the run did not end")

    def env(self) -> str:
        with open(os.path.join(self.panel, "deploy", ".env")) as f:
            return f.read()

    def calls(self) -> list[list[str]]:
        try:
            with open(os.path.join(self.bin, "calls.log")) as f:
                return [json.loads(line) for line in f]
        except FileNotFoundError:
            return []

    def steps(self, status: dict) -> dict[str, str]:
        return {s["step"]: s["status"] for s in status["run"]["steps"]}

    def tag(self) -> str:
        return git(self.panel, "describe", "--tags", "--exact-match")

    def install_ok(self) -> dict:
        answer = self.send("install", {"version": "0.2.0"})
        self.assertTrue(answer["ok"], answer)
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "done", status["run"])
        return status

    # ---- the socket and its signature (M12)

    def test_socket_is_group_only(self) -> None:
        self.assertEqual(os.stat(self.config.socket_path).st_mode & 0o777, 0o660)

    def test_signature_time_and_replay(self) -> None:
        self.assertTrue(self.send("status")["ok"])
        self.assertEqual(self.send("status", secret="x" * 48)["error"], "DENIED")
        self.assertEqual(self.send("status", ts=int(time.time()) - 120)["error"], "DENIED")
        self.assertEqual(self.send("status", ts=int(time.time()) + 120)["error"], "DENIED")
        nonce = secrets.token_hex(16)
        self.assertTrue(self.send("status", nonce=nonce)["ok"])
        self.assertEqual(self.send("status", nonce=nonce)["error"], "DENIED")
        self.assertEqual(self.send("rm -rf /")["error"], "UNKNOWN")
        self.assertEqual(self.send("x", raw=b"not json\n")["error"], "INVALID")
        self.assertEqual(self.send("x", raw=b'{"cmd":"status"}\n')["error"], "INVALID")
        self.assertEqual(self.send("x", raw=b"a" * 9000 + b"\n")["error"], "INVALID")
        a = json.dumps({"version": "0.2.0"})
        t, n = int(time.time()), secrets.token_hex(16)
        mac = hmac.new(SECRET.encode(), f"install\n{t}\n{n}\n{a}".encode(), hashlib.sha256).hexdigest()
        forged = json.dumps({"cmd": "install", "args": json.dumps({"version": "9.9.9"}), "ts": t, "nonce": n, "mac": mac})
        self.assertEqual(self.send("x", raw=(forged + "\n").encode())["error"], "DENIED")
        with open(self.config.log_file) as f:
            self.assertIn("denied", f.read())

    def test_strange_input_is_refused_not_crashed(self) -> None:
        for mac in ("é" * 64, "\ud800"):
            request = json.dumps({"cmd": "status", "args": "{}", "ts": int(time.time()), "nonce": secrets.token_hex(16), "mac": mac})
            self.assertEqual(self.send("x", raw=(request + "\n").encode())["error"], "DENIED")
        for version in ("0.2.0\n", "٠.٢.٠", "0.2.0 ", 2):
            self.assertEqual(self.send("install", {"version": version})["error"], "INVALID", version)
        # Signed before the agent started (a replay across a restart): refused.
        self.assertEqual(self.send("status", ts=self.agent.started_at - 1)["error"], "DENIED")
        bad = json.dumps({"cmd": "status", "args": "{}", "ts": True, "nonce": "a" * 32, "mac": "0"})
        self.assertEqual(self.send("x", raw=(bad + "\n").encode())["error"], "INVALID")

    def test_ask_by_hand(self) -> None:
        self.agent.started_at -= 5
        self.assertTrue(updater.ask(self.config, "status")["ok"])
        self.assertEqual(updater.ask(self.config, "install", '{"version": "x"}')["error"], "INVALID")

    # ---- check and health

    def test_check(self) -> None:
        result = self.send("check")["result"]
        self.assertEqual(result["current"], "0.1.0")
        self.assertTrue(result["updateAvailable"])
        self.assertEqual(result["latest"]["version"], "0.2.0")
        self.assertEqual(result["next"], "0.2.0")
        self.assertEqual(result["migrationsSinceCurrent"], ["0001_b"])
        GitHub.latest = "0.1.0"
        self.assertFalse(self.send("check")["result"]["updateAvailable"])
        GitHub.latest = "9.9.9"
        self.assertEqual(self.send("check")["error"], "NOT_FOUND")

    def test_health(self) -> None:
        result = self.send("health")["result"]
        self.assertEqual(result["version"], "0.1.0")
        self.assertEqual(result["runningVersion"], "0.1.0")
        self.assertIn("app", {c["service"] for c in result["containers"]})
        self.assertEqual(result["reboot"], {"required": False, "packages": [], "scheduledFor": None})
        self.assertEqual(result["certificate"], {"domain": "painel.example.com", "notAfter": None})
        with open(self.config.reboot_file, "w"):
            pass
        with open(self.config.reboot_pkgs_file, "w") as f:
            f.write("linux-image-6.8\nlibc6\nlibc6\n")
        self.assertEqual(self.send("health")["result"]["reboot"]["packages"], ["libc6", "linux-image-6.8"])

    def test_health_says_when_compose_fails(self) -> None:
        self.scenario({"ps_fails": True})
        result = self.send("health")["result"]
        self.assertEqual(result["containers"], [])
        self.assertIn("compose failed", result["containersError"])

    # ---- install

    def test_install_ok(self) -> None:
        self.assertTrue(self.send("install", {"version": "0.2.0", "by": "owner@example.com"})["ok"])
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "done", status["run"])
        self.assertTrue(status["run"]["migrated"])
        self.assertEqual(status["run"]["migrations"], ["0001_b"])
        self.assertIsNotNone(status["run"]["beforeMigrationAt"])
        self.assertEqual(set(self.steps(status).values()), {"done"})
        self.assertIn(f"CP_APP_IMAGE={NEW_LINES['CP_APP_IMAGE']}", self.env())
        self.assertIn(f"POSTGRES_PASSWORD={ENV_SECRET}", self.env())
        self.assertEqual(os.stat(os.path.join(self.panel, "deploy", ".env")).st_mode & 0o777, 0o600)
        self.assertEqual(self.tag(), "v0.2.0")
        with open(os.path.join(self.panel, "backup.log")) as f:
            self.assertEqual(f.read().split("\n")[:3], ["backup ", "backup verify", "backup files"])
        calls = self.calls()
        self.assertIn(["pull", f"{APP}@{digest('app0.2.0')}"], calls)
        # M1: the real CLI's flags (no --no-build on run), a named one-off, no dependencies started.
        self.assertIn(["compose", "run", "--rm", "--no-deps", "--name", updater.MIGRATE_CONTAINER, "migrate"], calls)
        self.assertIn(["compose", "config", "--quiet"], calls)
        self.assertEqual(status["previous"], {"version": "0.1.0", "replacedBy": "0.2.0"})
        self.assertEqual(status["history"][-1]["by"], "owner@example.com")
        self.assertEqual(self.send("health")["result"]["version"], "0.2.0")
        self.assertEqual(self.send("install", {"version": "0.2.0"})["error"], "INVALID")
        self.assertEqual(self.send("install", {"version": "0.1.0"})["error"], "INVALID")

    def test_the_backup_step_says_when_files_are_not_copied_offsite(self) -> None:
        os.environ["FAKE_BACKUP_OUT"] = "Offsite copy: OFF. Backups exist only on this server."
        status = self.install_ok()
        backup = next(s for s in status["run"]["steps"] if s["step"] == "backup")
        self.assertIn("files copy is off", backup["detail"])

    def test_masking_keeps_plain_values_and_hides_commented_secrets(self) -> None:  # M10
        with open(os.path.join(self.panel, "deploy", ".env"), "a") as f:
            f.write('POSTGRES_USER=casaprumo\nS3_ACCESS_KEY_ID=casaprumo\nS3_BUCKET=casa-prumo-files\n'
                    'SMTP_PASSWORD="quoted-secret-1" # mail\nINTER_CLIENT_SECRET=plain-secret-2 # bank\n')
        masked = self.agent.mask(f"ghcr.io/iurii-pavlu/casaprumo-app user casaprumo quoted-secret-1 plain-secret-2 {ENV_SECRET}")
        self.assertIn("casaprumo-app user casaprumo", masked)
        for secret in ("quoted-secret-1", "plain-secret-2", ENV_SECRET):
            self.assertNotIn(secret, masked)

    def test_install_refuses_bad_input_and_bad_releases(self) -> None:
        self.assertEqual(self.send("install", {"version": "latest"})["error"], "INVALID")
        self.assertEqual(self.send("install", {"version": "0.3.0"})["error"], "NOT_FOUND")
        extra = f"CP_APP_IMAGE={APP}:0.3.0@{digest('x')}"
        for bad in (
            release("0.3.0", body="no image lines"),
            release("0.3.0", app_tag="0.2.0"),
            {**release("0.3.0"), "prerelease": True},
            # M9: only this repository's two images, one line each, each under its own name.
            release("0.3.0", app="ghcr.io/someone-else/casaprumo-app"),
            release("0.3.0", pg="ghcr.io/iurii-pavlu/casaprumo-app"),
            {**release("0.3.0"), "body": release("0.3.0")["body"] + "\n" + extra},
        ):
            GitHub.releases["0.3.0"] = bad
            self.assertEqual(self.send("install", {"version": "0.3.0"})["error"], "BAD_RELEASE", bad["body"][:80])
        self.assertFalse(any(c[:1] == ["pull"] or c[:2] == ["compose", "run"] for c in self.calls()))
        self.assertIn(":0.1.0@", self.env())

    def test_install_refuses_without_lines_to_go_back_to(self) -> None:  # M11
        with open(os.path.join(self.panel, "deploy", ".env"), "w") as f:
            f.write("CP_DOMAIN=painel.example.com\n")
        self.assertEqual(self.send("install", {"version": "0.2.0"})["error"], "INVALID")

    def test_backup_failure_and_full_disk_stop_before_anything_changes(self) -> None:
        os.environ["FAKE_BACKUP_EXIT"] = "1"
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertEqual(self.steps(status)["backup"], "failed")
        self.assertEqual(self.steps(status)["pull"], "pending")
        self.assertIs(status["run"]["migrated"], False)
        os.environ.pop("FAKE_BACKUP_EXIT")
        self.config.min_free_mb = 10**12
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertIn("MB free", status["run"]["message"])
        self.assertFalse(any(c[:2] == ["compose", "run"] for c in self.calls()))
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(self.tag(), "v0.1.0")

    def test_image_checks_stop_before_anything_changes(self) -> None:  # M9
        for scenario, words in (
            ({"wrong_digest": True}, "digest"),
            ({"revision": "f" * 40}, "was not built from v0.2.0"),
            ({"fail_pull": [f"{PG}@{digest('pg0.2.0')}"]}, "docker pull"),
        ):
            self.scenario(scenario)
            self.send("install", {"version": "0.2.0"})
            status = self.wait_run()
            self.assertEqual(status["run"]["outcome"], "aborted", scenario)
            self.assertIn(words, status["run"]["message"])
            self.assertIn(":0.1.0@", self.env())
            self.assertEqual(self.tag(), "v0.1.0")
        self.assertFalse(any(c[:2] == ["compose", "run"] for c in self.calls()))

    def test_a_release_with_migrations_is_not_skipped(self) -> None:  # M6
        self.commit_release("0.3.0", ("0000_a", "0001_b", "0002_c"))
        GitHub.releases["0.3.0"] = release("0.3.0")
        GitHub.latest = "0.3.0"
        self.assertEqual(self.send("check")["result"]["next"], "0.2.0")
        self.send("install", {"version": "0.3.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertIn("v0.2.0 changes the database: install it first", status["run"]["message"])
        # A release in between without migrations may be skipped.
        self.install_ok()
        self.commit_release("0.2.1", ("0000_a", "0001_b"))
        self.commit_release("0.2.2", ("0000_a", "0001_b", "0002_c"))
        GitHub.releases["0.2.2"] = release("0.2.2")
        self.scenario({"revision": git(self.origin, "rev-parse", "v0.2.2^{commit}")})
        self.send("install", {"version": "0.2.2"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "done", status["run"])

    def fix_release(self, version: str, migrations: tuple[str, ...]) -> None:
        self.commit_release(version, migrations)
        GitHub.releases[version] = release(version)
        GitHub.latest = version
        self.scenario({"revision": git(self.origin, "rev-parse", f"v{version}^{{commit}}")})

    def test_the_fix_of_a_release_that_migrated_and_failed_can_be_installed(self) -> None:  # R1
        for own in ((), ("0002_c",)):
            with self.subTest(own_migration=bool(own)):
                self.tearDown()
                self.setUp()
                self.scenario({"unhealthy_versions": ["0.2.0"]})
                self.send("install", {"version": "0.2.0"})
                self.assertIs(self.wait_run()["run"]["migrated"], True)
                self.fix_release("0.2.1", ("0000_a", "0001_b", *own))
                check = self.send("check")["result"]
                self.assertEqual(check["next"], "0.2.1")
                self.assertEqual(check["migrationsSinceCurrent"], list(own))
                self.send("install", {"version": "0.2.1"})
                status = self.wait_run()
                self.assertEqual(status["run"]["outcome"], "done", status["run"])
                self.assertEqual(status["run"]["migrations"], list(own))

    def test_the_fix_of_a_release_whose_migration_failed_can_be_installed(self) -> None:  # R1
        self.scenario({"migrate_exit": 1, "migrate_changes": False})
        self.send("install", {"version": "0.2.0"})
        self.assertIs(self.wait_run()["run"]["migrated"], False)
        # The fix replaces the broken migration with another one.
        self.fix_release("0.2.1", ("0000_a", "0001_b_fixed"))
        self.assertEqual(self.send("check")["result"]["next"], "0.2.1")
        self.send("install", {"version": "0.2.1"})
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")

    def test_a_setup_problem_does_not_mark_the_release_as_failed(self) -> None:  # R1
        self.scenario({"config_exit": 1, "migrate_changes": False})
        self.send("install", {"version": "0.2.0"})
        self.assertEqual(self.wait_run()["run"]["outcome"], "rolled_back")
        self.commit_release("0.3.0", ("0000_a", "0001_b", "0002_c"))
        GitHub.releases["0.3.0"] = release("0.3.0")
        GitHub.latest = "0.3.0"
        self.assertEqual(self.send("check")["result"]["next"], "0.2.0")

    def test_failed_migration_rolls_back_and_says_whether_the_database_changed(self) -> None:  # M4
        self.scenario({"migrate_exit": 1, "migrate_changes": False})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertIs(status["run"]["migrated"], False)
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(self.tag(), "v0.1.0")
        # migrate.mts can fail after its migrations committed: the database tells.
        self.scenario({"migrate_exit": 1, "migrate_changes": True})
        self.send("install", {"version": "0.2.0"})
        self.assertIs(self.wait_run()["run"]["migrated"], True)
        # When the database cannot be asked, it says so instead of guessing.
        self.scenario({"migrate_exit": 1, "db_unreachable": True})
        self.send("install", {"version": "0.2.0"})
        self.assertIsNone(self.wait_run()["run"]["migrated"])

    def test_a_migration_that_times_out_is_stopped(self) -> None:  # M4
        self.config.migrate_timeout = 1
        self.scenario({"migrate_sleep": 3})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back")
        self.assertIn(["rm", "-f", updater.MIGRATE_CONTAINER], self.calls())

    def test_unhealthy_version_rolls_back(self) -> None:
        self.scenario({"unhealthy_versions": ["0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertTrue(status["run"]["migrated"])
        self.assertEqual(self.steps(status)["health"], "failed")
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(self.tag(), "v0.1.0")
        self.assertIsNone(status["previous"])

    def test_a_leftover_one_off_is_ignored(self) -> None:  # M8
        self.scenario({"oneoff_worker": True})
        self.install_ok()

    def test_restarts_count_from_the_first_reading_that_works(self) -> None:  # M8
        self.scenario({"crashloop_versions": ["0.1.0"]})
        real = self.agent.containers
        calls = {"n": 0}

        def first_fails():
            calls["n"] += 1
            return (None, "docker is busy") if calls["n"] == 1 else real()

        self.agent.containers = first_fails
        healthy, detail = self.agent.watch_health(0.3)
        self.assertFalse(healthy)
        self.assertIn("worker restarted", detail)

    def test_a_crash_looping_worker_is_unhealthy(self) -> None:  # M8
        self.scenario({"crashloop_versions": ["0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertIn("worker restarted", status["run"]["message"])

    def test_new_version_that_does_not_start_rolls_back_and_a_failed_rollback_says_so(self) -> None:
        self.scenario({"up_fail_versions": ["0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back")
        # M10: what Compose printed is in the step, without the secret from deploy/.env.
        self.assertNotIn(ENV_SECRET, json.dumps(status))
        self.assertIn("***", json.dumps(status))
        with open(self.config.log_file) as f:
            self.assertNotIn(ENV_SECRET, f.read())
        self.scenario({"up_fail_versions": ["0.1.0", "0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "failed")
        self.assertIn("rollback did not finish", status["run"]["message"])

    def test_an_error_after_the_server_changed_still_rolls_back(self) -> None:  # M3
        real = self.agent.write_env_lines
        calls = {"n": 0}

        def flaky(lines):
            calls["n"] += 1
            if calls["n"] == 1:
                raise OSError(28, "No space left on device")
            return real(lines)

        self.agent.write_env_lines = flaky
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertIn("No space left", status["run"]["message"])
        self.assertEqual(self.tag(), "v0.1.0")
        self.assertIn(":0.1.0@", self.env())

    def test_a_failed_state_write_does_not_decide_the_outcome(self) -> None:  # M3
        real_save = self.agent.save_state
        real_step = self.agent.set_step
        failing = {"on": False}

        def save(state):
            if failing["on"]:
                raise OSError(28, "No space left on device")
            return real_save(state)

        def step(name, status, detail=None):
            if name == "restart" and status == "running":
                failing["on"] = True
            if name == "health" and status == "running":
                failing["on"] = False
            real_step(name, status, detail)

        self.agent.save_state = save
        self.agent.set_step = step
        self.send("install", {"version": "0.2.0"})
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")
        self.assertEqual(self.tag(), "v0.2.0")

    def test_timeout_output_in_bytes_is_text(self) -> None:  # M3
        self.assertEqual(updater.text_of(b"abc\xff"), "abc\ufffd")
        r = self.agent.run([sys.executable, "-c", "import time; print('partial', flush=True); time.sleep(5)"], timeout=1)
        self.assertEqual(r.returncode, 124)
        self.assertIsInstance(self.agent.tail(r), str)

    def test_one_run_at_a_time(self) -> None:
        self.config.health_seconds = 1.5
        self.assertTrue(self.send("install", {"version": "0.2.0"})["ok"])
        self.assertEqual(self.send("install", {"version": "0.2.0"})["error"], "BUSY")
        self.assertEqual(self.send("reboot", {"at": "now"})["error"], "BUSY")
        self.assertEqual(self.send("rollback")["error"], "BUSY")
        self.assertTrue(self.send("health")["result"]["busy"])
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")

    # ---- after a crash (M2)

    def interrupted(self, step: str) -> None:
        """An install stopped by a crash at `step`: files and lines already on 0.2.0."""
        self.stop_agent()
        sha = git(self.panel, "rev-parse", "HEAD")
        git(self.panel, "checkout", "-q", "v0.2.0")
        self.agent.write_env_lines(NEW_LINES)
        steps = [{"step": s, "status": "done" if s in ("backup", "pull") else "pending"} for s in updater.STEPS]
        for s in steps:
            if s["step"] == step:
                s["status"] = "running"
        run = {"id": "a" * 16, "kind": "install", "version": "0.2.0", "from": "0.1.0", "by": None,
               "startedAt": updater.now_iso(), "outcome": "running", "steps": steps, "migrationMark": "1:24",
               "previous": {"lines": dict(OLD_LINES), "sha": sha, "version": "0.1.0", "replacedBy": "0.2.0"}}
        self.agent.save_state({"run": run, "history": [], "previous": None})

    def test_a_crash_during_the_install_goes_back_on_start(self) -> None:
        for step in ("migrate", "restart", "health"):
            with self.subTest(step=step):
                self.interrupted(step)
                self.start_agent()
                self.agent.recover_interrupted()
                status = self.wait_run()
                self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
                self.assertIn("stopped during the install", status["run"]["message"])
                self.assertEqual(self.tag(), "v0.1.0")
                self.assertIn(":0.1.0@", self.env())
                # And the panel can install it again.
                self.install_ok()
                self.stop_agent()
                git(self.panel, "checkout", "-q", "v0.1.0")
                self.agent.write_env_lines(OLD_LINES)
                shutil.rmtree(self.values["STATE_DIR"])
                self.start_agent()

    def test_a_crash_before_any_change_is_an_abort(self) -> None:
        self.agent.save_state({"run": {"id": "b" * 16, "kind": "install", "version": "0.2.0", "outcome": "running",
                                        "startedAt": updater.now_iso(), "steps": [{"step": "backup", "status": "running"}]},
                               "history": []})
        self.agent.recover_interrupted()
        status = self.send("status")["result"]
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertEqual(self.tag(), "v0.1.0")

    def test_the_version_shown_is_the_running_one(self) -> None:  # M2
        self.agent.write_env_lines(NEW_LINES)
        self.agent.containers = lambda: (
            [{"service": "app", "state": "running", "health": "healthy", "image": OLD_LINES["CP_APP_IMAGE"], "id": None, "exitCode": 0}],
            None,
        )
        self.assertEqual(self.agent.current_version(), "0.1.0")
        self.assertEqual(self.agent.configured_version(), "0.2.0")

    # ---- rollback by hand (M5)

    def test_rollback_and_forward_again(self) -> None:
        self.assertEqual(self.send("rollback")["error"], "NOTHING")
        self.install_ok()
        answer = self.send("rollback", {"by": "owner@example.com"})
        self.assertEqual(answer["result"]["version"], "0.1.0")
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "done", status["run"])
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(self.tag(), "v0.1.0")
        self.assertEqual(status["previous"], {"version": "0.2.0", "replacedBy": "0.1.0"})
        self.send("rollback")
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")
        self.assertIn(":0.2.0@", self.env())

    def test_no_manual_rollback_two_releases_behind_the_schema(self) -> None:  # R2
        self.install_ok()
        self.fix_release("0.3.0", ("0000_a", "0001_b", "0002_c"))
        self.scenario({"revision": git(self.origin, "rev-parse", "v0.3.0^{commit}"), "unhealthy_versions": ["0.3.0"]})
        self.send("install", {"version": "0.3.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertIs(status["run"]["migrated"], True)
        self.assertIsNone(status["previous"])
        answer = self.send("rollback")
        self.assertEqual(answer["error"], "NOTHING")
        self.assertIn("0.3.0 may have changed the database", answer["message"])
        self.assertIn(":0.2.0@", self.env())

    def test_a_failed_install_that_did_not_migrate_keeps_the_rollback(self) -> None:  # R2
        self.install_ok()
        self.fix_release("0.3.0", ("0000_a", "0001_b", "0002_c"))
        self.scenario({"revision": git(self.origin, "rev-parse", "v0.3.0^{commit}"), "migrate_exit": 1, "migrate_changes": False})
        self.send("install", {"version": "0.3.0"})
        status = self.wait_run()
        self.assertIs(status["run"]["migrated"], False)
        self.assertEqual(status["previous"], {"version": "0.1.0", "replacedBy": "0.2.0"})

    def test_the_rollback_does_not_depend_on_reading_state(self) -> None:  # R3
        # state.json becomes unreadable once the server has started changing.
        real_step = self.agent.set_step

        def step(name, status, detail=None):
            if name == "health" and status == "running":
                self.agent.load_state = lambda: {}
            real_step(name, status, detail)

        self.agent.set_step = step
        self.scenario({"unhealthy_versions": ["0.2.0"]})
        self.assertTrue(self.send("install", {"version": "0.2.0"})["ok"])
        self.agent.worker.join(30)
        self.assertIn(f"CP_APP_IMAGE={OLD_LINES['CP_APP_IMAGE']}", self.env())
        self.assertIn(f"CP_POSTGRES_IMAGE={OLD_LINES['CP_POSTGRES_IMAGE']}", self.env())
        self.assertEqual(self.tag(), "v0.1.0")

    def test_a_target_without_its_commit_and_lines_is_not_written(self) -> None:  # R3
        before = self.env()
        for target in ({}, {"sha": "a" * 40}, {"sha": "a" * 40, "lines": {"CP_APP_IMAGE": "x"}}, {"lines": OLD_LINES}):
            problems = self.agent.restore_files(target)
            self.assertTrue(problems and "not known" in problems[0], target)
        self.assertEqual(self.env(), before)

    def test_rollback_only_from_the_version_that_replaced_it(self) -> None:
        self.install_ok()
        # An update by hand (RUNBOOK_UPDATE) to another version since.
        self.agent.write_env_lines({"CP_APP_IMAGE": f"{APP}:0.5.0@{digest('app0.5.0')}", "CP_POSTGRES_IMAGE": f"{PG}:17-walg@{digest('pg0.5.0')}"})
        answer = self.send("rollback")
        self.assertEqual(answer["error"], "NOTHING")
        self.assertIn("by hand", answer["message"])

    def test_a_failed_manual_rollback_returns_to_the_version_it_left(self) -> None:
        self.install_ok()
        self.scenario({"unhealthy_versions": ["0.1.0"]})
        self.send("rollback")
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "failed")
        self.assertIn("back on 0.2.0", status["run"]["message"])
        self.assertIn(":0.2.0@", self.env())
        self.assertEqual(self.tag(), "v0.2.0")
        self.assertEqual(status["previous"], {"version": "0.1.0", "replacedBy": "0.2.0"})

    def test_rollback_goes_to_the_commit_even_if_the_tag_moved(self) -> None:
        self.install_ok()
        old = git(self.panel, "rev-parse", "v0.1.0^{commit}")
        with open(os.path.join(self.origin, "deploy", "compose.yml"), "w") as f:
            f.write("services: {}\n# moved\n")
        git(self.origin, "commit", "-q", "-am", "moved")
        git(self.origin, "tag", "-f", "v0.1.0")
        git(self.panel, "fetch", "-q", "--tags", "--force", "origin")
        self.send("rollback")
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")
        self.assertEqual(git(self.panel, "rev-parse", "HEAD"), old)

    # ---- reboot (M7)

    def test_reboot(self) -> None:
        self.assertEqual(self.send("reboot", {"at": "03:00"})["error"], "INVALID")
        self.assertEqual(self.send("reboot", {"at": "2026-12-22T03:00:00"})["error"], "INVALID")
        self.assertEqual(self.send("reboot", {"at": "1999-01-01T03:00:00+00:00"})["error"], "INVALID")
        self.assertEqual(self.send("reboot", {"at": "now"})["result"]["inMinutes"], 1)
        later = (dt.datetime.now(dt.timezone(dt.timedelta(hours=-3))) + dt.timedelta(hours=2, seconds=30)).isoformat()
        self.assertEqual(self.send("reboot", {"at": later})["result"]["inMinutes"], 120)
        with open(os.path.join(self.bin, "shutdown.log")) as f:
            self.assertEqual(f.read().splitlines()[0].split()[:2], ["-r", "+1"])
        last = self.send("status")["result"]["history"][-1]
        self.assertEqual((last["kind"], last["outcome"], last["at"]), ("reboot", "scheduled", later))
        self.assertIsNotNone(last["rebootAt"])
        self.assertTrue(self.send("reboot", {"at": "cancel"})["result"]["cancelled"])
        last = self.send("status")["result"]["history"][-1]
        self.assertEqual((last["kind"], last["outcome"]), ("reboot", "cancelled"))

    def test_long_messages_are_cut_to_fit(self) -> None:  # #158 P2
        self.scenario({"up_fail_versions": ["0.1.0", "0.2.0"]})
        real_tail = self.agent.tail
        self.agent.tail = lambda r: real_tail(r) + " x" * 2000
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "failed")
        self.assertLessEqual(len(status["run"]["message"]), updater.MAX_MESSAGE)
        self.assertTrue(all(len(s.get("detail") or "") <= updater.MAX_DETAIL for s in status["run"]["steps"]))
        self.assertLessEqual(len(status["history"][-1]["message"] or ""), updater.MAX_MESSAGE)

    def test_no_install_while_a_restart_is_scheduled(self) -> None:
        soon = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=5)).isoformat()
        self.assertTrue(self.send("reboot", {"at": soon})["ok"])
        answer = self.send("install", {"version": "0.2.0"})
        self.assertEqual(answer["error"], "BUSY")
        self.assertIn("restart is scheduled", answer["message"])
        self.assertIsNotNone(self.send("health")["result"]["reboot"]["scheduledFor"])
        self.assertTrue(self.send("reboot", {"at": "cancel"})["result"]["cancelled"])
        with open(os.path.join(self.bin, "shutdown.log")) as f:
            self.assertIn("-c", f.read())
        self.install_ok()
        # A restart systemd knows about, scheduled some other way, also stops it.
        with open(self.config.shutdown_scheduled_file, "w") as f:
            f.write(f"USEC={int((time.time() + 600) * 1e6)}\nMODE=reboot\n")
        self.assertEqual(self.send("rollback")["error"], "BUSY")


class PureTest(unittest.TestCase):
    def agent(self) -> object:
        agent = updater.Agent.__new__(updater.Agent)
        agent.c = updater.Config({"GITHUB_REPO": "iurii-pavlu/CasaPrumo"})
        return agent

    def test_release_lines(self) -> None:
        info = updater.Agent.release_info(self.agent(), release("1.2.3", migrations="", reboot=True))
        self.assertEqual(info["version"], "1.2.3")
        self.assertEqual(info["migrations"], [])
        self.assertTrue(info["requiresReboot"])
        self.assertEqual(info["images"]["CP_APP_IMAGE"]["line"], f"{APP}:1.2.3@{digest('app1.2.3')}")
        self.assertIsNone(updater.Agent.release_info(self.agent(), release("1.2.3", migrations=None))["migrations"])
        with self.assertRaises(updater.AgentError):
            updater.Agent.release_info(self.agent(), {**release("1.2.3"), "tag_name": "latest"})
        bad = release("1.2.3")
        bad["body"] = bad["body"].replace(digest("app1.2.3"), "sha256:abc")
        self.assertNotIn("CP_APP_IMAGE", updater.Agent.release_info(self.agent(), bad)["images"])

    def test_compose_files(self) -> None:  # B-43c: CI's rehearsal adds its override; the server has the default
        panel = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, panel)
        os.makedirs(os.path.join(panel, "deploy"))
        open(os.path.join(panel, "deploy", "compose.yml"), "w").close()
        base = {"PANEL_DIR": panel, "SHARED_SECRET": "x" * 32}
        self.assertEqual(updater.Config(base).compose_files, "deploy/compose.yml")
        updater.Config({**base, "COMPOSE_FILES": "deploy/compose.yml:/home/runner/ci-install.yml"}).check()
        for bad in ("/tmp/other.yml", "deploy/compose.yml:../x.yml", "deploy/compose.yml:a.yml;rm", "deploy/compose.yml:"):
            with self.assertRaises(SystemExit, msg=bad):
                updater.Config({**base, "COMPOSE_FILES": bad}).check()
        agent = updater.Agent.__new__(updater.Agent)
        agent.c = updater.Config({**base, "COMPOSE_FILES": "deploy/compose.yml:ci.yml"})
        out = updater.Agent.run(agent, ["env"]).stdout
        self.assertIn("COMPOSE_FILE=deploy/compose.yml:ci.yml\n", out)

    def test_certificate_date(self) -> None:
        self.assertEqual(updater.cert_not_after(b"\x17\x0d261201000000Z\x17\x0d270301120000Z"), "2027-03-01T12:00:00+00:00")


if __name__ == "__main__":
    unittest.main()
