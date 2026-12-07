# iConnect Plus — Encryption Methods & Data Flow

Complete map of encryption / hashing: algorithms, keys, write/read paths, verified
status, and known gaps.

**Audit date:** 2026-12-07 (test VM DB `172.16.200.156` + unit tests)

---

## 0. Audit verdict (start → end)

| # | Layer | Working? | Evidence |
|---|--------|----------|----------|
| 1 | Browser field encrypt | ❌ Not used (by design) | No Web Crypto encrypt on forms |
| 2 | Transport (browser → edge) | ✅ Prod HTTPS | Coolify/Nginx TLS |
| 3 | PII columns → PostgreSQL | ✅ Working | Live DB: `master.master_employee` email/mobile = `enc1:…` (8/8 sample); `hr.hr_employee_profile` DOB/gender = `enc1:…` |
| 4 | Platform classified fields | ✅ Code path OK | Unit + live `encrypt_field` → `enc:v1:` roundtrip |
| 5 | Documents via `blob_store` | ✅ Working | Unit + live: disk bytes start with `ERPDOC1`; `load_bytes` returns plaintext |
| 6 | ESS document download | ✅ Fixed | New uploads `file:`/`s3://` via encrypted `blob_store`; legacy `ess-doc:` now decrypts if wrapped |
| 7 | Passwords | ✅ Working | bcrypt hash + verify unit tests |
| 8 | MFA TOTP secret column | ✅ Now EncryptedString | ORM encrypt on write / decrypt on load; legacy plaintext still loads |
| 9 | Direct MinIO `put_bytes` bypass | ✅ None outside `blob_store` | Repo grep: only `blob_store` calls `object_storage.put_bytes` |
| 10 | Browser E2E / client crypto | ❌ Not implemented | Would break HR/payroll/search unless keys are server-held |

**Unit tests run:** `security/*`, `platform/test_encryption_and_numbering`, `foundation/test_password`, `ess/test_employee_document_storage` — crypto paths green after ESS test update.

---

## 1. Mental model (layers)

| Layer | Purpose | Status |
|-------|---------|--------|
| **L1 — Transport** | MITM on the wire | HTTPS at edge. Internal web→API often plain HTTP on Docker network. |
| **L2 — PII fields** | DB dump / stolen disk | ✅ Fernet `enc1:` (`field_crypto` + `Encrypted*`) |
| **L2b — Platform fields** | Tax / bank on party models | ✅ MultiFernet `enc:v1:` |
| **L3 — Documents** | MinIO / local files | ✅ AES-256-GCM `ERPDOC1` via `blob_store` |
| **L4 — Passwords** | Credentials | ✅ bcrypt (not reversible) |
| **L5 — Browser E2E** | Server never sees plaintext | ❌ Not in scope for ERP admin workflows |

---

## 2. Write flow — employee PII

```text
Browser form (plaintext)
   │  HTTPS (prod)
   ▼
Next.js → FastAPI → Service → Repository
   │
   │  SQLAlchemy EncryptedString / EncryptedDate / EncryptedJSON
   │  process_bind_param → encrypt_str() [Fernet]
   │  value stored: enc1:<token>
   ▼
PostgreSQL
```

| Item | Detail |
|------|--------|
| Module | `apps/api/src/security/field_crypto.py` |
| Types | `apps/api/src/security/encrypted_types.py` |
| Algorithm | Fernet (AES-CBC + HMAC) |
| Key | `PII_ENCRYPTION_KEY` (Fernet key or PBKDF2-SHA256, 120k rounds, salt `erp-hr-pii-v1`) |
| Prefix | `enc1:` |
| Lookup | `email_lookup` / `mobile_lookup` = HMAC-SHA256 (`pii_lookup`) |

### Columns (verified in models)

- `master.master_employee`: `email`, `mobile` (+ lookup hashes)
- `hr.hr_employee_profile`: DOB, gender, marital, nationality, blood group, emergency contacts, addresses JSON, Aadhaar, PAN, UAN, bank fields
- `hr.hr_digital_onboarding`: `candidate_name`, `candidate_email`; portal PII sealed with `encrypt_json` inside `case_json`
- `foundation.sec_user.mfa_secret_encrypted`: EncryptedString
- Party tax/PAN (when tables present): `modules.platform.encrypted_types.EncryptedText` / `EncryptedBankJSON`

---

## 3. Read flow — PII

```text
PostgreSQL (enc1:…)
   → ORM process_result_value → decrypt_str()
   → API JSON (cleartext in memory)
   → HTTPS → Browser
```

Frontend never holds encryption keys.

---

## 4. Write / read flow — documents

