import os, hmac, hashlib, base64, json
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(r"D:/erp-main/enterprise-erp")
load_dotenv(ROOT / ".env")
import psycopg
from cryptography.fernet import Fernet, InvalidToken

def make_f(key):
    raw = key.encode()
    try:
        return Fernet(raw)
    except Exception:
        digest = hashlib.pbkdf2_hmac("sha256", raw, b"erp-hr-pii-v1", 120_000, dklen=32)
        return Fernet(base64.urlsafe_b64encode(digest))

import sys
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
from core.config import settings
KEYS = {
    "env": (settings.pii_encryption_key or "").strip(),
    "legacy": "change-me-in-production",
}
print("ENV_KEY_SET", bool(KEYS["env"]), "ENV_IS_LEGACY", KEYS["env"] == KEYS["legacy"])
FERNETS = {k: make_f(v) for k, v in KEYS.items() if v}

def dec_with(name, v):
    if v is None:
        return None
    s = str(v)
    if not s.startswith("enc1:"):
        return s
    try:
        return FERNETS[name].decrypt(s[5:].encode()).decode()
    except InvalidToken:
        return "<fail>"

def lookup(key, s):
    return hmac.new(key.encode(), s.strip().lower().encode(), hashlib.sha256).hexdigest()

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://").replace("172.16.200.156", "172.16.200.159")

with psycopg.connect(url, connect_timeout=15) as conn:
    cur = conn.cursor()
    cur.execute("SELECT inet_server_addr(), current_database()")
    print("HOST", cur.fetchone())

    cur.execute("SELECT email FROM master.master_employee WHERE employee_code='CDPL5395'")
    sample = cur.fetchone()
    print("SAMPLE_EMAIL_ENV", dec_with("env", sample[0]) if sample else None)
    print("SAMPLE_EMAIL_LEGACY", dec_with("legacy", sample[0]) if sample else None)

    cur.execute("""
      SELECT employee_code, first_name, last_name, status, is_deleted
      FROM master.master_employee
      WHERE employee_code ILIKE 'CDPL539%' OR (first_name ILIKE 'kanika' AND last_name ILIKE 'arora')
      ORDER BY employee_code
    """)
    print("EXISTING", cur.fetchall())

    for name, key in KEYS.items():
        if not key:
            continue
        cur.execute("SELECT employee_code FROM master.master_employee WHERE email_lookup=%s OR mobile_lookup=%s",
                    (lookup(key, "Kanika@cachedigitech.com"), lookup(key, "9311034045")))
        print("CLASH", name, cur.fetchall())

    cur.execute("""
      SELECT c.id, c.company_code, c.company_name, c.tenant_id, c.is_deleted
      FROM organization.org_company c
      ORDER BY c.company_name
    """)
    print("COMPANIES")
    for r in cur.fetchall():
        print(" ", r)

    cur.execute("""
      SELECT b.id, b.branch_name, b.company_id, b.is_deleted
      FROM organization.org_branch b
      WHERE b.company_id='b8b92e3e-6215-47ef-b9a5-4c4e482122bc'
      ORDER BY b.branch_name
    """)
    print("BRANCHES")
    for r in cur.fetchall():
        print(" ", r)

    cur.execute("""
      SELECT d.id, d.department_name, d.branch_id, d.company_id, d.is_deleted, d.status
      FROM organization.org_department d
      WHERE d.company_id='b8b92e3e-6215-47ef-b9a5-4c4e482122bc'
      ORDER BY d.department_name
    """)
    print("DEPTS")
    for r in cur.fetchall():
        print(" ", r)

    cur.execute("""
      SELECT e.id, e.employee_code, TRIM(e.first_name||' '||e.last_name), e.status, e.designation,
             c.company_name, d.department_name, b.branch_name, e.is_deleted
      FROM master.master_employee e
      JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      LEFT JOIN organization.org_branch b ON b.id=e.branch_id
      WHERE (e.first_name||' '||e.last_name) ILIKE '%sourabh%'
      ORDER BY e.employee_code
    """)
    print("SOURABH")
    for r in cur.fetchall():
        print(" ", r)
