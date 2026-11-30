# HRMS Security Audit Report

**Document:** Code-verified security audit against `docs/HRMS_Security_Audit_and_Architecture.md`  
**Product:** iConnect Plus (Enterprise ERP)  
**Audit date:** 2026-11-30  
**Remediation pass:** 2026-11-30 (P0/P1 code fixes + forgot-password removed from login UI)  
**Scope:** Authentication/session stack used by HRMS, HR (`/api/v1/hrms`), ESS (`/api/v1/ess`), Payroll (`/api/v1/payroll`), integration/public/ADMS surfaces  
**Method:** Static code review only (no live penetration test, no production secret inspection)  
**Architecture note:** Backend is **Python FastAPI + SQLAlchemy + PostgreSQL**; frontend is **Next.js**. HRMS uses the shared Foundation auth module (not a separate Node/Express auth service).

> This report is an evidence-based findings document. It does **not** certify the system as secure. Unresolved Critical/High items should be remediated or formally risk-accepted before production go-live.

### Remediation applied (2026-11-30)

| Finding | Status |
|---------|--------|
| F-01 Password-reset Redis helpers | **Fixed** (hash + TTL + atomic pop); self-service disabled by default |
| F-02 Login rate limiting | **Fixed** (wired + login no longer exempt; default 20/15m) |
| F-03 Access token TTL | **Fixed** (default 15 minutes) |
| F-04 Fixed temp / demo login | **Fixed** (random temps; `ALLOW_DEMO_LOGIN` default false) |
| F-05 MFA challenge binding | **Partial** (challenge token required; privileged MFA still not enforced) |
| F-06 Default JWT/PII secrets | **Partial** (refuse defaults outside development) |
| F-07 Logout / password-change revoke | **Fixed** (refresh revoked; change re-issues session) |
| F-08 Login enumeration | **Fixed** (generic failures for inactive/locked) |
| F-09 ESS bank mask | **Partial** (ESS bank masked; HR admin full reveal still by permission) |
| F-10 Profile update audit | **Fixed** (field-name-only audit) |
| F-11 Payroll read-gated writes | **Fixed** (`update`/`export` permissions) |
| F-14 Device API key | **Fixed** (required when `device_code` present) |
| F-21 ESS DOB passwords | **Fixed** (off by default via `ESS_DOB_PASSWORD_ENABLED`) |
| Login UI forgot-password link | **Removed**; `/forgot-password` shows contact-admin message |

**Redaction policy:** No real passwords, tokens, API keys, encryption keys, or employee PII are included. Defaults and code identifiers only.

---

## Executive summary

The platform has several solid foundations: **bcrypt password hashing**, **HttpOnly auth cookies**, **refresh-token rotation with reuse detection**, **Fernet field encryption for HR PII columns**, **broad backend RBAC on HR/Payroll routers**, and **append-only audit APIs**.

However, multiple **P0 gaps** block a clean production security posture:

1. Self-service password reset calls Redis helpers that **do not exist** (`set_password_reset` / `pop_password_reset`).
2. Login / refresh are **exempt from API rate limiting**; dedicated login rate limiting is **disabled by default** and unused.
3. Default access JWT lifetime is **7 days** for non-privileged users; JWT lacks `iss`/`aud`/`jti`.
4. MFA is **not enforced** for privileged roles; MFA verify does **not** bind the challenge token; TOTP secret column is used as plaintext.
5. Hardcoded temporary password constant and **`ALLOW_DEMO_LOGIN=true` by default**.
6. Sensitive employee/bank/payroll data is often returned **unmasked** to authorized callers; profile updates are **not audited**.
7. Payroll update/export endpoints are gated with **read** permissions; no same-user maker-checker.

**Overall checklist posture:** mixed Pass / Partial / Fail — **not production-ready** without P0 remediation or documented risk acceptance.

---

## Control checklist (Pass / Fail / Partial / N/A)

