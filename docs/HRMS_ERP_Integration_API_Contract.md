# HRMS ↔ iConnect Plus ERP — Integration API Contract

**Audience:** ERP backend team (employee app stays ERP-only)  
**Product:** iConnect Plus HRMS (server-to-server only)  
**Date:** 2026-12-09  
**Status:** Contract v1.1 — **FREEZE confirmed** (2026-12-09). GET + Integration writes + webhook emitter are **SHIPPED** in code (enable via env; Superadmin API keys for write scopes).

---

## Architecture constraint (locked)

```text
Employee App (ESS PWA/mobile)
        │  JWT ESS APIs only
        ▼
iConnect Plus ERP (Postgres hub + push channel)
        │  server-to-server only
        ▼
HRMS API  (/api/v1/hrms/integration/*)
```

- The mobile/PWA app **never** calls HRMS.
- ERP is the only HRMS consumer (API key).
- ERP already GETs employees + attendance into Postgres and serves the app.
- Near real-time path: **HRMS webhook → ERP upsert → app push**; GET remains reconcile/backfill.

Legacy path alias: `/api/v1/hr/integration/*` rewrites to `/api/v1/hrms/integration/*`. Prefer `/hrms`.

---

## 0) FREEZE — confirmed (do not rename without notice)

| # | Item | Status |
|---|------|--------|
| 1 | Prefer `/api/v1/hrms/integration/*`; legacy `/hr/integration/*` alias stays | **Confirmed** |
| 2 | Webhook envelope: `event_id`, `event_type`, `occurred_at`, `employee_code`, `resource` (not `payload`) | **Confirmed** |
| 3 | `event_type` strings listed in §3 (exact) | **Confirmed — final** |
| 4 | Status: `draft` \| `submitted` \| `manager_approved` \| `approved` \| `rejected` \| `cancelled` (+ aliases) | **Confirmed** |
| 5 | Join key: `employee_code` only on the public contract | **Confirmed** |
| 6 | IST business day; biometric bridge trailing `Z` = IST wall-clock on **ingest**; Integration GET prefers offset-aware ISO (`+05:30`), not false `Z` | **Confirmed** |
| 7 | `Idempotency-Key` = ERP row UUID; response `data.id` stable + echoes `external_id` | **Confirmed** |

Nothing in the freeze table will change without written notice.

---

## 1) Auth & environments

### Base URLs

| Env | Base URL | Notes |
|-----|----------|--------|
| **Production** | `https://api.iconnectplus.in` | Coolify public API |
| **Staging / LAN test** | `http://172.16.200.<vm>:8000` | Confirm current VM IP with ops (historically `.154` / `.156` / `.157`) |
| API prefix | `/api/v1` | All paths below are relative to `{base}/api/v1` |

Health: `GET {base}/api/v1/health`

### Auth method — **SHIPPED**

| Item | Value |
|------|--------|
| Header | `X-HRMS-Api-Key: <plaintext_key>` |
| Storage | SHA-256 hash in `hr.hr_integration_api_key`; plaintext shown **once** at create |
| Scopes | Per-key `endpoints`: `employees`, `attendance`, `requests`, `calendar` |
| Field ACL | Per-key `fields` for employee payload |
| Company scope | Optional `company_ids` on the key |
| Attendance cap | Per-key `attendance_limit` (default **500**, hard max **5000**) |
| Expiry | Optional `expires_at` / `ttl_days` at create |

**Rotate secrets**

1. Superadmin → HR → API Keys → create a new key with same endpoints/fields/companies.
2. Update ERP env (`HRMS_INTEGRATION_API_KEY` or equivalent).
3. Revoke the old key (`DELETE /api/v1/hrms/superadmin/api-keys/{key_id}`).
4. Never log plaintext keys; treat responses as PII-sensitive.

OAuth is **not** used for this B2B surface. Employee JWT ESS (`/api/v1/ess/*`) is out of scope for the ERP hub.

### IP allowlist

| Today | Planned |
|-------|---------|
| No mandatory IP allowlist on Integration GETs | Optional allowlist of ERP egress IPs can be added per tenant if required |

ERP → HRMS should use a stable egress IP when allowlisting is enabled.

---

## 2) GET APIs (backfill / reconcile) — **SHIPPED**

Common headers:

```http
Accept: application/json
X-HRMS-Api-Key: <key>
```

Envelope:

