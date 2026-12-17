#!/usr/bin/env bash
# Heal Cloudflare tunnel for public ESS after Coolify redeploys / reboot.
#
# Prefer compose-managed service `cloudflared-ess` (label com.iconnectplus.ess-tunnel=1)
# on the ERP default network. Fallback: host-managed container cloudflared-ess-api + token.
#
# Safe to run repeatedly (cron / systemd / end of /opt/apply-https.sh).
set -euo pipefail

TUNNEL_FALLBACK="${TUNNEL_CONTAINER:-cloudflared-ess-api}"
TUNNEL_LABEL="${TUNNEL_LABEL:-com.iconnectplus.ess-tunnel=1}"
FORBIDDEN_NETS="${FORBIDDEN_NETS:-coolify}"
CURL_IMAGE="${CURL_IMAGE:-curlimages/curl:8.5.0}"
CF_IMAGE="${CF_IMAGE:-cloudflare/cloudflared:2025.2.0}"
TOKEN_FILE="${TOKEN_FILE:-/etc/cloudflared/ess-tunnel.token}"
ERP_NET_FILE="${ERP_NET_FILE:-/etc/cloudflared/ess-erp-net}"
ERP_NET="${ERP_NET:-}"
PUBLIC_API_HEALTH="${PUBLIC_API_HEALTH:-https://ess-api.iconnectplus.in/api/v1/health}"
LOG_TAG="heal-ess-tunnel"

# Set by resolve_tunnel()
TUNNEL=""
COMPOSE_MANAGED=0

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [$LOG_TAG] $*"; }

need_docker() {
  if ! docker info >/dev/null 2>&1; then
    log "ERROR: docker not available"
    exit 1
  fi
}

container_exists() {
  docker ps -a --format '{{.Names}}' | grep -qx "$1"
}

container_running() {
  docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null | grep -qx true
}

joined_networks() {
  docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$1" 2>/dev/null || true
}

resolve_tunnel() {
  local named
  named="$(docker ps -a --filter "label=${TUNNEL_LABEL}" --format '{{.Names}}' | head -1 || true)"
  if [[ -n "$named" ]]; then
    TUNNEL="$named"
    COMPOSE_MANAGED=1
    return 0
  fi
  TUNNEL="$TUNNEL_FALLBACK"
  COMPOSE_MANAGED=0
}

save_token_from_container() {
  local args token next=0
  if [[ -s "$TOKEN_FILE" ]]; then
    return 0
  fi
  if [[ -z "$TUNNEL" ]] || ! container_exists "$TUNNEL"; then
    return 1
  fi
  args="$(docker inspect -f '{{range .Config.Cmd}}{{println .}}{{end}}{{range .Args}}{{println .}}{{end}}' "$TUNNEL" 2>/dev/null || true)"
  token=""
  while IFS= read -r line; do
    if [[ "$next" == "1" ]]; then
      token="$line"
      break
    fi
    if [[ "$line" == "--token" ]]; then
      next=1
    elif [[ "$line" == --token=* ]]; then
      token="${line#--token=}"
      break
    fi
  done <<<"$args"
  if [[ -z "$token" ]]; then
    return 1
  fi
  umask 077
  mkdir -p "$(dirname "$TOKEN_FILE")"
  printf '%s\n' "$token" >"$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
  log "saved tunnel token → $TOKEN_FILE"
}

read_token() {
  if [[ -s "$TOKEN_FILE" ]]; then
    tr -d '\r\n' <"$TOKEN_FILE"
    return 0
  fi
  return 1
}

