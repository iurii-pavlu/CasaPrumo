#!/bin/sh
# cp-restore-settle: the end of a restore (B-37b, B-38a-2; docs/RUNBOOK_RESTORE.md). Runs in the
# database container once it started on the restored folder: waits until every WAL file is
# replayed and the server is promoted (up to 50 minutes), removes the recovery settings again,
# and gives the owner login the password of this machine's .env (the backup holds the old one).
# Uses the local socket, where the container's own users need no password.
set -eu
i=0
until [ "$(psql -X -Atc "select pg_is_in_recovery()" 2>/dev/null)" = "f" ]; do
  i=$((i + 1))
  if [ "$i" -gt 3000 ]; then echo "recovery did not finish in 50 minutes" >&2; exit 1; fi
  sleep 1
done
psql -X -v ON_ERROR_STOP=1 -q -c 'alter system reset restore_command' -c 'alter system reset recovery_target_timeline' -c 'alter system reset recovery_target_time' -c 'alter system reset recovery_target_action' -c 'select pg_reload_conf()' > /dev/null
printf "alter role :\"u\" password :'pw';\n" | psql -X -v ON_ERROR_STOP=1 -q -v u="$POSTGRES_USER" -v pw="$POSTGRES_PASSWORD" -d postgres
