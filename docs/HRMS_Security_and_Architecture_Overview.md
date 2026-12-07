# HRMS — Security & Architecture Overview (Current State)

**Product:** iConnect Plus (Enterprise ERP) — HRMS module
**Date:** 2026-12-04 · **Branch:** `standalone-hrms`
**Purpose:** Ek hi file me poora HRMS samajhna — architecture, security, expiry, access — taaki current security posture clear ho.

> **Kaise padhein:** Yeh document **code se verify karke** banaya gaya hai (file references diye hain).
> Teen tarah ki values alag rakhi hain:
> - **Code Default** = `apps/api/src/core/config.py` me default value
> - **Compose Fallback** = agar Coolify/VM env me value set na ho to container ko milne wali value (yeh alag ho sakti hai — ⚠️ wahi sabse bada risk hai)
> - **Prod-To-Verify** = prod VM ke actual env se confirm karna padega; repo se pakka nahi pata
>
> **Is file me koi password, API key, token ya secret NAHI hai.** Sirf file paths aur setting ke naam hain.

---

## 1. Ek Nazar Me — Current Security Posture

### Mazboot cheezein (already achhi hain)
| Area | Kya hai |
|---|---|
| Password storage | **bcrypt** + per-password salt, policy: min 8 char, upper+lower+digit+special (`apps/api/src/security/password.py`) |
| Login tokens | JWT **HttpOnly cookies** me, access token **15 min**, refresh **rotation + reuse detection** |
| Brute force | Account lockout: **5 galat try → 15 min lock**; login rate limit **20 try / 15 min / IP** |
| Sensitive fields | Employee PII (bank, PAN/Aadhaar type fields) DB me **Fernet-encrypted** (`enc1:` / `enc:v1:` prefix). Documents: **AES-256-GCM `ERPDOC1`**. Full audit: `docs/ENCRYPTION_FLOW.md` |
| RBAC | Har protected API pe server-side `require_permission(...)` check; tenant + company + branch scope |
| Documents | Public/presigned link **nahi banti** — download sirf login ke baad, server khud file laake deta hai |
| Audit | Audit log sirf **read-only** API se milta hai (modify/delete ka rasta app me nahi) |
| Upload safety | Extension whitelist (PDF/PNG/JPG), size limit (2 MB), ClamAV scan ka support |

### Kamzor / dhyaan dene wali cheezein (risk)
| # | Gap | Risk |
|---|---|---|
| 1 | **Coolify compose fallback me access token 7 din (10080 min)** hai, code default 15 min hai (`docker-compose.coolify.yml:83`) | Agar Coolify env me `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` set nahi hai, to prod pe token 7 din valid hai — chori hua token 7 din chalega |
| 2 | Documents ab **AES-256-GCM (`ERPDOC1`)** se at-rest encrypt hote hain (`blob_store`) | Purane (pre-deploy) plain blobs migrate/re-upload tak plain reh sakte hain; keys rotate carefully |
| 3 | DB aur backups ka **encryption-at-rest repo se confirm nahi** hota | VM/RDS setting se verify karna padega |
| 4 | **CI/CD pipeline aur security scanning repo me NAHI hai** (koi `.github/workflows`, Dependabot nahi) | Kamzori wala package kab tak chal raha hai, pata nahi chalega |
| 5 | **Formal SLA defined NAHI hai** (uptime %, RTO/RPO, support time — kuch commit nahi hai) | Client ko commitment dene se pehle business ko define karna padega |
| 6 | MFA hai, lekin privileged roles (admin) ke liye **enforce nahi** hai (opt-in) | Admin account sirf password pe hai |
| 7 | Kuch purane dino me attendance/punch ka data do `company_id` ke neeche duplicate bana hai (§11) | Report/payroll me double counting ka risk |
| 8 | JWT me `iss`/`aud` claim nahi hai; key rotation (`kid`) nahi hai | Future me key badalna mushkil, token dusre system me replay ka theoretical risk |

---

## 2. HLA — High Level Architecture

