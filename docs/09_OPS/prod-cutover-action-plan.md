# Prod cutover — action plan

Status: **in progress**  
Decision: **reuse the same Cloudflare tunnel token** for `ess-api.iconnectplus.in` (no mobile app store redeploy).

Owner installs Coolify on `.157` with agent help. Agent installs Postgres (`.159`) + MinIO (`.158`). Owner configures Coolify account/repo manually using [`prod-coolify-env.md`](./prod-coolify-env.md).

## VM inventory

| Env | Role | IP | OS users |
|-----|------|----|----------|
| Test | app (Coolify + stacks + current tunnel) | `172.16.200.154` | `test-app`, `root` |
| Test | MinIO | `172.16.200.155` | `test-minio`, `root` |
| Test | PostgreSQL | `172.16.200.156` | `test-db`, `root` |
| **Prod** | **app (Coolify + ERP + standalone HRMS)** | `172.16.200.157` | `prod-app`, `root` |
| **Prod** | **MinIO** | `172.16.200.158` | `prod-minio`, `root` |
| **Prod** | **PostgreSQL** | `172.16.200.159` | `prod-db`, `root` |

Passwords are held by ops / chat context — **do not commit them**.

All work so far was on **test**. Prod is the next target.

## Current test facts (verified)

- Mobile / ESS API public URL (baked into RN app): `https://ess-api.iconnectplus.in/api/v1`
- Health today: `GET https://ess-api.iconnectplus.in/api/v1/health` → 200
- Tunnel connector on test-app: Docker container `cloudflared-ess-api` (`cloudflare/cloudflared`)
- Public hostname: `ess-api.iconnectplus.in`
- Origin: `http://api:8000` on Coolify network `w5nyhqotk1qtjpzdehpgpefu`
- Note on host: `/etc/cloudflared/README-ERP.txt`
- ERP HRMS inbound sync (admin UI) uses working host `http://172.16.110.15:3000` (not the broken sslip.io host)

## Target architecture (prod)

```text
Internet
  → Cloudflare (ess-api.iconnectplus.in)   [same hostname / same tunnel]
  → cloudflared on prod-app (172.16.200.157)
  → Coolify API container http://api:8000

Coolify on prod-app also runs:
  - main ERP stack
  - standalone HRMS

External (endpoint connect from Coolify env, not local compose DB/MinIO):
  - PostgreSQL @ 172.16.200.159:5432
  - MinIO    @ 172.16.200.158:9000
```

## Action points (ordered)

### A. Prod foundation

1. SSH reachability + host keys for `172.16.200.157` / `.158` / `.159` (`prod-app` / `prod-minio` / `prod-db` + `root`).
2. Install Docker (if missing) on all three prod VMs.
3. ~~Install **Coolify on prod-app** (`172.16.200.157`) first.~~ **Done** — UI `http://172.16.200.157:8000` (v4.7.10).
4. Register prod servers in Coolify (or treat MinIO/DB as external endpoints only — preferred for DB/MinIO).
5. Firewall / LAN allow:
   - `172.16.200.157` → `172.16.200.159:5432`
   - `172.16.200.157` → `172.16.200.158:9000` (and `9001` if console needed)

### B. Prod data plane

6. Bring up **prod PostgreSQL** on `.159` (init user/db/password; expose only to LAN / prod-app).
7. Bring up **prod MinIO** on `.158` (bucket + access keys; endpoint for Coolify env).
8. Record prod connection strings for Coolify (`DATABASE_URL`, MinIO/S3 endpoint + keys).

### C. Prod apps in Coolify

9. Deploy **main ERP** compose/Dockerfile apps on Coolify (prod-app), env pointed at prod DB + MinIO.
10. Deploy **standalone HRMS** on same Coolify host (separate resource), same pattern as test.
11. Confirm internal health: API `/api/v1/health`, web, HRMS as applicable.
12. Wire ERP ↔ HRMS integration settings to the **prod** HRMS base URL (not test `172.16.110.15`).

### D. Cloudflare tunnel move (same token — no app redeploy) — **DONE 2026-11-30**

13. In Cloudflare Zero Trust: confirm tunnel + public hostname `ess-api.iconnectplus.in` → service `http://api:8000`.
14. On **prod-app**, start `cloudflared` with the **same tunnel token**, attached to the **prod Coolify API Docker network** (so `api:8000` resolves).
15. Verify from outside: `https://ess-api.iconnectplus.in/api/v1/health` still 200 and hits **prod** API (check request logs / a prod-only marker).
16. Only after prod tunnel is healthy: stop/remove test container `cloudflared-ess-api` on `172.16.200.154` (one active connector).

Done: prod `cloudflared-ess-api` on network `ol4dqgpzjehkaalrxewcpmcd`; test connector stopped; public health 200 → prod API logs.

**Regression 2026-12-16:** test-app `cloudflared-ess-api` was running again (44h). Public `ess` mixed to old Next “Employee Portal” and `ess-api` 502’d because CF load-balanced connectors. Fixed: stopped + renamed container on `.154`, `restart=no`, `block-ess-tunnel-on-test.timer` keeps it down; prod auto-heal via `/opt/heal-ess-tunnel.sh`.

**Regression 2026-12-17:** public `ess` / `ess-api` returned Cloudflare **Error 1033** (HTTP 530) — tunnel connector offline. Permanent fix in-repo: `scripts/ops/install-heal-ess-tunnel.sh` (boot unit + 45s timer + docker-event watch + token-based recreate + `restart=unless-stopped` + public 1033 probe). Test-app: `scripts/ops/install-block-ess-tunnel-on-test.sh`.
17. Smoke mobile app login against the same URL (no store rebuild).

### E. Cutover hygiene

18. Keep test stack available as rollback until prod is stable.
19. Do **not** change the RN baked URL (`ess-api.iconnectplus.in`) — that forces store redeploy.
20. Rotate tunnel token later if it was ever exposed in logs/chat; update connector only (hostname unchanged).

## Needs from owner (before execution)

- [ ] Cloudflare Zero Trust login (account that owns this tunnel / hostname)
- [ ] Confirm prod DB/MinIO passwords + whether fresh empty data or restore from test
- [ ] Confirm domains for Coolify UI / ERP web on prod (LAN IP vs public hostnames)

## Explicit non-goals (this phase)

- No App Store / Play Store rebuild for API hostname
- No GitLab mirror sync unless asked
- No commit of VM passwords or tunnel tokens into the repo
