# Prod Coolify ENV — what to change from test

Use this when creating the **prod** Coolify app on `172.16.200.157`.  
Copy your test ENV, then apply the replacements below so first deploy can succeed.

**Infra already prepared (this cutover):**

| Service | Endpoint | Creds |
|---------|----------|--------|
| PostgreSQL ERP | `172.16.200.159:5432` / db `erp` | user `erp-postgres` / pass `ErpProdDb2026!` |
| PostgreSQL HRMS | `172.16.200.159:5432` / db `hrms` | user `hrms` / pass `4HGBaSQWfKUmbv0rVPRq3gTc8Onw` |
| MinIO API | `http://172.16.200.158:9000` | root `erp_minio` / `ErpProdMinio2026!` |
| MinIO HRMS key | same endpoint | `hrms_minio` / `9GIZxkuPy2XlWh0RjQMCdSqYDgrvHh1` (bucket `cache-hrms-bucket`) |
| MinIO buckets (cloned from test) | `cache-erp-bucket`, `cache-hrms-bucket`, `cache-employee-app-bucket` | objects mirrored |
| MinIO console | `http://172.16.200.158:9001` | root user |

Do **not** commit these passwords to git.

### HRMS Coolify DATABASE_URL / storage (prod)

```bash
DATABASE_URL=postgresql+psycopg://hrms:4HGBaSQWfKUmbv0rVPRq3gTc8Onw@172.16.200.159:5432/hrms
S3_ENDPOINT_URL=http://172.16.200.158:9000
S3_BUCKET=cache-hrms-bucket
AWS_ACCESS_KEY_ID=hrms_minio
AWS_SECRET_ACCESS_KEY=9GIZxkuPy2XlWh0RjQMCdSqYDgrvHh1
```

---

## Must change (first successful deploy)

| Variable | Test value | Prod value |
|----------|------------|------------|
| `DATABASE_URL` | `...@172.16.200.156:5432/erp` | `postgresql+psycopg://erp-postgres:ErpProdDb2026!@172.16.200.159:5432/erp` |
| `S3_ENDPOINT_URL` | `http://172.16.200.155:9000` | `http://172.16.200.158:9000` |
| `AWS_SECRET_ACCESS_KEY` | test MinIO secret | `ErpProdMinio2026!` |
| `AWS_ACCESS_KEY_ID` | `erp_minio` | keep `erp_minio` (same username on prod) |
| `S3_BUCKET` | `cache-erp-bucket` | keep `cache-erp-bucket` |
| `OBJECT_STORAGE_BACKEND` | `minio` | keep |
| `ASSET_STORAGE_BACKEND` | `minio` | keep |
| `JWT_SECRET_KEY` | test secret | **new** long random (do not reuse test) |
| `RABBITMQ_PASSWORD` | test password | **new** strong password |
| `CELERY_BROKER_URL` | `amqp://erp:<test>@rabbitmq:5672//` | `amqp://erp:<SAME_NEW_PASSWORD>@rabbitmq:5672//` |
| `FRONTEND_URL` | `http://erp-test.172.16.200.154.sslip.io` | see URL section below |
| `NEXT_PUBLIC_API_URL` | `http://api-test.172.16.200.154.sslip.io/api/v1` | see URL section below |
| `CORS_ORIGINS` | test sslip origins | must include prod `FRONTEND_URL` (+ localhost if needed) |

## Keep / leave default (OK for first deploy)

Leave blank / compose defaults unless you intentionally override:

- `RUN_MIGRATIONS=` (default true — first boot will migrate empty prod DB)
- `RABBITMQ_USER=` (default `erp`)
- `REDIS_URL=` / `CELERY_RESULT_BACKEND=` (in-compose redis)
- `S3_REGION=` (default fine)
- `JWT_*` / session bind — use the long ESS values in the paste block below (do **not** set access to 30 minutes)
- `ACCESS_CODE_*` — set prod codes if you do not want test codes live
- `SESSION_TTL_SECONDS=31536000` (1 year sliding; was 86400 and logged people out overnight)
- `ENVIRONMENT=` → prefer `production`
- `DEBUG=` → prefer `false`
- `ORG_EMAIL_DOMAIN=` if still `cachedigitech.com`

## URL / CORS — pick one mode

### Mode A — LAN HTTP (same style as test, fastest)

After Coolify gives you Traefik / sslip (or you set domains):

