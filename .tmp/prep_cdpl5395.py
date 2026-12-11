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
  if v is None: return None
  s=str(v)
  if not s: return None
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return '<fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    # Digitech company + Delhi branch
    cur.execute("""
      SELECT id, company_code, company_name, employee_code_prefix, tenant_id
      FROM organization.org_company
      WHERE COALESCE(is_deleted,false)=false AND (company_code='DEMOCO' OR company_name ILIKE '%digitech%')
    """)
    print('COMPANY', cur.fetchall())
    cur.execute("""
      SELECT b.id, b.branch_code, b.branch_name, b.company_id, b.status
      FROM organization.org_branch b
      JOIN organization.org_company c ON c.id=b.company_id
      WHERE COALESCE(b.is_deleted,false)=false AND c.company_code='DEMOCO'
      ORDER BY b.branch_code
    """)
    print('BRANCHES', cur.fetchall())
    cur.execute("""
      SELECT d.id, d.department_code, d.department_name, d.branch_id, d.company_id
      FROM organization.org_department d
      JOIN organization.org_company c ON c.id=d.company_id
      WHERE COALESCE(d.is_deleted,false)=false AND c.company_code='DEMOCO'
        AND (d.department_name ILIKE '%sale%' OR d.department_code ILIKE '%sale%')
    """)
    print('SALES_DEPT', cur.fetchall())
    # manager Mritunjay
    cur.execute("""
      SELECT employee_code, id, first_name, last_name, company_id, status
      FROM master.master_employee
      WHERE COALESCE(is_deleted,false)=false
        AND (LOWER(first_name) LIKE '%mritunjay%' OR LOWER(last_name) LIKE '%mritunjay%' OR LOWER(first_name||' '||last_name) LIKE '%anand%')
      ORDER BY employee_code
    """)
    print('MANAGER_CANDIDATES:')
    for r in cur.fetchall():
      print(r)
    # sample recent CDPL create shape
    cur.execute("""
      SELECT e.employee_code, e.first_name, e.last_name, e.designation, e.department_id, e.branch_id,
             e.company_id, e.reporting_manager_id, e.date_of_joining, e.email, e.mobile, e.tenant_id
      FROM master.master_employee e
      JOIN organization.org_company c ON c.id=e.company_id
      WHERE c.company_code='DEMOCO' AND e.employee_code LIKE 'CDPL539%'
      ORDER BY e.employee_code
    """)
    print('SAMPLE_CDPL539x:')
    for r in cur.fetchall():
      print(r[0], r[1], r[2], r[3], 'doj', r[8], 'email', dec(r[9]), 'mob', dec(r[10]))
    # uniqueness
    cur.execute("SELECT count(*) FROM master.master_employee WHERE employee_code='CDPL5395'")
    print('EXISTS_CODE', cur.fetchone()[0])
