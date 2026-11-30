# HRMS Security Audit & Security Architecture

**Purpose:** Security review, implementation checklist, and audit
evidence guide for the HRMS application.

**System context assumed:** React frontend, Node.js/Express API,
PostgreSQL database, JWT-based authentication, role-based access control
(RBAC), and optional Microsoft Entra ID (Azure AD) SSO. Adapt the
controls to the actual deployed architecture.

> This is a security baseline and audit preparation document---not a
> certification or proof that the application is secure. Mark each
> control as Pass / Fail / Partial / N/A and attach evidence.

------------------------------------------------------------------------

## 1. Security objectives and scope

Protect: - Employee personal information, contact details, identity/KYC
documents, bank details, attendance, leave, payroll, payslips, and
company records. - Authentication credentials, access/refresh tokens,
API keys, session data, and integration secrets. - Availability and
integrity of HRMS workflows, especially payroll, attendance, employee
status, and approval records.

Security principles: 1. Deny by default; grant minimum required access.
2. Verify authorization on the server for every protected operation. 3.
Use secure, maintained libraries and standard cryptography---never
custom cryptographic algorithms. 4. Keep secrets and sensitive data out
of logs, URLs, source control, and client-side storage. 5. Record
security-relevant events in tamper-resistant audit logs. 6. Separate
development, UAT, and production data and credentials.

## 2. Authentication and login security

### Password policy and storage

-   Hash passwords using **Argon2id** (preferred) or bcrypt with a
    suitable work factor; use a maintained library.
-   Never store plaintext passwords, reversible password encryption, or
    passwords in logs.
-   Use a unique salt per password (handled by the password-hashing
    library).
-   Do not use MD5, SHA-1, or plain SHA-256 for password storage.
-   Allow long passphrases; avoid arbitrary frequent password changes
    unless compromise is suspected.
-   Compare password hashes using the library's verification function.
-   Require secure password reset with a cryptographically random,
    single-use, short-lived token. Store only a hash of the reset token.

### Login attempts and brute-force protection

-   Track failed attempts by account identifier and source IP/device
    signals; avoid relying on IP alone.
-   Apply progressive delay and/or temporary lockout after repeated
    failures. Make lockout duration configurable and avoid permanent
    lockout that enables denial-of-service.
-   Use rate limiting at the edge/API and on the login, OTP, password
    reset, and MFA endpoints.
-   Return generic login errors (e.g., "Invalid username or password")
    to reduce account enumeration.
-   Record successful and failed authentication events, but never record
    passwords, OTPs, or tokens.
-   Notify users or security administrators about suspicious login
    patterns where appropriate.
-   Add CAPTCHA or step-up authentication only after risk thresholds;
    ensure accessible recovery.

**Suggested configurable baseline (review with business/security
owner):** - 5 consecutive failures: short progressive delay or temporary
lockout. - 10 failures in a rolling window: stronger throttling and
alert. - Login rate limit: start with a low per-account and per-IP
limit, then tune from real traffic. - Lockout/reset must not reveal
whether an account exists.

### MFA and SSO

-   Require MFA for Super Admin, HR, payroll, and other privileged
    accounts.
-   Prefer Microsoft Entra ID SSO with conditional access where
    available.
-   Validate issuer, audience, signature, expiry, nonce/state, and
    authorized tenant for SSO.
-   Do not trust frontend role claims; map verified identity to
    server-side user and role records.
-   Provide secure recovery and audit MFA enrollment, reset, and disable
    events.

## 3. Token and session lifecycle

### Access token

-   Keep access tokens short-lived (commonly 5--15 minutes; choose based
    on risk).
-   Validate signature, algorithm allowlist, issuer (`iss`), audience
    (`aud`), expiry (`exp`), not-before (`nbf`), and subject (`sub`).
-   Use a strong signing key stored in a secrets manager or protected
    environment configuration.