```json
{
  "success": true,
  "message": "OK",
  "data": { }
}
```

Pagination shape (all list GETs): `total`, `page`, `page_size`, plus resource-specific filters echoed back.

> **Note:** Attendance and employees do **not** yet expose `updated_since`. Use `date_from`/`date_to` for attendance and full page walk for employees. Requests **do** support `updated_since`. Adding `updated_since` on attendance is a recommended follow-up (see §7).

### 2.1 Employees (+ optional embedded leave balances)

```http
GET /api/v1/hrms/integration/employees?page=1&page_size=100
```

| Query | Type | Notes |
|-------|------|--------|
| `page` | int ≥ 1 | default `1` |
| `page_size` | int 1–500 | default `100` |

**Requires** key endpoint `employees`. Selected `fields` control payload keys.

Selectable fields include:  
`employee_code`, `name`, `first_name`, `last_name`, `email`, `mobile`, `designation`, `department`, `manager`, `manager_code`, `branch`, `geofence`, `company`, `status`, `date_of_joining`, `date_of_leaving`, `gender`, `date_of_birth`, `employment_type`, `work_location`, `is_manager`, `leave_balances`, `leave_balance_total`, `leave_used_total`, `salary`, `payroll`, `payslip`, `shift`.

**Example response**

```json
{
  "success": true,
  "message": "OK",
  "data": {
    "total": 2,
    "page": 1,
    "page_size": 100,
    "fields": ["employee_code", "name", "status", "leave_balances", "leave_balance_total"],
    "rows": [
      {
        "id": "48e464b4-36b9-4bfe-945b-683cda39bed2",
        "data": {
          "employee_code": "CT5345",
          "name": "Moksh Sharma",
          "status": "active",
          "leave_balance_total": 18.0,
          "leave_balances": [
            {
              "leave_type_code": "CL",
              "leave_type_name": "Casual Leave",
              "opening_balance": 12.0,
              "accrued": 0.0,
              "used": 2.0,
              "closing_balance": 10.0,
              "year": 2026
            },
            {
              "leave_type_code": "EL",
              "leave_type_name": "Earned Leave",
              "opening_balance": 8.0,
              "accrued": 0.0,
              "used": 0.0,
              "closing_balance": 8.0,
              "year": 2026
            }
          ]
        }
      }
    ]
  }
}
```

Leave balances are embedded when `leave_balances` is enabled on the key. There is **no** separate Integration GET for leave balances today — use employees with that field, or poll after balance-change webhooks (proposed).

### 2.2b Holiday calendar

```http
GET /api/v1/hrms/integration/calendar?year=2026
GET /api/v1/hrms/integration/calendar?date_from=2026-01-01&date_to=2026-12-31
```

| Query | Type | Notes |
|-------|------|--------|
| `year` | int | Calendar year (e.g. `2026`) |
| `date_from` / `date_to` | `YYYY-MM-DD` | Filter holiday dates |
| `status` | string | default `published`; also `draft`, `archived`, or `all` |

**Requires** key endpoint `calendar`.

Returns:
- `calendars[]` — calendar metadata (`calendar_code`, `calendar_name`, `calendar_year`, `holiday_count`, `company`)
- `holidays[]` — flat holiday rows for sync (`date`, `title`/`name`, `holiday_type`, `kind`, `half_day`, `calendar_code`, …)

Default returns **published** calendars only (same source as HR Setup → Holiday calendar).

**Example**

```json
{
  "success": true,
  "message": "OK",
  "data": {
    "total": 2,
    "year": 2026,
    "status": "published",
    "calendars": [
      {
        "id": "…",
        "calendar_code": "IN-2026",
        "calendar_name": "India 2026",
        "calendar_year": 2026,
        "status": "published",
        "company": "Vyuha.AI",
        "holiday_count": 2
      }
    ],
    "holidays": [
      {
        "id": "…",
        "calendar_id": "…",
        "calendar_code": "IN-2026",
        "calendar_name": "India 2026",
        "calendar_year": 2026,
        "date": "2026-01-26",
        "title": "Republic Day",
        "name": "Republic Day",
        "holiday_type": "national",
        "kind": "mandatory",
        "half_day": false,
        "status": "published"
      }
    ]
  }
}
```

### 2.2 Attendance day rows

```http
GET /api/v1/hrms/integration/attendance?date_from=2026-12-09&date_to=2026-12-09&page=1&page_size=500
```