```mermaid
flowchart TB
    subgraph USERS["Users"]
        HR["HR Admin / HR Executive<br/>(Browser)"]
        MGR["Manager<br/>(Browser)"]
        ESS["Employee — ESS<br/>(Browser / Mobile)"]
        PUB["Public — Candidate<br/>(Careers / Onboarding link)"]
    end

    subgraph EDGE["Edge (Coolify / Nginx — TLS yahin khatm hota hai)"]
        PROXY["Reverse Proxy<br/>https://hrms-prod...sslip.io"]
    end

    subgraph APP["Application VM(s)"]
        WEB["Web — Next.js 16<br/>:3000"]
        API["API — FastAPI<br/>:8000"]
        WORKER["Celery Worker"]
        BEAT["Celery Beat (har 1 min<br/>biometric + ESS pull)"]
    end

    subgraph DATA["Data Layer (alag VM / managed)"]
        PG[("PostgreSQL<br/>hrms DB")]
        REDIS[("Redis<br/>session, cache, result")]
        MQ["RabbitMQ<br/>Celery broker"]
        MINIO[("MinIO (S3-compatible)<br/>documents / files")]
    end

    subgraph EXT["External / LAN"]
        BIO["Biometric Devices<br/>K40-01, K40-02 (LAN TCP)"]
        ESSAPI["ESS Remote System<br/>(attendance / leave pull)"]
        SMTP["AWS SES SMTP<br/>(email)"]
        AI["Gemini / OpenAI<br/>(resume parse, AI)"]
    end

    HR --> PROXY
    MGR --> PROXY
    ESS --> PROXY
    PUB --> PROXY
    PROXY --> WEB
    WEB -->|"same-origin /api/v1 proxy<br/>(internal HTTP)"| API
    API --> PG
    API --> REDIS
    API --> MINIO
    API --> MQ
    WORKER --> MQ
    BEAT --> WORKER
    WORKER --> PG
    WORKER --> BIO
    WORKER --> ESSAPI
    API --> SMTP
    API --> AI
```

**Asli deployment (Dec 2026 tak ki jaankari):**

| Hissa | Kahan hai |
|---|---|
| Web + API + Celery | Prod app VM (Coolify, `...157...sslip.io`) |
| PostgreSQL (prod) | Alag DB VM (`...159...`, DB `hrms`) |
| MinIO (documents) | Alag VM (`...158...`, bucket `cache-hrms-bucket`) |
| Test DB | Test VM (`...156...`, DB `hrms`) |
| Biometric devices | Office LAN pe K40 machines (API/Worker unse pull karta hai) |

> ⚠️ Ek hi tenant/company ka data do jagah (test/prod) alag-alag hai. Test se prod data haath se (script se) bheja jata hai — auto-sync nahi hai. Isi wajah se attendance mismatch wale case aate hain.

---

## 3. Architecture (Software)

| Baat | Current |
|---|---|
| Pattern | **Modular Monolith + Clean Architecture + DDD** (microservices NAHI hain) |
| Backend flow (mandatory) | `Router → Service → Repository → Database` (`docs/00_CURRENT/SYSTEM_OVERVIEW.md`) |
| Frontend | Next.js 16 + TypeScript + Tailwind + ShadCN (`apps/web`) |
| Backend | Python 3.13 + FastAPI + SQLAlchemy 2.0 + Pydantic v2 (`apps/api`) |
| Jobs | Celery + Celery Beat, broker RabbitMQ, result/cache Redis |
| DB | PostgreSQL, **UUID primary keys**, `tenant_id/company_id/branch_id` har transaction table pe, **soft delete** (physical DELETE nahi), schema change sirf **Alembic migration** se |
| Multi-tenancy | Ek DB, har row pe `tenant_id`; query pe `apply_hr_filter` tenant+company+branch scope lagata hai (`apps/api/src/modules/hr/repository/base.py:29`) |

**HRMS ke module (scope):**

| Module | Kaam |
|---|---|
| `foundation` | Login, JWT, session, users, roles, permissions, audit, notifications, settings |
| `organization` | Company, branch, department |
| `master_data` | Employee master |
| `hr` | Attendance, biometric, leave, comp-off, onboarding, assets, superadmin, separation, integration API keys |
| `ess` | Employee self-service — apna attendance, leave request, documents, requests |
| `payroll` | Salary structure, payroll run, payslip |
| `recruitment` | Candidates, careers (public), background-check links |
| `platform` | Outbox, encryption helpers, SLO/metrics, permission catalog, retention purge |

---

## 4. Containerization (jo abhi use ho raha hai)

**Technique: Docker + Docker Compose.** Kubernetes **nahi** hai.

