"""Create CDPL5395 Puneet Kumar Sharma on prod 159 — Digitech."""
import os, hmac, hashlib, base64, json
from pathlib import Path
from datetime import datetime, date, timezone
from uuid import uuid4

ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))

import psycopg
from cryptography.fernet import Fernet

PII_KEY = 'change-me-in-production'
def make_f(key=PII_KEY):
  raw=key.encode()
  try: return Fernet(raw)
  except Exception:
    digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(digest))
F=make_f()
def enc(s: str) -> str:
  return 'enc1:' + F.encrypt(s.encode()).decode()
def lookup(s: str) -> str:
  return hmac.new(PII_KEY.encode(), s.strip().lower().encode(), hashlib.sha256).hexdigest()

COMPANY_ID = 'b8b92e3e-6215-47ef-b9a5-4c4e482122bc'  # DEMOCO Digitech
BRANCH_ID = '41ee1a43-efc9-410e-9a7b-bc82f8c29645'   # Digitech HQ Delhi
# Same Sales dept other Digitech sales staff use (active)
DEPT_ID = 'baada78c-7420-4c2b-ba08-97d9e2644dab'
MANAGER_ID = '20089441-df5b-4f43-9c9a-1e0d9bdae4ee'  # CT5377 Mritunjay Kumar Anand
TENANT_ID = '860b11e8-e664-44ad-8996-52b399cf7d47'

CODE='CDPL5395'
FIRST='Puneet'
LAST='Kumar Sharma'
OFFICIAL='Puneet@cachedigitech.com'
PERSONAL='puneetnicsi92@gmail.com'
MOBILE='8505942407'
DESIG='BDM'
DOJ=date(2026,11,25)
DOB=date(1992,7,15)
GENDER='male'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
now=datetime.now(timezone.utc)
emp_id=uuid4()
profile_id=uuid4()
empl_id=uuid4()

with psycopg.connect(url, connect_timeout=15) as conn:
  conn.autocommit=False
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()'); print('HOST', cur.fetchone()[0])
    cur.execute("SELECT count(*) FROM master.master_employee WHERE employee_code=%s", (CODE,))
    if cur.fetchone()[0]:
      raise SystemExit('ALREADY_EXISTS')

    # actor
    cur.execute("""
      SELECT id FROM foundation.sec_user
      WHERE COALESCE(is_deleted,false)=false AND status='active'
      ORDER BY last_login_at DESC NULLS LAST LIMIT 1
    """)
    actor = cur.fetchone()[0]

    # next employment doc number
    cur.execute("""
      SELECT document_number FROM hr.hr_employment
      WHERE document_number LIKE 'EMPL-2026-%'
      ORDER BY document_number DESC LIMIT 1
    """)
    last=cur.fetchone()
    if last:
      n=int(last[0].split('-')[-1])+1
    else:
      n=1
    doc=f'EMPL-2026-{n:06d}'

    email_enc=enc(OFFICIAL)
    mobile_enc=enc(MOBILE)
    email_lk=lookup(OFFICIAL)
    mobile_lk=lookup(MOBILE)

    cur.execute("""
      INSERT INTO master.master_employee (
        id, employee_code, first_name, last_name, email, email_lookup,
        mobile, mobile_lookup, designation, date_of_joining, date_of_leaving,
        reporting_manager_id, department_id, branch_id, company_id, tenant_id,
        user_id, status, is_deleted, version, created_at, created_by, updated_at, updated_by
      ) VALUES (
        %s,%s,%s,%s,%s,%s,
        %s,%s,%s,%s,NULL,
        %s::uuid,%s::uuid,%s::uuid,%s::uuid,%s::uuid,
        NULL,'active',false,1,%s,%s,%s,%s
      )
    """, (
      emp_id, CODE, FIRST, LAST, email_enc, email_lk,
      mobile_enc, mobile_lk, DESIG, DOJ,
      MANAGER_ID, DEPT_ID, BRANCH_ID, COMPANY_ID, TENANT_ID,
      now, actor, now, actor
    ))
    print('EMPLOYEE_INSERTED', emp_id)

    skills = json.dumps({"personal_email": PERSONAL})
    dob_enc = enc(DOB.isoformat())  # EncryptedDate may store enc1: or plain date - check existing
    # check how DOB stored
    cur.execute("""
      SELECT date_of_birth FROM hr.hr_employee_profile
      WHERE date_of_birth IS NOT NULL LIMIT 1
    """)
    sample_dob=cur.fetchone()
    print('SAMPLE_DOB_TYPE', type(sample_dob[0]) if sample_dob else None, str(sample_dob[0])[:40] if sample_dob else None)

    # If EncryptedDate stores as text enc1, use enc; if date type, use date
    # From model EncryptedDate - likely wraps to text. Sample will tell.