| ID | Control | Status | Evidence summary |
|----|---------|--------|------------------|
| AUTH-01 | Passwords use Argon2id/bcrypt with unique salts | **Pass** | `bcrypt` + `gensalt()` in `apps/api/src/security/password.py` |
| AUTH-02 | Generic login/reset responses prevent enumeration | **Partial** | Forgot-password generic; inactive/locked login messages differ |
| AUTH-03 | Login, OTP, reset endpoints rate-limited | **Fail** | `/auth/login` exempt; `LOGIN_RATE_LIMIT` default `0`; `increment_login_attempts` never called |
| AUTH-04 | Failed attempts tracked and throttled/locked safely | **Partial** | Per-account lockout (5 / 15 min); no IP/device progressive delay |
| AUTH-05 | MFA enforced for privileged roles | **Fail** | Opt-in only; no role enforcement; MFA verify unbound |
| TOK-01 | Access token expiry and claims validated | **Partial** | `exp` + `type` checked; no `iss`/`aud`; default TTL 10080 min |
| TOK-02 | Signing keys securely stored and rotated | **Partial** | Env `JWT_SECRET_KEY`; insecure default; no `kid`/rotation |
| TOK-03 | Refresh rotation, reuse detection, revocation | **Partial** | Rotation + reuse detection present; JWT (not opaque); logout does not revoke refresh rows |
| TOK-04 | Logout / password reset / disable revokes sessions | **Partial** | Reset/disable revoke sessions; logout omits refresh revoke; `change_password` does not revoke |
| ENC-01 | HTTPS/TLS enforced | **Partial** | Nginx HSTS configs exist; FastAPI does not enforce HTTPS/HSTS |
| ENC-02 | Database, backups, file storage encrypted at rest | **Partial** | App field/blob encryption; DB disk/backup encryption not evidenced in repo |
| ENC-03 | Sensitive fields encrypted with managed keys | **Partial** | Fernet (`PII_ENCRYPTION_KEY`); env defaults; no KMS |
| ENC-04 | Decryption restricted, masked, audited | **Partial** | Auto-decrypt on read; HR/ESS/integration often return cleartext; limited reveal audit |
| RBAC-01 | Backend checks permissions on every protected API | **Partial** | Strong on `/hrms` + `/payroll`; gaps: module-admin unlock, nav-access, public/ADMS/integration |
| RBAC-02 | Record-level scope prevents IDOR/BOLA | **Partial** | Company/branch + ESS ownership; HR admin scope is org-wide within tenant |
| RBAC-03 | Privilege changes audited and protected | **Pass** | Access-role / superadmin security events logged |
| API-01 | Input validation and parameterized queries | **Pass** | Pydantic + ORM; input validation middleware |
| API-02 | CORS, security headers, upload controls | **Partial** | Explicit CORS + headers + upload limits; no HSTS on API; no CSRF tokens |
| API-03 | Secrets/sensitive values excluded from responses/logs | **Partial** | Weak defaults; integration can export rich payroll JSON; audit values not auto-redacted |
| DATA-01 | Payroll and sensitive employee data minimized/masked | **Partial** | Onboarding/ESS KYC masking; HR admin + ESS bank + integration expose full values |
| DATA-02 | Payroll lock, maker-checker, adjustment controls | **Partial** | Status workflow exists; no submitter≠approver; weak update permissions |
| AUD-01 | Security and business-critical events logged | **Partial** | Login/refresh-reuse/roles logged; employee profile **updates** not logged |
| AUD-02 | Audit logs protected from modification/deletion | **Pass** | Application exposes GET/list only for audit |
| AUD-03 | Alerts, retention, and access review defined | **Fail** | No SIEM/alerts/retention automation in application code |
| OPS-01 | Dependency/secret scans and patch process | **Fail** | No `.github/workflows` security/Dependabot evidence in this repo tree |
| OPS-02 | Backup restore and incident response tested | **N/A / Fail** | No restore-test evidence in repo; IR mini-flow exists only as documentation |

---

## Findings

### Finding-01 — Self-service password reset Redis helpers missing

| Field | Detail |
|-------|--------|
| **Severity** | **Critical** |
| **Control** | AUTH (password reset flow §9), TOK-04 |
| **Affected** | `apps/api/src/modules/foundation/service/auth_service.py` (`request_password_reset`, `reset_password`); `apps/api/src/core/redis.py` (`SessionStore`); endpoints `POST /api/v1/auth/password/forgot`, `POST /api/v1/auth/password/reset` |
| **Current implementation** | Reset generates `secrets.token_urlsafe(32)` and calls `self._store.set_password_reset(...)` / `pop_password_reset(...)`. `SessionStore` defines neither method (class ends after avatar helpers). |
| **Risk / business impact** | Forgot-password flow fails at runtime (AttributeError) or is non-functional. Users cannot self-recover; ops may fall back to shared temporary passwords. If an alternate store were added later without hashing tokens, plaintext reset tokens could be stored. |
| **Recommended remediation** | Implement `set_password_reset` / `pop_password_reset` on `SessionStore`: store **SHA-256 hash** of token → user_id with TTL; atomic pop; never log the raw token. Add unit/integration tests. Until fixed, document that only admin-issued temporary passwords work. |
| **Verification test** | Call forgot → confirm Redis key uses hashed token; complete reset once → second use fails; missing methods must not raise AttributeError. |

