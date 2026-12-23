# Sourced by each step of .github/workflows/install-rehearsal.yml (B-46): runs RUNBOOK_INSTALL.md's
# own commands, so a change to the runbook is what the rehearsal tests.
#
# The only changes made to a command before it runs, because CI is not a rented server:
#   - `docker compose -f deploy/compose.yml` becomes `docker compose` with COMPOSE_FILE set to
#     deploy/compose.yml plus a CI-only override (the worker joins the stand-in for Backblaze B2
#     and trusts its certificate authority); deploy/*.sh read COMPOSE_FILE the same way;
#   - the repository URL becomes this checkout, and the release tag becomes the commit under test;
#   - step 18's check for image lines from ghcr.io checks for the runner's registry, which stands in
#     for ghcr.io (localhost:5000);
#   - <your e-mail> and <Your full name> become the rehearsal's owner, <server IP> the throwaway
#     server's address (B-46b), and in the first job the server user `casa` is the runner's own user.
# What a person does by hand (nano, the hosting and Backblaze pages, the PowerShell checks from
# Windows, the browser) is done by the workflow's own commands, each named after its step.
set -euo pipefail
RUNBOOK="$GITHUB_WORKSPACE/docs/RUNBOOK_INSTALL.md"
export COMPOSE_FILE="deploy/compose.yml:$HOME/ci-install.yml"
OUT="$RUNNER_TEMP/step-output.txt"
if [ -d "$HOME/casa-prumo" ]; then cd "$HOME/casa-prumo"; fi

# rb <step> [<n>] [<language>]: the runbook's block with CI's stand-ins.
rb() {
  node "$GITHUB_WORKSPACE/.github/scripts/runbook.mjs" block "$RUNBOOK" "$@" | sed \
    -e 's#docker compose -f deploy/compose.yml#docker compose#g' \
    -e 's#IMAGE=ghcr\\\.io/#IMAGE=localhost:5000/#g' \
    -e "s#https://github.com/iurii-pavlu/CasaPrumo.git#$GITHUB_WORKSPACE#g" \
    -e "s#git checkout v0\.2\.0#git checkout $CI_REV#g" \
    -e "s#<your e-mail>#$INSTALL_EMAIL#g" \
    -e 's#<Your full name>#Dono do Ensaio#g' \
    -e "s#usermod -aG docker casa#usermod -aG docker ${USER:-$(id -un)}#g" \
    -e "s#<server IP>#${SERVER_IP:-<server IP>}#g"
}

# run <step> [<n>]: shows the block, runs it (standard input passes through), keeps its output in
# $OUT for `expect`, and writes its time to the job summary.
run() {
  local code started status=0
  code="$(rb "$@")"
  printf '\n── RUNBOOK_INSTALL.md step %s ──\n%s\n' "$1${2:+ (block $2)}" "$code"
  started=$SECONDS
  bash -euo pipefail -c "$code" 2>&1 | tee "$OUT" || status=$?
  echo "| $1${2:+.$2} | $((SECONDS - started)) s | $([ "$status" = 0 ] && echo ok || echo "exit $status") |" >> "$RUNNER_TEMP/timings.md"
  return "$status"
}

# run_on <user> <step> [<n>]: like run, on the throwaway server over SSH as that user (B-46b).
run_on() {
  local user="$1" code started status=0
  shift
  code="$(rb "$@")"
  printf '\n── RUNBOOK_INSTALL.md step %s, on the server as %s ──\n%s\n' "$1${2:+ (block $2)}" "$user" "$code"
  started=$SECONDS
  printf '%s\n' "$code" | ssh -o BatchMode=yes "$user@$SERVER_IP" 'bash -euo pipefail -s' 2>&1 | tee "$OUT" || status=$?
  echo "| $1${2:+.$2} | $((SECONDS - started)) s | $([ "$status" = 0 ] && echo ok || echo "exit $status") |" >> "$RUNNER_TEMP/timings.md"
  return "$status"
}

# expect <text>: the last block printed this (a basic regular expression, as grep reads it).
expect() {
  if ! grep -q -- "$1" "$OUT"; then
    echo "::error::RUNBOOK_INSTALL.md: expected «$1» in the output above"
    return 1
  fi
}
