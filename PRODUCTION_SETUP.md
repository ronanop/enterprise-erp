# Production setup notes (iConnect Plus)

**Purpose:** Reference for Zoho CRM import and ops.  
**Import policy (2026-12-03):** Zoho import runs **locally first** (Docker Postgres/MinIO on this machine). Prod is **not** written until local import is approved.

Related: [`ZOHO_CRM_IMPORT_PLAN.md`](./ZOHO_CRM_IMPORT_PLAN.md), [`docs/09_OPS/prod-app-lan-https-inventory.md`](./docs/09_OPS/prod-app-lan-https-inventory.md).  
**Secrets:** [`.env.production.credentials`](./.env.production.credentials) (gitignored — do not commit).

---

## Hosts (LAN)

| Role | IP / host | Notes |
|------|-----------|--------|
| Coolify / Traefik / ERP app VM | `172.16.200.157` (`prod-app`) | Coolify UI `http://172.16.200.157:8000` |
| Postgres (prod) | `172.16.200.159:5432` | DB `erp`, user `erp-postgres` |
| MinIO (prod) | `172.16.200.158:9000` | Bucket `cache-erp-bucket` |
| Local Docker (import target) | Postgres `localhost:5433`, MinIO `localhost:9000` | Used for Zoho dry-run / import |

---

## Public / LAN URLs

| Service | URL | TLS |
|---------|-----|-----|
| ERP web (preferred LAN) | `https://erp.iconnectplus.in` | Let's Encrypt (DNS-01) |
| ERP API | `https://api.iconnectplus.in` | Let's Encrypt (DNS-01) |
| ERP web (sslip fallback) | `https://erp-prod.172.16.200.157.sslip.io` | LAN self-signed |
| API (sslip fallback) | `https://api-prod.172.16.200.157.sslip.io` | LAN self-signed |
| ESS PWA (Cloudflare) | `https://ess.iconnectplus.in` | CF / tunnel edge |
| ESS API (tunnel) | `https://ess-api.iconnectplus.in` | Cloudflare Tunnel → ERP api |

DNS: `erp` / `api` → `172.16.200.157` (grey cloud). `ess` / `ess-api` → Cloudflare tunnel CNAME (orange).

---

## Coolify on prod-app

- Two stacks on same VM:
  - **ERP** UUID prefix `ol4dqgpzjehkaalrxewcpmcd` (web, api, employee-app, redis, rabbitmq, celery)
  - **HRMS** UUID prefix `fljaifvk1vcmzxbmizfbgy1y`
- Traefik: `coolify-proxy` — ACME **Cloudflare DNS-01**; sslip uses `sslip-only` cert
- Helper: `/opt/apply-https.sh` (refreshes file routes + joins Traefik to ERP docker network)
- Tunnel container: `cloudflared-ess-api` on **prod-app only** (public `ess` + `ess-api`)
- Tunnel must stay on ERP Docker network only (auto-discovered; never `coolify` — DNS clash)
- Restart policy **must** be `unless-stopped`; token persisted at `/etc/cloudflared/ess-tunnel.token` for recreate-after-prune
- **Never** run a second connector (test-app `172.16.200.154` must stay stopped — CF load-balances / Error 1033)
- **Fail-proof:** put tunnel **inside** Coolify compose (`cloudflared-ess`, profile `ess-public-tunnel`) so redeploy cannot leave a stale network — see `docs/09_OPS/ess-tunnel-autoheal.md`
  - Prod Coolify env: `COMPOSE_PROFILES=ess-public-tunnel` + `CLOUDFLARE_TUNNEL_TOKEN`
  - Then once: `scripts/ops/migrate-ess-tunnel-into-compose.sh` (drops host-managed duplicate)
- Backup auto-heal (prod-app): `scripts/ops/install-heal-ess-tunnel.sh`
  - `ess-tunnel-boot.service`, `heal-ess-tunnel.timer` (15s), network/container watch
- Test-app guard: `scripts/ops/install-block-ess-tunnel-on-test.sh` on `.154` only — **never** enable the compose tunnel profile there
- CF ingress: `ess` → `http://employee-app:3001` (Expo PWA), `ess-api` → `http://api:8000`
- LE backups / rollback: `/data/coolify/proxy/backups/`

---

## Local stack (Zoho import target)

- Root `.env` points DB/MinIO at **local Docker** (`localhost:5433`, `localhost:9000`)
- API may run in Docker (`erp-api`) when host Python WDAC blocks SQLAlchemy
- Web: `apps/web` → `http://localhost:3000`
- PWA: employee app → `http://localhost:3001`
- Local DB was restored from prod dump (stripped `pg_attver`) for local work — re-check before import

---

## Zoho import stance

1. **Do not** search for Zoho export files — user will provide paths.  
2. Map + dry-run against **local** Postgres/`crm` only.  
3. Push/apply to prod Postgres/MinIO **only after explicit approval**.  
4. Follow [`ZOHO_CRM_IMPORT_PLAN.md`](./ZOHO_CRM_IMPORT_PLAN.md) mapping; store `custom_fields.zoho_id` for idempotency.

---

## Access reminders

Coolify / SSH / Cloudflare token / DB passwords: see `.env.production.credentials` (local only).  
Rotate any secrets that were shared in chat when convenient.
