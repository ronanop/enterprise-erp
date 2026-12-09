#!/usr/bin/env bash
# Configure Coolify Traefik ACME resolver for Cloudflare DNS-01.
# Run on Coolify host (prod-app) as root.
set -euo pipefail

PROXY_DIR="${COOLIFY_PROXY_DIR:-/data/coolify/proxy}"
SECRETS_FILE="${CF_SECRETS_FILE:-/etc/coolify-secrets/cloudflare-dns.env}"
ACME_EMAIL="${ACME_EMAIL:-erp@iconnectplus.in}"
MARKER_BEGIN="# BEGIN iconnectplus-letsencrypt-dns01"
MARKER_END="# END iconnectplus-letsencrypt-dns01"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

if [[ -z "${CF_DNS_API_TOKEN:-}" ]]; then
  if [[ -f "$SECRETS_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$SECRETS_FILE"
  fi
fi

if [[ -z "${CF_DNS_API_TOKEN:-}" ]]; then
  echo "CF_DNS_API_TOKEN is required." >&2
  echo "Export it or put it in $SECRETS_FILE" >&2
  exit 1
fi

if [[ ! -d "$PROXY_DIR" ]]; then
  echo "Coolify proxy dir not found: $PROXY_DIR" >&2
  exit 1
fi

mkdir -p /etc/coolify-secrets
umask 077
printf 'CF_DNS_API_TOKEN=%s\n' "$CF_DNS_API_TOKEN" >"$SECRETS_FILE"
chmod 600 "$SECRETS_FILE"
echo "Wrote $SECRETS_FILE"

# Persist token for the coolify-proxy container env file Coolify uses.
ENV_FILE="$PROXY_DIR/.env"
touch "$ENV_FILE"
if grep -q '^CF_DNS_API_TOKEN=' "$ENV_FILE" 2>/dev/null; then
  sed -i "s|^CF_DNS_API_TOKEN=.*|CF_DNS_API_TOKEN=${CF_DNS_API_TOKEN}|" "$ENV_FILE"
else
  printf '\nCF_DNS_API_TOKEN=%s\n' "$CF_DNS_API_TOKEN" >>"$ENV_FILE"
fi
echo "Updated $ENV_FILE"

# Traefik static config — Coolify often stores this as docker-compose command args
# and/or a generated traefik file. We drop a dynamic ACME overlay Coolify will load
# if the proxy watches /traefik/dynamic (standard Coolify layout uses /data/coolify/proxy).
DYNAMIC_DIR="$PROXY_DIR/dynamic"
mkdir -p "$DYNAMIC_DIR"

# Prefer patching the Coolify-managed traefik.yml when present.
TRAEFIK_YML=""
for candidate in \
  "$PROXY_DIR/traefik.yml" \
  "$PROXY_DIR/config/traefik.yml" \
  "$PROXY_DIR/traefik/traefik.yml"
do
  if [[ -f "$candidate" ]]; then
    TRAEFIK_YML="$candidate"
    break
  fi
done

ACME_FRAGMENT=$(cat <<EOF
${MARKER_BEGIN}
# Cloudflare DNS-01 for erp/api/ess.iconnectplus.in — managed by configure-traefik-dns01.sh
certificatesResolvers:
  letsencrypt:
    acme:
      email: ${ACME_EMAIL}
      storage: /traefik/acme.json
      dnsChallenge:
        provider: cloudflare
        resolvers:
          - "1.1.1.1:53"
          - "8.8.8.8:53"
${MARKER_END}
EOF
)

if [[ -n "$TRAEFIK_YML" ]]; then
  echo "Found Traefik static config: $TRAEFIK_YML"
  cp -a "$TRAEFIK_YML" "${TRAEFIK_YML}.bak.$(date +%Y%m%d%H%M%S)"
  # Remove previous managed block if any
  if grep -q "$MARKER_BEGIN" "$TRAEFIK_YML"; then
    sed -i "/$MARKER_BEGIN/,/$MARKER_END/d" "$TRAEFIK_YML"
  fi
  # If letsencrypt already exists as httpChallenge, rewrite to dnsChallenge via overlay file instead.
  printf '%s\n' "$ACME_FRAGMENT" >"$DYNAMIC_DIR/zz-letsencrypt-dns01-cloudflare.yml"
  echo "Wrote DNS-01 overlay (static YAML merge is Coolify-version dependent):"
  echo "  $DYNAMIC_DIR/zz-letsencrypt-dns01-cloudflare.yml"
else
  printf '%s\n' "$ACME_FRAGMENT" >"$DYNAMIC_DIR/zz-letsencrypt-dns01-cloudflare.yml"
  echo "No traefik.yml found; wrote overlay only:"
  echo "  $DYNAMIC_DIR/zz-letsencrypt-dns01-cloudflare.yml"
fi

# Coolify docker-compose for proxy — inject CF token into environment if compose exists.
COMPOSE=""
for candidate in "$PROXY_DIR/docker-compose.yml" "$PROXY_DIR/docker-compose.yaml"; do
  if [[ -f "$candidate" ]]; then
    COMPOSE="$candidate"
    break
  fi
done

if [[ -n "$COMPOSE" ]]; then
  echo "Proxy compose: $COMPOSE"
  if ! grep -q 'CF_DNS_API_TOKEN' "$COMPOSE"; then
    echo "NOTE: Ensure coolify-proxy service environment includes CF_DNS_API_TOKEN."
    echo "      Coolify UI → Servers → Proxy often regenerates compose; prefer setting the"
    echo "      token in Coolify Proxy environment so regenerations keep it."
  fi
fi

# Restart proxy container if present
PROXY_CID="$(docker ps -aq --filter name=coolify-proxy | head -n1 || true)"
if [[ -n "$PROXY_CID" ]]; then
  echo "Restarting coolify-proxy ($PROXY_CID)…"
  docker restart "$PROXY_CID" >/dev/null
  sleep 3
  docker logs --tail 40 "$PROXY_CID" 2>&1 | tail -n 40 || true
else
  echo "coolify-proxy container not found — restart Proxy from Coolify UI."
fi

cat <<'MSG'

Next (Coolify UI):
  1) Servers → this server → Proxy → confirm certificate resolver = letsencrypt
  2) Set Proxy env CF_DNS_API_TOKEN (same value) so Coolify regenerations keep DNS-01
  3) App domains:
       https://erp.iconnectplus.in  (web)
       https://api.iconnectplus.in  (api)
       https://ess.iconnectplus.in  (employee-app)
  4) Redeploy → wait for ACME
  5) sudo bash retire-lan-default-for-iconnectplus.sh

MSG