| File | Kaam |
|---|---|
| `docker-compose.coolify.yml` | **Prod (Coolify)** — redis, rabbitmq, api, celery-worker, celery-beat, web |
| `docker-compose.vm.yml` | Single VM full stack (postgres + sab kuch ek VM pe) |
| `docker-compose.app.yml` / `.local.yml` / `.infra.yml` | Local/dev ke alag-alag combination |

**Images:**
- API: `python:3.13-slim` (khud ka Dockerfile; Python deps **offline wheelhouse** se lagte hain — build ke time internet/PyPI nahi chahiye)
- Web: `node:20-alpine`, multi-stage build, container **non-root user** (`nextjs`) se chalta hai ✅
- Redis: `redis:7-alpine` · RabbitMQ: `rabbitmq:3-management-alpine`

**Container ki khaas baatein:**
- Coolify **bahar se TLS terminate** karta hai; api/web ke port host pe publish **nahi** hote (sirf `expose`)
- API start pe **Alembic migration auto-run** hota hai (`RUN_MIGRATIONS=true`)
- Har service pe **healthcheck** hai; `restart: unless-stopped`
- Volumes: `coolify_redis_data`, `coolify_rabbitmq_data`, `coolify_api_uploads` (uploads container ke bahar persist)
- ⚠️ API container ke liye Dockerfile me `USER` nahi hai — API process container me **root** se chalta hai (behtar: non-root karna chahiye)

---

## 5. DFT / DFD — Data Flow & Trust Boundaries

> *Note: Aapne "DFT" likha tha — yahan use **Data Flow Diagram + Trust Boundaries** ke sense me liya hai. Agar matlab kuch aur tha (jaise design document), bata dijiye, section badal dunga.*

```mermaid
flowchart LR
    A["Browser<br/>(UNTRUSTED)"] -->|"1. HTTPS<br/>JWT cookie"| B["Web / Proxy"]
    B -->|"2. Internal HTTP<br/>(docker network)"| C["FastAPI"]
    C -->|"3. RBAC + tenant check<br/>har request pe"| D["Service Layer"]
    D --> E[("PostgreSQL<br/>PII fields encrypted")]
    D --> F[("MinIO<br/>file bytes (plain)")]
    D --> G[("Redis<br/>session rows")]
    H["Biometric Device<br/>(LAN, UNTRUSTED-ish)"] -->|"4. TCP pull (pyzk)<br/>koi TLS nahi"| C
    I["ESS Remote API"] -->|"5. HTTPS pull<br/>API key header"| C
    J["Public Link User<br/>(UNTRUSTED)"] -->|"6. Token-in-URL<br/>sirf wahi ek flow"| C
```

**Trust boundaries (kaun kahaan rukta hai):**

| # | Boundary | Us paar jaane ke liye kya chahiye |
|---|---|---|
| TB-1 | Internet → Web/API | HTTPS + (login ke baad) JWT cookie; bina login sirf: landing access-gate, careers page, token-wale public link |
| TB-2 | API → Database | DB username/password (env se); har query pe tenant/company filter |
| TB-3 | API → MinIO | MinIO access key/secret (env se), S3 signature v4 |
| TB-4 | LAN Device → API data | Device API se **pull** hota hai; device khud push kare (ADMS) to device API key/serial verify hota hai |
| TB-5 | Dusra system → HRMS | Integration API key (hash DB me stored) ya ESS pull ke liye shared API key |

**Data flow (sensitive data kidhar jaata hai):**
1. Employee PII: Browser → API → PostgreSQL (**kuch fields encrypted**, §7)
2. Documents (Aadhaar, offer letter, payslip file): Browser → API → MinIO bucket; DB me sirf `s3://bucket/key` rakha jaata hai
3. Punches: Biometric device → (LAN pull) → API → `hr_biometric_punch` table → attendance banti hai `hr_attendance` me
4. ESS data (mobile/WFH attendance, leave): Remote ESS API → Celery pull (har kuch second/minute) → local DB
5. Email: API → AWS SES (SMTP, STARTTLS) — password-reset / credentials mail

---

## 6. Data Flow Encryption (har raaste pe encryption hai ya nahi)

