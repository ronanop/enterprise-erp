"""Complete CDPL5395: profile + employment + verify fields."""
import os, hmac, hashlib, base64, json
from pathlib import Path
from datetime import datetime, date, timezone
from uuid import uuid4, UUID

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
def enc(s: str) -> str:
  return 'enc1:' + F.encrypt(str(s).encode()).decode()
def dec(v):
  if v is None: return None
  s=str(v)
  if not s.startswith('enc1:'): return s
  try: return F.decrypt(s[5:].encode()).decode()
  except InvalidToken: return '<fail>'
def lookup(s: str) -> str:
  return hmac.new(PII_KEY.encode(), s.strip().lower().encode(), hashlib.sha256).hexdigest()

COMPANY_ID = 'b8b92e3e-6215-47ef-b9a5-4c4e482122bc'
BRANCH_ID = '41ee1a43-efc9-410e-9a7b-bc82f8c29645'
DEPT_ID = 'baada78c-7420-4c2b-ba08-97d9e2644dab'
MANAGER_ID = '20089441-df5b-4f43-9c9a-1e0d9bdae4ee'
TENANT_ID = '860b11e8-e664-44ad-8996-52b399cf7d47'
CODE='CDPL5395'
OFFICIAL='Puneet@cachedigitech.com'
PERSONAL='puneetnicsi92@gmail.com'
MOBILE='8505942407'
DESIG='BDM'
DOJ=date(2026,11,25)
DOB=date(1992,7,15)

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
now=datetime.now(timezone.utc)