-   Never accept `alg: none`; do not allow algorithm confusion.
-   Include minimal claims: user ID, token ID (`jti`), issuer, audience,
    expiry, and authentication context as needed. Avoid personal or
    payroll data in JWT payloads because JWT payloads are encoded, not
    encrypted.
-   Rotate signing keys with a planned key ID (`kid`) strategy and
    controlled overlap.

### Refresh token

-   Prefer opaque, high-entropy refresh tokens or carefully implemented
    JWT refresh tokens.
-   Store only a hash of opaque refresh tokens in the database.
-   Rotate refresh tokens on every successful refresh.
-   Detect reuse of an already-rotated token; revoke the token
    family/session and alert.
-   Bind refresh tokens to a session/device record where feasible.
-   Revoke refresh sessions on logout, password reset, account
    disablement, role change, or suspected compromise.
-   Set idle and absolute session timeouts; provide "log out all
    sessions".

### Browser storage and cookies

-   Prefer `HttpOnly`, `Secure`, and appropriate `SameSite` cookies for
    session/refresh credentials.
-   If cookies authenticate requests, implement CSRF protection for
    state-changing requests and validate `Origin`/`Referer` where
    appropriate.
-   Avoid storing long-lived tokens in `localStorage` or
    `sessionStorage`; XSS can read them.
-   Never put tokens in query strings or URLs.
-   Use HTTPS throughout, including UAT if it contains real data.

## 4. Encryption, hashing, and decryption

### In transit

-   Enforce HTTPS/TLS; redirect HTTP to HTTPS and enable HSTS in
    production after verifying configuration.
-   Use modern TLS configuration and valid certificates.
-   Encrypt service-to-service connections and database connections
    where supported.

### At rest

-   Enable managed disk/database encryption for PostgreSQL and encrypted
    backups.
-   For especially sensitive fields (bank account, tax identifiers,
    identity numbers), consider application-level field encryption using
    authenticated encryption such as AES-256-GCM or a vetted cloud KMS
    envelope-encryption design.
-   Keep encryption keys separate from the database and encrypted
    backups.
-   Store key versions and plan rotation/re-encryption.
-   Use unique nonces/IVs as required by the encryption library; never
    reuse a GCM nonce with the same key.
-   Do not implement encryption manually or store keys beside
    ciphertext.

### Hashing vs encryption

  -----------------------------------------------------------------------
  Need                    Correct approach        Reversible?
  ----------------------- ----------------------- -----------------------
  Password                Argon2id/bcrypt         No
                          password hash           

  Refresh/reset token     Store hash of random    No
                          token                   

  Integrity fingerprint   SHA-256/HMAC as         No
                          appropriate             

  Bank/ID data needed     Authenticated           Yes, with authorized
  later                   encryption + managed    key access
                          key                     

  JWT                     Signed token (not       Payload is readable
                          automatically           
                          encrypted)              
  -----------------------------------------------------------------------

**Decryption rule:** decrypt sensitive fields only inside a trusted
backend service, only for a permitted business purpose, and only after
server-side authorization. Do not return full sensitive values by
default. Mask them in UI/API responses (e.g., last 4 digits) and audit
any privileged reveal/export.

## 5. Authorization and RBAC

-   Enforce RBAC in backend middleware/service layer, not only by hiding
    frontend buttons.
-   Define roles such as Super Admin, HR Admin, HR Executive, Payroll,
    Manager, Employee, Auditor/Read-only---adapt to actual policy.
-   Use permission keys and resource scopes (e.g., `employee.read`,
    `payroll.approve`, `bank_details.reveal`).
-   Check both action permission and data scope: employee self,
    reporting team, assigned location, or organization-wide.
-   Prevent IDOR/BOLA: changing an employee ID, payslip ID, document ID,
    or attendance ID must not expose another employee's data.
-   Deny access by default when role/permission lookup fails.
-   Protect privilege changes; require high privilege,
    re-authentication/MFA, and audit trail.
-   Separate payroll preparation from approval where feasible
    (maker-checker / four-eyes principle).
-   Review inactive users, role assignments, and privileged accounts
    regularly.

