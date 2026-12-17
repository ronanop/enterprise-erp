#!/usr/bin/env bash
# Watch Docker events and re-heal ESS Cloudflare tunnel immediately after Coolify activity.
set -euo pipefail

HEAL="${HEAL_BIN:-/opt/heal-ess-tunnel.sh}"
DEBOUNCE_SEC="${DEBOUNCE_SEC:-3}"
LOCK_DIR="${LOCK_DIR:-/run/heal-ess-tunnel-watch.lock}"

should_heal_name() {
  case "$1" in
    cloudflared-ess-api|cloudflared-ess-*|*cloudflared-ess*) return 0 ;;
    api-*|*-api-*|api) return 0 ;;
    employee-app-*|*employee-app*|employee-app) return 0 ;;
    *) return 1 ;;
  esac
}

run_heal_debounced() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
    sleep "$DEBOUNCE_SEC"
    "$HEAL" || true
    rmdir "$LOCK_DIR" 2>/dev/null || true
    trap - EXIT
  fi
}

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [heal-ess-tunnel-watch] listening (containers + networks)"

# Container lifecycle (Coolify recreate) + network create/connect/destroy
docker events \
  --filter type=container \
  --filter type=network \
  --filter event=start \
  --filter event=die \
  --filter event=destroy \
  --filter event=create \
  --filter event=connect \
  --filter event=disconnect \
  --format '{{.Type}} {{.Action}} {{.Actor.Attributes.name}}' \
| while read -r dtype daction dname; do
    [[ -z "${dtype:-}" ]] && continue
    if [[ "$dtype" == "network" ]]; then
      case "$dname" in
        coolify|bridge|host|none) continue ;;
      esac
      echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [heal-ess-tunnel-watch] network $daction name=$dname → heal"
      run_heal_debounced &
      continue
    fi
    if should_heal_name "$dname"; then
      echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [heal-ess-tunnel-watch] container $daction name=$dname → heal"
      run_heal_debounced &
    fi
  done