| Query | Type | Notes |
|-------|------|--------|
| `date_from` | `YYYY-MM-DD` | **Strongly recommended** |
| `date_to` | `YYYY-MM-DD` | **Strongly recommended** |
| `page` | int ≥ 1 | default `1` |
| `page_size` | int 1–5000 | capped by key `attendance_limit` |

**Requires** key endpoint `attendance`.

| Field | Meaning |
|-------|---------|
| `attendance_date` | Calendar day (IST business day) |
| `check_in_at` / `check_out_at` | ISO timestamps |
| `attendance_status` | see §5 status table |
| `source` | `biometric` \| `mobile` \| `web` \| `manual` \| `device` \| … |
| `punch_events` | **Not shipped** on this GET — day aggregates only. Raw punches stay internal (`hr_biometric_punch`). |

**Example response**

```json
{
  "success": true,
  "message": "OK",
  "data": {
    "total": 1,
    "page": 1,
    "page_size": 500,
    "limit": 500,
    "date_from": "2026-12-09",
    "date_to": "2026-12-09",
    "rows": [
      {
        "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
        "employee_code": "CT5345",
        "employee_name": "Moksh Sharma",
        "attendance_date": "2026-12-09",
        "attendance_status": "present",
        "check_in_at": "2026-12-09T09:12:04+05:30",
        "check_out_at": "2026-12-09T18:05:11+05:30",
        "total_hours": 8.88,
        "late_minutes": 12,
        "overtime_minutes": 0,
        "source": "biometric",
        "company": "Cache Digitech"
      }
    ]
  }
}
```

Ordering: `attendance_date DESC`, then `employee_code ASC`.

### 2.3 Leave / OD / WFH / correction / Comp Off requests

```http
GET /api/v1/hrms/integration/requests?page=1&page_size=100&updated_since=2026-12-09T00:00:00+05:30
```

| Query | Type | Notes |
|-------|------|--------|
| `page` | int ≥ 1 | default `1` |
| `page_size` | int 1–500 | default `100` |
| `request_type` | string | `leave`, `on_duty`, `wfh`, `attendance_correction`, `compoff` (+ aliases like `leave-requests`, `on-duty-requests`, `wfh-requests`, `regularization`) |
| `status` | string | exact status string (lowercase) |
| `updated_since` | ISO datetime | incremental reconcile |
| `employee_code` | string | optional filter |

**Requires** key endpoint `requests`.

**Example response**

```json
{
  "success": true,
  "message": "OK",
  "data": {
    "total": 2,
    "page": 1,
    "page_size": 100,
    "request_type": null,
    "status": null,
    "updated_since": "2026-12-09T00:00:00+05:30",
    "rows": [
      {
        "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        "remote_id": "11111111-2222-3333-4444-555555555555",
        "request_type": "leave",
        "employee_code": "CT5345",
        "employee_name": "Moksh Sharma",
        "status": "approved",
        "start_date": "2026-12-12",
        "end_date": "2026-12-12",
        "detail": "LR-2026-0042",
        "reason": "Personal",
        "decided_at": "2026-12-09T11:20:00+05:30",
        "updated_at": "2026-12-09T11:20:00+05:30",
        "company": "Cache Digitech"
      },
      {
        "id": "0f5a8b2c-3d4e-5f60-7182-93a4b5c6d7e8",
        "remote_id": null,
        "request_type": "wfh",
        "employee_code": "CT5345",
        "employee_name": "Moksh Sharma",
        "status": "submitted",
        "start_date": "2026-12-10",
        "end_date": "2026-12-10",
        "detail": "full_day",
        "reason": "Client call",
        "decided_at": null,
        "updated_at": "2026-12-09T10:01:00+05:30",
        "company": "Cache Digitech"
      }
    ]
  }
}
```

`remote_id` is populated when the row was created/imported with an ERP/ESS external id marker (see §4 idempotency).

---

## 3) Webhooks HRMS → ERP — **SHIPPED** (enable with env; preferred for real-time)

**Enable (ops):**

```bash
HRMS_ERP_WEBHOOK_ENABLED=true
HRMS_ERP_WEBHOOK_URL=https://<erp-host>/api/v1/hrms/webhooks/events
HRMS_ERP_WEBHOOK_SECRET=<shared_hmac_secret>
# optional:
HRMS_ERP_WEBHOOK_TENANT_ID=<uuid>          # sent as X-Tenant-Id when set
HRMS_ERP_WEBHOOK_SSL_VERIFY=true           # false for LAN/self-signed staging
```

