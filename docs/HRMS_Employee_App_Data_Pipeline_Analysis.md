# HRMS ↔ Employee App — Data Pipeline, Latency & Gap Analysis

**Audience:** Engineer building / maintaining the employee mobile (or web) app that consumes HRMS APIs  
**Author context:** iConnect Plus HRMS codebase analysis (no code changes in this write-up)  
**Date:** 2026-12-08  
**Scope:** How biometric punches enter HRMS, how attendance is built, what we expose over API, where latency/gaps appear, and how to approach near–real-time consistency.

---

## 0. Executive summary (read this first)

| Question | Short answer |
|----------|----------------|
| Does HRMS **push** data into the employee app? | **No.** The employee app (or middleware) **pulls** HRMS over HTTP. |
| How do biometric punches enter HRMS? | Two inbound paths: (A) **Biometric Bridge** HTTP pull (~every **5s**), (B) **Direct device LAN/ADMS pull** (~every **5s**). Both land in `hr_biometric_punch` → rebuild → `hr_attendance`. |
| How fast can a punch become visible on an HRMS API? | Best case ≈ **5–30 seconds** after the punch is available on the bridge/device (plus app poll interval). Not sub-second. |
| Why did data show a few days ago but not “today”? | Almost always a **pipeline / filter / cursor / worker / matching** gap — not “API encryption” or JWT. See §7. |
| How do we get real-time without constant refresh? | Webhooks / SSE / push notifications + stable `updated_since` / ETags — see §9. HRMS today is **poll-oriented**. |

---

## 1. System map (who talks to whom)

There are **three different “API stories”**. Do not mix them.

```text
┌─────────────────────┐     ZK / ADMS / LAN      ┌──────────────────────┐
│ Biometric devices   │ ───────────────────────► │ HRMS Celery workers  │
│ (office machines)   │   path B: every ~5s      │ hr.biometric_fetch_  │
└─────────────────────┘                          │ punches              │
                                                 └──────────┬───────────┘
┌─────────────────────┐   HTTPS + X-API-Key       │
│ Biometric Bridge    │ ◄── path A: every ~5s ───┤
│ (SAP punches server │   GET /punches + /live   │
│  e.g. cloud host)   │                          ▼
└─────────────────────┘                 ┌─────────────────┐
                                        │ PostgreSQL HRMS │
┌─────────────────────┐   HTTPS pull    │ hr_biometric_   │
│ Remote ESS / other  │ ◄── every ~5s ──│   punch         │
│ ERP (optional)      │   attendance +  │ hr_attendance   │
│ …/ess/integration   │   leave only    │ leave_*, master_│
└─────────────────────┘   (NOT bio)     │   employee, …   │
                                        └────────┬────────┘
                                                 │  PULL (no push)
                    ┌────────────────────────────┼────────────────────────────┐
                    ▼                            ▼                            ▼
         ┌──────────────────┐      ┌─────────────────────┐      ┌────────────────────┐
         │ Integration API  │      │ ESS API (JWT user)  │      │ Admin HRMS UI      │
         │ X-HRMS-Api-Key   │      │ /api/v1/ess/*       │      │ /api/v1/hrms/*     │
         │ /hrms/integration│      │ employee self-svc   │      │                     │
         └────────┬─────────┘      └──────────┬──────────┘      └────────────────────┘
                  │                           │
                  └────────────┬──────────────┘
                               ▼
                    ┌─────────────────────┐
                    │ Employee App        │
                    │ (your engineer)     │
                    └─────────────────────┘
```

### Config knobs (names only — never share raw secrets)

| Env | Role (current product defaults / local `.env` pattern) |
|-----|--------------------------------------------------------|
| `BIOMETRIC_BRIDGE_ENABLED` | Bridge path A on/off |
| `BIOMETRIC_BRIDGE_BASE_URL` | Bridge host |
| `BIOMETRIC_BRIDGE_INTERVAL_SECONDS` | Celery beat cadence for bridge (**default 5**) |
| `BIOMETRIC_BRIDGE_*_PATH` | `/api/v1/integrations/punches`, `/punches/live`, `/health` |
| `ESS_INTEGRATION_ENABLED` | Optional **inbound** pull from remote ESS |
| `ESS_INTEGRATION_INTERVAL_SECONDS` | Default **5** |
| `ESS_INTEGRATION_RESOURCES` | Typically `health,attendance,leave-requests` |

Code anchors:

