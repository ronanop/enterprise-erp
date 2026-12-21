#!/usr/bin/env bash
# Install on test-app ONLY (172.16.200.154). Do not run on prod-app.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

install -m 0755 "$ROOT/block-ess-tunnel-on-test.sh" /opt/block-ess-tunnel-on-test.sh
install -m 0644 "$ROOT/block-ess-tunnel-on-test.service" /etc/systemd/system/block-ess-tunnel-on-test.service
install -m 0644 "$ROOT/block-ess-tunnel-on-test.timer" /etc/systemd/system/block-ess-tunnel-on-test.timer

systemctl daemon-reload
systemctl enable --now block-ess-tunnel-on-test.timer
systemctl start block-ess-tunnel-on-test.service || true
echo "Installed block-ess-tunnel-on-test.timer on $(hostname)"