| # | Raasta | Encryption | Haal |
|---|---|---|---|
| 1 | User browser → Server | **HTTPS** (Coolify proxy, TLS proxy pe khatm) | ✅ Encrypted. Certificate Coolify/Let's Encrypt se (VM setting se verify) |
| 2 | Web (Next.js) → API | Docker network ke andar **plain HTTP** (`http://hrms-api:8000`) | ⚠️ Same host/network ke andar hai; bahar se dikhai nahi deta, lekin encrypted nahi |
| 3 | API → PostgreSQL (prod VM) | LAN connection; `DATABASE_URL` me `sslmode` **nahi dala** local `.env` me. RDS wale doc me `sslmode=require` likha hai | ⚠️ **Prod-To-Verify:** Asli prod connection encrypted hai ya nahi, DB VM ki setting se pakka karna hai |
| 4 | API → MinIO | S3 request **signed (SigV4)** hoti hai, lekin endpoint `http://` hai (LAN) | ⚠️ Signature se tampering rukta hai, lekin data LAN pe plain jaata hai |
| 5 | API → Biometric device | ZK TCP protocol (port 4370), **koi TLS nahi** hota is protocol me | ⚠️ Office LAN ke andar hi rakhein; device ko internet-facing kabhi na karein |
| 6 | API → ESS remote system | **HTTPS**, API key header ke saath. ⚠️ Local `.env` me `ESS_INTEGRATION_SSL_VERIFY=false` hai | 🔴 **Risk:** Certificate verify band hai = beech me koi aur server banke data de sakta hai (MITM). Prod pe `true` karna chahiye |
| 7 | API → AWS SES (email) | SMTP **STARTTLS**, port 587 | ✅ Encrypted |
| 8 | API → Gemini/OpenAI/Frankfurter | HTTPS (public API) | ✅ Encrypted |
| 9 | Git push (code) | HTTPS (GitHub) | ✅ Encrypted |

---

## 7. Encryption (data rakha hua hai to encrypted hai?)

| Data | Encrypted? | Kaise |
|---|---|---|
| Employee PII fields (bank account, tax IDs, identity numbers type ke fields) | ✅ **Haan, application level pe** (2026-12-07 audit: live DB `enc1:` on email/mobile/DOB/gender samples) | **Fernet** — `field_crypto.py` (`enc1:`, `PII_ENCRYPTION_KEY`) + platform `encryption.py` (`enc:v1:`, MultiFernet / `FIELD_ENCRYPTION_KEYS`). MFA secret column ab `EncryptedString`. Detail + re-verify steps: `docs/ENCRYPTION_FLOW.md` |
| Encrypted field ki search (email/mobile matching) | ✅ Hash se | `pii_lookup()` — **HMAC-SHA256** ka stable hash rakha jaata hai taaki encrypted email bhi match ho jaye, padhna na pade |
| Passwords | Encryption **nahi, hashing** hai (§8) | bcrypt — password wapas padha hi nahi ja sakta |
| Documents / files (PDF, photo) | ✅ **Application level pe AES-256-GCM** | `blob_store` upload pe `ERPDOC1` envelope (`security/document_crypto.py`); download pe auto-decrypt. Legacy plain blobs ab bhi padhte hain. Detail: `docs/ENCRYPTION_FLOW.md` |
| PostgreSQL poora DB | ❓ Repo se confirm nahi | VM disk encryption / RDS storage encryption — **Prod-To-Verify** |
| Backups (`backups/*.dump`) | 🔴 Encrypted nahi lagte | Dump file jiske paas gayi, data uske paas. File ko sambhal ke rakhein; bahar bhejna ho to pehle encrypt karein |
| Redis / RabbitMQ ke andar data | ❌ Koi encryption nahi | Session/cache data; isliye inke port bahar khule nahi hone chahiye |

---

## 8. Hashing (kya-kya hash hota hai)

| Cheez | Algorithm | Kahan |
|---|---|---|
| User password | **bcrypt** (`gensalt()` — har password ka alag salt), verify `checkpw` | `apps/api/src/security/password.py:18` |
| Temporary password (admin deta hai) | `secrets` module se random 14-char banta hai, store bcrypt hash hi hota hai | wahi file |
| Password reset token | Token random (`token_urlsafe(32)`), DB/Redis me sirf **SHA-256 hash** | Audit report F-01 (fixed) |
| Biometric device API key | Plaintext sirf ek baar dikhta hai; DB me **SHA-256 hash** (`hash_token`) | `apps/api/src/modules/foundation/repository/base.py:10`, device service `verify_device_api_key` me `hmac.compare_digest` |
| Integration API keys (dusre system ke liye) | Hash stored, expiry check ke saath | `apps/api/src/modules/hr/service/integration_api_key_service.py` |
| PII lookup (email/mobile match) | **HMAC-SHA256** (key = PII key) | `field_crypto.py` `pii_lookup()` |
| JWT signing | **HS256** (HMAC-SHA256, shared secret `JWT_SECRET_KEY`) | `apps/api/src/security/jwt.py` |

