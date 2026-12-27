"""Helpers for the update rehearsal in .github/workflows/install-rehearsal.yml (B-43c).

The rehearsal installs releases with the real updater agent (deploy/updater) on the server the
install rehearsal just built. These helpers are what CI needs around it; Python standard library only.

  release DIR VERSION APP_LINE PG_LINE MIGRATIONS [latest]
      Writes the release page of vVERSION, as GitHub's API returns it, under DIR (the folder a local
      `python3 -m http.server` serves as the stand-in for api.github.com); `latest` also makes it
      /releases/latest. APP_LINE and PG_LINE are the two image lines, MIGRATIONS the CP_MIGRATIONS value.
  wait [SECONDS]      (as root) waits until the agent's install or rollback ends; prints that run.
  requests            (as root) sends the agent requests without a signature, signed with a wrong
                      secret, too old, and replayed; each must be refused, and none may start a run.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import socket
import sys
import time

CONFIG = os.environ.get("UPDATER_CONFIG", "/etc/casaprumo-updater/config")


def config() -> dict[str, str]:
    values: dict[str, str] = {}
    with open(CONFIG, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip()
    return values


def send(request: dict | bytes) -> dict:
    raw = request if isinstance(request, bytes) else (json.dumps(request) + "\n").encode("utf-8")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(30)
        s.connect(config().get("SOCKET", "/run/casaprumo-updater/agent.sock"))
        s.sendall(raw)
        data = b""
        while not data.endswith(b"\n"):
            chunk = s.recv(65536)
            if not chunk:
                break
            data += chunk
    return json.loads(data.decode("utf-8"))


def signed(cmd: str, args: str, secret: str, ts: int | None = None, nonce: str | None = None) -> dict:
    ts = int(time.time()) if ts is None else ts
    nonce = nonce or secrets.token_hex(16)
    mac = hmac.new(secret.encode("utf-8"), f"{cmd}\n{ts}\n{nonce}\n{args}".encode("utf-8"), hashlib.sha256).hexdigest()
    return {"cmd": cmd, "args": args, "ts": ts, "nonce": nonce, "mac": mac}


def status() -> dict:
    answer = send(signed("status", "{}", config()["SHARED_SECRET"]))
    if not answer.get("ok"):
        raise SystemExit(f"status refused: {answer}")
    return answer["result"]


def release(folder: str, version: str, app: str, pg: str, migrations: str, latest: str = "") -> None:
    body = "\n".join(
        [
            f"## [{version}] - CI stand-in",
            "",
            "### Images",
            "",
            "```",
            f"CP_APP_IMAGE={app}",
            f"CP_POSTGRES_IMAGE={pg}",
            "```",
            "",
            "### For the updater",
            "",
            "```",
            f"CP_MIGRATIONS={migrations}",
            "CP_REQUIRES_REBOOT=no",
            "```",
        ]
    )
    page = {
        "tag_name": f"v{version}",
        "name": f"Casa Prumo {version}",
        "body": body,
        "draft": False,
        "prerelease": False,
        "published_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "html_url": f"https://github.com/iurii-pavlu/CasaPrumo/releases/tag/v{version}",
    }
    base = os.path.join(folder, "repos", "iurii-pavlu", "CasaPrumo", "releases")
    os.makedirs(os.path.join(base, "tags"), exist_ok=True)
    names = [os.path.join(base, "tags", f"v{version}")] + ([os.path.join(base, "latest")] if latest == "latest" else [])
    for name in names:
        with open(name, "w", encoding="utf-8") as f:
            json.dump(page, f)
    print(body)


def wait(seconds: int) -> None:
    deadline = time.monotonic() + seconds
    while True:
        state = status()
        run = state.get("run") or {}
        if run.get("outcome") != "running" and not state.get("busy"):
            # Only this run and the version a rollback would go to: the history holds earlier outcomes.
            print(json.dumps({"run": run, "previous": state.get("previous")}, indent=1))
            return
        steps = ", ".join(f"{s['step']} {s['status']}" for s in run.get("steps", []))
        print(f"{run.get('kind')} {run.get('version')}: {steps}", flush=True)
        if time.monotonic() > deadline:
            raise SystemExit(f"the run did not end within {seconds} s")
        time.sleep(5)


def requests() -> None:
    secret = config()["SHARED_SECRET"]
    before = (status().get("run") or {}).get("id")
    install = json.dumps({"version": "99.0.0"})
    good = signed("status", "{}", secret)
    cases = [
        ("no signature", {k: v for k, v in signed("install", install, secret).items() if k != "mac"}, "INVALID"),
        ("a wrong secret", signed("install", install, "w" * 64), "DENIED"),
        ("a request 10 minutes old", signed("install", install, secret, ts=int(time.time()) - 600), "DENIED"),
        ("not JSON", b"install 99.0.0\n", "INVALID"),
        ("the first use of a request", good, None),
        ("the same request again", good, "DENIED"),
    ]
    failed = False
    for name, request, code in cases:
        answer = send(request)
        got = None if answer.get("ok") else answer.get("error")
        print(f"{name}: {'ok' if got is None else got} {answer.get('message', '')}".rstrip())
        if got != code:
            print(f"  expected {code or 'ok'}")
            failed = True
    after = status()
    if (after.get("run") or {}).get("id") != before or after.get("busy"):
        print("a refused request started a run")
        failed = True
    if failed:
        raise SystemExit(1)
    print("Every request without the right signature was refused; nothing started.")


def main() -> None:
    cmd, args = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("", [])
    if cmd == "release" and len(args) in (5, 6):
        release(*args)
    elif cmd == "wait":
        wait(int(args[0]) if args else 900)
    elif cmd == "requests":
        requests()
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