```bash
FRONTEND_URL=http://erp-prod.172.16.200.157.sslip.io
EMAIL_FRONTEND_URL=https://erp.iconnectplus.in
NEXT_PUBLIC_API_URL=http://api-prod.172.16.200.157.sslip.io/api/v1
CORS_ORIGINS=["http://erp-prod.172.16.200.157.sslip.io","http://localhost:8081","http://127.0.0.1:8081"]
```

Exact hostnames must match whatever Coolify assigns / you configure on the **web** and **api** services.

### Mode B — public HTTPS (recommended for real users)

Use real DNS + Coolify Let’s Encrypt **or** Cloudflare Tunnel public hostnames:

```bash
FRONTEND_URL=https://erp.iconnectplus.in
EMAIL_FRONTEND_URL=https://erp.iconnectplus.in
NEXT_PUBLIC_API_URL=https://api.iconnectplus.in/api/v1
CORS_ORIGINS=["https://iconnectplus.in","https://www.iconnectplus.in","https://erp.iconnectplus.in","https://ess.iconnectplus.in"]
```

Mobile ESS (already HTTPS, no app rebuild):

```text
https://ess-api.iconnectplus.in/api/v1
```

Keep that hostname. On **prod** Coolify resource, enable in-compose tunnel so redeploys stay healthy:

```bash
COMPOSE_PROFILES=ess-public-tunnel
CLOUDFLARE_TUNNEL_TOKEN=<same token as /etc/cloudflared/ess-tunnel.token on prod-app>
```

Do **not** set these on test-app. After first successful deploy: `scripts/ops/migrate-ess-tunnel-into-compose.sh`. Details: `docs/09_OPS/ess-tunnel-autoheal.md`.

---

## HTTPS — can we run HTTPS? What changes?

**Yes.** Two practical paths:

### 1) Cloudflare Tunnel (best fit for you)

- Edge is already HTTPS (`ess-api.iconnectplus.in`).
- Origin inside Docker stays `http://api:8000` — **no TLS certs on the VM**.
- For ERP web / main API: add more Cloudflare public hostnames on the **same** tunnel (or extra connectors) → `iconnectplus.in`, `api.iconnectplus.in`, etc., each pointing at the right Coolify service (`http://web:3000`, `http://api:8000`).
- ENV: switch `FRONTEND_URL`, `NEXT_PUBLIC_API_URL`, `CORS_ORIGINS` to `https://...` as in Mode B.
- App code: no store rebuild for ESS API hostname if it stays `ess-api.iconnectplus.in`.

### 2) Coolify Traefik + Let’s Encrypt

- Point public DNS A/AAAA (or CNAME) at prod-app (or a public IP / port-forward).
- Coolify issues certs; services get `https://` domains in the Coolify UI.
- Same ENV HTTPS values as Mode B.
- Needs working public HTTP-01 or DNS-01 challenge (ports 80/443 reachable, or DNS API token).

### 3) LAN-only self-signed HTTPS (active on prod-app)

- Traefik on `172.16.200.157` terminates TLS with a self-signed cert (SAN: `erp` / `api` / `ess` / `*.iconnectplus.in`).
- Certs + dynamic routes: `/data/coolify/proxy/certs/iconnectplus-lan.*` and `/data/coolify/proxy/dynamic/iconnectplus-lan-*.yaml`.
- After container recreate, refresh backend IPs: `sudo bash /opt/apply-https.sh`.
- Browser will warn once — accept/proceed. Map hosts (or internal DNS) to `172.16.200.157`:
  - `erp.iconnectplus.in`
  - `api.iconnectplus.in`
  - `ess.iconnectplus.in`
- ENV (no outer quotes around the JSON array — nested `"` breaks Coolify `.env` parsing):

```bash
FRONTEND_URL=https://erp.iconnectplus.in
EMAIL_FRONTEND_URL=https://erp.iconnectplus.in
NEXT_PUBLIC_API_URL=https://api.iconnectplus.in/api/v1
CORS_ORIGINS=["https://erp.iconnectplus.in","https://ess.iconnectplus.in"]
```

- Rebuild **web** after changing `NEXT_PUBLIC_API_URL` (build arg). ESS mobile is Expo (`apps/employee-app-by-Rishabh`), not a Coolify service.
- Mobile public tunnel (`ess-api.iconnectplus.in`) stays separate — not exposed via this LAN cert.

### What you do **not** need for tunnel HTTPS