**Impact of change:** Non-breaking if new Redis methods are additive. Do not change production SMTP or reset email templates without a UAT pass.

---

### Finding-02 — Login endpoints exempt from rate limiting; dedicated limiter unused

| Field | Detail |
|-------|--------|
| **Severity** | **Critical** |
| **Control** | AUTH-03, AUTH-04 |
| **Affected** | `apps/api/src/middleware/rate_limit.py` (`_EXEMPT_SUFFIXES` includes `/auth/login`, `/auth/refresh`, `/auth/logout`); `apps/api/src/core/config.py` (`LOGIN_RATE_LIMIT` default `0`); `SessionStore.increment_login_attempts` never called from auth service |
| **Current implementation** | Account lockout exists after failed password verification when the user is resolved. Global/write rate limits do **not** apply to login. IP login counter exists but is dead code when limit ≤ 0 and is never invoked. |
| **Risk / business impact** | Credential stuffing / password spraying against login and refresh. Account enumeration via timing + distinct error paths under high volume. |
| **Recommended remediation** | Remove login/MFA/forgot/reset from exemptions **or** wire `increment_login_attempts` (account + IP). Set production `LOGIN_RATE_LIMIT` > 0. Keep generic 429 responses. |
| **Verification test** | Security test case #6: repeated failed login → 429 / progressive delay + audit event; valid user still authenticates after window. |

**Impact of change:** Enabling limits can block legitimate high-frequency UAT/AppScan traffic — tune limits and document exemptions for health only.

---

### Finding-03 — Default access token lifetime is 7 days (non-privileged)

| Field | Detail |
|-------|--------|
| **Severity** | **Critical** (production default risk) |
| **Control** | TOK-01, hard requirement “No long-lived access token” |
| **Affected** | `apps/api/src/core/config.py` (`JWT_ACCESS_TOKEN_EXPIRE_MINUTES` default `10080`); `apps/api/src/security/jwt.py` |
| **Current implementation** | Privileged `super_admin` / `platform_admin` / `tenant_admin` capped at 15 minutes. Ordinary HR/employee/payroll users inherit **7-day** access JWT unless env overridden. |
| **Risk / business impact** | Stolen access cookie/token grants long-lived API access to HR/payroll data without refresh participation. |
| **Recommended remediation** | Production default **5–15 minutes** for all roles; rely on refresh rotation. Keep longer TTL only in local development via explicit env. |
| **Verification test** | Security test #1: expired access → 401; privileged and employee TTLs match config. |

**Impact of change:** Shortening TTL increases refresh traffic and may log users out more often if refresh cookies fail — coordinate frontend cookie refresh path before production cutover.

---

### Finding-04 — Hardcoded temporary password and demo-login defaults

| Field | Detail |
|-------|--------|
| **Severity** | **Critical** |
| **Control** | AUTH-01/02, API-03, hard requirements on secrets |
| **Affected** | `apps/api/src/modules/foundation/service/user_service.py` (`DEFAULT_TEMPORARY_PASSWORD`); `module_access_service.py`, `org_access_email_service.py`, `auth_service.py` (legacy temp acceptance); `ALLOW_DEMO_LOGIN` default `True` in `config.py` |
| **Current implementation** | Well-known temporary password constant used when issuing/resetting user passwords. Demo login acceptance enabled by default. |
| **Risk / business impact** | Predictable first passwords across tenants if email delivery fails or users do not change password. Demo credentials usable if flag left on in UAT/prod. |
| **Recommended remediation** | Generate per-user cryptographically random temporary passwords; force `must_change_password`; set `ALLOW_DEMO_LOGIN=false` in all non-local environments; remove legacy plaintext temp acceptance after migration window. |
| **Verification test** | Issue temp password twice → different values; with `ALLOW_DEMO_LOGIN=false`, known demo passwords rejected. |

**Impact of change:** Breaking for scripts/docs that assume a fixed temp password. Communicate to ops before deploy.

---

