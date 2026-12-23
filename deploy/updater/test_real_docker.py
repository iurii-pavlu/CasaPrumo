"""The agent's own Docker Compose command lines against the real Docker CLI (B-43a, review M1).

A tiny stack of busybox services with the panel's service names stands in for deploy/compose.yml, so
every `docker compose` line the agent sends (config, run of the one-off migrate, up --wait, ps, inspect,
rm of one-offs) meets the real CLI before a server does. Runs in CI («Updater agent»); elsewhere only
with CP_UPDATER_REAL_DOCKER=1:

    CP_UPDATER_REAL_DOCKER=1 python3 -m unittest deploy/updater/test_real_docker.py -v
"""

from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("updater", os.path.join(HERE, "casaprumo-updater.py"))
updater = importlib.util.module_from_spec(spec)
assert spec.loader
spec.loader.exec_module(updater)

IMAGE = "busybox:1.36"
PROJECT = "cp-updater-real-test"

COMPOSE = f"""
x-svc: &svc
  image: {IMAGE}
  command: ["sleep", "3600"]
  restart: unless-stopped
  healthcheck:
    test: ["CMD", "true"]
    interval: 1s
    timeout: 2s
    retries: 3
services:
  postgres: *svc
  backup-agent: *svc
  storage: *svc
  # As on the server: the panel and the worker start only after migrate ended well.
  app:
    <<: *svc
    image: ${{CP_APP_IMAGE:-{IMAGE}}}
    depends_on:
      migrate:
        condition: service_completed_successfully
  # As on the server, the worker and Caddy have no health check of their own (the panel's image has
  # one that deploy/compose.yml turns off for the worker; busybox has none to turn off).
  worker:
    image: {IMAGE}
    command: ["sleep", "3600"]
    restart: unless-stopped
    depends_on:
      migrate:
        condition: service_completed_successfully
  caddy:
    image: {IMAGE}
    command: ["sleep", "3600"]
    restart: unless-stopped
  migrate:
    image: {IMAGE}
    command: ["sh", "-c", "sleep ${{MIGRATE_SLEEP:-0}}; exit ${{MIGRATE_EXIT:-0}}"]
    restart: "no"
"""


def docker_ok() -> bool:
    if not os.environ.get("CP_UPDATER_REAL_DOCKER"):
        return False
    return shutil.which("docker") is not None and subprocess.run(["docker", "info"], capture_output=True).returncode == 0


@unittest.skipUnless(docker_ok(), "set CP_UPDATER_REAL_DOCKER=1 where Docker runs")
class RealDockerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="updater-real-")
        os.makedirs(os.path.join(self.tmp, "deploy"))
        with open(os.path.join(self.tmp, "deploy", "compose.yml"), "w") as f:
            f.write(COMPOSE)
        with open(os.path.join(self.tmp, "deploy", ".env"), "w") as f:
            f.write(f"CP_APP_IMAGE={IMAGE}\nSOME_PASSWORD=very-secret-password\n")
        self.agent = updater.Agent(
            updater.Config(
                {
                    "PANEL_DIR": self.tmp,
                    "SHARED_SECRET": "x" * 48,
                    "COMPOSE_PROJECT": PROJECT,
                    "STATE_DIR": os.path.join(self.tmp, "state"),
                    "LOG_FILE": os.path.join(self.tmp, "agent.log"),
                    "COMPOSE_WAIT_SECONDS": "90",
                }
            )
        )
        self.assertEqual(subprocess.run(["docker", "pull", "-q", IMAGE], capture_output=True).returncode, 0)

    def tearDown(self) -> None:
        self.agent.compose("down", "-v", "--remove-orphans", timeout=120)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_the_agents_command_lines(self) -> None:
        r = self.agent.compose("config", "--quiet", timeout=60)
        self.assertEqual(r.returncode, 0, self.agent.tail(r))
        # The one-off migrate exactly as the install runs it.
        r = self.agent.compose("run", "--rm", "--no-deps", "--name", updater.MIGRATE_CONTAINER, "migrate", timeout=120)
        self.assertEqual(r.returncode, 0, self.agent.tail(r))
        r = self.agent.compose_up()
        self.assertEqual(r.returncode, 0, self.agent.tail(r))
        services, problem = self.agent.containers()
        self.assertIsNone(problem)
        names = {c["service"] for c in services}
        self.assertTrue({"postgres", "backup-agent", "storage", "app", "worker", "caddy"} <= names, names)
        self.assertEqual({c["health"] for c in services if c["service"] in updater.HEALTHY}, {"healthy"})
        self.assertEqual(self.agent.running_version(), None)  # busybox:1.36 is not a panel version
        counts = self.agent.restart_counts(services)
        self.assertEqual(counts.get("worker"), 0, counts)
        self.assertIsNone(self.agent.unhealthy_now(counts))
        ok, why = self.agent.watch_health(3)
        self.assertTrue(ok, why)
        # No psql in busybox: the migration mark is unknown, not an error.
        self.assertIsNone(self.agent.migration_mark())

    def test_one_offs_are_ignored_and_removed(self) -> None:
        self.assertEqual(self.agent.compose_up().returncode, 0)
        r = self.agent.compose("run", "-d", "--no-deps", "worker", "sleep", "60", timeout=60)
        self.assertEqual(r.returncode, 0, self.agent.tail(r))
        services, _ = self.agent.containers()
        self.assertEqual([c["service"] for c in services].count("worker"), 1)
        self.agent.remove_oneoffs()
        left = subprocess.run(
            ["docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={PROJECT}",
             "--filter", "label=com.docker.compose.oneoff=True"],
            capture_output=True, text=True,
        ).stdout.split()
        self.assertEqual(left, [])

    def test_a_migration_that_times_out_is_stopped(self) -> None:
        env = dict(os.environ)
        os.environ["MIGRATE_SLEEP"] = "60"
        try:
            r = self.agent.compose("run", "--rm", "--no-deps", "--name", updater.MIGRATE_CONTAINER, "migrate", timeout=5)
        finally:
            os.environ.clear()
            os.environ.update(env)
        self.assertEqual(r.returncode, 124)
        self.assertIsInstance(self.agent.tail(r), str)
        self.agent.remove_oneoffs()
        named = subprocess.run(["docker", "ps", "-aq", "--filter", f"name={updater.MIGRATE_CONTAINER}"], capture_output=True, text=True)
        self.assertEqual(named.stdout.strip(), "")

    def test_compose_errors_do_not_leak_secrets(self) -> None:
        with open(os.path.join(self.tmp, "deploy", ".env"), "w") as f:
            f.write('SOME_PASSWORD="very-secret-password\n')
        r = self.agent.compose("config", "--quiet", timeout=60)
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn("very-secret-password", self.agent.tail(r))


if __name__ == "__main__":
    unittest.main()
