#!/bin/sh
# `npm run backup` on the server (B-38a-2, docs/RUNBOOK_RESTORE.md): runs scripts/backup.mts in a
# one-off container of the worker, which reaches the database and, for WAL-G and age, the backup
# agent. PostgreSQL and backup-agent must be running. Run it from the panel's folder:
#   sh deploy/backup.sh                         a base backup now, then its offsite copy
#   sh deploy/backup.sh list | status | verify | restore-test | files | offsite
#   sh deploy/backup.sh offsite-restore --key - < ~/owner.key     the key comes on standard input
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# deploy/compose.yml, unless COMPOSE_FILE names it (and any override) already.
if [ -z "${COMPOSE_FILE:-}" ]; then COMPOSE_FILE="$here/compose.yml"; export COMPOSE_FILE; fi
exec docker compose run --rm --no-deps -T worker \
  node --import ./scripts/ts-paths.mts scripts/backup.mts "$@"
