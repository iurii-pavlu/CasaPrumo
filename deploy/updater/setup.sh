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

case "${1:-install}" in
  status)
    systemctl --no-pager status casaprumo-updater || true
    tail -n 20 /var/log/casaprumo-updater.log 2>/dev/null || true
    exit 0
    ;;
  remove)
    systemctl disable --now casaprumo-updater 2>/dev/null || true
    rm -f "$unit" "$lib/casaprumo-updater.py"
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
  secret=$(sed -n 's/^SHARED_SECRET=//p' "$etc/config")
  sed -i "s#^PANEL_DIR=.*#PANEL_DIR=$panel#" "$etc/config"
  echo "Kept $etc/config and its shared secret."
fi

# The same secret for the panel's worker, in deploy/.env (its owner and mode are kept).
env="$panel/deploy/.env"
if grep -q '^UPDATER_SHARED_SECRET=' "$env"; then
  current=$(sed -n 's/^UPDATER_SHARED_SECRET=//p' "$env")
  if [ "$current" != "$secret" ]; then
    sed -i "s#^UPDATER_SHARED_SECRET=.*#UPDATER_SHARED_SECRET=$secret#" "$env"
    echo "Updated UPDATER_SHARED_SECRET in deploy/.env."
  fi
else
  printf '\n# The updater agent (deploy/updater/setup.sh); the same value is in %s/config.\nUPDATER_SHARED_SECRET=%s\n' "$etc" "$secret" >> "$env"
  echo "Added UPDATER_SHARED_SECRET to deploy/.env."
fi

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
