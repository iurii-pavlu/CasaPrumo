"""Tests of the updater agent (B-43a): `python3 -m unittest discover -s deploy/updater -v`.

Real git (a scratch repository with two release tags), a fake `docker` and a fake GitHub; the agent
runs in this process and is reached over a real Unix socket, signed as the panel's worker signs.
"""

from __future__ import annotations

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
spec = importlib.util.spec_from_file_location("updater", os.path.join(HERE, "casaprumo-updater.py"))
updater = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(updater)

SECRET = "s" * 48
APP = "ghcr.io/iurii-pavlu/casaprumo-app"
PG = "ghcr.io/iurii-pavlu/casaprumo-postgres"


def digest(seed: str) -> str:
    return "sha256:" + hashlib.sha256(seed.encode()).hexdigest()


def release(version: str, migrations: str | None = "0026_x", reboot: bool = False, app_tag: str | None = None) -> dict:
    lines = [
        f"## [{version}]",
        "Set these in the server's `deploy/.env`:",
        "```",
        f"CP_APP_IMAGE={APP}:{app_tag or version}@{digest('app' + version)}",
        f"CP_POSTGRES_IMAGE={PG}:17-walg@{digest('pg' + version)}",
        "```",
    ]
    if migrations is not None:
        lines.append(f"CP_MIGRATIONS={migrations}")
    if reboot:
        lines.append("CP_REQUIRES_REBOOT=yes")
    return {
        "tag_name": f"v{version}",
        "body": "\n".join(lines),
        "published_at": "2026-12-22T10:00:00Z",
        "html_url": f"https://github.com/x/y/releases/tag/v{version}",
        "draft": False,
        "prerelease": False,
    }