## 6. API and application security

-   Validate request bodies, query parameters, headers, and uploaded
    files using schemas.
-   Use parameterized SQL/ORM queries; never concatenate untrusted input
    into SQL.
-   Configure CORS with explicit trusted origins; do not use wildcard
    origins with credentials.
-   Set security headers (Helmet or equivalent); configure CSP carefully
    for the frontend.
-   Limit request body size, pagination size, upload size, and execution
    time.
-   Use safe file upload handling: allowlist file types, inspect
    content/MIME, randomize storage names, store outside public web
    root, scan where possible, and authorize every download.
-   Prevent mass assignment: explicitly select allowed fields; never
    allow client to set role, salary, approval status, or tenant/org
    scope without authorization.
-   Protect against CSRF if cookie-based authentication is used.
-   Use dependency scanning, lockfiles, patching, and secret scanning.
-   Do not expose stack traces, SQL errors, secrets, or internal
    infrastructure details in production responses.
-   Use idempotency and transaction boundaries for sensitive operations
    such as payroll finalization and attendance imports.

## 7. HRMS data controls

-   Classify data: public, internal, confidential, highly sensitive.
-   Limit employee document, bank, payroll, and identity data to
    business need.
-   Mask sensitive fields in lists and dashboards; reveal only on
    explicit authorized action.
-   Use secure document storage with private buckets and short-lived
    signed URLs; avoid public object ACLs.
-   Apply retention and deletion rules for documents, logs, and former
    employees.
-   Separate payroll calculation, payroll approval, payroll release, and
    payslip download permissions.
-   Lock finalized payroll periods; corrections must use controlled
    adjustment/reopen workflows.
-   Validate attendance device imports and deduplicate device events;
    device API keys must be scoped, rotated, and never embedded in
    frontend code.
-   Use database transactions for multi-step payroll and approval
    operations.
-   Backups must be encrypted, access-controlled, monitored, and
    periodically restore-tested.

## 8. Audit logging and monitoring

### Events to record

-   Login success/failure, logout, session creation/revocation,
    refresh/reuse detection.
-   Password reset, MFA enrollment/reset, SSO failure, account
    disable/enable.
-   Role/permission changes and privileged access.
-   Employee record create/update/delete; sensitive-field reveal;
    document view/download/export.
-   Payroll calculation, changes, approval, lock/unlock, release, and
    payslip export.
-   Attendance imports, manual adjustments, device configuration/API key
    rotation.
-   Security configuration changes, failed authorization, rate-limit
    triggers.

### Audit record fields

-   Event ID, UTC timestamp, actor/user ID, actor role, action, resource
    type/ID.
-   Outcome (success/failure), reason/code, request/correlation ID.
-   Source IP and user-agent/device metadata where legally appropriate.
-   Before/after values only for approved non-sensitive fields; redact
    secrets and sensitive values.
-   For sensitive updates, record changed field names and masked values
    rather than full bank/ID/password/token data.

### Log integrity and access

-   Append-only or tightly controlled audit storage; application users
    must not edit/delete audit records.
-   Restrict audit access to authorized security/audit roles.
-   Forward important events to centralized monitoring/SIEM if
    available.
-   Alert on unusual failed logins, impossible travel/risky sign-ins,
    privilege escalation, bulk exports, repeated denied access,
    refresh-token reuse, and payroll changes outside normal process.
-   Define retention based on company policy and applicable law; do not
    retain indefinitely by default.

## 9. Recommended authentication and request flow

### Login

1.  Client submits credentials over HTTPS.
2.  API validates input and applies account/IP rate limits.
3.  API finds account using normalized identifier; generic error on
    failure.
4.  Password-hash verification runs using Argon2id/bcrypt.
5.  MFA/SSO policy is enforced for the account/role.
6.  API creates a server-side session/refresh-token record and issues
    short-lived access credential.
7.  Login success and risk signals are recorded; secrets are excluded
    from logs.

### Authenticated API request

