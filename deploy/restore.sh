#!/bin/sh
# Replaces this server's database with a base backup (B-38a-2; step 8 of docs/RUNBOOK_RESTORE.md).
# Run it from the panel's folder, after the offsite-restore step:
#   sh deploy/restore.sh                                     the newest backup, every archived change
#   sh deploy/restore.sh --to-time "2026-12-20T18:30:00-03:00"   back in time (the offset is required)
#   sh deploy/restore.sh --replace                           over a database that holds data (kept aside)
#   sh deploy/restore.sh --from <folder>                     another folder of the backup volume
# The worker has no Docker (docs/adr/0014-server-backups.md), so this script does the steps that
# need it, on the server, with the same pieces as `npm run backup -- restore` on the PC: the checks
# and the plan (scripts/backup.mts restore-plan), the database stopped, cp-restore-fetch in a
# one-off container of the database image, the database started and settled (cp-restore-settle),
# the migrations, then the journal check, its entry, and the clients erased since the backup erased
# again (restore-record; LGPD, docs/LGPD.md). The panel and the worker
# stay stopped: start them after the files-restore step.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# deploy/compose.yml, unless COMPOSE_FILE names it (and any override) already.
if [ -z "${COMPOSE_FILE:-}" ]; then COMPOSE_FILE="$here/compose.yml"; export COMPOSE_FILE; fi
dc() { docker compose "$@"; }
cli() { dc run --rm --no-deps -T worker node --import ./scripts/ts-paths.mts scripts/backup.mts "$@"; }
field() { printf '%s\n' "$plan" | sed -n "s/^@@$1@@ \{0,1\}//p" | head -n 1; }

# A database that does not start (a restore before this one failed) is replaced only with --replace,
# and its folder is then kept aside, never deleted (restore-plan decides; the agent starts without it).
if ! dc up -d --wait --wait-timeout 180 postgres backup-agent; then
  case " $* " in
    *" --replace "*)
      echo "The database does not start: it is replaced, and its folder is kept aside." >&2
      dc up -d --no-deps backup-agent
      i=0
      until dc exec -T backup-agent cp-backup-agent check > /dev/null 2>&1; do
        i=$((i + 1)); if [ "$i" -gt 60 ]; then echo "The backup agent does not start." >&2; exit 1; fi; sleep 2
      done
      ;;
    *)
      echo "The database does not start. If a restore before this one failed, run the same command with --replace: the current data folder is kept aside, not deleted." >&2
      exit 1
      ;;
  esac
fi
plan=$(cli restore-plan "$@") || { printf '%s\n' "$plan"; exit 1; }
printf '%s\n' "$plan" | grep -v '^@@' || true
backup=$(field backup); store=$(field store); target=$(field target); at=$(field at); keep=$(field keep)
timeline=$(field timeline); highest=$(field highest)
[ -n "$backup" ] && [ -n "$store" ] && [ -n "$timeline" ] && [ -n "$highest" ] || { echo "The plan is not complete: nothing was changed." >&2; exit 1; }

# Nobody writes while the database is replaced.
dc stop app worker > /dev/null 2>&1 || true
started=$(date +%s)
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
dc stop backup-agent postgres
if ! fetched=$(dc run --rm --no-deps -T --user postgres --entrypoint cp-restore-fetch postgres \
  /var/lib/postgresql/data "$store" "$backup" "$target" /backups/pg "$keep" "$timeline" "$highest"); then
  printf '%s\n' "$fetched"
  dc up -d postgres backup-agent || true
  echo "The restore stopped before the database was replaced or while it was fetched: see above. docs/RUNBOOK_RESTORE.md says what next." >&2
  exit 1
fi
aside=$(printf '%s\n' "$fetched" | sed -n 's/^@@aside@@ //p')
kept=$(printf '%s\n' "$fetched" | sed -n 's/^@@kept@@ //p')
dc up -d postgres

# The database replays the archived WAL, answering read-only meanwhile, and leaves recovery once
# promoted: wait for that, not only for it to answer, because a recovery that cannot reach its
# target (a --to-time after the last archived change) stops the server only at the end of the
# replay. A container that keeps stopping never comes up: say why instead of waiting.
i=0; down=0
until [ "$(dc exec -T --user postgres postgres psql -X -Atc 'select pg_is_in_recovery()' 2> /dev/null)" = f ]; do
  case "$(dc ps -a --format '{{.State}}' postgres)" in
    *restarting* | *exited* | *dead*) down=$((down + 1)) ;;
    *) down=0 ;;
  esac
  if [ "$down" -ge 5 ]; then
    dc logs --no-log-prefix --tail 15 postgres | grep -E 'FATAL|PANIC|ERROR' >&2 || true
    echo "The database does not start after the restore: see \`docker compose -f deploy/compose.yml logs postgres\`." >&2
    exit 1
  fi
  i=$((i + 1))
  if [ "$i" -gt 1500 ]; then echo "The database did not start in 50 minutes." >&2; exit 1; fi
  sleep 2
done
settled=$(dc exec -T --user postgres postgres cp-restore-settle)
last=$(printf '%s\n' "$settled" | sed -n 's/^@@last@@ //p')
replayed=$(dc logs --no-log-prefix --since "$since" postgres | grep -c 'restored log file' || true)
echo "Database restored: $replayed WAL file(s) replayed. Bringing the schema up to this version…"
dc run --rm --no-deps migrate
dc up -d --wait backup-agent
cli restore-record --backup "$backup" --from "$store" --at "$at" --replayed "$replayed" \
  --seconds "$(($(date +%s) - started))" --last-change "$last" --archive-aside "$aside" --database-aside "$kept"