Emitter lives under `apps/api/src/modules/hr/erp_webhook/` (additive; HRMS UI unchanged). Retries via Celery `hr.erp_webhook_deliver`.

ERP endpoint (your side):

```http
POST https://<our-erp-host>/api/v1/hrms/webhooks/events
```

HRMS **will** call this for:

| `event_type` | When |
|--------------|------|
| `attendance.punch_upserted` | Biometric/attendance day rebuilt after punch ingest |
| `employee.created` | Employee master created |
| `employee.updated` | Employee master updated (incl. status) |
| `leave_balance.changed` | Balance credit/debit/import/approve side-effect |
| `leave.status_changed` | Leave approved / rejected / cancelled / manager_approved |
| `on_duty.status_changed` | OD status change |
| `wfh.status_changed` | WFH status change |
| `attendance_correction.status_changed` | Correction status change |

### Envelope (every event)

```json
{
  "event_id": "evt_01JQR8K3N5M6P7Q8R9S0T1U2V3",
  "event_type": "attendance.punch_upserted",
  "occurred_at": "2026-12-09T09:12:08+05:30",
  "employee_code": "CT5345",
  "resource": {
    "attendance_date": "2026-12-09",
    "attendance_status": "present",
    "check_in_at": "2026-12-09T09:12:04+05:30",
    "check_out_at": null,
    "source": "biometric",
    "hrms_attendance_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
  }
}
```

### Signing — HMAC-SHA256

| Header | Value |
|--------|--------|
| `Content-Type` | `application/json` |
| `X-HRMS-Signature` | `sha256=<hex>` |
| `X-HRMS-Event-Id` | same as `event_id` (dedupe) |
| `Idempotency-Key` | same as `event_id` |

**Algorithm:** `HMAC_SHA256(secret, raw_request_body_bytes)` over the exact JSON body (UTF-8, no re-serialization).

**Example**

```text
secret = whsec_test_replace_me
body   = {"event_id":"evt_01…","event_type":"attendance.punch_upserted",…}
header = X-HRMS-Signature: sha256=3f1a…  (hex digest)
```

Python verify sketch:

```python
import hmac, hashlib

def verify(secret: str, body: bytes, header: str) -> bool:
    got = header.removeprefix("sha256=").strip()
    expect = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(got, expect)
```

Shared secret rotation: ERP and HRMS store `HRMS_WEBHOOK_SIGNING_SECRET`; rotate by dual-accept old+new for 24h, then drop old.

### Sample bodies by type

**Leave status**

```json
{
  "event_id": "evt_01LEAVESTATUS000000000001",
  "event_type": "leave.status_changed",
  "occurred_at": "2026-12-09T11:20:00+05:30",
  "employee_code": "CT5345",
  "resource": {
    "hrms_request_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "external_id": "11111111-2222-3333-4444-555555555555",
    "request_type": "leave",
    "status": "approved",
    "start_date": "2026-12-12",
    "end_date": "2026-12-12",
    "previous_status": "submitted"
  }
}
```

**Leave balance**

```json
{
  "event_id": "evt_01LEAVEBAL00000000000001",
  "event_type": "leave_balance.changed",
  "occurred_at": "2026-12-09T11:20:05+05:30",
  "employee_code": "CT5345",
  "resource": {
    "year": 2026,
    "leave_balances": [
      {
        "leave_type_code": "CL",
        "closing_balance": 9.0,
        "used": 3.0
      }
    ]
  }
}
```

### Retry policy & SLA

| Item | Value |
|------|--------|
| Success | ERP returns `2xx` |
| Retry on | `5xx`, timeout, connection error |
| Backoff | 5s → 30s → 2m → 10m → 1h (max **8** attempts) |
| Give up | After final attempt; ERP must reconcile via GET |
| Dedup | ERP keys on `event_id` / `Idempotency-Key` |
| Target SLA | Punch visible in ERP DB **≤ few seconds** after HRMS accepts/rebuilds attendance (p95 under healthy workers) |
| Internal HRMS ingest | Punch → `hr_attendance` typically **~5–30s** after device/bridge availability |

Until webhooks are enabled and healthy in an environment, ERP should poll attendance for **today** every 15–30s as a stopgap; keep GET reconcile forever.

