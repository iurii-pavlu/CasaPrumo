#!/bin/sh
# CI only: waits until nothing on the runner listens on ports 80 and 443, which
# Caddy of deploy/compose.yml publishes. Twice on 21/12/2026 a fresh runner already
# had 443 taken when the stack started ("failed to bind host port 0.0.0.0:443/tcp:
# address already in use"), in two different jobs. This shows who holds the port
# in the job log and waits for it, up to 120 s, so the cause is on record and a
# port that frees itself does not fail the job. A port still held fails here,
# with the process named, rather than inside `docker compose up`.
set -eu

held() {
  sudo ss -Hltnu '( sport = :80 or sport = :443 )' 2> /dev/null
}

i=0
while [ -n "$(held)" ]; do
  if [ "$i" -eq 0 ]; then
    echo "::warning::port 80 or 443 is already in use on this runner before the stack starts"
    sudo ss -ltnup '( sport = :80 or sport = :443 )' || true
    docker ps --format '{{.Names}} {{.Ports}}' || true
  fi
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then
    echo "::error::port 80 or 443 is still in use after 120 s"
    sudo ss -ltnup '( sport = :80 or sport = :443 )' || true
    exit 1
  fi
  sleep 2
done
[ "$i" -gt 0 ] && echo "ports 80 and 443 free after $((i * 2)) s" || echo "ports 80 and 443 are free"
