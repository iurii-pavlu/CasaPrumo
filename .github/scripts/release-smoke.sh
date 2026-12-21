#!/usr/bin/env bash
# B-38a-3: starts the server stack (deploy/compose.yml) on the given images, as the server does, and
# checks that the panel answers. Used by .github/workflows/release.yml.
#   release-smoke.sh <app image> <postgres image> pull|local
# `pull` fetches the images from the registry first (a release); `local` uses images just built
# (a pull request's dry run). The passwords are random and live only in this run's deploy/.env.
set -euo pipefail
app_image="$1"
pg_image="$2"
mode="$3"
# The workflow adds the CI loopback override (.github/ci/caddy-loopback.yml) through COMPOSE_FILE.
export COMPOSE_FILE="${COMPOSE_FILE:-deploy/compose.yml}"
{
  echo CP_DOMAIN=localhost
  echo "CP_APP_IMAGE=$app_image"
  echo "CP_POSTGRES_IMAGE=$pg_image"
  echo POSTGRES_USER=casaprumo
  echo POSTGRES_DB=casaprumo
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
  echo APP_DB_USER=casaprumo_web
  echo "APP_DB_PASSWORD=$(openssl rand -hex 24)"
  echo "BETTER_AUTH_SECRET=$(openssl rand -hex 24)"
  echo "SECRETS_MASTER_KEY=$(openssl rand -hex 32)"
  echo S3_BUCKET=casa-prumo-files
  echo S3_ACCESS_KEY_ID=casaprumo
  echo "S3_SECRET_ACCESS_KEY=$(openssl rand -hex 24)"
} > deploy/.env
if [ "$mode" = pull ]; then docker compose pull app postgres; fi
docker compose up -d --no-build --wait --wait-timeout 300
test "$(docker compose ps -a migrate --format '{{.State}} {{.ExitCode}}')" = "exited 0"
test "$(curl -sk https://localhost/api/health)" = '{"status":"ok"}'
curl -sk -o /dev/null -w '%{http_code}' https://localhost/login | grep -qx 200
docker compose images
