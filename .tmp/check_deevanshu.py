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
  try: return F.decrypt(s[5:].encode()).decode()
  except InvalidToken: return '<fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()'); print('HOST', cur.fetchone()[0])
    cur.execute("""
      SELECT e.id, e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, e.is_deleted, e.designation, e.date_of_joining, e.date_of_leaving,
             e.email, e.mobile, e.user_id,
             c.company_code, c.company_name,
             d.department_name,
             emp.employment_type, emp.status AS empment_status, emp.payroll_eligible
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      LEFT JOIN LATERAL (
        SELECT employment_type, status, payroll_eligible FROM hr.hr_employment h
        WHERE h.employee_id=e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.created_at DESC NULLS LAST LIMIT 1
      ) emp ON true
      WHERE LOWER(COALESCE(e.first_name,'')) LIKE '%deevan%'
         OR LOWER(COALESCE(e.last_name,'')) LIKE '%deevan%'
         OR LOWER(COALESCE(e.first_name,'')) LIKE '%devansh%'
         OR e.employee_code ILIKE 'INT001%'
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print('COUNT', len(rows))
    for r in rows:
      print('---')
      print('id:', r[0])
      print('code:', r[1], 'name:', r[2])
      print('status:', r[3], 'deleted:', r[4])
      print('desig:', r[5], 'doj:', r[6], 'dol:', r[7])
      print('email:', dec(r[8]))
      print('mobile:', dec(r[9]))
      print('user_id:', r[10])
      print('company:', r[11], r[12])
      print('dept:', r[13])
      print('employment:', r[14], r[15], 'payroll', r[16])