---

## 4) Submit APIs ERP → HRMS — **SHIPPED** (Integration write)  
*(shapes mirror ESS employee APIs; auth is API key + employee_code, not employee JWT)*

**Key scopes (Superadmin → API keys):** enable write endpoint ids  
`leave_requests_write`, `on_duty_requests_write`, `wfh_requests_write`, `attendance_corrections_write`  
alongside existing GET scopes. Comp Off write APIs are **deferred** (GET `requests` still includes `compoff`).

ERP POSTs when an employee acts in the app. HRMS returns a stable id; ERP stores it and uses it for cancel / status correlate.

Common headers:

```http
Content-Type: application/json
X-HRMS-Api-Key: <key>
Idempotency-Key: <erp_row_uuid>
```

Idempotency: same `Idempotency-Key` + same body → return original resource (no duplicate). Key = ERP row UUID.

### Status lifecycle (exact strings)

```text
draft → submitted → manager_approved → approved
                 ↘ rejected
                 ↘ cancelled
```

| Status | Meaning |
|--------|---------|
| `draft` | Created, not in approval queue |
| `submitted` | Pending approval (`pending` alias normalized → `submitted`) |
| `manager_approved` | Manager step done; may still need HR |
| `approved` | Final approve |
| `rejected` | Final reject |
| `cancelled` | Cancelled by employee/ERP while cancellable |

Aliases accepted on ingest: `pending` → `submitted`; `canceled` → `cancelled`.

### 4.1 Leave request

```http
POST /api/v1/hrms/integration/leave-requests
POST /api/v1/hrms/integration/leave-requests/{id}/cancel
```

**Create body**

```json
{
  "employee_code": "CT5345",
  "external_id": "11111111-2222-3333-4444-555555555555",
  "leave_type_code": "CL",
  "start_date": "2026-12-12",
  "end_date": "2026-12-12",
  "days_count": 1.0,
  "reason": "Personal",
  "submit": true
}
```

**Success response**

```json
{
  "success": true,
  "message": "Leave request created",
  "data": {
    "id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "external_id": "11111111-2222-3333-4444-555555555555",
    "document_number": "LR-2026-0042",
    "employee_code": "CT5345",
    "status": "submitted",
    "start_date": "2026-12-12",
    "end_date": "2026-12-12",
    "days_count": 1.0
  }
}
```

**Cancel** (while `draft` \| `submitted`):

```json
{ "reason": "Plans changed" }
```

### 4.2 On-duty

```http
POST /api/v1/hrms/integration/on-duty-requests
POST /api/v1/hrms/integration/on-duty-requests/{id}/cancel
```

```json
{
  "employee_code": "CT5345",
  "external_id": "22222222-2222-2222-2222-222222222222",
  "duty_date": "2026-12-10",
  "end_date": "2026-12-10",
  "portion": "full_day",
  "duty_location": "Client site — Pune",
  "purpose": "Implementation",
  "reason": null,
  "submit": true
}
```

`portion`: `full_day` \| `first_half` \| `second_half`.

### 4.3 WFH

```http
POST /api/v1/hrms/integration/wfh-requests
POST /api/v1/hrms/integration/wfh-requests/{id}/cancel
```

```json
{
  "employee_code": "CT5345",
  "external_id": "33333333-3333-3333-3333-333333333333",
  "wfh_date": "2026-12-10",
  "end_date": "2026-12-10",
  "portion": "full_day",
  "reason": "Network maintenance at office",
  "submit": true
}
```

### 4.4 Attendance correction

```http
POST /api/v1/hrms/integration/attendance-corrections
POST /api/v1/hrms/integration/attendance-corrections/{id}/cancel
```

```json
{
  "employee_code": "CT5345",
  "external_id": "44444444-4444-4444-4444-444444444444",
  "attendance_date": "2026-12-08",
  "field_name": "check_out",
  "new_value": "2026-12-08T18:30:00+05:30",
  "old_value": null,
  "reason": "Forgot to punch out",
  "submit": true
}
```

`field_name`: `check_in` \| `check_out` \| `attendance_status`.

### Validation error format

```json
{
  "success": false,
  "message": "Validation failed",
  "error": {
    "code": "VALIDATION_ERROR",
    "details": [
      { "field": "leave_type_code", "message": "Unknown leave type for employee company" },
      { "field": "days_count", "message": "Insufficient leave balance" }
    ]
  }
}
```