> Note: SHA-256 yahan **password ke liye nahi** use hota (wo bcrypt hai) — token/key ke liye theek hai kyunki wo pehle se hi high-entropy random hote hain.

---

## 9. Documents Kaise Store Hote Hain

**Flow:**
1. Employee/HR file upload karta hai → API pehle validate karta hai: extension sirf **.pdf/.png/.jpg/.jpeg**, employee document max **2 MB**, photo max **300 KB** (`apps/api/src/modules/ess/employee_document_storage.py`), file content safety check (`shared/upload_safety.py`), aur **ClamAV antivirus scan** (agar `CLAMAV_ENABLED=true` ho; enabled hone pe scan fail ho to upload **reject** — fail-closed)
2. File save hoti hai:
   - **S3/MinIO enabled ho to:** MinIO bucket me, DB me sirf reference `s3://bucket/key` rakha jaata hai
   - **Na ho to:** Server ke local folder `var/ess-documents/` me, DB me `ess-doc:...` / `file:...` reference
3. **Download:** Koi public link ya presigned URL **nahi banta**. Login wala user API se download maangta hai → server khud MinIO/disk se file laake deta hai (permission check ke baad). Isi liye document ke liye "link expiry" ka concept hi nahi — **bina login, link kaam hi nahi karega.**

| Sawal | Jawab |
|---|---|
| Documents encrypted hain? | **Haan** — AES-256-GCM via `blob_store` (§7 + `docs/ENCRYPTION_FLOW.md`). Bucket private + disk encryption still recommended |
| Kaun download kar sakta hai? | Jiske paas us employee/document ki **permission** hai (HR admin / khud employee apne documents) |
| File delete hoti hai? | Business data pe **soft delete** (`is_deleted`) — file object turant physical delete hone ki guarantee app nahi deta |

---

## 10. RBAC — Kaun Kya Access Kar Sakta Hai, Kya Nahi

### System (server pe hota hai, UI pe bharosa nahi)
- Har protected API pe `require_permission("module.resource:action")` — bina permission **403**
- Permission ka format: jaise `hr.employee_profile:read`, `hr.superadmin:manage`
- Uske upar **data scope**: `tenant_id` (dusri company ka data kabhi nahi) → `company_id` → `branch_id`
- UI me sidebar/button chhupana sirf dikhawa hai; **asal rok API pe** hai

### HRMS Roles (jo abhi bane hain)
| Role | Kya kar sakta hai | Kya NAHI kar sakta |
|---|---|---|
| **Employee (ESS)** `HR_EMPLOYEE` | Apna attendance, apne punches, apni leave request, apne documents, apni profile request | Dusre employee ka kuch nahi; salary/payroll setup nahi; kisi ka data edit nahi |
| **Manager** `HR_MANAGER` | Employee wali sab cheezein + apni **team** ka attendance/leave approve-reject | Team ke bahar ka data nahi; payroll run nahi; roles nahi badal sakta |
| **HR Executive** `HR_EXECUTIVE` | Manager se zyada HR operations (employees, attendance, leave, onboarding) | Superadmin wale kaam nahi (`hr.superadmin:manage` nahi milta) |
| **HR Admin** `HR_ADMIN` | Lagbhag poora HRMS + payroll + recruitment + organization (superadmin permission chhod ke saare HR permissions) | Platform/tenant level ke kaam nahi |
| **Super Admin** | `hr.superadmin:manage` — admins banana, roles assign, password reset, data sources, integration keys | — (sabse upar; iska MFA enforce karna abhi baki hai, §1) |
| **Custom Access Roles** | Superadmin sidebar area-wise (Employees, Attendance, Leave, Assets...) view/edit/delete chun ke role bana sakta hai | Jo area tick nahi, uska API bhi 403 dega |
| **Payroll roles** | Salary structure, payroll run, payslip — apni alag permissions (`payroll.*`) | Jiske paas payroll permission nahi, use payslip data nahi milta, HR Admin hone se bhi nahi (agar role me na ho) |

