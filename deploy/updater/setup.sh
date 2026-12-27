#!/bin/sh
# Installs, updates or removes the updater agent on the server (B-43, docs/RUNBOOK_UPDATE.md).
# Run it from the panel's folder, as root:
#   sudo sh deploy/updater/setup.sh            install, or update the agent after a new release
#   sudo sh deploy/updater/setup.sh status     is it running, and its last lines
#   sudo sh deploy/updater/setup.sh remove     stop it and remove it (the panel then updates by hand)
# The first install makes the shared secret and writes it to /etc/casaprumo-updater/config (root
# only) and, as UPDATER_SHARED_SECRET, to deploy/.env, which the panel's worker reads. A second run
# keeps the secret and only replaces the agent and its service.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
panel=$(cd "$here/../.." && pwd)
lib=/usr/local/lib/casaprumo-updater
etc=/etc/casaprumo-updater
unit=/etc/systemd/system/casaprumo-updater.service

if [ "$(id -u)" != 0 ]; then
  echo "Run it as root: sudo sh deploy/updater/setup.sh ${1:-}" >&2
  exit 1
fi

# Never restart or remove the agent in the middle of an install or a rollback: it would leave it half done.
if [ "${1:-install}" != status ] && [ -f "$etc/config" ] && [ -f "$lib/casaprumo-updater.py" ] &&
  python3 "$lib/casaprumo-updater.py" busy "$etc/config" 2>/dev/null; then
  echo "An update is running now (see Settings → Server and updates). Run this again when it has finished." >&2
  exit 1
fi

case "${1:-install}" in
  status)
    systemctl --no-pager status casaprumo-updater || true
    tail -n 20 /var/log/casaprumo-updater.log 2>/dev/null || true
    exit 0
    ;;
  remove)
    systemctl disable --now casaprumo-updater 2>/dev/null || true
    rm -f "$unit" "$lib/casaprumo-updater.py" /etc/logrotate.d/casaprumo-updater
    systemctl daemon-reload
    echo "Removed. The settings in $etc and the history in /var/lib/casaprumo-updater are kept."
    exit 0
    ;;
  install) ;;
  *)
    echo "Usage: sudo sh deploy/updater/setup.sh [status|remove]" >&2
    exit 1
    ;;
esac

[ -f "$panel/deploy/compose.yml" ] || { echo "Run it from the panel's folder (deploy/compose.yml not found)." >&2; exit 1; }
[ -f "$panel/deploy/.env" ] || { echo "deploy/.env is missing: install the panel first (docs/RUNBOOK_INSTALL.md)." >&2; exit 1; }
command -v docker >/dev/null || { echo "Docker is not installed." >&2; exit 1; }
command -v git >/dev/null || { echo "git is not installed." >&2; exit 1; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null ||
  { echo "Python 3.10 or newer is needed (Ubuntu 24.04 has it)." >&2; exit 1; }

install -d -m 0755 "$lib"
install -m 0644 "$here/casaprumo-updater.py" "$lib/casaprumo-updater.py"
install -d -m 0700 "$etc"

if [ ! -f "$etc/config" ]; then
  secret=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
  umask 077
  cat > "$etc/config" <<CONFIG
# The updater agent's settings (deploy/updater/casaprumo-updater.py). Root only.
PANEL_DIR=$panel
SHARED_SECRET=$secret
# The panel's worker runs as uid/gid 1000 in its container and reaches the socket through this group.
SOCKET_GID=1000
SOCKET=/run/casaprumo-updater/agent.sock
GITHUB_REPO=iurii-pavlu/CasaPrumo
# Only for a private repository: a fine-grained token with read access to its contents.
GITHUB_TOKEN=
CONFIG
  umask 022
  echo "Made $etc/config with a new shared secret."
else
  sed -i "s#^PANEL_DIR=.*#PANEL_DIR=$panel#" "$etc/config"
  echo "Kept $etc/config and its shared secret."
fi

# The same secret for the panel's worker, in deploy/.env (its owner and mode are kept). Python reads
# it from the config file itself, so the secret never appears on a command line (the process list).
python3 - "$etc/config" "$panel/deploy/.env" <<'PY'
import os, sys
config, env = sys.argv[1], sys.argv[2]
secret = next(l.split("=", 1)[1].strip() for l in open(config) if l.startswith("SHARED_SECRET="))
st = os.stat(env)
lines = open(env).read().split("\n")
found = [i for i, l in enumerate(lines) if l.startswith("UPDATER_SHARED_SECRET=")]
if found and all(lines[i] == f"UPDATER_SHARED_SECRET={secret}" for i in found) and len(found) == 1:
    sys.exit(0)
lines = [l for l in lines if not l.startswith(("UPDATER_SHARED_SECRET=", "# The updater agent (deploy/updater/setup.sh)"))]
while lines and lines[-1] == "":
    lines.pop()
lines += ["", f"# The updater agent (deploy/updater/setup.sh); the same value is in {config}.", f"UPDATER_SHARED_SECRET={secret}"]
tmp = env + ".setup.tmp"
with open(tmp, "w") as f:
    f.write("\n".join(lines) + "\n")
    f.flush()
    os.fsync(f.fileno())
os.chmod(tmp, st.st_mode & 0o777)
os.chown(tmp, st.st_uid, st.st_gid)
os.replace(tmp, env)
print("Wrote UPDATER_SHARED_SECRET to deploy/.env.")
PY

# Its log, rotated weekly, kept 8 weeks.
cat > /etc/logrotate.d/casaprumo-updater <<'ROTATE'
/var/log/casaprumo-updater.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
  copytruncate
}
ROTATE

install -m 0644 "$here/casaprumo-updater.service" "$unit"
systemctl daemon-reload
systemctl enable casaprumo-updater >/dev/null 2>&1
systemctl restart casaprumo-updater
sleep 2
if systemctl is-active --quiet casaprumo-updater && [ -S /run/casaprumo-updater/agent.sock ]; then
  echo "The updater is running: /run/casaprumo-updater/agent.sock. Log: /var/log/casaprumo-updater.log"
else
  echo "The updater did not start. Look at: journalctl -u casaprumo-updater -n 50" >&2
  exit 1
fi
