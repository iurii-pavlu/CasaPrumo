#!/bin/sh
# CI only, install rehearsal: makes sure Caddy can publish ports 80 and 443 before
# step 21, and logs who else listens on them.
#
# The cause of the rehearsal's «failed to bind host port 0.0.0.0:443/tcp: address
# already in use» (#182, #186, #194, #195 on 22–23/12/2026): some GitHub runners
# run their own outbound proxy on 127.0.0.2:443 (found by web-ports-free.sh on
# 21/12/2026). deploy/compose.yml publishes Caddy on every address, as a real
# server must, and Docker cannot bind 0.0.0.0:443 next to any other listener on
# 443. A real server has no such proxy.
#
# So, before step 21:
#   - every listener on 80 and 443 is printed with its process;
#   - one on 127.0.0.1 or every address (0.0.0.0, [::], *) is in Caddy's way on
#     any machine: web-ports-free.sh waits for it to go (up to 120 s) or fails;
#   - one only on another address (the runner's proxy) is in the way of 0.0.0.0
#     alone: then, and only then, the rehearsal publishes Caddy on 127.0.0.1,
#     still on ports 80 and 443 (every check calls https://localhost), by adding
#     .github/ci/caddy-loopback.yml's ports to $HOME/ci-install.yml, which both
#     the runbook's commands and the updater use. On a runner without the proxy
#     the rehearsal keeps compose.yml's 0.0.0.0, exactly like the real install.
set -eu

CI_INSTALL="${CI_INSTALL:-$HOME/ci-install.yml}"

all() {
  sudo ss -Hltnu '( sport = :80 or sport = :443 )' 2> /dev/null || true
}

echo "Listeners on ports 80 and 443 before step 21:"
sudo ss -ltnup '( sport = :80 or sport = :443 )' || true

sh "$(dirname "$0")/web-ports-free.sh"

if [ -z "$(all)" ]; then
  echo "Caddy publishes 80 and 443 on every address, as on a real server."
  exit 0
fi

echo "::notice::another listener uses port 80 or 443 on an address other than 127.0.0.1 (above); Docker cannot publish 0.0.0.0 next to it, so this rehearsal publishes Caddy on 127.0.0.1:80 and 127.0.0.1:443"
grep -q '^services:$' "$CI_INSTALL"
grep -q '^  caddy:' "$CI_INSTALL" && { echo "::error::$CI_INSTALL already has a caddy section"; exit 1; }
tmp="$(mktemp)"
awk '
  { print }
  $0 == "services:" {
    print "  caddy:"
    print "    ports: !override"
    print "      - \"127.0.0.1:80:80\""
    print "      - \"127.0.0.1:443:443\""
    print "      - \"127.0.0.1:443:443/udp\""
  }
' "$CI_INSTALL" > "$tmp"
mv "$tmp" "$CI_INSTALL"
cat "$CI_INSTALL"
