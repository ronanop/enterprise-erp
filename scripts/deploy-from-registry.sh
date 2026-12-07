#!/usr/bin/env bash
# Pull api/web from GitLab Container Registry and restart the VM app stack
# without rebuilding (uses host Docker + existing docker-compose.vm.yml).
#
# Required env:
#   CI_REGISTRY, CI_REGISTRY_USER, CI_REGISTRY_PASSWORD, CI_REGISTRY_IMAGE
# Optional:
#   IMAGE_TAG          (default: $CI_COMMIT_SHORT_SHA or latest)
#   VM_ENV_FILE        (default: .env.vm — or absolute path on the VM)
#   DEPLOY_COMPOSE_DIR (default: repo root containing docker-compose.vm.yml)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_DIR="${DEPLOY_COMPOSE_DIR:-$ROOT}"
cd "$COMPOSE_DIR"

ENV_FILE="${VM_ENV_FILE:-.env.vm}"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing env file: $ENV_FILE" >&2
  echo "Set VM_ENV_FILE to the VM's .env.vm (e.g. /home/email-int/enterprise-erp/.env.vm)." >&2
  exit 1
fi

: "${CI_REGISTRY:?CI_REGISTRY is required}"
: "${CI_REGISTRY_USER:?CI_REGISTRY_USER is required}"
: "${CI_REGISTRY_PASSWORD:?CI_REGISTRY_PASSWORD is required}"
: "${CI_REGISTRY_IMAGE:?CI_REGISTRY_IMAGE is required}"

TAG="${IMAGE_TAG:-${CI_COMMIT_SHORT_SHA:-latest}}"
API_REF="${CI_REGISTRY_IMAGE}/api:${TAG}"
WEB_REF="${CI_REGISTRY_IMAGE}/web:${TAG}"

echo "Logging into ${CI_REGISTRY}…"
echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"

echo "Pulling ${API_REF} and ${WEB_REF}…"
docker pull "$API_REF"
docker pull "$WEB_REF"

echo "Tagging for compose (enterprise-erp-api:vm / enterprise-erp-web:vm)…"
docker tag "$API_REF" enterprise-erp-api:vm
docker tag "$WEB_REF" enterprise-erp-web:vm

COMPOSE=(docker compose -f docker-compose.vm.yml --env-file "$ENV_FILE")

echo "Restarting app services (no rebuild)…"
"${COMPOSE[@]}" up -d --no-build api celery-worker celery-beat web nginx

# shellcheck disable=SC1090
set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a
VM_HOST="${VM_HOST:-127.0.0.1}"
HTTP_PORT="${HTTP_PORT:-80}"

echo "Waiting for API health…"
for i in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${HTTP_PORT}/api/v1/health" >/dev/null 2>&1; then
    echo "API is up."
    echo "App: http://${VM_HOST}/"
    echo "Images: api=${API_REF} web=${WEB_REF}"
    exit 0
  fi
  sleep 5
done

echo "API did not become healthy in time." >&2
"${COMPOSE[@]}" ps
"${COMPOSE[@]}" logs --tail 40 api
exit 1