```text
Upload (ESS / recruitment / org logo / …)
   → blob_store.store_bytes
   → encrypt_bytes() AES-256-GCM
   → MinIO s3://…  OR  local file:…
   → on disk: ERPDOC1 ‖ version ‖ key_id ‖ nonce ‖ ciphertext+tag

Download
   → blob_store.load_bytes  (or ESS legacy path + decrypt_bytes)
   → plaintext to authorized caller
```

| Item | Detail |
|------|--------|
| Module | `apps/api/src/security/document_crypto.py` |
| Wired | `apps/api/src/core/blob_store.py` |
| Algorithm | AES-256-GCM |
| Key | `DOCUMENT_ENCRYPTION_KEY` or fallback `PII_ENCRYPTION_KEY` (PBKDF2, salt `erp-doc-aesgcm-v1`) |
| Toggle | `DOCUMENT_ENCRYPTION_ENABLED` (default `true`) |
| Legacy | No magic → treat as plaintext |

### Callers (all via `store_bytes`)

- `modules/ess/employee_document_storage.py`
- Recruitment: careers, BG-check, offer templates, job requisition attachments
- `modules/organization/service/logo_storage.py`

---

## 5. Platform MultiFernet

| Item | Detail |
|------|--------|
| Module | `apps/api/src/modules/platform/encryption.py` |
| Prefix | `enc:v1:` |
| Keys | `FIELD_ENCRYPTION_KEYS` (first encrypts, all decrypt); JWT secret as decrypt fallback |
| Inventory | `modules/platform/data_classification.py` → `ENCRYPTED_FIELD_INVENTORY` |
| Settings | `setting_service` encrypts matching keys on store |

---

## 6. Passwords

| Item | Detail |
|------|--------|
| Module | `apps/api/src/security/password.py` |
| Algorithm | bcrypt |
| Stored in | `foundation.sec_user.password_hash` |

---

## 7. Transport checklist

| Path | Encrypted? |
|------|------------|
| Browser → public URL | HTTPS ✅ |
| Web → API (Docker) | Often plain HTTP ⚠️ |
| API → PostgreSQL | Prefer `sslmode=require` in prod ⚠️ verify |
| API → MinIO | SigV4; often `http://` LAN ⚠️ |
| Biometric ZK | No TLS ⚠️ LAN only |
| ESS remote pull | HTTPS; keep SSL verify on in prod |
| SES email | STARTTLS ✅ |

---

## 8. Intentionally not encrypted (app-level)

| Data | Why |
|------|-----|
| Browser form JSON before TLS | TLS is the transport control |
| Redis / RabbitMQ payloads | Keep ports private; short-lived |
| SQL dump backups | Encrypt offline before leaving host |
| Biometric punch rows | Operational attendance data; not PII document store |
| Full employee name / emp code | Needed for search/UI; contacts use encrypted + lookup |

---

## 9. Environment variables

| Variable | Role |
|----------|------|
| `PII_ENCRYPTION_KEY` | Fernet PII + document key fallback |
| `DOCUMENT_ENCRYPTION_KEY` | Preferred document AES passphrase |
| `DOCUMENT_ENCRYPTION_ENABLED` | Blob encrypt on/off |
| `FIELD_ENCRYPTION_KEYS` | Platform MultiFernet |
| `JWT_SECRET_KEY` | JWT + legacy field-key fallback |
| `ALLOW_LEGACY_PII_KEY` | Allow default key outside development (migration only) |

Rotating keys without re-encrypt migration **breaks** existing ciphertext.

---

## 10. How to re-verify

```powershell
cd apps\api
$env:PYTHONPATH = "src"
.\.venv\Scripts\python.exe -m pytest src/tests/unit/security/ src/tests/unit/platform/test_encryption_and_numbering.py src/tests/unit/ess/test_employee_document_storage.py src/tests/unit/foundation/test_password.py -q
```

DB spot-check (read-only):

```sql
SELECT left(email, 12), left(mobile, 12)
FROM master.master_employee
WHERE is_deleted = false
LIMIT 5;
-- expect enc1:gAAAAA...

SELECT left(gender::text, 12), left(date_of_birth::text, 12)
FROM hr.hr_employee_profile
LIMIT 5;
-- expect enc1:… where populated
```

---

## 11. Code index

| Concern | Path |
|---------|------|
| PII crypto | `apps/api/src/security/field_crypto.py` |
| ORM PII types | `apps/api/src/security/encrypted_types.py` |
| Document crypto | `apps/api/src/security/document_crypto.py` |
| Blob wiring | `apps/api/src/core/blob_store.py` |
| Platform crypto | `apps/api/src/modules/platform/encryption.py` |
| Platform types | `apps/api/src/modules/platform/encrypted_types.py` |
| Passwords | `apps/api/src/security/password.py` |
| Amplified security overview | `docs/HRMS_Security_and_Architecture_Overview.md` |
| This file | `docs/ENCRYPTION_FLOW.md` |