# A fake `docker`: records each call and answers from scenario.json next to it.
FAKE_DOCKER = r'''#!/usr/bin/env python3
import json, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
scenario = json.load(open(os.path.join(here, "scenario.json")))
args = sys.argv[1:]
with open(os.path.join(here, "calls.log"), "a") as f:
    f.write(json.dumps(args) + "\n")
def env_version():
    for line in open(os.path.join(os.getcwd(), "deploy", ".env")):
        m = re.match(r"^CP_APP_IMAGE=[^:]+:([^@]+)@", line)
        if m:
            return m.group(1)
    return "local"
if args[:1] == ["pull"]:
    sys.exit(1 if args[1] in scenario.get("fail_pull", []) else 0)
if args[:2] == ["image", "inspect"]:
    ref = args[-1]
    print(json.dumps([ref.replace(ref.split("@")[1], "sha256:" + "0" * 64)] if scenario.get("wrong_digest") else [ref]))
    sys.exit(0)
if args[:1] == ["compose"]:
    sub = args[1]
    if sub == "run":
        sys.exit(scenario.get("migrate_exit", 0))
    if sub == "up":
        bad = env_version() in scenario.get("up_fail_versions", [])
        sys.exit(1 if bad else 0)
    if sub == "ps":
        bad = env_version() in scenario.get("unhealthy_versions", [])
        rows = []
        for name in ["postgres", "backup-agent", "storage", "app", "worker", "caddy", "migrate"]:
            health = "healthy" if name in ("postgres", "backup-agent", "storage", "app") else ""
            state = "running"
            if name == "app" and bad:
                health = "unhealthy"
            if name == "migrate":
                state = "exited"
            rows.append({"Service": name, "State": state, "Health": health, "ExitCode": 0})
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
        ["git", "-c", "user.email=t@example.com", "-c", "user.name=t", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


class AgentTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.github = http.server.ThreadingHTTPServer(("127.0.0.1", 0), GitHub)
        threading.Thread(target=cls.github.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.github.shutdown()
        cls.github.server_close()

    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="updater-")
        tmp = self.tmp
        # The repository on "GitHub" with v0.1.0 and v0.2.0, and the server's checkout on v0.1.0.
        origin = os.path.join(tmp, "origin")
        os.makedirs(os.path.join(origin, "deploy"))
        git(origin, "init", "-q", "-b", "main")
        with open(os.path.join(origin, "deploy", "compose.yml"), "w") as f:
            f.write("services: {}\n# v0.1.0\n")
        with open(os.path.join(origin, "deploy", "backup.sh"), "w") as f:
            f.write('echo "backup $*" >> "$(dirname "$0")/../backup.log"\nexit "${FAKE_BACKUP_EXIT:-0}"\n')
        with open(os.path.join(origin, ".gitignore"), "w") as f:
            f.write(".env*\nbackup.log\n")
        git(origin, "add", ".")
        git(origin, "commit", "-q", "-m", "0.1.0")
        git(origin, "tag", "v0.1.0")
        with open(os.path.join(origin, "deploy", "compose.yml"), "w") as f:
            f.write("services: {}\n# v0.2.0\n")
        git(origin, "commit", "-q", "-am", "0.2.0")
        git(origin, "tag", "v0.2.0")
        self.panel = os.path.join(tmp, "panel")
        git(tmp, "clone", "-q", origin, self.panel)
        git(self.panel, "checkout", "-q", "v0.1.0")
        with open(os.path.join(self.panel, "deploy", ".env"), "w") as f:
            f.write(
                "CP_DOMAIN=painel.example.com\n"
                f"CP_APP_IMAGE={APP}:0.1.0@{digest('app0.1.0')}\n"
                f"CP_POSTGRES_IMAGE={PG}:17-walg@{digest('pg0.1.0')}\n"
                "POSTGRES_PASSWORD=keep-me\n"
            )
        os.chmod(os.path.join(self.panel, "deploy", ".env"), 0o600)
        self.origin = origin
        # Fakes.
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
        self.config = updater.Config(
            {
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
                "DOCKER": os.path.join(self.bin, "docker"),
                "SHUTDOWN": os.path.join(self.bin, "shutdown"),
                "HEALTH_SECONDS": "0.3",
                "HEALTH_POLL_SECONDS": "0.05",
                "HEALTH_FAILURES": "2",
                "TLS_PORT": "1",
            }
        )
        self.agent = updater.Agent(self.config)
        self.server = updater.serve(self.agent)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.devnull = open(os.devnull, "w")
        sys.stderr = self.devnull

    def tearDown(self) -> None:
        sys.stderr = sys.__stderr__
        self.devnull.close()
        self.server.shutdown()
        self.server.server_close()
        if self.agent.worker:
            self.agent.worker.join(10)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- helpers

    def scenario(self, values: dict) -> None:
        with open(os.path.join(self.bin, "scenario.json"), "w") as f:
            json.dump(values, f)

    def send(self, cmd: str, args: dict | None = None, *, secret: str = SECRET, ts: int | None = None, nonce: str | None = None, raw: bytes | None = None) -> dict:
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
        for _ in range(400):
            status = self.send("status")["result"]
            if status["run"] and status["run"]["outcome"] != "running":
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

    # ---- the socket and its signature

    def test_socket_is_group_only(self) -> None:
        mode = os.stat(self.config.socket_path).st_mode & 0o777
        self.assertEqual(mode, 0o660)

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
        # A changed argument breaks the signature.
        a = json.dumps({"version": "0.2.0"})
        t, n = int(time.time()), secrets.token_hex(16)
        mac = hmac.new(SECRET.encode(), f"install\n{t}\n{n}\n{a}".encode(), hashlib.sha256).hexdigest()
        forged = json.dumps({"cmd": "install", "args": json.dumps({"version": "9.9.9"}), "ts": t, "nonce": n, "mac": mac})
        self.assertEqual(self.send("x", raw=(forged + "\n").encode())["error"], "DENIED")
        with open(self.config.log_file) as f:
            self.assertIn("denied", f.read())

    def test_ask_by_hand(self) -> None:
        self.assertTrue(updater.ask(self.config, "status")["ok"])
        self.assertEqual(updater.ask(self.config, "install", '{"version": "x"}')["error"], "INVALID")

    # ---- check and health

    def test_check(self) -> None:
        result = self.send("check")["result"]
        self.assertEqual(result["current"], "0.1.0")
        self.assertTrue(result["updateAvailable"])
        self.assertEqual(result["latest"]["version"], "0.2.0")
        self.assertEqual(result["latest"]["migrations"], ["0026_x"])
        self.assertFalse(result["latest"]["requiresReboot"])
        GitHub.latest = "0.1.0"
        self.assertFalse(self.send("check")["result"]["updateAvailable"])
        GitHub.latest = "9.9.9"
        self.assertEqual(self.send("check")["error"], "NOT_FOUND")

    def test_health(self) -> None:
        result = self.send("health")["result"]
        self.assertEqual(result["version"], "0.1.0")
        self.assertEqual({c["service"] for c in result["containers"]} >= {"app", "worker"}, True)
        self.assertEqual(result["reboot"], {"required": False, "packages": []})
        self.assertEqual(result["certificate"], {"domain": "painel.example.com", "notAfter": None})
        with open(self.config.reboot_file, "w"):
            pass
        with open(self.config.reboot_pkgs_file, "w") as f:
            f.write("linux-image-6.8\nlibc6\nlibc6\n")
        self.assertEqual(self.send("health")["result"]["reboot"], {"required": True, "packages": ["libc6", "linux-image-6.8"]})

    # ---- install

    def test_install_ok(self) -> None:
        answer = self.send("install", {"version": "0.2.0", "by": "owner@example.com"})
        self.assertTrue(answer["ok"], answer)
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "done", status["run"])
        self.assertEqual(set(self.steps(status).values()), {"done"})
        self.assertIn(f"CP_APP_IMAGE={APP}:0.2.0@{digest('app0.2.0')}", self.env())
        self.assertIn(f"CP_POSTGRES_IMAGE={PG}:17-walg@{digest('pg0.2.0')}", self.env())
        self.assertIn("POSTGRES_PASSWORD=keep-me", self.env())
        self.assertEqual(os.stat(os.path.join(self.panel, "deploy", ".env")).st_mode & 0o777, 0o600)
        self.assertEqual(git(self.panel, "describe", "--tags", "--exact-match"), "v0.2.0")
        with open(os.path.join(self.panel, "backup.log")) as f:
            self.assertEqual(f.read().split("\n")[:3], ["backup ", "backup verify", "backup files"])
        calls = self.calls()
        self.assertIn(["pull", f"{APP}@{digest('app0.2.0')}"], calls)
        self.assertIn(["compose", "run", "--rm", "--no-build", "migrate"], calls)
        self.assertEqual(status["previous"]["version"], "0.1.0")
        self.assertEqual(status["history"][-1]["outcome"], "done")
        self.assertEqual(status["history"][-1]["by"], "owner@example.com")
        self.assertEqual(self.send("health")["result"]["version"], "0.2.0")
        # Not again, and not backwards.
        self.assertEqual(self.send("install", {"version": "0.2.0"})["error"], "INVALID")
        self.assertEqual(self.send("install", {"version": "0.1.0"})["error"], "INVALID")

    def test_install_refuses_bad_input_and_bad_releases(self) -> None:
        self.assertEqual(self.send("install", {"version": "latest"})["error"], "INVALID")
        self.assertEqual(self.send("install", {"version": "0.2.0; reboot"})["error"], "INVALID")
        self.assertEqual(self.send("install", {"version": "0.3.0"})["error"], "NOT_FOUND")
        GitHub.releases["0.3.0"] = {**release("0.3.0"), "body": "no image lines"}
        self.assertEqual(self.send("install", {"version": "0.3.0"})["error"], "BAD_RELEASE")
        GitHub.releases["0.3.0"] = release("0.3.0", app_tag="0.2.0")
        self.assertEqual(self.send("install", {"version": "0.3.0"})["error"], "BAD_RELEASE")
        GitHub.releases["0.3.0"] = {**release("0.3.0"), "prerelease": True}
        self.assertEqual(self.send("install", {"version": "0.3.0"})["error"], "BAD_RELEASE")
        self.assertEqual(self.calls(), [])
        self.assertIn(":0.1.0@", self.env())

    def test_backup_failure_stops_before_anything_changes(self) -> None:
        os.environ["FAKE_BACKUP_EXIT"] = "1"
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertEqual(self.steps(status)["backup"], "failed")
        self.assertEqual(self.steps(status)["pull"], "pending")
        self.assertEqual(self.calls(), [])
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(git(self.panel, "describe", "--tags", "--exact-match"), "v0.1.0")

    def test_digest_mismatch_stops_before_anything_changes(self) -> None:
        self.scenario({"wrong_digest": True})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertEqual(self.steps(status)["pull"], "failed")
        self.assertIn("digest", status["run"]["message"])
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(git(self.panel, "describe", "--tags", "--exact-match"), "v0.1.0")
        self.assertFalse(any(c[:1] == ["compose"] for c in self.calls()))

    def test_failed_pull_and_missing_tag_stop(self) -> None:
        self.scenario({"fail_pull": [f"{PG}@{digest('pg0.2.0')}"]})
        self.send("install", {"version": "0.2.0"})
        self.assertEqual(self.wait_run()["run"]["outcome"], "aborted")
        self.scenario({})
        GitHub.releases["0.3.0"] = release("0.3.0")
        self.send("install", {"version": "0.3.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "aborted")
        self.assertIn("v0.3.0", status["run"]["message"])
        self.assertIn(":0.1.0@", self.env())

    def test_failed_migration_rolls_back(self) -> None:
        self.scenario({"migrate_exit": 1})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertFalse(status["run"]["migrated"])
        self.assertEqual(self.steps(status)["migrate"], "failed")
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(git(self.panel, "describe", "--tags", "--exact-match"), "v0.1.0")

    def test_unhealthy_version_rolls_back(self) -> None:
        self.scenario({"unhealthy_versions": ["0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "rolled_back", status["run"])
        self.assertTrue(status["run"]["migrated"])
        self.assertEqual(self.steps(status)["health"], "failed")
        self.assertIn("app", status["run"]["message"])
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(git(self.panel, "describe", "--tags", "--exact-match"), "v0.1.0")
        # No earlier version is recorded: the install did not succeed.
        self.assertIsNone(status["previous"])

    def test_new_version_that_does_not_start_rolls_back_and_a_failed_rollback_says_so(self) -> None:
        self.scenario({"up_fail_versions": ["0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        self.assertEqual(self.wait_run()["run"]["outcome"], "rolled_back")
        self.scenario({"up_fail_versions": ["0.1.0", "0.2.0"]})
        self.send("install", {"version": "0.2.0"})
        status = self.wait_run()
        self.assertEqual(status["run"]["outcome"], "failed")
        self.assertIn("rollback did not finish", status["run"]["message"])

    def test_one_run_at_a_time(self) -> None:
        self.config.health_seconds = 1.5
        self.assertTrue(self.send("install", {"version": "0.2.0"})["ok"])
        self.assertEqual(self.send("install", {"version": "0.2.0"})["error"], "BUSY")
        self.assertEqual(self.send("reboot", {"at": "now"})["error"], "BUSY")
        self.assertEqual(self.send("rollback")["error"], "BUSY")
        self.assertTrue(self.send("health")["result"]["busy"])
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")

    # ---- rollback by hand

    def test_rollback_and_forward_again(self) -> None:
        self.assertEqual(self.send("rollback")["error"], "NOTHING")
        self.send("install", {"version": "0.2.0"})
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")
        answer = self.send("rollback", {"by": "owner@example.com"})
        self.assertEqual(answer["result"]["version"], "0.1.0")
        status = self.wait_run()
        self.assertEqual(status["run"]["kind"], "rollback")
        self.assertEqual(status["run"]["outcome"], "done", status["run"])
        self.assertIn(":0.1.0@", self.env())
        self.assertEqual(git(self.panel, "describe", "--tags", "--exact-match"), "v0.1.0")
        self.assertEqual(status["previous"]["version"], "0.2.0")
        self.send("rollback")
        self.assertEqual(self.wait_run()["run"]["outcome"], "done")
        self.assertIn(":0.2.0@", self.env())

    # ---- reboot

    def test_reboot(self) -> None:
        self.assertEqual(self.send("reboot", {"at": "03:00"})["error"], "INVALID")
        self.assertEqual(self.send("reboot", {"at": "2026-12-22T03:00:00"})["error"], "INVALID")
        self.assertEqual(self.send("reboot", {"at": "1999-01-01T03:00:00+00:00"})["error"], "INVALID")
        self.assertEqual(self.send("reboot", {"at": "now"})["result"]["inMinutes"], 1)
        import datetime as dt

        later = (dt.datetime.now(dt.timezone(dt.timedelta(hours=-3))) + dt.timedelta(hours=2, seconds=30)).isoformat()
        self.assertEqual(self.send("reboot", {"at": later})["result"]["inMinutes"], 120)
        with open(os.path.join(self.bin, "shutdown.log")) as f:
            self.assertEqual(f.read().splitlines()[0].split()[:2], ["-r", "+1"])
        self.assertEqual(self.send("status")["result"]["history"][-1]["kind"], "reboot")

    # ---- the agent's own restart

    def test_a_run_left_running_is_marked_failed_on_start(self) -> None:
        state = self.agent.load_state()
        state["run"] = {"id": "x", "kind": "install", "version": "0.2.0", "outcome": "running", "startedAt": "2026-12-22T00:00:00+00:00", "steps": []}
        self.agent.save_state(state)
        self.agent.recover_interrupted()
        status = self.send("status")["result"]
        self.assertEqual(status["run"]["outcome"], "failed")
        self.assertEqual(status["history"][-1]["id"], "x")
        cert = updater.cert_not_after(b"\x17\x0d261201000000Z\x17\x0d270301120000Z")
        self.assertEqual(cert, "2027-03-01T12:00:00+00:00")


class PureTest(unittest.TestCase):
    def test_release_lines(self) -> None:
        agent = updater.Agent.__new__(updater.Agent)
        info = updater.Agent.release_info(agent, release("1.2.3", migrations="", reboot=True))
        self.assertEqual(info["version"], "1.2.3")
        self.assertEqual(info["migrations"], [])
        self.assertTrue(info["requiresReboot"])
        self.assertEqual(info["images"]["CP_APP_IMAGE"]["line"], f"{APP}:1.2.3@{digest('app1.2.3')}")
        no_marker = updater.Agent.release_info(agent, release("1.2.3", migrations=None))
        self.assertIsNone(no_marker["migrations"])
        with self.assertRaises(updater.AgentError):
            updater.Agent.release_info(agent, {**release("1.2.3"), "tag_name": "latest"})
        # A digest that is not 64 hex characters is not an image line.
        bad = {**release("1.2.3")}
        bad["body"] = bad["body"].replace(digest("app1.2.3"), "sha256:abc")
        self.assertNotIn("CP_APP_IMAGE", updater.Agent.release_info(agent, bad)["images"])


if __name__ == "__main__":
    unittest.main()
