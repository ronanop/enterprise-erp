#!/usr/bin/env bash
# Install permanent ESS Cloudflare tunnel auto-heal onto prod-app (run as root).
#
# Makes tunnel survive:
#   - VM reboot
#   - Coolify redeploy / container recreate
#   - accidental docker stop / missing restart policy
#   - pruned tunnel container (recreates from /etc/cloudflared/ess-tunnel.token)
#
# Usage (on prod-app 172.16.200.157):
#   sudo bash scripts/ops/install-heal-ess-tunnel.sh
#   # if token file missing and container gone:
#   sudo bash scripts/ops/install-heal-ess-tunnel.sh --token 'eyJ...'
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
TOKEN_FILE=/etc/cloudflared/ess-tunnel.token
TUNNEL="${TUNNEL_CONTAINER:-cloudflared-ess-api}"

TOKEN_ARG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --token)
      TOKEN_ARG="${2:-}"
      shift 2
      ;;
    --token=*)
      TOKEN_ARG="${1#--token=}"
      shift
      ;;
    *)
      echo "Unknown arg: $1" >&2
      exit 2
      ;;
  esac
done

install -m 0755 "$ROOT/heal-ess-tunnel.sh" /opt/heal-ess-tunnel.sh
install -m 0755 "$ROOT/heal-ess-tunnel-watch.sh" /opt/heal-ess-tunnel-watch.sh
install -m 0644 "$ROOT/heal-ess-tunnel.service" /etc/systemd/system/heal-ess-tunnel.service
install -m 0644 "$ROOT/heal-ess-tunnel.timer" /etc/systemd/system/heal-ess-tunnel.timer
install -m 0644 "$ROOT/heal-ess-tunnel-watch.service" /etc/systemd/system/heal-ess-tunnel-watch.service
install -m 0644 "$ROOT/ess-tunnel-boot.service" /etc/systemd/system/ess-tunnel-boot.service

mkdir -p /etc/cloudflared
chmod 755 /etc/cloudflared

if [[ -n "$TOKEN_ARG" ]]; then
  umask 077
  printf '%s\n' "$TOKEN_ARG" >"$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
  echo "Wrote $TOKEN_FILE"
fi

# Capture token from a live/stopped container so future recreates work without --token.
if [[ ! -s "$TOKEN_FILE" ]] && docker ps -a --format '{{.Names}}' | grep -qx "$TUNNEL"; then
  /opt/heal-ess-tunnel.sh >/tmp/heal-ess-install.log 2>&1 || true
fi

if [[ ! -s "$TOKEN_FILE" ]]; then
  cat >&2 <<EOF
ERROR: missing $TOKEN_FILE
  1) Prefer: re-run with --token from Cloudflare Zero Trust → Networks → Tunnels
     sudo bash $ROOT/install-heal-ess-tunnel.sh --token 'eyJ...'
  2) Or start/create $TUNNEL once, then re-run this installer (it will scrape the token).
EOF
  exit 1
fi

# Hard guarantee: restart policy survives reboot even before first heal tick.
if docker ps -a --format '{{.Names}}' | grep -qx "$TUNNEL"; then
  docker update --restart=unless-stopped "$TUNNEL" >/dev/null || true
else
  echo "Container $TUNNEL missing — heal will recreate it from token on first run"
fi

# Hook into LAN HTTPS refresh (runs after Coolify recreate)
if [[ -f /opt/apply-https.sh ]] && ! grep -q 'heal-ess-tunnel' /opt/apply-https.sh; then
  printf '\n# ESS public tunnel (Cloudflare) — re-join ERP network after recreate\n/opt/heal-ess-tunnel.sh || true\n' >> /opt/apply-https.sh
fi

cat > /etc/cloudflared/README-ERP.txt <<'EOF'
iConnect Plus ESS tunnel (PROD)
Container: cloudflared-ess-api
Restart policy: unless-stopped (required)
Token file: /etc/cloudflared/ess-tunnel.token   (chmod 600; used to recreate after prune)
ERP network cache: /etc/cloudflared/ess-erp-net (auto-discovered; do not hand-edit unless needed)

Public hostnames (Cloudflare Zero Trust ingress):
  ess-api.iconnectplus.in → http://api:8000
  ess.iconnectplus.in     → http://employee-app:3001   (Expo RN PWA — NOT web:3000)

Do NOT attach this container to the coolify network (DNS name clash).
Do NOT run a second connector on test-app (172.16.200.154).

Auto-heal stack:
  /opt/heal-ess-tunnel.sh
  ess-tunnel-boot.service          (after reboot)
  heal-ess-tunnel.timer            (every ~45s)
  heal-ess-tunnel-watch.service    (Coolify start/die events)
  /opt/apply-https.sh hook
EOF

systemctl daemon-reload
systemctl enable --now heal-ess-tunnel.timer
systemctl enable --now heal-ess-tunnel-watch.service
systemctl enable --now ess-tunnel-boot.service
systemctl start heal-ess-tunnel.service || true

echo "Installed: boot + timer + docker-event watch + /opt/heal-ess-tunnel.sh"
systemctl is-enabled ess-tunnel-boot.service heal-ess-tunnel.timer heal-ess-tunnel-watch.service || true
systemctl is-active heal-ess-tunnel.timer heal-ess-tunnel-watch.service || true

echo "Running heal now..."
/opt/heal-ess-tunnel.sh || true

echo "Public probe:"
curl -sS -m 15 -o /tmp/ess-api-health.out -w "ess-api health HTTP %{http_code}\n" \
  https://ess-api.iconnectplus.in/api/v1/health || true
head -c 200 /tmp/ess-api-health.out 2>/dev/null; echo