### Finding-05 — MFA not enforced; challenge token unused; TOTP secret stored as usable plaintext

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | AUTH-05 |
| **Affected** | `auth_service.verify_mfa`, `auth_service._login_inner` (MFA branch); `MfaVerifyRequest` in `schemas.py` (email + otp only); `sec_user.mfa_secret_encrypted` used directly with `pyotp.TOTP(...)` |
| **Current implementation** | If `mfa_enabled`, login returns `mfa_required` + an access-typed JWT with a random `session_id`. `POST /auth/mfa/verify` accepts email+OTP only — **does not require or validate** `mfa_challenge_token`. No code enforces MFA for HR/payroll/super admin. Column name implies encryption; usage is plaintext TOTP secret. |
| **Risk / business impact** | Privileged HR/payroll accounts can remain single-factor. OTP can be attempted without proving possession of the login challenge. DB leak of MFA secrets enables immediate second-factor bypass. |
| **Recommended remediation** | Issue short-lived `type=mfa_challenge` token; require it on verify; encrypt TOTP secrets with field crypto; mandate MFA for privileged `user_type` / payroll permissions; rate-limit MFA verify. |
| **Verification test** | MFA verify without challenge → 401; privileged user without MFA → blocked at login policy; encrypted secret decrypts only in verify path. |

---

### Finding-06 — JWT claims incomplete; signing key defaults and no rotation

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | TOK-01, TOK-02 |
| **Affected** | `apps/api/src/security/jwt.py`; `JWT_SECRET_KEY` / `PII_ENCRYPTION_KEY` defaults `change-me-in-production` |
| **Current implementation** | HS256; validates signature + optional `type`. No `iss`, `aud`, or access-token `jti`. Short secrets are padded. No key ID rotation strategy. |
| **Risk / business impact** | Tokens from misconfigured environments may be accepted across deployments if secrets collide. Default secrets catastrophic if shipped to production. |
| **Recommended remediation** | Refuse boot outside development when secrets equal defaults (partially done for field encryption). Add `iss`/`aud` validation; plan `kid` rotation; store secrets in a secrets manager. |
| **Verification test** | Security tests #2–3: wrong issuer/audience/signature → 401; app fails closed if default secret in non-dev. |

---

### Finding-07 — Logout and password change incomplete session invalidation

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | TOK-03, TOK-04 |
| **Affected** | `auth_service.logout`, `auth_service.change_password`; `session_repository.revoke` / `revoke_all_for_user` (sessions only) |
| **Current implementation** | Logout revokes `sec_session` + Redis entry but does **not** call `revoke_all_refresh_for_session`. Refresh still fails afterward because `get_active(session_id)` returns None — hygiene gap. `change_password` updates hash and audits but **does not revoke sessions**. `get_active` ignores `expires_at`. |
| **Risk / business impact** | Stolen refresh/session after password change remains valid until absolute JWT/session end. Absolute session timeout not enforced. |
| **Recommended remediation** | On logout, password change, role change, and disable: revoke all sessions **and** refresh rows for the user/session; enforce `expires_at` in `get_active`; offer “logout all sessions”. |
| **Verification test** | Security tests #7–8: logout then refresh → 401; after password change, prior refresh/access rejected. |

---

### Finding-08 — Account enumeration via distinct login errors

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** |
| **Control** | AUTH-02 |
| **Affected** | `auth_service._login_inner` inactive message; `AccountLockedException` |
| **Current implementation** | Invalid credentials → generic message. Inactive → “This account is inactive…”. Locked → account locked message. |
| **Risk / business impact** | Attackers can confirm account existence and state. |
| **Recommended remediation** | Always return the same login failure message; encode lockout via constant delay + generic text; keep detailed reason only in audit logs. |
| **Verification test** | Unknown vs inactive vs locked → identical client-visible error. |

---

### Finding-09 — ESS bank details returned unmasked; HR profile APIs return full PII

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | ENC-04, DATA-01 |
| **Affected** | `apps/api/src/modules/ess/service.py` (`get_bank` full account; `get_kyc` masks IDs); `apps/api/src/modules/hr/schemas.py` `EmployeeProfileResponse`; `employee_profile_service._enrich` |
| **Current implementation** | Fernet encrypts bank/Aadhaar/PAN at rest. ORM decrypts on load. HR profile read with `hr.employee_profile:read` returns full cleartext. ESS KYC masks; ESS bank does not. |
| **Risk / business impact** | XSS, over-privileged HR role, or log/proxy capture exposes bank/tax identifiers. Violates minimize/mask guidance. |
| **Recommended remediation** | Default-mask bank/tax in list and self-service views; require explicit `bank_details.reveal` / `kyc.reveal` permission + audit for full values. |
| **Verification test** | Security test #10: unauthorized reveal denied + audited; authorized list shows masked only. |

---

### Finding-10 — Employee profile updates not audited; audit payloads not auto-redacted

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | AUD-01, API-03 |
| **Affected** | `employee_profile_service.update` (no `log_entity_change`); create is audited; `AuditRepository.create_log` stores provided JSON without PII redaction |
| **Current implementation** | Bank/KYC updates can occur without entity audit trail. If callers log before/after values, full PII may persist in audit storage. |
| **Risk / business impact** | Undetected payroll-critical PII tampering; audit store becomes a secondary PII repository. |
| **Recommended remediation** | Audit profile updates with **field names + masked values** only; add redaction helper for sensitive keys before insert. |
| **Verification test** | Security test #14: update bank → audit has masked account only; no raw PAN/Aadhaar/password. |