### Bina login wale (public) — yeh dhyaan se dekhein
| Raasta | Kaun aa sakta hai | Suraksha |
|---|---|---|
| Landing access gate | Jiske paas **access code** hai (demo / iConnectPlus — do alag code) | Code ke baad 12 ghante ka gate token (§11) |
| Careers page | Koi bhi | Sirf job list + apply; andar ka data nahi |
| Digital onboarding link | Jisko HR ne link bheja | Link me token; invitation ki `expiresAt` ke baad band |
| BG-check (background verification) link | Candidate/partner jisko bheja | Invite **7 din** (max 30); download pack link **default 24 ghante** |
| Biometric device push (ADMS) | Device | Device API key (hash se verify) / serial |
| Integration API (dusra software) | Partner system | API key; expiry set ki ho to uske baad band |
| ESS pull (hamara system dusre se data leta hai) | Hamara Celery | Shared API key header + tenant id |

### Andar ke access (insaan nahi)
| Kaun | Kya access hai |
|---|---|
| Celery worker/beat | DB + devices + ESS API — isliye ye server sabse sensitive hai; ispe login kisi ko na dein |
| DB direct (5432 port) | Jisko DB password pata hai wo **sab kuch** padh sakta hai (RBAC bypass). Prod DB port sirf app VM ke liye khula rakhein, LAN pe sab ke liye nahi |

---

## 11. Expiry — Sab Cheezein Kab Expire Hoti Hain

### Login / Session / Token
| Cheez | Code Default | Compose Fallback (⚠️) | Note |
|---|---|---|---|
| Access token (JWT) | **15 min** | **10080 min = 7 din** | `docker-compose.coolify.yml:83` — **prod pe pakka karein ki env me 15 set hai** |
| Privileged (super/platform/tenant admin) access token | **15 min** (code force karta hai: `min(ttl, 15)`) | — | `jwt.py:43` |
| Refresh token | **30 din** | 30 din | Har use pe **rotate**; purana reuse ho to **poori session family kill** |
| Session record (Redis/DB) | **7 din** (604800 sec) | 7 din | Browser band karne se logout nahi — logout/refresh expiry se hota hai |
| Auth cookie | HttpOnly, `Secure` (default true), `SameSite=lax` | Coolify env se badal sakta hai | — |
| MFA challenge token | **5 min** | — | Sirf MFA verify ke liye, API access ke liye nahi |
| Galat login lockout | **5 try → 15 min lock** | — | `ACCOUNT_LOCKOUT_*` |
| Login rate limit | **20 try / 15 min / IP** ke baad 429 | — | `LOGIN_RATE_LIMIT` |
| Password reset link | **30 min**, single-use jaisa (hash stored) | — | ⚠️ Self-service reset **default BAND hai** (`PASSWORD_RESET_SELF_SERVICE_ENABLED=false`) — abhi admin password deta/reset karta hai |

### Public / Shared Links
| Link | Expiry |
|---|---|
| Landing access-gate token | **12 ghante** (`ACCESS_GATE_TOKEN_HOURS`) |
| BG-check invite link | **7 din** (code me max 30 din tak badh sakta hai) |
| BG-check partner download pack | **Default 24 ghante** (maangne pe badhaya ja sakta hai) |
| Digital onboarding invitation | Invitation banate waqt jo `expiresAt` set ho — uske baad form band |
| Document download | **Link hi nahi banta** — login + permission chahiye har baar (§9) |

### API Keys / Device
| Cheez | Expiry |
|---|---|
| Biometric device API key | **Expiry nahi hoti** — jab tak admin regenerate/revoke na kare. Gum ho jaye to turant regenerate karein |
| Integration API key (partner) | Banate waqt `expires_at` / `ttl_days` do to expire hogi; **na do to kabhi expire nahi hogi** — hamesha expiry ke saath banayein |
| ESS integration shared key | Key me expiry **nahi** hai; badalna ho to dono taraf (ESS + `.env`) ek saath badlein |

### Data Retention (purana data kab delete hota hai)
| Data | Retention |
|---|---|
| Attendance / punches / payroll / employee records | **Koi auto-delete NAHI** — soft delete hota hai, data DB me rehta hai (payroll/legal ke liye zaroori bhi hai) |
| Outbox messages (processed) | Celery task se purge (processed wale) |
| Idempotency/job-run purani entries | `platform.retention_purge` task (hourly claim, daily window) |
| Audit logs | App se delete ka rasta nahi; retention period **defined nahi** — policy banana baki hai |
| Backups | Manual dump files (`backups/`); rotation/retention **defined nahi** |