- Bridge client / pull: `apps/api/src/modules/hr/biometric_bridge/`
- Celery schedules: `apps/api/src/workers/celery_app.py`
- Tasks: `apps/api/src/modules/hr/tasks.py`
- Integration (API key) surface: `apps/api/src/modules/hr/routers/integration_api_keys.py`
- ESS employee surface: `apps/api/src/modules/ess/router.py`

---

## 2. Biometric → HRMS (inbound) — how it works

### 2.1 Path A — Biometric Bridge (HTTP)

**Purpose:** Pull punches from an **external punches aggregation server** (used historically with SAP-style integrations), not from the ZK device TCP socket directly.

**Schedule:** Celery Beat task `hr.biometric_bridge_pull` every `BIOMETRIC_BRIDGE_INTERVAL_SECONDS` (typically **5s**). Redis lock prevents overlap (`hr:biometric_bridge:pull`).

**HTTP calls each cycle:**

1. `GET {BASE}{HEALTH_PATH}` — health probe  
2. `GET {BASE}{PUNCHES_PATH}?page=&page_size=&since=` — incremental history  
3. `GET {BASE}{LIVE_PATH}` — merge “live” feed so newest hits are not missed when `/punches` lags  

**Auth:** Header from `BIOMETRIC_BRIDGE_API_KEY_HEADER` (default `X-API-Key`).

**Incremental cursor:** Redis key  
`hr:biometric_bridge:cursor:{local_tenant_id}:punches`  
Watermark prefers `received_at`, else `punch_datetime`. Client also filters `stamp >= since` if the remote ignores `since`.

**Per punch processing:**

1. Parse employee code + punch datetime (IST wall-clock; trailing `Z` often treated as IST, not UTC — important for “wrong day” bugs).  
2. Resolve employee via `EmployeeService.resolve_by_machine_code`.  
3. Map device by `device_serial` → `hr_biometric_device` when registered.  
4. If employee unknown → still store punch when company/branch can be guessed from code prefix (`CT`→Cache Tech, `VPL`→Vyuha, `CDPL`/`RS`→Digitech), else **skip**.  
5. Upsert into **`hr_biometric_punch`** (dedupe by bridge `deduplication_key` or serial|code|time|type).  
6. For matched employees, **`_rebuild_attendance_day`** → upsert **`hr_attendance`** (check-in/out, status, hours, `source` typically biometric-derived).

**Tables:**

| Table | Role |
|-------|------|
| `hr.hr_biometric_punch` | Raw punch log |
| `hr.hr_attendance` | Day-level attendance the apps/API read |
| `hr.hr_biometric_device` | Optional serial → device mapping |

### 2.2 Path B — Direct device pull (LAN / ADMS catch-up)

**Schedule:** Celery Beat `hr.biometric_fetch_punches` every **5.0 seconds**.

**Behavior:** `BiometricDeviceService.fetch_punches_all_active` — pulls today’s punches from devices configured for pull / both, and ADMS devices that still have LAN IP (ADMS push remains primary for true ADMS; LAN pull is catch-up).

**Important ops note:** A full ZK dump can take **~2–3 minutes per device**. Overlap is blocked with a Postgres advisory lock; if a run is long, effective freshness can be worse than “every 5s”.

### 2.3 Path C — ESS Integration pull (NOT biometric)

HRMS also **pulls from a remote ESS integration API** (`ESS_INTEGRATION_BASE_URL`, ~every **5s**):

- Resources: `attendance`, `leave-requests` (+ health)
- Upsert into local `hr_attendance` / leave tables
- **Explicitly skips remote rows that look like biometric** so device attendance is not double-imported (`modules/ess/integration/upsert_attendance.py`)

This path is for **mobile/web ESS punches, WFH, remote manual marks, leave** — not the office fingerprint machine.

---

## 3. Latency budget (honest numbers)

There is **no single “API forward delay” timer** in code. Latency is the sum of stages. HRMS does not push to the employee app; “forward” = **until the consumer’s next successful GET**.

### 3.1 Punch → `hr_attendance` (HRMS internal)

| Stage | Typical | Worst / failure mode |
|-------|---------|----------------------|
| Device → Bridge server | Unknown (external) | Bridge down / backlog |
| Bridge available → HRMS fetch | **0–5s** (beat) | Celery/Redis down → minutes–hours |
| Fetch HTTP + page loop | Sub-second to few seconds | Timeout 25s; SSL/network errors |
| Upsert punch + rebuild attendance | Sub-second per affected day | Rebuild errors logged; attendance stale |
| Direct device path | **0–5s** schedule | Long ZK dump / lock skip |

