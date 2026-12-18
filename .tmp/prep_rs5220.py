import os
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))
import psycopg
from cryptography.fernet import Fernet, InvalidToken
import base64, hashlib
CIPHER='enc1:'
def make_f(key='change-me-in-production'):
  raw=key.encode()
  try: return Fernet(raw)
  except Exception:
    digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(digest))
F=make_f()
def dec(v):
  if not v: return None
  s=str(v)
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return '<fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()'); print('HOST', cur.fetchone()[0])
    cur.execute("SELECT count(*) FROM master.master_employee WHERE employee_code='RS5220'")
    print('EXISTS_RS5220', cur.fetchone()[0])
    # companies prefixes
    cur.execute("""
      SELECT company_code, company_name, employee_code_prefix, id
      FROM organization.org_company WHERE COALESCE(is_deleted,false)=false ORDER BY company_code
    """)
    print('COMPANIES:')
    for r in cur.fetchall(): print(r)
    # recent consultants
    cur.execute("""
      SELECT e.employee_code, TRIM(e.first_name||' '||COALESCE(e.last_name,'')), e.designation,
             c.company_code, emp.employment_type, emp.payroll_eligible, emp.lifecycle_source,
             emp.work_location_text, e.department_id, e.branch_id, e.status, e.email
      FROM hr.hr_employment emp
      JOIN master.master_employee e ON e.id=emp.employee_id
      JOIN organization.org_company c ON c.id=e.company_id
      WHERE emp.employment_type='consultant' AND COALESCE(emp.is_deleted,false)=false
        AND COALESCE(e.is_deleted,false)=false
      ORDER BY emp.created_at DESC NULLS LAST
      LIMIT 8
    """)
    print('RECENT_CONSULTANTS:')
    for r in cur.fetchall():
      print(r[0], r[1], r[2], r[3], r[4], 'payroll', r[5], r[6], 'dept', r[8], 'br', r[9], 'email', dec(r[11]))
    # RS* employees
    cur.execute("""
      SELECT e.employee_code, TRIM(e.first_name||' '||COALESCE(e.last_name,'')), c.company_code, e.status
      FROM master.master_employee e
      JOIN organization.org_company c ON c.id=e.company_id
      WHERE e.employee_code LIKE 'RS%%' AND COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code DESC LIMIT 15
    """)
    print('RS_EMPS:')
    for r in cur.fetchall(): print(r)
