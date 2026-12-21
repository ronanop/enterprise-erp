#!/usr/bin/env bash
# One-time prod cutover: stop host-managed cloudflared so Coolify compose owns the tunnel.
# Run on prod-app AFTER Coolify has:
#   COMPOSE_PROFILES=ess-public-tunnel
#   CLOUDFLARE_TUNNEL_TOKEN=<same token as /etc/cloudflared/ess-tunnel.token>
# and AFTER a successful deploy that started labeled cloudflared-ess-*.
#
# NEVER run on test-app.
set -euo pipefail

echo "=== migrate ESS tunnel → Coolify compose ==="
hostname
ip -4 -o addr show | awk '{print $2,$4}' | head -5

LABELED="$(docker ps --filter label=com.iconnectplus.ess-tunnel=1 --format '{{.Names}} {{.Status}}' || true)"
if [[ -z "$LABELED" ]]; then
  echo "ERROR: no running compose tunnel (label com.iconnectplus.ess-tunnel=1)."
  echo "Deploy Coolify with COMPOSE_PROFILES=ess-public-tunnel + CLOUDFLARE_TUNNEL_TOKEN first."
  exit 1
fi
echo "Compose tunnel OK:"
echo "$LABELED"

if docker ps -a --format '{{.Names}}' | grep -qx cloudflared-ess-api; then
  echo "Stopping/removing host-managed cloudflared-ess-api (avoid dual connector)"
  docker update --restart=no cloudflared-ess-api >/dev/null 2>&1 || true
  docker rm -f cloudflared-ess-api
fi

# Keep token for heal fallback
if [[ ! -s /etc/cloudflared/ess-tunnel.token ]]; then
  echo "WARN: /etc/cloudflared/ess-tunnel.token missing — heal host-fallback disabled"
else
  echo "token file present (heal fallback OK)"
fi

sleep 3
curl -sS -m 15 -o /tmp/mig-h.out -w "ess-api HTTP %{http_code}\n" https://ess-api.iconnectplus.in/api/v1/health
cat /tmp/mig-h.out; echo
echo "DONE — only ONE connector should show in Cloudflare Zero Trust for this tunnel"