**Practical HRMS-internal SLA:** expect punches to appear in `hr_attendance` within **~5–30s** under healthy workers; treat **>5 minutes** as an incident (beat/worker/bridge/cursor/unmatched).

### 3.2 `hr_attendance` → Employee app

| Stage | Typical | Notes |
|-------|---------|--------|
| HRMS API serve | Milliseconds–low hundreds ms | DB query; integration attendance currently loads then slices in Python |
| App poll interval | **App-defined** | If app polls every 5–15 min, that dominates UX |
| App cache / offline store | App-defined | Can show “yesterday’s” truth forever |

**Formula for user-visible lag:**

```text
T_visible ≈ T_device_to_bridge
         + T_bridge_to_hrms_poll   (~0–5s path A, ~0–5s path B)
         + T_rebuild
         + T_until_app_next_GET    ← often the largest gap
         + T_app_cache
```

---

## 4. What HRMS exposes to other engineers (outbound contracts)

### 4.1 Integration API (API key) — usual B2B / external app feed

**Base (canonical):** `/api/v1/hrms/integration/...`  
**Legacy alias:** `/api/v1/hr/integration/...` (middleware rewrites to `/hrms`)

**Auth:** Header `X-HRMS-Api-Key: <plaintext key>`  
(Key hash stored in DB; create once in Superadmin → API keys.)

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/integration/employees` | GET | Employee master + selected fields |
| `/integration/attendance` | GET | Attendance day rows |

**Query params (attendance):**

- `page`, `page_size` (capped by key’s `attendance_limit`, default **500**, hard max **5000**)
- `date_from`, `date_to` (ISO dates) — **strongly recommended**

**Attendance row fields returned:**

- `id`, `employee_code`, `employee_name`
- `attendance_date`, `attendance_status`
- `check_in_at`, `check_out_at`, `total_hours`
- `late_minutes`, `overtime_minutes`
- `source`, `company`

**Ordering:** `attendance_date DESC`, then employee code ASC.

**Employee field catalog (selectable per key)** — from `integration_catalog.py`:

`employee_code`, `name`, `first_name`, `last_name`, `email`, `mobile`, `designation`, `department`, `manager`, `manager_code`, `branch`, `geofence`, `company`, `status`, `date_of_joining`, `date_of_leaving`, `gender`, `date_of_birth`, `employment_type`, `work_location`, `is_manager`, `leave_balances`, `leave_balance_total`, `leave_used_total`, `salary`, `payroll`, `payslip`, `shift`

**Scoping:**

- Endpoints allowed only if enabled on the key  
- Optional `company_ids` filter on the key  
- Attendance hard-capped by `attendance_limit`

### 4.2 ESS API (JWT — logged-in employee)

**Base:** `/api/v1/ess/...`  
**Auth:** Same ERP JWT / cookies as HRMS login (employee user linked to `master_employee`).

Relevant attendance surfaces (non-exhaustive):

- `GET /ess/attendance?from_date=&to_date=`
- `GET /ess/attendance/summary?month=`
- `GET /ess/attendance/punch-policy`
- `POST /ess/attendance/punch` (mobile/web punch — **writes** into HRMS)
- Leave, profile, payslips, notifications, etc. (full router in `ess/router.py`)

If the employee app uses **user login**, it is on ESS. If it uses a **shared API key**, it is on Integration. Confirm which one the other engineer actually wired — the failure modes differ.

### 4.3 What we do **not** do today

- No webhook when a punch lands  
- No WebSocket / SSE attendance stream for integration keys  
- No guaranteed “push within N seconds” SLA to third-party apps  
- Integration attendance without `date_from`/`date_to` is a **wide scan** then page slice (fine for small tenants; risky at scale)

---

## 5. End-to-end “understanding” for the other engineer

### Mental model

1. **Source of truth for office biometric presence** = punches → rebuild → `hr_attendance`.  
2. **Source of truth for app self-punch / WFH** = ESS punch APIs (and/or remote ESS pull).  
3. **Employee app should treat HRMS APIs as eventually consistent** with a **tens-of-seconds** lag under health, not as a live device stream.  
4. **Polling without date windows** and **caching without invalidation** will look like “HRMS is wrong” even when DB is fine.

### Recommended consumer pattern (integration)

```http
GET /api/v1/hrms/integration/attendance?date_from=2026-12-08&date_to=2026-12-08&page=1&page_size=500
X-HRMS-Api-Key: <key>
```

```http
GET /api/v1/hrms/integration/employees?page=1&page_size=100
X-HRMS-Api-Key: <key>
```

- Always pass **today’s** `date_from`/`date_to` for “today’s attendance” screens.  
- Prefer `employee_code` as join key.  
- Expect `source` values that distinguish biometric vs mobile/manual.  
- Handle empty list as “no attendance row yet” (employee may not have punched / not matched), not necessarily “API down”.

---

## 6. Gap analysis — “kuch din pehle dikh raha tha, aaj nahi”

Use this checklist in order. Most “today missing” incidents are one of these.

### 6.1 Inbound not landing in HRMS

| Gap | Symptom | Where to look |
|-----|---------|----------------|
| Celery Beat / Worker down | No new punches for everyone | Coolify/process: `celery-beat`, `celery-worker` |
| Bridge disabled / wrong URL-key | Bridge health fail | Superadmin Data Sources; env `BIOMETRIC_BRIDGE_*` |
| Redis down | Locks/cursors flaky; MFA also fails | Redis connectivity; logs `cursor get/set failed` |
| Cursor watermark stuck / jumped | Old data OK, new missing | Redis `hr:biometric_bridge:cursor:*` |
| `since` vs clock skew | Missed window | Bridge `received_at` vs HRMS clock |
| Unmatched employee codes | Punch exists raw, no attendance | Pull summary `unmatched_codes`; machine code ≠ `employee_code` |
| Company/branch guess fail | Punch skipped | Prefix map / org setup |
| Attendance rebuild error | Punch yes, attendance no | Task logs `rebuild … failed` |
| Device path long lock | Intermittent freshness | Advisory lock / ZK dump duration |
| IST/`Z` datetime bug | Punch on wrong calendar day | `_parse_punch_datetime` behavior |

### 6.2 HRMS has data, app doesn’t show

| Gap | Symptom | Where to look |
|-----|---------|----------------|
| App not sending `date_from`/`date_to` | Odd paging / “empty today” under limits | App request URL |
| API key `company_ids` too narrow | Some entities missing | Superadmin API key config |
| API key missing `attendance` endpoint | 403 | Key endpoints list |
| `attendance_limit` too small + bad paging | Truncation | Key limit + `page` |
| App cache / SQLite / Redux persist | Stale UI | App cache TTL; force refresh |
| App timezone day boundary | “Today” wrong | Device TZ vs IST |
| App calling ESS JWT APIs with wrong user | Empty for that login | User↔employee link |
| App calling **remote** ESS host instead of this HRMS | Wrong environment | Base URL (154 vs 157 vs prod) |
| Polling stopped (background iOS/Android) | Updates only on open | App lifecycle |

### 6.3 Cross-path confusion (very common)

| Confusion | Reality |
|-----------|---------|
| “ESS integration forwards biometric” | **No** — ESS pull **skips** biometric-like remote rows |
| “Integration API pushes to app” | **No** — app must GET |
| “Every 5s means app updates every 5s” | 5s is **HRMS pull from devices/ESS**, not app notification |

### 6.4 Suggested diagnostic sequence (ops + app)

1. In HRMS UI / SQL: does `hr_attendance` have today’s row for that `employee_code`?  
2. If no → check `hr_biometric_punch` for today; if punch missing → bridge/device/celery; if punch present → rebuild/unmatched.  
3. If yes in DB → call Integration/ESS API with `date_from=today&date_to=today` using the **same key/user as the app**.  
4. If API returns row but app UI empty → **app filter/cache/timezone**.  
5. Compare environments (test VM 156/154 vs remote 157 ESS).

---

## 7. “Kitna gap” — quantitative framing for the other engineer

| Segment | Controlled by | Expected healthy lag |
|---------|---------------|----------------------|
| Device → Bridge | External bridge vendor | Unknown — ask bridge team for ingest lag |
| Bridge → HRMS DB | Celery 15s + HTTP | **≤ ~30s** typical |
| Device → HRMS DB (LAN path) | Celery 5s (+ dump time) | **≤ ~30s** typical; spikes if dump long |
| HRMS DB → App | **App poll / push design** | Poll every 30s → up to 30s extra; every 10 min → up to 10 min |
| ESS remote → HRMS (non-bio) | Celery ~5s | Similar to bridge |

**There is no separate “HRMS forward queue”** after attendance is written: the next authenticated GET sees current DB state (subject to replication if any — this stack is single Postgres primary).

---

## 8. Security / contract notes for consumers

- Integration keys are **secrets**; rotate via Superadmin; plaintext shown once at create.  
- Employee PII fields may be decrypted for API responses (server-side Fernet `enc1:` at rest). Treat responses as sensitive.  
- Prefer HTTPS on public edges; LAN biometric protocol itself is not TLS.  
- Do not log full API keys or punch payloads with personal data in mobile crash reports.

---

## 9. How to make it feel “real-time” (without endless refresh)

HRMS today is **pull-based**. Options, from lightest to strongest:

### A. Better polling (no HRMS change)

- Poll attendance for **today only**, every **15–30s** while app is foregrounded.  
- Back off to 2–5 min in background.  
- Use ETag / `If-None-Match` if you add it later; for now compare `check_in_at` / row hash client-side.  
- On app resume, force one immediate fetch.

### B. HRMS webhook (recommended product add)

- On successful attendance rebuild / ESS punch, emit signed webhook (`employee_code`, `attendance_date`, `check_in_at`, `source`, `updated_at`).  
- App backend or FCM/APNs relay updates UI.  
- Removes need for aggressive polling.

### C. Server-Sent Events / WebSocket channel

- Stream attendance deltas for a tenant/company.  
- Heavier ops; needs authz + fan-out.

### D. Push notifications

- “Checked in” / “Missed punch” via FCM — UX signal, not full data sync; still fetch detail via API.

### E. Shared `updated_since` on integration attendance

- Today: date range + page.  
- Improvement: `updated_since=<ISO watermark>` so clients only pull deltas (symmetric to how HRMS pulls the bridge).

### Consistency rules to agree with the app engineer

1. **HRMS DB is source of truth** after rebuild.  
2. App may show **optimistic** local punch only for punches **originating in the app**; biometric punches should wait for API confirmation.  
3. Define SLA: e.g. “biometric visible in app within 60s, 95th percentile, when workers healthy.”  
4. Expose a **health** check the app can show (“Attendance sync delayed”) when last successful pull is old — Superadmin Data Sources already mirrors parts of this for ops.

---

## 10. Code / ops reference index

| Concern | Location |
|---------|----------|
| Bridge HTTP client | `apps/api/src/modules/hr/biometric_bridge/client.py` |
| Bridge pull + attendance rebuild | `apps/api/src/modules/hr/biometric_bridge/pull_service.py` |
| Bridge Redis cursors / lock | `apps/api/src/modules/hr/biometric_bridge/cursors.py` |
| Celery beat schedules | `apps/api/src/workers/celery_app.py` |
| Bridge + device tasks | `apps/api/src/modules/hr/tasks.py` |
| ESS remote pull | `apps/api/src/modules/ess/integration/pull_service.py` |
| Skip biometric on ESS import | `apps/api/src/modules/ess/integration/upsert_attendance.py` |
| Integration API routes | `apps/api/src/modules/hr/routers/integration_api_keys.py` |
| Integration field catalog | `apps/api/src/modules/hr/integration_catalog.py` |
| Integration query logic | `apps/api/src/modules/hr/service/integration_api_key_service.py` |
| ESS employee APIs | `apps/api/src/modules/ess/router.py` |
| `/hr` → `/hrms` alias | `apps/api/src/middleware/hr_api_alias.py` |
| Data sources status panel | `apps/api/src/modules/hr/service/data_sources_status_service.py` |

---

## 11. One-page handoff for the employee-app engineer

1. You **pull** HRMS; we do not push.  
2. Office biometric → HRMS in ~**15s** (bridge) or ~**5s** schedule (LAN), then rebuild.  
3. Read attendance from  
   `GET /api/v1/hrms/integration/attendance?date_from=TODAY&date_to=TODAY`  
   with `X-HRMS-Api-Key`, **or** ESS JWT `GET /api/v1/ess/attendance`.  
4. If UI is stale, first prove whether **`hr_attendance` has today’s row**; that splits “HRMS ingest bug” vs “app cache/poll bug”.  
5. Real-time UX needs **webhook/SSE/push** or **tight foreground polling** — not more frequent blind full refreshes of the whole employee directory.

---

*End of document. No application code was modified for this analysis.*