---

### Finding-11 — Payroll mutating endpoints gated by read permissions; no maker-checker

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | DATA-02, RBAC-01 |
| **Affected** | `apps/api/src/modules/payroll/routers/__init__.py`: `PATCH .../payslips/{id}`, `PATCH .../payroll-runs/{id}`, `PATCH .../run-lines/{id}`, `GET .../bank-export` use `*:read` or `payslip:read`; `payroll_run_service.approve` does not compare submitter vs approver |
| **Current implementation** | Separate `submit` / `approve` permission codes exist, but same user can hold both and approve own submission. Several write/export routes incorrectly require only read. |
| **Risk / business impact** | Fraudulent payroll edits/exports by users with read-only intent; weak four-eyes control. |
| **Recommended remediation** | Map PATCH/export to `update`/`export` permissions; enforce `submitted_by != approved_by` (configurable); lock closed periods against edits. |
| **Verification test** | Security tests #5, #11: read-only user cannot PATCH; submitter cannot approve same run. |

---

### Finding-12 — Module-admin assignment bypasses fine-grained SecRole permissions

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | RBAC-01 |
| **Affected** | `apps/api/src/modules/foundation/dependencies.py` `_module_assignment_unlocks` |
| **Current implementation** | Users with module role `admin` for an ERP module unlock **all** permission codes for that module without explicit SecRole grants. |
| **Risk / business impact** | Broader-than-intended HR/payroll API access if module admin is treated as navigation entitlement. |
| **Recommended remediation** | Restrict unlock to a documented allowlist, or require SecRole for mutating/sensitive permissions (`payroll.*`, `bank_details.reveal`, etc.). |
| **Verification test** | Module-admin without `payroll.run:approve` → approve denied. |

---

### Finding-13 — Integration API key can export salary/payslip JSON without JWT

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | DATA-01, API-03, RBAC-02 |
| **Affected** | `GET /api/v1/hrms/integration/employees` (`integration_api_keys.py`); field catalog in integration services |
| **Current implementation** | Auth is `X-HRMS-Api-Key` only. Configurable fields may include salary, payroll, and full `payslip_json`. |
| **Risk / business impact** | Single leaked key enables bulk payroll/PII exfiltration outside user RBAC and MFA. |
| **Recommended remediation** | Default deny sensitive fields; require explicit superadmin acknowledgment to enable payslip/salary; IP allowlist; short-lived keys; rotate; audit every export page. |
| **Verification test** | Key without salary fields cannot receive salary; export creates audit event; revoked key → 401. |

---

### Finding-14 — Biometric device-sync accepts device_code without API key

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | DATA (attendance device keys), API-01 |
| **Affected** | `BiometricDeviceService.device_sync` in `compoff_bio_service.py`; `POST /api/v1/hrms/attendance/device-sync` |
| **Current implementation** | If `device_code` + `api_key` → verify key. Else if only `device_code` → lookup by code for callers that already passed JWT + `hr.attendance:create`. ADMS `/iclock/*` remains unauthenticated by design with serial registration checks. |
| **Risk / business impact** | Over-scoped JWT user can inject punches for any known device code; ADMS surface increases attack area if serials leak. |
| **Recommended remediation** | Always require device API key for punch ingest (even with JWT); rotate keys; network-restrict ADMS; alert on unknown serial probes. |
| **Verification test** | device-sync without key → 401/403; unknown serial does not mutate attendance. |

---

### Finding-15 — CORS/security headers present; CSRF and HSTS incomplete at API layer

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** |
| **Control** | ENC-01, API-02 |
| **Affected** | `apps/api/src/main.py` (CORSMiddleware); `middleware/security_headers.py`; `docker/nginx/*.conf` (HSTS); cookie auth in `auth_cookies.py` |
| **Current implementation** | Explicit CORS origins; security headers (nosniff, frame deny, referrer, no-store). No HSTS on FastAPI middleware. Cookie auth uses HttpOnly + SameSite; **no CSRF token** middleware. |
| **Risk / business impact** | Mis-terminated TLS or missing edge HSTS weakens transport guarantees. Cookie-authenticated state-changing POSTs may be CSRF-susceptible depending on SameSite and browser. |
| **Recommended remediation** | Enforce HSTS at edge for production; add CSRF for cookie-authenticated mutating requests or Prefer header/custom header requirement; keep `AUTH_COOKIE_SECURE=true`. |
| **Verification test** | HTTP→HTTPS redirect + HSTS on prod URL; cross-site POST without CSRF/custom header rejected. |

