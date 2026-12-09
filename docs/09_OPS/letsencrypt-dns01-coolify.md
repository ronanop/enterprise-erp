# Let's Encrypt DNS-01 on Coolify (prod-app)

Trusted TLS for LAN/VPN users of:

- `https://erp.iconnectplus.in`
- `https://api.iconnectplus.in`
- `https://ess.iconnectplus.in`

**Challenge:** Cloudflare DNS-01 (`CF_DNS_API_TOKEN`).  
**Not:** Cloudflare Tunnel, orange-cloud proxy, or HTTP-01.

A records may remain on private `172.16.200.157`. Off-LAN users still need VPN/LAN (or a later tunnel) to reach the VM.

## Operator package

All scripts live in [`scripts/coolify/letsencrypt-dns01/`](../../scripts/coolify/letsencrypt-dns01/README.md).

1. Create Cloudflare token (Zone DNS Edit on `iconnectplus.in`).
2. `sudo bash configure-traefik-dns01.sh` on `172.16.200.157`.
3. Coolify UI: set https domains on web/api/employee-app; resolver `letsencrypt`; redeploy.
4. `sudo bash retire-lan-default-for-iconnectplus.sh` after ACME success.
5. Apply [`app-env-https.env.snippet`](../../scripts/coolify/letsencrypt-dns01/app-env-https.env.snippet); rebuild web.
6. `powershell -File scripts/coolify/letsencrypt-dns01/verify-certs.ps1`

## Why retire `iconnectplus-lan`

Prod currently serves a self-signed cert (`CN=erp-prod.172.16.200.157.sslip.io`) with SANs for `*.iconnectplus.in`. If that file is Traefik **defaultCertificate**, browsers keep seeing self-signed even after Let's Encrypt issues — Chrome/Firefox + HSTS then block access.

## Related

- [`prod-coolify-env.md`](./prod-coolify-env.md) — env values and LAN cert history
- [`coolify-deploy.md`](./coolify-deploy.md) — compose deploy layout
