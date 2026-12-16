#!/usr/bin/env bash
# Install heal-ess-tunnel onto prod-app (run as root on the VM).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

install -m 0755 "$ROOT/heal-ess-tunnel.sh" /opt/heal-ess-tunnel.sh
install -m 0644 "$ROOT/heal-ess-tunnel.service" /etc/systemd/system/heal-ess-tunnel.service
install -m 0644 "$ROOT/heal-ess-tunnel.timer" /etc/systemd/system/heal-ess-tunnel.timer
install -m 0644 "$ROOT/heal-ess-tunnel-watch.service" /etc/systemd/system/heal-ess-tunnel-watch.service

# Hook into LAN HTTPS refresh (runs after Coolify recreate)
if [[ -f /opt/apply-https.sh ]] && ! grep -q 'heal-ess-tunnel' /opt/apply-https.sh; then
  printf '\n# ESS public tunnel (Cloudflare) — re-join ERP network after recreate\n/opt/heal-ess-tunnel.sh || true\n' >> /opt/apply-https.sh
fi

# Keep README accurate
mkdir -p /etc/cloudflared
cat > /etc/cloudflared/README-ERP.txt <<'EOF'
iConnect Plus ESS tunnel (PROD)
Container: cloudflared-ess-api
Docker network (only): ol4dqgpzjehkaalrxewcpmcd
Public hostnames (Cloudflare Zero Trust ingress):
  ess-api.iconnectplus.in → http://api:8000
  ess.iconnectplus.in     → http://employee-app:3001   (Expo RN PWA — NOT web:3000)
Do NOT attach this container to the coolify network (DNS name clash).
Auto-heal: /opt/heal-ess-tunnel.sh + systemd timer/watch
EOF

systemctl daemon-reload
systemctl enable --now heal-ess-tunnel.timer
systemctl enable --now heal-ess-tunnel-watch.service
systemctl start heal-ess-tunnel.service || true

echo "Installed: timer + docker-event watch + /opt/heal-ess-tunnel.sh"
systemctl is-active heal-ess-tunnel.timer heal-ess-tunnel-watch.service