---

### Finding-16 — Database SSL and backup encryption not enforced in application code

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** |
| **Control** | ENC-01, ENC-02, OPS-02 |
| **Affected** | `database/session.py` (connect timeout only); entrypoint docs mention `sslmode=require`; no restore-test artifacts in repo |
| **Current implementation** | App does not require `sslmode=require`. Disk/backup encryption depends on hosting — not evidenced here. |
| **Risk / business impact** | Cleartext DB traffic on untrusted networks; untested backups → extended RTO/RPO after incident. |
| **Recommended remediation** | Require SSL in non-dev DATABASE_URL; document managed disk/backup encryption; schedule restore drills; record evidence. |
| **Verification test** | Non-SSL connection refused in staging; restore drill checklist signed. |

---

### Finding-17 — Field encryption uses Fernet with env-derived keys (not KMS / AES-GCM envelope)

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** |
| **Control** | ENC-03 |
| **Affected** | `apps/api/src/security/field_crypto.py`; `PII_ENCRYPTION_KEY` default; platform `FIELD_ENCRYPTION_KEYS` MultiFernet |
| **Current implementation** | Fernet (AES-CBC + HMAC under the hood) with optional PBKDF2 derivation from passphrase. Workable authenticated encryption, but not cloud KMS envelope design from the audit baseline. |
| **Risk / business impact** | Key compromise in env/.env backups exposes all PII ciphertext. Weak/default passphrase is catastrophic. |
| **Recommended remediation** | Forbid default key outside development; move to KMS envelope encryption with versioned DEKs; dual-read during rotation. |
| **Verification test** | App refuses default key in staging; rotate key and still decrypt old `enc1:` values during overlap. |

---

### Finding-18 — Microsoft Entra SSO referenced but not implemented

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** |
| **Control** | AUTH-05 / MFA-SSO section |
| **Affected** | Rate-limit exemptions for `/auth/microsoft/*`; env vars in config/`.env.example`; OAuth Redis helpers present; **no** microsoft auth router/service under `apps/api/src` |
| **Current implementation** | Planned surface only. |
| **Risk / business impact** | Organizations expecting Entra conditional access do not get it; custom password auth remains sole path. |
| **Recommended remediation** | Implement OIDC with issuer/audience/tenant validation **or** remove dead exemptions/env until ready. |
| **Verification test** | N/A until implemented — then validate nonce/state/tenant binding. |

---

### Finding-19 — No SIEM/alerts/retention; no dependency/secret scan pipeline in repo

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** |
| **Control** | AUD-03, OPS-01, OPS-02 |
| **Affected** | Audit read API only; no `.github/workflows` security scanning found in this workspace |
| **Current implementation** | Security events can be written and read with `foundation.audit:read`. No alert rules, retention jobs, Dependabot/CodeQL/gitleaks workflows evidenced. |
| **Risk / business impact** | Attacks may go unnoticed; vulnerable dependencies may accumulate. |
| **Recommended remediation** | Add CI secret + dependency scanning; define audit retention; forward critical events (`auth.refresh_reuse`, privilege changes, payroll approve) to monitoring. |
| **Verification test** | Pipeline fails on planted fake secret; alert fires on simulated refresh-reuse event in non-prod. |

---

### Finding-20 — Password reset token intended to be stored in Redis as raw token key (design gap once helpers exist)

| Field | Detail |
|-------|--------|
| **Severity** | **Medium** (design; currently broken per Finding-01) |
| **Control** | Password reset §2 / hashing table |
| **Affected** | `auth_service.request_password_reset` |
| **Current implementation** | Token generated with `token_urlsafe`; call signature passes raw `token` into store. Baseline requires **store only hash** of reset token. |
| **Risk / business impact** | Redis dump would yield usable reset tokens if stored raw. |
| **Recommended remediation** | When implementing Finding-01, key by `sha256(token)` only. |
| **Verification test** | Redis contains hash only; raw token works once via API. |

---

### Finding-21 — ESS DOB-derived default password pattern

| Field | Detail |
|-------|--------|
| **Severity** | **High** |
| **Control** | AUTH-01/04, password policy |
| **Affected** | `apps/api/src/security/ess_default_password.py`; `auth_service.login_ess` |
| **Current implementation** | Legacy ESS login may accept DOB-derived password and bootstrap a user hash from it. |
| **Risk / business impact** | Predictable passwords if DOB and employee code are known (common in orgs). |
| **Recommended remediation** | Disable DOB password path in production; force random invite passwords + MFA for ESS. |
| **Verification test** | With flag off, DOB password rejected; only bcrypt hash login works. |