discover_erp_net() {
  local name nets net cands=""
  if [[ -n "${ERP_NET}" ]]; then
    echo "$ERP_NET"
    return 0
  fi
  if [[ -s "$ERP_NET_FILE" ]]; then
    local cached members
    cached="$(tr -d '\r\n' <"$ERP_NET_FILE")"
    if [[ -n "$cached" ]] && docker network inspect "$cached" >/dev/null 2>&1; then
      members="$(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' "$cached" 2>/dev/null || true)"
      if echo "$members" | grep -qE '(^| )api-' && echo "$members" | grep -qE '(^| )employee-app-'; then
        echo "$cached"
        return 0
      fi
      log "cached ERP net $cached stale — rediscovering"
    fi
  fi

  while IFS= read -r name; do
    [[ -z "$name" ]] && continue
    nets="$(joined_networks "$name")"
    for net in $nets; do
      case " $FORBIDDEN_NETS bridge host none " in
        *" $net "*) continue ;;
      esac
      cands+="$net"$'\n'
    done
  done < <(docker ps --format '{{.Names}}' | grep -E '^(api-|employee-app-)' || true)

  local unique scored best="" best_score=0
  unique="$(printf '%s' "$cands" | awk 'NF' | sort -u)"
  while IFS= read -r net; do
    [[ -z "$net" ]] && continue
    local score=0 members
    members="$(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' "$net" 2>/dev/null || true)"
    echo "$members" | grep -qE '(^| )api-' && score=$((score + 2))
    echo "$members" | grep -qE '(^| )employee-app-' && score=$((score + 2))
    if (( score > best_score )); then
      best_score=$score
      best="$net"
    fi
  done <<<"$unique"

  if [[ -n "$best" && "$best_score" -ge 2 ]]; then
    mkdir -p "$(dirname "$ERP_NET_FILE")"
    printf '%s\n' "$best" >"$ERP_NET_FILE"
    echo "$best"
    return 0
  fi

  if docker network inspect ol4dqgpzjehkaalrxewcpmcd >/dev/null 2>&1; then
    echo "ol4dqgpzjehkaalrxewcpmcd"
    return 0
  fi
  return 1
}

ensure_restart_policy() {
  local policy
  [[ "$COMPOSE_MANAGED" -eq 1 ]] && return 0
  policy="$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$TUNNEL" 2>/dev/null || echo "")"
  if [[ "$policy" != "unless-stopped" && "$policy" != "always" ]]; then
    log "setting restart=unless-stopped on $TUNNEL (was: ${policy:-none})"
    docker update --restart=unless-stopped "$TUNNEL" >/dev/null
  fi
}

recreate_host_tunnel_container() {
  local token net
  if [[ "$COMPOSE_MANAGED" -eq 1 ]]; then
    log "compose-managed tunnel — skip host recreate (Coolify owns lifecycle)"
    docker restart "$TUNNEL" >/dev/null 2>&1 || true
    return 0
  fi
  token="$(read_token || true)"
  if [[ -z "${token:-}" ]]; then
    log "ERROR: no token at $TOKEN_FILE — cannot recreate $TUNNEL"
    return 1
  fi
  net="$(discover_erp_net)" || {
    log "ERROR: could not discover ERP docker network"
    return 1
  }
  log "recreating host tunnel $TUNNEL on network $net"
  docker rm -f "$TUNNEL" >/dev/null 2>&1 || true
  docker pull "$CF_IMAGE" >/dev/null 2>&1 || true
  docker run -d \
    --name "$TUNNEL" \
    --restart unless-stopped \
    --network "$net" \
    --label "$TUNNEL_LABEL" \
    "$CF_IMAGE" \
    tunnel --no-autoupdate run --token "$token" >/dev/null
  sleep 3
}

ensure_tunnel_up() {
  resolve_tunnel
  save_token_from_container || true

  if ! container_exists "$TUNNEL"; then
    if [[ "$COMPOSE_MANAGED" -eq 1 ]]; then
      log "ERROR: labeled tunnel missing — Coolify profile ess-public-tunnel not deployed?"
      return 1
    fi
    log "WARN: $TUNNEL missing — recreating host connector"
    recreate_host_tunnel_container
    resolve_tunnel
    return
  fi

  ensure_restart_policy

  if ! container_running "$TUNNEL"; then
    log "starting $TUNNEL (compose_managed=$COMPOSE_MANAGED)"
    if ! docker start "$TUNNEL" >/dev/null 2>&1; then
      log "WARN: start failed (often stale Docker network after Coolify recreate)"
      if [[ "$COMPOSE_MANAGED" -eq 1 ]]; then
        # Cannot fix compose container networking by docker start — reconnect nets after rm is Coolify's job.
        # Best effort: connect to live ERP net if container object still exists stopped.
        ensure_erp_network || true
        docker start "$TUNNEL" >/dev/null 2>&1 || log "WARN: compose tunnel still won't start — wait for next Coolify recreate of cloudflared-ess"
      else
        recreate_host_tunnel_container
        resolve_tunnel
      fi
    fi
    sleep 2
  fi
}