1.  Client sends access token/cookie over HTTPS.
2.  Authentication middleware validates signature/session,
    issuer/audience, expiry, and revocation status as designed.
3.  Authorization layer checks permission and record-level scope.
4.  Input schema validation and business rules run.
5.  Service executes parameterized query/transaction.
6.  Response returns only authorized, minimized data.
7.  Audit event records sensitive actions and outcomes.

### Refresh

1.  Client presents refresh credential securely.
2.  API hashes/looks up token and validates session, expiry, status, and
    user status.
3.  API rotates token atomically.
4.  Reuse detection revokes the token family/session and creates a
    security event.
5.  New access credential is issued.

### Password reset

1.  User requests reset; response is generic.
2.  Generate random single-use token; store token hash with short
    expiry.
3.  Send reset link through verified channel.
4.  Validate token, expiry, and single-use status.
5.  Set new Argon2id password hash; invalidate reset token and active
    sessions as policy requires.
6.  Audit reset completion, not the token or new password.

## 10. Security rules / hard requirements

-   No plaintext password, OTP, API key, refresh token, or secret in
    database/logs/source control.
-   No authorization decision based solely on frontend state or
    client-provided role.
-   No sensitive endpoint without authentication and server-side
    permission + record-scope checks.
-   No public employee/payroll/document storage.
-   No long-lived access token; no refresh token without
    rotation/revocation strategy.
-   No reversible password encryption.
-   No sensitive data in JWT payloads, URLs, analytics, or error
    messages.
-   No payroll finalization/release without explicit permission and
    audit trail.
-   No production deployment with known critical/high vulnerabilities
    without documented risk acceptance.
-   No production data in local development or UAT unless appropriately
    masked and approved.

## 11. Audit checklist

Use the following status values: **Pass / Fail / Partial / N/A**.

  -----------------------------------------------------------------------------
  ID                Control                 Status            Evidence /
                                                              finding
  ----------------- ----------------------- ----------------- -----------------
  AUTH-01           Passwords use                             
                    Argon2id/bcrypt with                      
                    unique salts                              

  AUTH-02           Generic login/reset                       
                    responses prevent                         
                    account enumeration                       

  AUTH-03           Login, OTP, reset                         
                    endpoints rate-limited                    

  AUTH-04           Failed attempts tracked                   
                    and throttled/locked                      
                    safely                                    

  AUTH-05           MFA enforced for                          
                    privileged roles                          

  TOK-01            Access token expiry and                   
                    claims validated                          

  TOK-02            Signing keys securely                     
                    stored and rotated                        

  TOK-03            Refresh token rotation,                   
                    reuse detection,                          
                    revocation implemented                    

  TOK-04            Logout/password                           
                    reset/account disable                     
                    revokes sessions                          

  ENC-01            HTTPS/TLS enforced                        

  ENC-02            Database, backups, and                    
                    file storage encrypted                    
                    at rest                                   

  ENC-03            Sensitive fields                          
                    encrypted with managed                    
                    keys where required                       

  ENC-04            Decryption restricted,                    
                    masked, and audited                       

  RBAC-01           Backend checks                            
                    permissions on every                      
                    protected API                             

  RBAC-02           Record-level scope                        
                    prevents IDOR/BOLA                        

  RBAC-03           Privilege changes                         
                    audited and protected                     

  API-01            Input validation and                      
                    parameterized queries                     

  API-02            CORS, security headers,                   
                    upload controls                           
                    configured                                

  API-03            Secrets and sensitive                     
                    values excluded from                      
                    responses/logs                            

  DATA-01           Payroll and sensitive                     
                    employee data                             
                    minimized/masked                          

  DATA-02           Payroll lock,                             
                    maker-checker, and                        
                    adjustment controls                       

  AUD-01            Security and                              
                    business-critical                         
                    events logged                             

  AUD-02            Audit logs protected                      
                    from                                      
                    modification/deletion                     

  AUD-03            Alerts, retention, and                    
                    access review defined                     

  OPS-01            Dependency/secret scans                   
                    and patch process exist                   

  OPS-02            Backup restore and                        
                    incident response                         
                    tested                                    
  -----------------------------------------------------------------------------

