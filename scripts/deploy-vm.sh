#!/usr/bin/env sh
# Deploy ERP app stack on the VM after CI has built/pushed registry images.
# Keeps infra volumes and .env.vm intact. Expects host docker via docker.sock.
#
# Required env (usually from GitLab CI):
#   CI_REGISTRY, CI_REGISTRY_USER, CI_REGISTRY_PASSWORD, CI_REGISTRY_IMAGE
#   CI_COMMIT_SHORT_SHA
# Optional:
#   ERP_DEPLOY_PATH     (default: /home/email-int/enterprise-erp)
#   COMPOSE_PROJECT_NAME (default: erp-mainvm)
#   CI_PROJECT_DIR      (GitLab checkout — preferred sync source; no git remotes needed)

set -eu

DEPLOY_PATH="${ERP_DEPLOY_PATH:-/home/email-int/enterprise-erp}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-erp-mainvm}"

API_IMAGE="${CI_REGISTRY_IMAGE}/api:${CI_COMMIT_SHORT_SHA}"
WEB_IMAGE="${CI_REGISTRY_IMAGE}/web:${CI_COMMIT_SHORT_SHA}"

echo "==> Deploy path: ${DEPLOY_PATH}"
echo "==> Project: ${COMPOSE_PROJECT_NAME}"
echo "==> Images: ${API_IMAGE} | ${WEB_IMAGE}"

if [ ! -d "${DEPLOY_PATH}" ]; then
  echo "ERROR: deploy path missing: ${DEPLOY_PATH}" >&2
  exit 1
fi

if [ ! -f "${DEPLOY_PATH}/.env.vm" ]; then
  echo "ERROR: ${DEPLOY_PATH}/.env.vm missing — create it before deploy." >&2
  exit 1
fi

sync_from_ci() {
  src="${CI_PROJECT_DIR}"
  echo "==> Syncing compose assets from CI checkout (${src})"
  cp -f "${src}/docker-compose.app.yml" "${DEPLOY_PATH}/docker-compose.app.yml"
  cp -f "${src}/docker-compose.infra.yml" "${DEPLOY_PATH}/docker-compose.infra.yml"
  mkdir -p "${DEPLOY_PATH}/docker/nginx"
  if [ -d "${src}/docker/nginx" ]; then
    # Preserve host-generated TLS certs; refresh conf and other tracked assets.
    for item in "${src}/docker/nginx/"*; do
      base=$(basename "${item}")
      case "${base}" in
        certs) continue ;;
        *)
          if [ -d "${item}" ]; then
            mkdir -p "${DEPLOY_PATH}/docker/nginx/${base}"
            cp -a "${item}/." "${DEPLOY_PATH}/docker/nginx/${base}/"
          else
            cp -f "${item}" "${DEPLOY_PATH}/docker/nginx/${base}"
          fi
          ;;
      esac
    done
  fi
}

sync_from_git() {
  cd "${DEPLOY_PATH}"
  REMOTE="${ERP_GIT_REMOTE:-}"
  if [ -z "${REMOTE}" ]; then
    for candidate in erp gitlab origin; do
      if git remote get-url "${candidate}" >/dev/null 2>&1; then
        REMOTE="${candidate}"
        break
      fi
    done
  fi
  if [ -z "${REMOTE}" ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    REMOTE=$(git remote | head -n 1 || true)
  fi
  if [ -z "${REMOTE}" ]; then
    echo "ERROR: no CI_PROJECT_DIR and no git remote in ${DEPLOY_PATH}." >&2
    exit 1
  fi
  echo "==> Updating git checkout via ${REMOTE} → ${CI_COMMIT_SHA:-${CI_COMMIT_REF_NAME}}"
  git fetch "${REMOTE}" "${CI_COMMIT_REF_NAME}"
  git fetch "${REMOTE}" "${CI_COMMIT_SHA}" 2>/dev/null || true
  git checkout -f "${CI_COMMIT_SHA}"
}

if [ -n "${CI_PROJECT_DIR:-}" ] && [ -f "${CI_PROJECT_DIR}/docker-compose.app.yml" ]; then
  sync_from_ci
elif [ -n "${CI_COMMIT_SHA:-}" ]; then
  sync_from_git
else
  echo "==> No CI checkout/SHA — using existing files in ${DEPLOY_PATH}"
fi

cd "${DEPLOY_PATH}"

# compose.app.yml reads env_file: .env
cp -f .env.vm .env

echo "==> Registry login"
echo "${CI_REGISTRY_PASSWORD}" | docker login -u "${CI_REGISTRY_USER}" --password-stdin "${CI_REGISTRY}"

echo "==> Pull + retag CI images as compose local tags"
docker pull "${API_IMAGE}"
docker pull "${WEB_IMAGE}"
docker tag "${API_IMAGE}" enterprise-erp-api:local
docker tag "${WEB_IMAGE}" enterprise-erp-web:local

echo "==> Infra up"
docker compose -f docker-compose.infra.yml --env-file .env.vm up -d

echo "==> App up (pre-built local tags; no rebuild)"
docker compose -f docker-compose.app.yml --env-file .env.vm up -d --no-build \
  api web celery-worker nginx

echo "==> Status"
docker compose -f docker-compose.app.yml --env-file .env.vm ps
docker compose -f docker-compose.infra.yml --env-file .env.vm ps

echo "==> Health (via api container — job network ≠ host published ports)"
sleep 5
docker exec erp-api wget -qO- "http://127.0.0.1:8000/api/v1/health" \
  || docker exec erp-api curl -fsS "http://127.0.0.1:8000/api/v1/health" \
  || {
    echo "WARN: health check failed — check: docker logs erp-api --tail 80" >&2
    exit 1
  }

echo ""
echo "==> Deploy OK"