- Changing Postgres/MinIO to TLS for LAN (optional later).
- Rebuilding the React Native app (if public API host unchanged).
- Putting certs inside the API container.

### Gotchas when moving HTTP → HTTPS

- `CORS_ORIGINS` must list the **https** origins (http origins will fail browser calls).
- In Coolify `.env`, use bare JSON: `CORS_ORIGINS=["https://..."]` — do **not** wrap the whole value in another pair of `"..."`.
- `FRONTEND_URL` / `NEXT_PUBLIC_API_URL` must be https and match the browser URL.
- Mixed content: do not load `http://` API from an `https://` web page.
- Cookies / secure flags: production defaults should be fine once `ENVIRONMENT=production`.

---

## Final prod ENV (paste into Coolify)

Generated for first deploy on `172.16.200.157` (LAN HTTP via sslip.io, same pattern as test).

Coolify domains must match:
- web → `erp-prod.172.16.200.157.sslip.io`
- api → `api-prod.172.16.200.157.sslip.io`
- ESS Android PWA → `ess-prod.172.16.200.157.sslip.io` (Coolify `employee-app` = Expo web export)

```bash
DATABASE_URL=postgresql+psycopg://erp-postgres:ErpProdDb2026!@172.16.200.159:5432/erp
OBJECT_STORAGE_BACKEND=minio
ASSET_STORAGE_BACKEND=minio
S3_ENDPOINT_URL=http://172.16.200.158:9000
S3_BUCKET=cache-erp-bucket
AWS_ACCESS_KEY_ID=erp_minio
AWS_SECRET_ACCESS_KEY=ErpProdMinio2026!
S3_REGION=ap-south-1
AWS_SESSION_TOKEN=
JWT_SECRET_KEY=-6LFZRxPRyR8Uu7MO3ITtkhswGceQfYks_nYRZCxU7Cuf1cPXzj88Day_wZAU-Kq
JWT_ALGORITHM=HS256
# ESS mobile/PWA: stay signed in. Do NOT use 30-minute access tokens in prod.
JWT_ACCESS_TOKEN_EXPIRE_MINUTES=43200
JWT_REFRESH_TOKEN_EXPIRE_DAYS=365
SESSION_TTL_SECONDS=31536000
ACCESS_BIND_USER_AGENT=false
ACCESS_BIND_IP=false
SESSION_BIND_USER_AGENT=false
SESSION_BIND_IP=false
RABBITMQ_USER=erp
RABBITMQ_PASSWORD=FrtoahQCAjTTdAJoN0ISd7Ums3iG1Lqs
CELERY_BROKER_URL=amqp://erp:FrtoahQCAjTTdAJoN0ISd7Ums3iG1Lqs@rabbitmq:5672//
REDIS_URL=redis://erp-redis:6379/0
CELERY_RESULT_BACKEND=redis://erp-redis:6379/1
# Use erp-redis (not redis): Coolify platform redis is also DNS-aliased "redis" on the coolify network.
CELERY_RESULT_BACKEND=redis://redis:6379/1
RUN_MIGRATIONS=true
CORS_ORIGINS=["http://erp-prod.172.16.200.157.sslip.io","http://ess-prod.172.16.200.157.sslip.io","http://localhost:8081","http://127.0.0.1:8081","http://localhost:8082","http://127.0.0.1:8082"]
CORS_ORIGIN_REGEX=https://([a-z0-9-]+\.)?iconnectplus\.in|https?://(localhost|127\.0\.0\.1)(:\d+)?|https?://([a-z0-9-]+\.)?172\.16\.200\.157\.sslip\.io
FRONTEND_URL=http://erp-prod.172.16.200.157.sslip.io
# Outbound email deep links — never sslip (recipients cannot open LAN hosts).
EMAIL_FRONTEND_URL=https://erp.iconnectplus.in
ORG_EMAIL_DOMAIN=cachedigitech.com
ACCESS_CODE_DEMO=ICP-DEMO-0D394EF9
ACCESS_CODE_CONNECTPLUS=ICP-CONNECT-0BC8B649
ACCESS_GATE_TOKEN_HOURS=12
NEXT_PUBLIC_API_URL=http://api-prod.172.16.200.157.sslip.io/api/v1
NEXT_PUBLIC_APP_NAME=iConnect Plus
NEXT_PUBLIC_DEMO_EMAIL=
NEXT_PUBLIC_DEMO_PASSWORD=
NEXT_PUBLIC_ELEVENLABS_AGENT_ID=
ENVIRONMENT=production
DEBUG=false
LOG_LEVEL=INFO
APP_NAME=iConnect Plus API
OPENSEARCH_URL=
# Coolify may auto-add these as empty strings — empty breaks API boot (int parse).
# Set integers (do not leave blank):
API_RATE_LIMIT=0
API_RATE_WINDOW_SECONDS=60
API_WRITE_RATE_LIMIT=120
API_WRITE_RATE_WINDOW_SECONDS=60
API_UPLOAD_RATE_LIMIT=30
API_UPLOAD_RATE_WINDOW_SECONDS=60
# ESS feed posts + stories are rate-limit exempt (unlimited publish count).
# Media always goes to MinIO (OBJECT_STORAGE_BACKEND=minio + S3_* above).
```