| HTTP | When |
|------|------|
| `400` / `422` | Validation |
| `401` | Missing/invalid API key |
| `403` | Key not allowed for write endpoint |
| `404` | Unknown `{id}` / employee |
| `409` | Idempotency conflict (same key, different body) |

> JWT ESS create/cancel remain for HRMS-native ESS only. Under the ERP-hub rule the mobile app must **not** call ESS/HRMS; ERP uses Integration write paths above.

**Validation errors (platform envelope):**

```json
{ "success": false, "message": "Unknown leave_type_code 'XX' for employee company", "errors": [] }
```

HTTP `422` for `ValidationException`. Canonical leave codes = those returned on `employees.leave_balances[].leave_type_code` for that company (do not invent codes).

**external_id / remote_id:**

- Create: send `external_id` = ERP row UUID (same as `Idempotency-Key`).
- Stored as `ess_remote_id:<uuid>` marker on the HRMS row.
- GET `requests.remote_id` = that ERP UUID when present.
- Status webhook `resource.external_id` = ERP UUID when known.
- Preferred ERP match order: **1) external_id → 2) hrms_request_id → 3) document_number**.

**Cancel:** only `draft` \| `submitted`. Path `POST …/{id}/cancel` body `{ "reason": "…" }`. Response `status=cancelled` + stable `id`.

---

## 5) Identity & time

### Join key

| Key | Role |
|-----|------|
| **`employee_code`** | **Primary join key** (e.g. `CT5345`) — always use this between ERP and HRMS |
| Machine / biometric code | May equal Emp ID or older entity prefixes (`CDPL5356`, `VPL…`, digit-only). HRMS resolves via `resolve_by_machine_code`: exact → digit suffix (`CDPL5356`→`CT5356`) → unique digit match; prefer `CT*` when ambiguous |
| Alternate codes | Do **not** invent a second public key; if machine ≠ Emp ID, HRMS maps internally — ERP should still store/serve `employee_code` |

### Timezone / punch timestamps

| Rule | Detail |
|------|--------|
| Business calendar | **Asia/Kolkata (IST)** |
| Attendance day | Derived from punch wall-clock in IST |
| Trailing `Z` on bridge punches | Often **false UTC** — HRMS treats as **IST wall clock** (strips `Z`, attaches `+05:30`) |
| Real offsets (`+05:30`, `+00:00`) | Parsed as-is, converted to IST for day key |
| Integration API output | Prefer offset-aware ISO (`…+05:30`). Consumers must not reinterpret `Z` as UTC for biometric-origin times without confirming source |
| ERP storage recommendation | Persist as timestamptz; display in IST; day bucket = IST date |

Attendance status strings (day row):  
`present`, `absent`, `half_day`, `work_from_home`, `holiday`, `late`, `week_off`, `on_duty`, `miss_punch`.

---

## 6) Sandbox

### Test API key

Issued by HR Superadmin → **API Keys** (endpoints: `employees`, `attendance`, `requests`, `calendar`; fields including `leave_balances`).  
Plaintext is shown once — store in ERP staging secrets. **No shared static key is published in docs.**

Ask ops for staging key name: `erp-ess-staging`.

### Test employees (examples — confirm on staging)

| employee_code | Notes |
|---------------|--------|
| `CT5345` | Demo employee used in manuals (Moksh Sharma) |
| `CT****` | Any active Cache Tech code with biometric mapping |
| Second entity | Prefer one `VPL*` / `CDPL*` mapped code to validate machine-code resolution |

Seed punches: punch on a mapped biometric device / bridge for that code; wait ~5–30s; then:

```http
GET /api/v1/hrms/integration/attendance?date_from=TODAY&date_to=TODAY
```

Leave balances: enable `leave_balances` on the key and GET employees, or import via HR leave-balance bulk UI.

### End-to-end leave approve/reject path (staging)

1. ERP `POST …/integration/leave-requests` with `Idempotency-Key=<erp_uuid>` → receive `id`, `status=submitted`.
2. HR admin (or manager ESS) approves/rejects in HRMS UI / HR APIs.
3. ERP observes via:
   - **Preferred:** webhook `leave.status_changed`
   - **Fallback:** `GET …/integration/requests?employee_code=CT5345&updated_since=…`
4. ERP updates local row + pushes app UI.
5. Optional cancel path: cancel while still `submitted`, confirm `cancelled`.