---

### Finding-22 — `GET /api/v1/hrms/nav-access` authenticated without permission code

| Field | Detail |
|-------|--------|
| **Severity** | **Low** |
| **Control** | RBAC-01 |
| **Affected** | HR superadmin router nav-access handler |
| **Current implementation** | Any logged-in user can call; returns navigation access metadata. |
| **Risk / business impact** | Information disclosure about module entitlements; usually low if payload is non-sensitive. |
| **Recommended remediation** | Confirm payload minimization; optionally require a base HR permission. |
| **Verification test** | Response contains no PII/payroll; unauthorized roles get minimal nav. |

---

## Positive controls observed (do not regress)

| Area | Evidence |
|------|----------|
| bcrypt hashing with per-password salt | `security/password.py` |
| Password policy (complexity) | same module |
| HttpOnly Secure cookies preferred over localStorage | `auth_cookies.py`, `apps/web/src/lib/auth.ts` |
| Refresh rotation + reuse detection | `auth_service.refresh`, `REFRESH_REUSE_DETECTION` |
| Refresh token stored as SHA-256 hash | `session_repository.store_refresh_token` + `hash_token` |
| Session UA binding options | `SESSION_BIND_USER_AGENT` |
| HR PII columns encrypted at rest | `EncryptedString` on `hr_employee_profile` |
| Most HR/Payroll routes use `require_permission` | `hr/routers/__init__.py`, `payroll/routers/__init__.py` |
| ESS payslip/document ownership checks | `ess/service.py` |
| Privilege assignment audited | `access_role_service`, `superadmin_service` |
| Audit API append-only from app | foundation audit router GET-only |
| Input validation + upload size limits | middleware + config |
| Parameterized ORM access | SQLAlchemy repositories |

---

## Hard-requirements scorecard (§10)

| Rule | Result |
|------|--------|
| No plaintext password/OTP/API key/refresh/secret in DB/logs/source | **Fail** — hardcoded temp password constant; MFA secret plaintext; demo defaults |
| No authz based solely on frontend | **Pass** (backend RBAC present; gaps elsewhere) |
| No sensitive endpoint without authz + scope | **Partial** — integration/ADMS/public onboarding exceptions |
| No public employee/payroll/document storage | **Partial** — downloads via auth routes; confirm object ACLs in deployed MinIO/S3 |
| No long-lived access token; refresh with rotation/revocation | **Fail** — 7-day default access TTL |
| No reversible password encryption | **Pass** (bcrypt) |
| No sensitive data in JWT/URLs/errors | **Partial** — JWT has ids only; reset URL carries raw token query param |
| No payroll finalization without permission + audit | **Partial** — permissions exist; maker-checker missing; some writes use read permission |
| No prod with known Critical/High without acceptance | **Owner decision required** |
| No prod data in local/UAT unmasked | **Not verified in code** |

---

## Remediation plan (prioritized)

### P0 — Before production (blockers)

| Priority | Finding | Owner suggestion | Notes / change impact |
|----------|---------|------------------|------------------------|
| P0.1 | Finding-01 password reset store | Auth/Foundation | Additive Redis methods; hash tokens; low blast radius |
| P0.2 | Finding-02 login rate limits | Auth/Platform | Config + middleware; may affect scanners — tune |
| P0.3 | Finding-03 short access TTL | Auth | **Behavior change** for all users — validate refresh UX first |
| P0.4 | Finding-04 temp/demo passwords | Auth/Org | **Breaking** for fixed-password scripts |
| P0.5 | Finding-07 logout/password-change revocation | Auth | Mostly additive revoke calls |
| P0.6 | Finding-06 reject default JWT/PII secrets outside dev | Platform | **Can prevent boot** if env not set — coordinate deploy |
| P0.7 | Finding-11 payroll permission fixes + maker-checker flag | Payroll | Permission rename may break role seeds — migrate roles |
| P0.8 | Finding-10 audit profile updates (masked) | HR | Additive logging |
| P0.9 | Finding-13 tighten integration field defaults | HR Superadmin | May break consumers relying on salary/payslip fields — version keys |
| P0.10 | Finding-21 disable ESS DOB passwords in prod | Auth/HR | **Breaking** for employees still on DOB password |

### P1 — High priority (near-term)