When flipping to public HTTPS later, change only `FRONTEND_URL`, `NEXT_PUBLIC_API_URL`, and `CORS_ORIGINS` to the `https://iconnectplus.in` / `https://api.iconnectplus.in` values (Mode B above). Mobile ESS stays on `https://ess-api.iconnectplus.in` via tunnel.

---

## ESS face capture security (attendance + profile selfie)

Enabled by default (`ESS_FACE_CAPTURE_SECURITY=true`). Store-review mode turns it off with the rest of punch gates.

| Variable | Default | Notes |
|----------|---------|--------|
| `ESS_FACE_CAPTURE_SECURITY` | `true` | One-time challenge + pose/motion liveness + replay binding |
| `ESS_FACE_CHALLENGE_TTL_SECONDS` | `90` | Challenge expiry |
| `ESS_FACE_REPLAY_TTL_SECONDS` | `86400` | Block reused selfie fingerprints |
| `ESS_FACE_MIN_LIVE_PROBES` | `1` | Camera session must stamp ≥N face-check probes before submit |
| `ESS_FACE_MATCH_THRESHOLD` | `0.80` | Cosine match enroll↔punch (calibrate on real pairs) |
| `ESS_FACE_POSE_YAW_THRESHOLD` | `0.10` | look_left / look_right sensitivity |
| `ESS_FACE_POSE_PITCH_THRESHOLD` | `0.08` | look_up sensitivity |
| `ESS_FACE_MOTION_MIN_CENTER_DELTA` | `0.018` | Dual-frame face-center motion |
| `ESS_FACE_MOTION_MIN_HAMMING` | `4` | Dual-frame aHash distance |
| `ESS_FACE_ENROLLED_FP_MAX_HAMMING` | `10` | Reject punch that is near the saved profile photo file |
| `ESS_FACE_MODEL_ROOT` | *(empty)* | Defaults to `apps/api/var/face-models` |

Requires Redis (challenge + replay keys) and OpenCV YuNet/SFace models on the API host.

**Runtime overrides (no redeploy):** Employee App → **Face settings**
(`GET/PUT /ess/admin/face-settings`). Tenant JSON overrides the env defaults above
(match threshold, liveness, templates, near-miss floor, etc.).

## PWA + Web Push (Windows & Mac)

ERP web is installable as a Progressive Web App. After sign-in, Chrome/Edge (Windows/macOS) and Safari (macOS, Add to Dock) can receive background notifications via Web Push.

| Variable | Notes |
|----------|--------|
| `VAPID_PUBLIC_KEY` | Browser subscribe key (compose has a LAN default) |
| `VAPID_PRIVATE_KEY` | Must match public; set on **api** and **celery-worker** |
| `VAPID_SUBJECT` | `mailto:ops@…` (or `https://…`) contact for push services |
| `WEB_PUSH_TTL_SECONDS` | Optional; default `86400` |

Regenerate for public production (do not reuse the repo LAN defaults forever):

```bash
cd apps/api
python scripts/generate_vapid_keys.py
```

Paste the printed values into Coolify env for **api** and **celery-worker**, then redeploy.

**Client requirements**

- HTTPS (or localhost). Self-signed LAN certs: trust the CA on each Windows/Mac browser profile or PushManager.subscribe will fail.
- Windows: Chrome or Edge → install prompt / “Install iConnect Plus”.
- macOS Chrome/Edge: same install prompt.
- macOS Safari: Share → **Add to Dock**, then allow notifications when prompted.
- Migration `0699_ntf_device_token_web_push` widens `foundation.ntf_device_token.token` for subscription JSON (runs on API boot when `RUN_MIGRATIONS=true`).