---

## 12. CI/CD — Code Prod Tak Kaise Jaata Hai

**Current sach:** Repo me **koi CI/CD pipeline NAHI hai** — na `.github/workflows/`, na GitLab CI file, na Dependabot.

| Step | Abhi kaise hota hai |
|---|---|
| Code likhna | Developer branch pe (jaise `standalone-hrms`) |
| Push | `git push` GitHub (`origin`) — saath me do mirror repos (`iconnectplus`, `iconnectplus-erp`) pe bhi push hota hai; GitLab sirf specially bolne pe |
| Build + Deploy | **Coolify** server pe Docker Compose se build/deploy (ya VM pe `scripts/deploy-vm.ps1` haath se) |
| DB change | API start pe Alembic migration auto-run |
| Test | Developer apni machine pe `pytest` / manual check — **merge rokne wala automatic gate NAHI hai** |

**Iske risk:** Galat code seedha prod ja sakta hai; test fail ho to bhi push rukta nahi.

**Sudhaar (jab karna ho):** GitHub Actions me kam se kam: (1) backend `pytest`, (2) frontend build/typecheck, (3) `pip-audit` + `npm audit`, (4) secret scanning — aur prod deploy sirf `main`/release branch se.

---

## 13. Patch Management — Update Kaise Hota Hai

**Current sach:** **Koi automatic patch system NAHI hai.** Sab manual hai:

| Layer | Update ka tareeka | Kab |
|---|---|---|
| OS / Docker base image (`python:3.13-slim`, `node:20-alpine`) | Dockerfile rebuild + redeploy karne se hi naya patch aata hai | Jab koi redeploy kare |
| Python packages | `requirements-prod.txt` me pinned; offline **wheelhouse** (`apps/api/wheels`) se install — naya version chahiye to pehle wheelhouse update karna padta hai | Manual |
| Node packages | `package-lock.json` lock; build me `npm ci` | Manual (`npm audit` haath se) |
| PostgreSQL / Redis / RabbitMQ | Image tag pinned hai (`redis:7-alpine` type) — tag ke andar ke patch rebuild pe | Manual |
| Biometric device firmware | System ke bahar — vendor/manual | — |

**Risk:** Koi CVE aaye to pata tab chalega jab koi haath se audit chalaye.
**Sudhaar:** Mahine me ek baar: base image rebuild, `pip-audit`, `npm audit`, Dependabot on.

---

## 14. SLA — Service Level (Kya Commitment Hai)

**Current sach: Formal SLA DEFINED NAHI hai.** Is repo me:
- ❌ Uptime % (99.5% / 99.9% jaisa) — koi commitment doc nahi
- ❌ Support hours / response time — defined nahi
- ❌ RTO (kitni der me wapas chalu) / RPO (kitna data loss chalega) — defined nahi
- ✅ Sirf monitoring ke tukde hain: health endpoint (`/api/v1/health`), `/platform/slo/*`, `/platform/metrics`, `/platform/ops/status`
- ✅ HRMS ke andar **service-ticket SLA** wala module hisaa alag hai (wo product feature hai, is platform ka SLA nahi)

**Agar client ko SLA dena hai, to pehle yeh tay karna padega (abhi ye sirf sujhaav hai, current commitment NAHI):**

| Cheez | Sujhaav (define karna baki) |
|---|---|
| Uptime | 99.5% (mahine me ~3.6 ghante downtime) — ek hi VM pe 99.9% ka vaada na karein |
| Backup | Roz ka auto backup + 7/30 din retention |
| RPO / RTO | RPO 24 ghante (roz backup) / RTO 4 ghante — backup restore test karke hi likhein |
| Support | Kaam ke ghante (jaise subah 9–shaam 7, Mon–Sat), critical issue pe pehla jawab 4 ghante me |

---

## 15. Kaun Kya Access Kar Raha Hai — Yeh Kaise Pata Chalega (Audit)