---

## 7) SLA checklist (joint)

| Goal | Mechanism |
|------|-----------|
| Punch in ERP DB within a few seconds of HRMS accepting it | Webhook `attendance.punch_upserted` (§3) |
| App UI updates shortly after | ERP push / SSE / FCM after local upsert |
| Missed webhook safety | GET attendance (today window) + GET requests (`updated_since`) |
| Stopgap before webhooks | Poll today attendance every 15–30s while app foregrounded |

### Shipped vs later summary

| Capability | Status |
|------------|--------|
| GET employees (+ leave_balances) | **SHIPPED** |
| GET attendance (date range) | **SHIPPED** |
| GET calendar (holiday calendars + dates) | **SHIPPED** |
| GET requests (leave/OD/WFH/correction/compoff + `updated_since`) | **SHIPPED** |
| API key auth + rotate/revoke | **SHIPPED** |
| Webhooks HRMS → ERP | **SHIPPED** (env-gated) |
| Integration POST create/cancel leave/OD/WFH/correction + idempotency | **SHIPPED** (API-key scoped) |
| Comp Off Integration writes | **Later** (GET only in v1) |
| Attendance `updated_since` / punch_events on GET | **Later** (additive only if added) |
| punch_events on webhook | **No** in v1 (day aggregate fields only) |

---

## 8) OpenAPI path list (quick reference)

```yaml
# SHIPPED — GET
GET  /api/v1/hrms/integration/employees
GET  /api/v1/hrms/integration/attendance
GET  /api/v1/hrms/integration/calendar
GET  /api/v1/hrms/integration/requests

# SHIPPED — ERP writes
POST /api/v1/hrms/integration/leave-requests
POST /api/v1/hrms/integration/leave-requests/{id}/cancel
POST /api/v1/hrms/integration/on-duty-requests
POST /api/v1/hrms/integration/on-duty-requests/{id}/cancel
POST /api/v1/hrms/integration/wfh-requests
POST /api/v1/hrms/integration/wfh-requests/{id}/cancel
POST /api/v1/hrms/integration/attendance-corrections
POST /api/v1/hrms/integration/attendance-corrections/{id}/cancel

# SHIPPED emitter → ERP receiver (your host)
POST https://<erp-host>/api/v1/hrms/webhooks/events
```

Code anchors:

- Integration routes: `apps/api/src/modules/hr/routers/integration_api_keys.py`
- Integration writes: `apps/api/src/modules/hr/service/integration_write_service.py`
- Field catalog: `apps/api/src/modules/hr/integration_catalog.py`
- Webhooks: `apps/api/src/modules/hr/erp_webhook/`
- Punch IST/`Z` rules: `apps/api/src/modules/hr/biometric_bridge/pull_service.py`
- Pipeline / latency: `docs/HRMS_Employee_App_Data_Pipeline_Analysis.md`

---

## 9) Ops reply checklist (ERP letter §C)

| Item | Answer |
|------|--------|
| Prod base | `https://api.iconnectplus.in` (**confirmed**) |
| Staging/LAN | Confirm current VM with ops (historically `http://172.16.200.<vm>:8000`); TLS often **self-signed / HTTP** on LAN → set ERP client `verify=false` or use public staging CA |
| Staging API key | Create in Superadmin → **API keys** named `erp-ess-staging`; scopes GET + write; `attendance_limit≥500`; **plaintext once via secure channel — not in chat** |
| Webhook secret | Share/rotate `HRMS_ERP_WEBHOOK_SECRET` via same secure channel; owner = HRMS platform / Superadmin ops |
| `X-Tenant-Id` | **Optional** — only if `HRMS_ERP_WEBHOOK_TENANT_ID` set |
| `X-HRMS-Timestamp` | **Yes** — unix seconds; recommend ±300s skew on ERP |
| ERP URL staging vs prod | You provide hosts; we set `HRMS_ERP_WEBHOOK_URL` per env |
| Comp Off writes | **v1 later** |
| ETA | Code **shipped** in this repo revision; staging cutover after env + key + ERP URL; prod after E2E §11 |
| Non-breaking | Legacy `/hr/` alias kept; GET field names frozen; future `updated_since` additive only |

---

*Contract owner: HRMS platform. ERP consumes GET + writes + webhooks; keep polling until webhook health is confirmed, then relax.*
