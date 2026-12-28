#!/bin/sh
# `npm run backup` on the server (B-38a-2, docs/RUNBOOK_RESTORE.md): runs scripts/backup.mts in a
# one-off container of the worker, which reaches the database and, for WAL-G and age, the backup
# agent. PostgreSQL and backup-agent must be running. Run it from the panel's folder:
#   sh deploy/backup.sh                         a base backup now, then its offsite copy
#   sh deploy/backup.sh list | status | verify | restore-test | files | offsite
#   sh deploy/backup.sh offsite-restore --key -     asks for the private age key (not shown)
#   sh deploy/backup.sh files-restore --key -       the same for the files
#   sh deploy/backup.sh repeat-erasures             erases again the clients erased since a restored backup (LGPD)
# `--key -` reads the key on standard input: at a terminal this script asks for it with echo off
# and passes it on through a pipe, so it is never written to a file, the screen or the shell
# history; from a pipe or a file (`--key - < file`) it is passed on as it comes.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# deploy/compose.yml, unless COMPOSE_FILE names it (and any override) already.
if [ -z "${COMPOSE_FILE:-}" ]; then COMPOSE_FILE="$here/compose.yml"; export COMPOSE_FILE; fi
run() { docker compose run --rm --no-deps -T worker node --import ./scripts/ts-paths.mts scripts/backup.mts "$@"; }

asks_key=; prev=
for arg in "$@"; do
  if [ "$prev" = "--key" ] && [ "$arg" = "-" ]; then asks_key=1; fi
  prev=$arg
done
if [ -n "$asks_key" ] && [ -t 0 ]; then
  printf 'Paste the private age key (the line AGE-SECRET-KEY-1...) and press Enter. It is not shown: ' >&2
  trap 'stty echo 2>/dev/null' EXIT
  trap 'exit 130' INT TERM HUP
  stty -echo
  key=
  IFS= read -r key || true
  stty echo
  printf '\n' >&2
  if [ -z "$key" ]; then echo "No key was given: nothing was done." >&2; exit 1; fi
  # printf is built into the shell: the key never appears in the process list.
  printf '%s\n' "$key" | run "$@"
  status=$?
  key=
  exit "$status"
fi
exec docker compose run --rm --no-deps -T worker node --import ./scripts/ts-paths.mts scripts/backup.mts "$@"
