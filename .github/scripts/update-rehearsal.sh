# Sourced by the «Update rehearsal» steps of .github/workflows/install-rehearsal.yml (B-43c), after
# install-rehearsal.sh (which sets COMPOSE_FILE and goes to the server's panel folder).
#
# The panel's own way to the updater: a command is a row in updater_requests, as the panel's server
# action writes it after the owner's password and 2FA (src/server/updater/service.ts); the worker sends
# it through the mounted socket with the secret from deploy/.env and writes the answer back. The
# re-authentication itself is covered by the panel's own tests, so the row is added here directly.

# ask CMD [ARGS]: the agent directly, as root on the server (the check by hand of RUNBOOK_UPDATE).
ask() { sudo python3 /usr/local/lib/casaprumo-updater/casaprumo-updater.py ask "$@"; }

# sql QUERY: one value from the panel's database, as its owner.
sql() { docker compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -tAc "$1"; }

# poll_sql QUERY: the same, for the waits below, which run while an install or a rollback the
# rehearsal just asked for may be recreating the database's container (in CI each release's
# postgres image has its own digest, so every install and rollback restarts it). A database
# that does not answer for a moment ("the database system is shutting down", or the exec cut
# off) is one more turn of the wait, printed, never the end of the step; a wrong value is still
# the caller's to refuse.
poll_sql() {
  local out
  if out="$(sql "$1" 2>&1)"; then
    printf '%s\n' "$out"
  else
    echo "database not answering yet ($(printf '%s' "$out" | tail -n 1))" >&2
  fi
}

# panel CMD ARGS_JSON: the owner's command, as the panel adds it; prints the request's id.
panel() {
  sql "insert into updater_requests (command, args, requested_by)
       select '$1', '$2'::jsonb, id from users where role = 'owner' limit 1 returning id" | head -n 1
}

# answered ID: waits until the worker has sent the request and written the agent's answer
# (it polls every 3 seconds); prints «ok» or the error code.
answered() {
  local r=""
  for _ in $(seq 1 40); do
    r="$(poll_sql "select case when ok then 'ok' else coalesce(error_code, 'failed') end
              from updater_requests where id = '$1' and answered_at is not null")"
    [ -n "$r" ] && break
    sleep 3
  done
  echo "${r:-not answered within 2 minutes}"
}

# request_run ID: the agent's run id from the worker's answer to request ID. It is read right after
# the answer, when the install or rollback may already be restarting the database, so it waits too.
request_run() {
  local r=""
  for _ in $(seq 1 40); do
    r="$(poll_sql "select result->>'run' from updater_requests where id = '$1'")"
    [ -n "$r" ] && break
    sleep 3
  done
  echo "$r"
}

# synced: waits until the worker's minute job has read the agent again (updater_state, no error).
synced() {
  local since r=""
  since="$(sql "select now()")"
  for _ in $(seq 1 30); do
    r="$(poll_sql "select coalesce(sync_error, 'ok') from updater_state where id = 1 and synced_at > '$since'")"
    [ -n "$r" ] && break
    sleep 5
  done
  echo "${r:-no sync within 150 seconds}"
}

# run_row RUN_ID: waits until the worker has copied the agent's finished run into update_runs;
# prints «outcome migrated».
run_row() {
  local r=""
  for _ in $(seq 1 30); do
    r="$(poll_sql "select outcome || ' ' || coalesce(migrated::text, 'unknown') from update_runs where run_id = '$1'")"
    [ -n "$r" ] && break
    sleep 5
  done
  echo "${r:-not in update_runs within 150 seconds}"
}