| Priority | Finding | Focus |
|----------|---------|--------|
| P1.1 | Finding-05 | MFA enforce + challenge binding + encrypt TOTP secrets |
| P1.2 | Finding-09 | Mask bank/tax by default; controlled reveal |
| P1.3 | Finding-12 | Narrow module-admin unlock |
| P1.4 | Finding-14 | Require device API keys always |
| P1.5 | Finding-08 | Generic login errors |
| P1.6 | Finding-15 | CSRF + edge HSTS verification |
| P1.7 | Finding-16/17 | DB SSL required; KMS roadmap |
| P1.8 | Finding-19 | CI dependency/secret scans; critical-event alerts |

### P2 — Maturity

| Priority | Finding | Focus |
|----------|---------|--------|
| P2.1 | Finding-18 | Entra ID SSO with conditional access |
| P2.2 | Finding-19/OPS-02 | SIEM, retention, restore drills, access reviews |
| P2.3 | Independent penetration test + security regression suite from §13 test cases |
| P2.4 | Finding-22 | Minimize nav-access payload |

---

## Suggested verification pack (map to §13)

| # | Test case | Related findings |
|---|-----------|------------------|
| 1 | Expired access → 401 | F-03, F-06 |
| 2 | Bad signature/iss/aud → 401 | F-06 |
| 3 | Disabled user / revoked session → 401 | F-07 |
| 4 | Employee A → B payslip/doc → 403/404 | Positive ESS checks; retest after changes |
| 5 | Employee changes own role/salary → rejected | F-11, mass-assignment review |
| 6 | Repeated failed login throttled + logged | F-02, F-08 |
| 7 | Refresh reuse → family revoke | Positive control; retest after logout fix |
| 8 | Logout invalidates refresh | F-07 |
| 9 | Reset token expired/used → rejected | F-01, F-20 |
| 10 | Unauthorized sensitive reveal denied + logged | F-09, F-10 |
| 11 | Locked payroll period blocks edits | F-11 |
| 12 | Bad/oversize upload rejected | Positive upload limits |
| 13 | SQLi / mass assignment safe | API-01 Pass; profile `status` mass-assignment review |
| 14 | Audit has no raw secrets/PII | F-10 |
| 15 | Backup restore usable | F-16 / OPS-02 |

---

## Audit conclusion

The HRMS security review was performed against the controls in `docs/HRMS_Security_Audit_and_Architecture.md`. Findings are categorized by severity with file/endpoint evidence, risk, remediation, and verification tests.

**Verdict:** The codebase is **not ready to be marked production-secure**. Foundational cryptography and many RBAC hooks exist, but Critical issues in password reset, login throttling, token lifetime defaults, and credential bootstrap practices must be fixed or formally risk-accepted by the designated security owner.

**Residual risk statement:** Even after P0 fixes, absence of enforced MFA, KMS-backed field keys, maker-checker payroll, and operational scanning/alerting leaves High residual risk for privileged HR/payroll compromise and bulk data export abuse.

---

## Appendix A — Key file index

| Topic | Path |
|-------|------|
| Password hashing | `apps/api/src/security/password.py` |
| JWT | `apps/api/src/security/jwt.py` |
| Auth service | `apps/api/src/modules/foundation/service/auth_service.py` |
| Auth routes | `apps/api/src/modules/foundation/routers/auth.py` |
| Sessions / refresh | `apps/api/src/modules/foundation/repository/session_repository.py` |
| Redis / rate helpers | `apps/api/src/core/redis.py` |
| Rate limit middleware | `apps/api/src/middleware/rate_limit.py` |
| Config defaults | `apps/api/src/core/config.py` |
| RBAC dependencies | `apps/api/src/modules/foundation/dependencies.py` |
| Field crypto | `apps/api/src/security/field_crypto.py` |
| Employee profile | `apps/api/src/modules/hr/service/employee_profile_service.py` |
| ESS service | `apps/api/src/modules/ess/service.py` |
| Payroll routers | `apps/api/src/modules/payroll/routers/__init__.py` |
| Integration API | `apps/api/src/modules/hr/routers/integration_api_keys.py` |
| Device sync | `apps/api/src/modules/hr/service/compoff_bio_service.py` |
| Security headers | `apps/api/src/middleware/security_headers.py` |
| Baseline checklist | `docs/HRMS_Security_Audit_and_Architecture.md` |

## Appendix B — Out of scope / not verified

- Live TLS certificate grade / production nginx behavior
- Cloud provider disk encryption and backup encryption screenshots
- Production secret values (intentionally not read from live `.env`)
- Runtime penetration test or load-tested lockout behavior
- Legal retention policy sign-off

---

*End of report.*