with psycopg.connect(url, connect_timeout=15) as conn:
  conn.autocommit=False
  with conn.cursor() as cur:
    cur.execute("""
      SELECT id, first_name, last_name, email, mobile, designation, date_of_joining,
             reporting_manager_id, department_id, branch_id, company_id, status
      FROM master.master_employee WHERE employee_code=%s FOR UPDATE
    """, (CODE,))
    emp=cur.fetchone()
    if not emp:
      raise SystemExit('employee missing')
    emp_id=emp[0]
    print('EMP', emp_id, emp[1], emp[2], 'email', dec(emp[3]), 'desig', emp[5], 'doj', emp[6])

    cur.execute("SELECT id FROM foundation.sec_user WHERE COALESCE(is_deleted,false)=false AND status='active' ORDER BY last_login_at DESC NULLS LAST LIMIT 1")
    actor=cur.fetchone()[0]

    # Ensure core fields correct (idempotent update)
    cur.execute("""
      UPDATE master.master_employee SET
        first_name=%s, last_name=%s,
        email=%s, email_lookup=%s,
        mobile=%s, mobile_lookup=%s,
        designation=%s, date_of_joining=%s,
        reporting_manager_id=%s::uuid,
        department_id=%s::uuid, branch_id=%s::uuid, company_id=%s::uuid,
        status='active', is_deleted=false,
        updated_at=%s, updated_by=%s, version=COALESCE(version,1)+1
      WHERE id=%s
    """, (
      'Puneet','Kumar Sharma',
      enc(OFFICIAL), lookup(OFFICIAL),
      enc(MOBILE), lookup(MOBILE),
      DESIG, DOJ,
      MANAGER_ID, DEPT_ID, BRANCH_ID, COMPANY_ID,
      now, actor, emp_id
    ))

    # Profile
    cur.execute("SELECT id FROM hr.hr_employee_profile WHERE employee_id=%s", (emp_id,))
    prow=cur.fetchone()
    skills=json.dumps({"personal_email": PERSONAL})
    if prow:
      cur.execute("""
        UPDATE hr.hr_employee_profile SET
          company_id=%s::uuid, branch_id=%s::uuid,
          gender=%s, date_of_birth=%s,
          skills_json=%s::jsonb,
          status='active', is_deleted=false, deleted_at=NULL, deleted_by=NULL,
          updated_at=%s, updated_by=%s, version=COALESCE(version,1)+1
        WHERE id=%s
      """, (COMPANY_ID, BRANCH_ID, enc('male'), enc(DOB.isoformat()), skills, now, actor, prow[0]))
      print('PROFILE_UPDATED', prow[0])
    else:
      pid=uuid4()
      cur.execute("""
        INSERT INTO hr.hr_employee_profile (
          id, tenant_id, company_id, branch_id, employee_id,
          gender, date_of_birth, skills_json, status,
          is_deleted, version, created_at, created_by, updated_at, updated_by
        ) VALUES (
          %s,%s::uuid,%s::uuid,%s::uuid,%s,
          %s,%s,%s::jsonb,'active',
          false,1,%s,%s,%s,%s
        )
      """, (pid, TENANT_ID, COMPANY_ID, BRANCH_ID, emp_id, enc('male'), enc(DOB.isoformat()), skills, now, actor, now, actor))
      print('PROFILE_CREATED', pid)

    # Employment
    cur.execute("SELECT id, document_number FROM hr.hr_employment WHERE employee_id=%s AND COALESCE(is_deleted,false)=false", (emp_id,))
    erow=cur.fetchone()
    if erow:
      cur.execute("""
        UPDATE hr.hr_employment SET
          employment_type='permanent', date_of_joining=%s,
          work_location_text='Delhi', payroll_eligible=true,
          lifecycle_source='manual_create', status='active',
          company_id=%s::uuid, branch_id=%s::uuid,
          updated_at=%s, updated_by=%s, version=COALESCE(version,1)+1
        WHERE id=%s
      """, (DOJ, COMPANY_ID, BRANCH_ID, now, actor, erow[0]))
      print('EMPLOYMENT_UPDATED', erow[1])
    else:
      cur.execute("""
        SELECT document_number FROM hr.hr_employment
        WHERE document_number LIKE 'EMPL-2026-%%'
        ORDER BY document_number DESC LIMIT 1
      """)
      last=cur.fetchone()
      n=int(last[0].split('-')[-1])+1 if last else 1
      doc=f'EMPL-2026-{n:06d}'
      eid=uuid4()
      cur.execute("""
        INSERT INTO hr.hr_employment (
          id, document_number, employee_id, employment_type, date_of_joining,
          work_location_text, lifecycle_source, payroll_eligible, status,
          tenant_id, company_id, branch_id, is_deleted, version,
          created_at, created_by, updated_at, updated_by, currency_code, ctc_amount, notice_period_days
        ) VALUES (
          %s,%s,%s,'permanent',%s,
          'Delhi','manual_create',true,'active',
          %s::uuid,%s::uuid,%s::uuid,false,1,
          %s,%s,%s,%s,'INR',0,0
        )
      """, (eid, doc, emp_id, DOJ, TENANT_ID, COMPANY_ID, BRANCH_ID, now, actor, now, actor))
      print('EMPLOYMENT_CREATED', doc, eid)

    conn.commit()

    # verify
    cur.execute("""
      SELECT e.employee_code,
             TRIM(e.first_name||' '||e.last_name),
             e.status, e.designation, e.date_of_joining,
             e.email, e.mobile,
             c.company_code, c.company_name,
             b.branch_name,
             d.department_name,
             rm.employee_code, TRIM(rm.first_name||' '||rm.last_name),
             p.gender, p.date_of_birth, p.skills_json,
             emp.employment_type, emp.work_location_text, emp.document_number
      FROM master.master_employee e
      JOIN organization.org_company c ON c.id=e.company_id
      JOIN organization.org_branch b ON b.id=e.branch_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      LEFT JOIN master.master_employee rm ON rm.id=e.reporting_manager_id
      LEFT JOIN hr.hr_employee_profile p ON p.employee_id=e.id AND COALESCE(p.is_deleted,false)=false
      LEFT JOIN hr.hr_employment emp ON emp.employee_id=e.id AND COALESCE(emp.is_deleted,false)=false
      WHERE e.employee_code=%s
    """, (CODE,))
    r=cur.fetchone()
    print('---VERIFY---')
    print('code/name/status:', r[0], r[1], r[2])
    print('desig/doj:', r[3], r[4])
    print('official_email:', dec(r[5]))
    print('mobile:', dec(r[6]))
    print('company:', r[7], r[8])
    print('branch:', r[9])
    print('dept:', r[10])
    print('manager:', r[11], r[12])
    print('gender/dob:', dec(r[13]), dec(r[14]))
    print('skills/personal:', r[15])
    print('employment:', r[16], r[17], r[18])
