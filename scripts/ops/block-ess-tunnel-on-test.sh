#!/usr/bin/env bash
# Keep a SECOND Cloudflare ESS connector from coming up on test-app.
# Same tunnel token + two connectors → CF load-balances → intermittent 502/1033 / wrong UI.
# Install on 172.16.200.154 only (NOT prod-app).
set -euo pipefail

TUNNEL="${TUNNEL_CONTAINER:-cloudflared-ess-api}"
# Renamed leftovers from 2026-12-16 incident
ALIASES="${TUNNEL_ALIASES:-cloudflared-ess-api cloudflared-ess-api.disabled cloudflared-ess-api.bak}"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [block-ess-tunnel-on-test] $*"; }

for name in $ALIASES; do
  if docker ps -a --format '{{.Names}}' | grep -qx "$name"; then
    if docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null | grep -qx true; then
      log "stopping $name"
      docker stop "$name" >/dev/null || true
    fi
    docker update --restart=no "$name" >/dev/null 2>&1 || true
  fi
done

log "OK — no ESS tunnel connector should run on this host"