## 12. Audit evidence to collect

-   Authentication and session code/configuration; token claims and
    expiry settings (redacted).
-   Password-hashing configuration and test evidence (never real hashes
    or passwords).
-   RBAC permission matrix and sample authorization tests.
-   Database encryption/backup configuration screenshots or provider
    evidence.
-   TLS scan/configuration evidence.
-   Redacted audit log samples and alert rules.
-   Dependency scan report, secret scan report, and vulnerability
    remediation records.
-   Payroll approval/lock workflow test cases.
-   Backup restore test and incident-response runbook.
-   Access review record for HR, payroll, and Super Admin users.

## 13. Security test cases

1.  Expired access token → API rejects with 401.
2.  Invalid signature/wrong issuer/wrong audience → API rejects.
3.  Disabled user or revoked session → API rejects.
4.  Employee A requests Employee B's payslip/document → 403/404 without
    data leakage.
5.  Employee attempts to change own role/salary/payroll status →
    rejected.
6.  Repeated failed login → rate limit/throttle and event logged.
7.  Refresh token used twice after rotation → reuse detected and session
    family revoked.
8.  Logout → refresh session invalidated.
9.  Password reset token expired/used → rejected.
10. Unauthorized sensitive-field reveal/export → denied and logged.
11. Payroll period locked → unauthorized edits blocked.
12. Uploaded executable/disallowed file or oversized file → rejected.
13. SQL injection and mass-assignment test inputs → safely
    rejected/handled.
14. Audit log contains no password, OTP, raw token, bank number, or
    identity number.
15. Backup restore produces usable data and access controls remain in
    place.

## 14. Incident response mini-flow

1.  Detect and classify (account compromise, data exposure, malware,
    payroll tampering, availability).
2.  Contain: disable account/session, revoke token family, rotate
    compromised keys, isolate affected service.
3.  Preserve evidence: audit logs, request IDs, timestamps, relevant
    database snapshots.
4.  Investigate scope: users, records, endpoints, exports, and time
    window.
5.  Recover: patch, restore if needed, validate integrity, re-enable
    carefully.
6.  Notify internal owners and affected parties/regulators according to
    company policy and applicable law.
7.  Document root cause, impact, corrective action, and follow-up test.

## 15. Suggested implementation order

**P0 --- Before production** - Password hashing, HTTPS, short-lived
access tokens, refresh rotation/revocation. - Backend RBAC +
record-level authorization. - Login/reset rate limits and generic
errors. - Secret management, secure cookies/CSRF if applicable. - Audit
events for login, privilege changes, payroll, sensitive data access. -
Private storage, encrypted backups, input validation.

**P1 --- High priority** - MFA for privileged roles, key rotation,
centralized monitoring. - Sensitive-field encryption/masking and
controlled reveal. - Maker-checker payroll, export controls, restore
testing.

**P2 --- Maturity** - SIEM integration, risk-based login alerts,
automated access reviews. - Independent penetration test, periodic
threat modeling, security regression tests.

## 16. Useful security references

-   OWASP ASVS:
    https://owasp.org/www-project-application-security-verification-standard/
-   OWASP Authentication Cheat Sheet:
    https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
-   OWASP Session Management Cheat Sheet:
    https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
-   OWASP Password Storage Cheat Sheet:
    https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
-   OWASP Logging Cheat Sheet:
    https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html
-   OWASP API Security Top 10:
    https://owasp.org/www-project-api-security/

------------------------------------------------------------------------

**Audit conclusion template**

> The HRMS security review was performed against the controls listed in
> this document. Findings are categorized by severity
> (Critical/High/Medium/Low), affected component, evidence, business
> impact, remediation owner, target date, and retest result. The system
> should not be marked "secure" solely because a checklist is complete;
> unresolved findings and residual risks must be reviewed and accepted
> by the designated owner.
