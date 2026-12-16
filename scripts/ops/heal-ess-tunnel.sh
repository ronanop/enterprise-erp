#!/usr/bin/env bash
# Heal Cloudflare tunnel for public ESS after Coolify redeploys.
#
# Root causes (both bite after Coolify redeploys / stack moves):
# 1) `cloudflared-ess-api` lives outside ERP compose — can leave ERP Docker net
#    or get attached to `coolify` (short DNS `api`/`web` clash) → 502 / wrong UI.
# 2) A SECOND connector (historically test-app 172.16.200.154) with the same
#    tunnel token load-balances at Cloudflare → old Next "Employee Portal" on
#    ess + ess-api 502. Only ONE connector may run (prod-app 157).
#
# Safe to run repeatedly (cron / systemd / end of /opt/apply-https.sh).
set -euo pipefail

ERP_NET="${ERP_NET:-ol4dqgpzjehkaalrxewcpmcd}"
TUNNEL="${TUNNEL_CONTAINER:-cloudflared-ess-api}"
FORBIDDEN_NETS="${FORBIDDEN_NETS:-coolify}"
CURL_IMAGE="${CURL_IMAGE:-curlimages/curl:8.5.0}"
LOG_TAG="heal-ess-tunnel"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [$LOG_TAG] $*"; }

need_docker() {
  if ! docker info >/dev/null 2>&1; then
    log "ERROR: docker not available"
    exit 1
  fi
}

container_running() {
  docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null | grep -qx true
}

ensure_tunnel_up() {
  if ! docker ps -a --format '{{.Names}}' | grep -qx "$TUNNEL"; then
    log "ERROR: container $TUNNEL not found"
    exit 1
  fi
  if ! container_running "$TUNNEL"; then
    log "starting $TUNNEL"
    docker start "$TUNNEL" >/dev/null
    sleep 2
  fi
}

joined_networks() {
  docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$TUNNEL" 2>/dev/null || true
}

ensure_erp_network() {
  local nets
  nets="$(joined_networks)"
  if ! echo " $nets " | grep -q " ${ERP_NET} "; then
    log "connecting $TUNNEL → $ERP_NET"
    docker network connect "$ERP_NET" "$TUNNEL" 2>/dev/null || true
  fi
}

detach_forbidden_networks() {
  local net nets
  nets="$(joined_networks)"
  for net in $FORBIDDEN_NETS; do
    if echo " $nets " | grep -q " ${net} "; then
      log "disconnecting $TUNNEL ← $net (avoids DNS clash)"
      docker network disconnect "$net" "$TUNNEL" 2>/dev/null || true
    fi
  done
}

probe() {
  # Run curl in the tunnel's network namespace so we test the same DNS cloudflared uses.
  local url="$1"
  docker run --rm --network "container:${TUNNEL}" "$CURL_IMAGE" \
    -sS -m 8 -o /tmp/heal-body -w '%{http_code}' "$url" 2>/dev/null \
    || echo "000"
}

body_has() {
  local pat="$1"
  docker run --rm --network "container:${TUNNEL}" "$CURL_IMAGE" \
    -sS -m 8 "$2" 2>/dev/null | grep -qE "$pat"
}

health_ok() {
  local code
  code="$(probe "http://api:8000/api/v1/health")"
  [[ "$code" == "200" ]] || return 1
  code="$(probe "http://employee-app:3001/")"
  [[ "$code" == "200" ]] || return 1
  # Expo PWA marker — reject accidental Next/admin mix on this origin
  body_has '_expo|iConnect' "http://employee-app:3001/" || return 1
  return 0
}

restart_tunnel() {
  log "restarting $TUNNEL"
  docker restart "$TUNNEL" >/dev/null
  sleep 4
}

main() {
  need_docker
  ensure_tunnel_up
  ensure_erp_network
  detach_forbidden_networks

  if health_ok; then
    log "OK api+employee-app via $TUNNEL (ERP net $ERP_NET)"
    exit 0
  fi

  log "WARN unhealthy — re-join + restart"
  ensure_erp_network
  detach_forbidden_networks
  restart_tunnel
  ensure_erp_network
  detach_forbidden_networks

  if health_ok; then
    log "RECOVERED after restart"
    exit 0
  fi

  log "ERROR still unhealthy (check Coolify employee-app/api + CF ingress)"
  exit 1
}

main "$@"
