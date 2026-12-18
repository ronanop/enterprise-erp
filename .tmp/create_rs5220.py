"""Create RS5220 Saket Puri consultant on Digitech (prod 159) like RS5218."""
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
from cryptography.fernet import Fernet, InvalidToken

PII_KEY='change-me-in-production'
def make_f(key=PII_KEY):
  raw=key.encode()
  try: return Fernet(raw)
  except Exception:
    digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(digest))
F=make_f()
def enc(s): return 'enc1:' + F.encrypt(str(s).encode()).decode()
def dec(v):
  if not v: return None
  s=str(v)
  if not s.startswith('enc1:'): return s
  try: return F.decrypt(s[5:].encode()).decode()
  except InvalidToken: return '<fail>'
def lookup(s):
  return hmac.new(PII_KEY.encode(), s.strip().lower().encode(), hashlib.sha256).hexdigest()

# Mirror Digitech consultant RS5218
COMPANY_ID = 'b8b92e3e-6215-47ef-b9a5-4c4e482122bc'  # DEMOCO Digitech
BRANCH_ID = '41ee1a43-efc9-410e-9a7b-bc82f8c29645'
DEPT_ID = '1e93c63c-667f-4381-8f5f-722a8cf19b5f'  # Management
TENANT_ID = '860b11e8-e664-44ad-8996-52b399cf7d47'

CODE='RS5220'
FIRST='Saket'
LAST='Puri'
EMAIL='Saket@cachedigitech.com'
DESIG='Consultant'
# DOJ not provided — use today for employment active listing
DOJ=date.today()

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
now=datetime.now(timezone.utc)
emp_id=uuid4(); profile_id=uuid4(); empl_uuid=uuid4()

with psycopg.connect(url, connect_timeout=15) as conn:
  conn.autocommit=False
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()'); print('HOST', cur.fetchone()[0])
    cur.execute("SELECT count(*) FROM master.master_employee WHERE employee_code=%s", (CODE,))
    if cur.fetchone()[0]:
      raise SystemExit('ALREADY_EXISTS')
    cur.execute("SELECT employee_code FROM master.master_employee WHERE email_lookup=%s", (lookup(EMAIL),))
    clash=cur.fetchall()
    if clash:
      raise SystemExit(f'EMAIL_CLASH {clash}')

    cur.execute("""
      SELECT id FROM foundation.sec_user
      WHERE COALESCE(is_deleted,false)=false AND status='active'
      ORDER BY last_login_at DESC NULLS LAST LIMIT 1
    """)
    actor=cur.fetchone()[0]

    cur.execute("""
      SELECT document_number FROM hr.hr_employment
      WHERE document_number LIKE 'EMPL-2026-%%'
      ORDER BY document_number DESC LIMIT 1
    """)
    last=cur.fetchone()
    n=int(last[0].split('-')[-1])+1 if last else 1
    doc=f'EMPL-2026-{n:06d}'

    # placeholder mobile like other incomplete imports sometimes use; consultants often have real mobiles
    # RS5218 - check mobile
    cur.execute("SELECT mobile FROM master.master_employee WHERE employee_code='RS5218'")
    sample_mob=dec(cur.fetchone()[0])
    print('SAMPLE_RS5218_MOBILE', sample_mob)
    mobile='0000000000'  # not provided

    cur.execute("""
      INSERT INTO master.master_employee (
        id, employee_code, first_name, last_name, email, email_lookup,
        mobile, mobile_lookup, designation, date_of_joining,
        reporting_manager_id, department_id, branch_id, company_id, tenant_id,
        user_id, status, is_deleted, version, created_at, created_by, updated_at, updated_by
      ) VALUES (
        %s,%s,%s,%s,%s,%s,
        %s,%s,%s,%s,
        NULL,%s::uuid,%s::uuid,%s::uuid,%s::uuid,
        NULL,'active',false,1,%s,%s,%s,%s
      )
    """, (
      emp_id, CODE, FIRST, LAST, enc(EMAIL), lookup(EMAIL),
      enc(mobile), lookup(mobile), DESIG, DOJ,
      DEPT_ID, BRANCH_ID, COMPANY_ID, TENANT_ID,
      now, actor, now, actor
    ))
    print('EMPLOYEE', emp_id)

    cur.execute("""
      INSERT INTO hr.hr_employee_profile (
        id, tenant_id, company_id, branch_id, employee_id,
        face_auth_enabled, status, is_deleted, version,
        created_at, created_by, updated_at, updated_by
      ) VALUES (
        %s,%s::uuid,%s::uuid,%s::uuid,%s,
        false,'active',false,1,
        %s,%s,%s,%s
      )
    """, (profile_id, TENANT_ID, COMPANY_ID, BRANCH_ID, emp_id, now, actor, now, actor))
    print('PROFILE', profile_id)

    cur.execute("""
      INSERT INTO hr.hr_employment (
        id, document_number, employee_id, employment_type, date_of_joining,
        work_location_text, lifecycle_source, payroll_eligible, status,
        tenant_id, company_id, branch_id, is_deleted, version,
        created_at, created_by, updated_at, updated_by, currency_code, ctc_amount, notice_period_days
      ) VALUES (
        %s,%s,%s,'consultant',%s,
        NULL,'manual_seed',false,'active',
        %s::uuid,%s::uuid,%s::uuid,false,1,
        %s,%s,%s,%s,'INR',0,0
      )
    """, (empl_uuid, doc, emp_id, DOJ, TENANT_ID, COMPANY_ID, BRANCH_ID, now, actor, now, actor))
    print('EMPLOYMENT', doc)

    conn.commit()
    print('COMMITTED')

    cur.execute("""
      SELECT e.employee_code, TRIM(e.first_name||' '||e.last_name), e.status, e.designation,
             e.email, c.company_code, c.company_name, d.department_name, b.branch_name,
             emp.employment_type, emp.payroll_eligible, emp.lifecycle_source, emp.document_number, e.id
      FROM master.master_employee e
      JOIN organization.org_company c ON c.id=e.company_id
      JOIN organization.org_branch b ON b.id=e.branch_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      JOIN hr.hr_employment emp ON emp.employee_id=e.id AND COALESCE(emp.is_deleted,false)=false
      WHERE e.employee_code=%s
    """, (CODE,))
    r=cur.fetchone()
    print('VERIFY')
    print(' id', r[13])
    print(' code/name/status', r[0], r[1], r[2])
    print(' desig', r[3], 'email', dec(r[4]))
    print(' company', r[5], r[6])
    print(' dept/branch', r[7], r[8])
    print(' employment', r[9], 'payroll', r[10], r[11], r[12])
