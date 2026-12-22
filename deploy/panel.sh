#!/bin/sh
# The panel's console commands on the server (B-45, docs/RUNBOOK_INSTALL.md), run in a one-off
# container of the worker, which reaches the database. Run it from the panel's folder:
#   sh deploy/panel.sh owner-create <e-mail> "<full name>" [--locale pt-BR]   the first owner, once
#   sh deploy/panel.sh set-password <e-mail>                                   a new password
#   sh deploy/panel.sh reset-2fa <e-mail>                                      a lost phone (docs/RUNBOOK_2FA.md)
#   sh deploy/panel.sh starting-data deploy/starting-data.json [--check]       cities and prices, once
# A password is asked twice without showing it; piped in, it is read from one line instead.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# deploy/compose.yml, unless COMPOSE_FILE names it (and any override) already.
if [ -z "${COMPOSE_FILE:-}" ]; then COMPOSE_FILE="$here/compose.yml"; export COMPOSE_FILE; fi
case "${1:-}" in
  owner-create | set-password | reset-2fa | starting-data) ;;
  *)
    echo "Usage: sh deploy/panel.sh owner-create|set-password|reset-2fa <e-mail> [...]" >&2
    echo "       sh deploy/panel.sh starting-data deploy/starting-data.json [--check]" >&2
    exit 1
    ;;
esac
script="$1"
shift
# The file is on the server, not in the image: it goes in on stdin.
if [ "$script" = starting-data ]; then
  file="${1:-}"
  if [ -z "$file" ] || [ ! -f "$file" ]; then
    echo "Usage: sh deploy/panel.sh starting-data <file.json> [--check] (no file ${file:-given})" >&2
    exit 1
  fi
  shift
  exec docker compose run --rm --no-deps -T worker node --import ./scripts/ts-paths.mts scripts/starting-data.mts - "$@" <"$file"
fi
# A terminal for the hidden password prompt; none when the input is piped.
if [ -t 0 ]; then
  exec docker compose run --rm --no-deps worker node --import ./scripts/ts-paths.mts "scripts/$script.mts" "$@"
fi
exec docker compose run --rm --no-deps -T worker node --import ./scripts/ts-paths.mts "scripts/$script.mts" "$@"
