#!/usr/bin/env sh
# Deploy ERP app stack on the VM after CI has built/pushed registry images.
# Keeps infra volumes and .env.vm intact. Expects to run on the VM host (docker sock).
#
# Required env (usually from GitLab CI):
#   CI_REGISTRY, CI_REGISTRY_USER, CI_REGISTRY_PASSWORD, CI_REGISTRY_IMAGE
#   CI_COMMIT_SHORT_SHA, CI_COMMIT_SHA, CI_COMMIT_REF_NAME
# Optional:
#   ERP_DEPLOY_PATH  (default: /home/email-int/enterprise-erp)
#   COMPOSE_PROJECT_NAME (default: erp-mainvm)

set -eu

DEPLOY_PATH="${ERP_DEPLOY_PATH:-/home/email-int/enterprise-erp}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-erp-mainvm}"

API_IMAGE="${CI_REGISTRY_IMAGE}/api:${CI_COMMIT_SHORT_SHA}"
WEB_IMAGE="${CI_REGISTRY_IMAGE}/web:${CI_COMMIT_SHORT_SHA}"

echo "==> Deploy path: ${DEPLOY_PATH}"
echo "==> Project: ${COMPOSE_PROJECT_NAME}"
echo "==> Images: ${API_IMAGE} | ${WEB_IMAGE}"

cd "${DEPLOY_PATH}"

if [ ! -f .env.vm ]; then
  echo "ERROR: ${DEPLOY_PATH}/.env.vm missing — create it before deploy." >&2
  exit 1
fi

REMOTE="${ERP_GIT_REMOTE:-}"
if [ -z "${REMOTE}" ]; then
  for candidate in erp gitlab origin; do
    if git remote get-url "${candidate}" >/dev/null 2>&1; then
      REMOTE="${candidate}"
      break
    fi
  done
fi
if [ -z "${REMOTE}" ]; then
  echo "ERROR: no git remote found (expected erp, gitlab, or origin)." >&2
  exit 1
fi

echo "==> Updating git checkout via ${REMOTE} → ${CI_COMMIT_SHA:-${CI_COMMIT_REF_NAME}}"
git fetch "${REMOTE}" "${CI_COMMIT_REF_NAME}"
# Ensure the exact pipeline commit is present (shallow clones may need a direct fetch).
git fetch "${REMOTE}" "${CI_COMMIT_SHA}" 2>/dev/null || true
git checkout -f "${CI_COMMIT_SHA}"

# compose.app.yml reads env_file: .env
cp -f .env.vm .env

echo "==> Registry login"
echo "${CI_REGISTRY_PASSWORD}" | docker login -u "${CI_REGISTRY_USER}" --password-stdin "${CI_REGISTRY}"

echo "==> Pull + retag CI images as compose local tags"
docker pull "${API_IMAGE}"
docker pull "${WEB_IMAGE}"
docker tag "${API_IMAGE}" enterprise-erp-api:local
docker tag "${WEB_IMAGE}" enterprise-erp-web:local

echo "==> Infra up (no recreate of healthy deps unless needed)"
docker compose -f docker-compose.infra.yml --env-file .env.vm up -d

echo "==> App up (use pre-built local tags; no rebuild)"
docker compose -f docker-compose.app.yml --env-file .env.vm up -d --no-build \
  api web celery-worker nginx

echo "==> Status"
docker compose -f docker-compose.app.yml --env-file .env.vm ps
docker compose -f docker-compose.infra.yml --env-file .env.vm ps

echo "==> Health"
sleep 3
curl -fsS "http://127.0.0.1:8000/api/v1/health" || {
  echo "WARN: health check failed — check: docker logs erp-api --tail 80" >&2
  exit 1
}

echo "==> Deploy OK"