| Sawal | Jawab |
|---|---|
| Kisne login kiya / fail hua | Login + security events audit me jaate hain (login, refresh-reuse, role change, password reset jaise events) |
| Kisne role/permission badla | Security event log hota hai; superadmin panel me bhi dikhta hai |
| Kisne employee ka data dekha/badla | Create/update/delete pe audit (`created_by/updated_by` har row pe + audit service). ⚠️ Kuch profile **update** pe audit pehle missing tha — fix ho raha hai (audit report F-10 dekhein) |
| Kisne document download kiya | ❌ **Pakka audit trail har download pe confirm nahi hota** — yeh gap hai, khaaskar payslip/KYC ke liye |
| Audit log kaun badal sakta hai | App se koi nahi (sirf GET API). DB direct access wala hi badal sakta hai — isliye DB access hi sabse badi chaabi hai |
| Alert (kuch galat ho to khabar) | ❌ SIEM/alerting system abhi **nahi** hai — koi dekh raha ho tabhi pata chalega |

Poori audit findings ke liye dekhein: `docs/HRMS_SECURITY_AUDIT_REPORT.md` (2026-11-30, finding-wise severity ke saath).

---

## 16. Abhi Turant Dhyaan Dene Wali Cheezein (Priority List)

| Priority | Kaam | Kyun |
|---|---|---|
| 🔴 P0 | Coolify prod env me `JWT_ACCESS_TOKEN_EXPIRE_MINUTES=15` pakka set karein (fallback 7 din hai) | Token chori ka window 7 din → 15 min |
| 🔴 P0 | Prod pe `ESS_INTEGRATION_SSL_VERIFY=true` karein (aur ESS server ka certificate theek karein agar error aaye) | Data beech me roka/badla ja sakta hai |
| 🔴 P0 | Prod DB (5432) aur MinIO (9000) port sirf app VM ke liye kholein, poore LAN ke liye nahi | Ye dono khule = RBAC bypass |
| 🟠 P1 | Har admin/super-admin ke liye **MFA lazmi** karein | Admin = sabse bada access |
| 🟠 P1 | Prod DB connection pe `sslmode=require` + DB/MinIO **disk encryption** verify karein | LAN pe data plain + disk chori ka risk |
| 🟠 P1 | GitHub Actions CI (test + audit) + mahine me ek patch day | Galat/kamzor code prod jaane se rukega |
| 🟡 P2 | Attendance duplicate-company wala purana data saaf karne ki script + aage se ek hi company rule | Reports/payroll me double count na ho |
| 🟡 P2 | Document download pe audit log + backup encryption + backup rotation policy | Compliance audit me yahi poochha jayega |
| 🟡 P2 | Formal SLA document (uptime/RTO/RPO/support) business se tay karke commit karein | Client commitment se pehle |

---

## 17. References (saboot ke liye files)

| Baat | File |
|---|---|
| Token/session/lockout ke defaults | `apps/api/src/core/config.py:267-430` |
| JWT banana/verify | `apps/api/src/security/jwt.py` |
| Password hashing | `apps/api/src/security/password.py` |
| PII encryption | `apps/api/src/security/field_crypto.py`, `apps/api/src/modules/platform/encryption.py` |
| Document storage | `apps/api/src/modules/ess/employee_document_storage.py`, `apps/api/src/core/object_storage.py`, `apps/api/src/core/blob_store.py` |
| Document encryption | `apps/api/src/security/document_crypto.py`, `docs/ENCRYPTION_FLOW.md` |
| RBAC check | `apps/api/src/modules/foundation/dependencies.py` (`require_permission`), `apps/api/src/modules/hr/permissions.py` |
| Data scope | `apps/api/src/modules/hr/repository/base.py` |
| Attendance banna (punch → present/miss) | `apps/api/src/modules/hr/service/compoff_bio_service.py` (`_rebuild_attendance_day`) |
| Containers | `docker-compose.coolify.yml`, `docker-compose.vm.yml`, `apps/api/Dockerfile`, `apps/web/Dockerfile` |
| System overview | `docs/00_CURRENT/SYSTEM_OVERVIEW.md` |
| Purani security audit (findings) | `docs/HRMS_SECURITY_AUDIT_REPORT.md` |
| Deploy guide | `docs/09_OPS/coolify-deploy.md`, `docs/09_OPS/vm-single-stack.md` |

---
*Document generated from code review on 2026-12-04. Prod VM ki actual env values (Coolify) is document se verify NAHI hain — jahan "Prod-To-Verify" likha hai, wahan server pe jaake pakka karein.*