ensure_erp_network() {
  local nets net
  [[ -z "$TUNNEL" ]] && resolve_tunnel
  net="$(discover_erp_net)" || {
    log "WARN: ERP network not found yet"
    return 1
  }
  nets="$(joined_networks "$TUNNEL")"
  if ! echo " $nets " | grep -q " ${net} "; then
    log "connecting $TUNNEL → $net"
    docker network connect "$net" "$TUNNEL" 2>/dev/null || true
  fi
  for old in $nets; do
    case " $FORBIDDEN_NETS bridge host none $net " in
      *" $old "*) continue ;;
    esac
    if [[ "$old" =~ ^[a-z0-9]{20,}$ ]] && [[ "$old" != "$net" ]]; then
      log "disconnecting $TUNNEL ← stale net $old"
      docker network disconnect "$old" "$TUNNEL" 2>/dev/null || true
    fi
  done
}

detach_forbidden_networks() {
  local net nets
  nets="$(joined_networks "$TUNNEL")"
  for net in $FORBIDDEN_NETS; do
    if echo " $nets " | grep -q " ${net} "; then
      log "disconnecting $TUNNEL ← $net (DNS clash)"
      docker network disconnect "$net" "$TUNNEL" 2>/dev/null || true
    fi
  done
}

probe() {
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
  body_has '_expo|iConnect' "http://employee-app:3001/" || return 1
  return 0
}

public_tunnel_ok() {
  local code body
  code="$(curl -sS -m 12 -o /tmp/ess-public-heal.body -w '%{http_code}' "$PUBLIC_API_HEALTH" 2>/dev/null || echo "000")"
  body="$(cat /tmp/ess-public-heal.body 2>/dev/null || true)"
  if [[ "$code" == "530" ]] || echo "$body" | grep -qiE 'error code: 1033|1033'; then
    return 1
  fi
  [[ "$code" =~ ^(200|401|403|404|405)$ ]]
}

restart_tunnel() {
  log "restarting $TUNNEL"
  docker restart "$TUNNEL" >/dev/null 2>&1 || true
  sleep 3
}

main() {
  need_docker
  resolve_tunnel
  log "target=$TUNNEL compose_managed=$COMPOSE_MANAGED"
  ensure_tunnel_up || true
  ensure_erp_network || true
  detach_forbidden_networks

  local local_ok=0 public_ok=0
  if [[ -n "$TUNNEL" ]] && container_running "$TUNNEL" && health_ok; then
    local_ok=1
  fi
  if public_tunnel_ok; then
    public_ok=1
  fi

  if [[ "$local_ok" -eq 1 && "$public_ok" -eq 1 ]]; then
    log "OK local backends + public tunnel ($PUBLIC_API_HEALTH)"
    exit 0
  fi

  if [[ "$public_ok" -eq 0 ]]; then
    log "WARN public tunnel unhealthy — force repair"
  else
    log "WARN local backends not ready via tunnel net"
  fi

  ensure_erp_network || true
  detach_forbidden_networks
  restart_tunnel
  ensure_erp_network || true
  detach_forbidden_networks
  ensure_restart_policy

  if health_ok && public_tunnel_ok; then
    log "RECOVERED after restart"
    exit 0
  fi

  if [[ "$COMPOSE_MANAGED" -eq 0 ]]; then
    log "WARN recreating host tunnel from $TOKEN_FILE"
    recreate_host_tunnel_container || true
    resolve_tunnel
    ensure_erp_network || true
    detach_forbidden_networks
    sleep 4
  fi

  if public_tunnel_ok; then
    log "RECOVERED public tunnel up"
    health_ok && log "local backends OK" || log "WARN public OK; backends warming"
    exit 0
  fi

  log "ERROR still unhealthy"
  exit 1
}

main "$@"
