"""Update Shraddha CDPL2002 login (+ employee if needed) email on test DB 156 via psycopg."""
from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(r"d:\erp-main\enterprise-erp")
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))

import psycopg
from security.field_crypto import decrypt_str, encrypt_str, is_encrypted, pii_lookup

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
HOST = "172.16.200.156"
CODE = "CDPL2002"
OLD = "shraddha.gupta@cachedigitech.com"
NEW = "shraddha@cachedigitech.com"


def plain(raw) -> str:
    if raw is None:
        return ""
    text = str(raw)
    if is_encrypted(text):
        try:
            return (decrypt_str(text) or "").strip()
        except Exception as exc:  # noqa: BLE001
            return f"<err:{exc}>"
    return text.strip()


conn = psycopg.connect(
    host=HOST,
    port=u.port or 5432,
    user=u.username,
    password=u.password,
    dbname=u.path.lstrip("/"),
)
cur = conn.cursor()

cur.execute(
    """
    SELECT id, employee_code, first_name, last_name, email, email_lookup, user_id, tenant_id, company_id
    FROM master.master_employee
    WHERE upper(regexp_replace(employee_code, '[^A-Za-z0-9]', '', 'g')) = %s
      AND COALESCE(is_deleted,false)=false
    """,
    (CODE.upper(),),
)
emp = cur.fetchone()
if not emp:
    raise SystemExit("employee not found")

emp_id, code, fn, ln, emp_email_raw, email_lookup, user_id, tenant_id, company_id = emp
print(f"employee: {code} {fn} {ln}")
print(f"employee_email_before: {plain(emp_email_raw)}")
print(f"user_id: {user_id}")

# Ensure employee email is NEW (encrypted)
emp_plain = plain(emp_email_raw).lower()
if emp_plain != NEW.lower():
    new_enc = encrypt_str(NEW.lower())
    new_lookup = pii_lookup(NEW.lower())
    # unique check on company email_lookup
    cur.execute(
        """
        SELECT employee_code FROM master.master_employee
        WHERE company_id = %s AND email_lookup = %s AND id <> %s
          AND COALESCE(is_deleted,false)=false
        """,
        (company_id, new_lookup, emp_id),
    )
    clash = cur.fetchone()
    if clash:
        raise SystemExit(f"employee email conflict with {clash[0]}")
    cur.execute(
        """
        UPDATE master.master_employee
        SET email = %s, email_lookup = %s, updated_at = NOW(),
            version = COALESCE(version,0)+1
        WHERE id = %s
        """,
        (new_enc, new_lookup, emp_id),
    )
    print("employee_email updated")
else:
    # still refresh lookup if stale
    want_lookup = pii_lookup(NEW.lower())
    if email_lookup != want_lookup:
        cur.execute(
            """
            UPDATE master.master_employee
            SET email_lookup = %s, updated_at = NOW(), version = COALESCE(version,0)+1
            WHERE id = %s
            """,
            (want_lookup, emp_id),
        )
        print("employee email_lookup refreshed")
    else:
        print("employee_email already correct")

# Update login
if user_id:
    cur.execute(
        """
        SELECT id, email, user_type, status
        FROM foundation.sec_user WHERE id = %s
        """,
        (user_id,),
    )
    user = cur.fetchone()
else:
    user = None

if user is None:
    # find by old/new email
    cur.execute(
        """
        SELECT id, email, user_type, status
        FROM foundation.sec_user
        WHERE tenant_id = %s AND COALESCE(is_deleted,false)=false
          AND (lower(email) = %s OR lower(email) = %s)
        """,
        (tenant_id, OLD.lower(), NEW.lower()),
    )
    user = cur.fetchone()

if user is None:
    print("WARNING: no login user found")
else:
    uid, login_email, utype, status = user
    print(f"login_before: {plain(login_email)} type={utype} status={status}")
    cur.execute(
        """
        SELECT id, email FROM foundation.sec_user
        WHERE tenant_id = %s AND COALESCE(is_deleted,false)=false
          AND lower(email) = %s AND id <> %s
        """,
        (tenant_id, NEW.lower(), uid),
    )
    conflict = cur.fetchone()
    if conflict:
        raise SystemExit(f"login conflict: {conflict[0]} already has {NEW}")
    cur.execute(
        """
        UPDATE foundation.sec_user
        SET email = %s, updated_at = NOW(), version = COALESCE(version,0)+1
        WHERE id = %s
        """,
        (NEW.lower(), uid),
    )
    if user_id != uid:
        cur.execute(
            "UPDATE master.master_employee SET user_id=%s, updated_at=NOW() WHERE id=%s",
            (uid, emp_id),
        )
        cur.execute(
            "UPDATE foundation.sec_user SET employee_id=%s WHERE id=%s",
            (emp_id, uid),
        )
    print(f"login_after: {NEW.lower()}")

conn.commit()

# verify
cur.execute(
    "SELECT email FROM master.master_employee WHERE id=%s",
    (emp_id,),
)
print("VERIFY employee_email:", plain(cur.fetchone()[0]))
if user_id or user:
    uid = user_id or user[0]
    cur.execute("SELECT email FROM foundation.sec_user WHERE id=%s", (uid,))
    print("VERIFY login_email:", plain(cur.fetchone()[0]))
conn.close()
print("OK")
