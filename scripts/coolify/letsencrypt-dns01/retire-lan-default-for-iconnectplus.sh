#!/usr/bin/env bash
# Stop iconnectplus-lan self-signed cert from being Traefik's defaultCertificate
# for *.iconnectplus.in. Keep sslip.io LAN HTTPS working.
# Run on Coolify host as root AFTER Let's Encrypt certs are issued.
set -euo pipefail

PROXY_DIR="${COOLIFY_PROXY_DIR:-/data/coolify/proxy}"
DYNAMIC_DIR="$PROXY_DIR/dynamic"
CERTS_DIR="$PROXY_DIR/certs"
STAMP="$(date +%Y%m%d%H%M%S)"
BACKUP_DIR="$PROXY_DIR/backup-lan-default-$STAMP"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

shopt -s nullglob
LAN_YAMLS=(
  "$DYNAMIC_DIR"/iconnectplus-lan*.yaml
  "$DYNAMIC_DIR"/iconnectplus-lan*.yml
  "$DYNAMIC_DIR"/*iconnectplus*lan*.yaml
  "$DYNAMIC_DIR"/*iconnectplus*lan*.yml
)

if [[ ${#LAN_YAMLS[@]} -eq 0 ]]; then
  echo "No iconnectplus-lan dynamic YAML under $DYNAMIC_DIR"
  echo "Listing dynamic dir:"
  ls -la "$DYNAMIC_DIR" 2>/dev/null || true
else
  for f in "${LAN_YAMLS[@]}"; do
    echo "Found: $f"
    cp -a "$f" "$BACKUP_DIR/"
    # Disable defaultCertificate blocks that pin the LAN cert globally.
    # Prefer renaming the file so Traefik stops loading it; sslip routes that
    # reference the file cert explicitly can be re-added narrowly below.
    mv "$f" "${f}.disabled.$STAMP"
    echo "Disabled → ${f}.disabled.$STAMP"
  done
fi

# Narrow replacement: TLS cert for sslip.io only (optional; skips if cert files missing).
CRT=""
KEY=""
for c in "$CERTS_DIR"/iconnectplus-lan.crt "$CERTS_DIR"/iconnectplus-lan.pem "$CERTS_DIR"/lan.crt; do
  [[ -f "$c" ]] && CRT="$c" && break
done
for k in "$CERTS_DIR"/iconnectplus-lan.key "$CERTS_DIR"/lan.key; do
  [[ -f "$k" ]] && KEY="$k" && break
done

if [[ -n "$CRT" && -n "$KEY" ]]; then
  cat >"$DYNAMIC_DIR/sslip-lan-tls-only.yml" <<EOF
# Managed by retire-lan-default-for-iconnectplus.sh — sslip.io only, NOT default store.
tls:
  certificates:
    - certFile: ${CRT}
      keyFile: ${KEY}
      stores:
        - default
# Intentionally NO tls.stores.default.defaultCertificate here.
# Let's Encrypt (certresolver=letsencrypt) must win for erp/api/ess.iconnectplus.in.
EOF
  echo "Wrote $DYNAMIC_DIR/sslip-lan-tls-only.yml (certs available, not forced as defaultCertificate)"
else
  echo "LAN cert files not found under $CERTS_DIR — skipped sslip helper overlay."
fi

# Soften apply-https.sh so it does not re-pin LAN default for iconnectplus hosts.
if [[ -f /opt/apply-https.sh ]]; then
  cp -a /opt/apply-https.sh "$BACKUP_DIR/apply-https.sh"
  if grep -q 'defaultCertificate\|iconnectplus-lan' /opt/apply-https.sh; then
    echo "WARNING: /opt/apply-https.sh references LAN default cert."
    echo "  Backup at $BACKUP_DIR/apply-https.sh"
    echo "  Edit it so it does not restore tls.stores.default.defaultCertificate for *.iconnectplus.in"
  fi
fi

PROXY_CID="$(docker ps -aq --filter name=coolify-proxy | head -n1 || true)"
if [[ -n "$PROXY_CID" ]]; then
  echo "Restarting coolify-proxy…"
  docker restart "$PROXY_CID" >/dev/null
  sleep 2
else
  echo "Restart Coolify proxy from the UI."
fi

echo "Done. Verify: openssl s_client -connect erp.iconnectplus.in:443 -servername erp.iconnectplus.in </dev/null 2>/dev/null | openssl x509 -noout -issuer -subject"
