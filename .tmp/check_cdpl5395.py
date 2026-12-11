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
  except InvalidToken: return '<decrypt_fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()')
    print('HOST', cur.fetchone()[0])
    # by code
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, e.is_deleted, e.designation, e.date_of_joining,
             e.email, e.mobile, c.company_code, c.company_name,
             d.department_name
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      WHERE e.employee_code='CDPL5395'
         OR e.employee_code ILIKE 'CDPL5395%'
         OR (LOWER(COALESCE(e.first_name,'')) LIKE '%puneet%' AND LOWER(COALESCE(e.last_name,'')) LIKE '%sharma%')
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print('MATCH_COUNT', len(rows))
    for r in rows:
      print('---')
      print('code:', r[0])
      print('name:', r[1])
      print('status:', r[2], 'deleted:', r[3])
      print('designation:', r[4], 'doj:', r[5])
      print('email:', dec(r[6]))
      print('mobile:', dec(r[7]))
      print('company:', r[8], r[9])
      print('dept:', r[10])
    if not rows:
      # also search by email hash/plain patterns in decrypted scan limited
      cur.execute("""
        SELECT employee_code, first_name, last_name, status, email
        FROM master.master_employee
        WHERE COALESCE(is_deleted,false)=false
          AND (LOWER(COALESCE(first_name,'')) LIKE '%puneet%' OR employee_code ILIKE 'CDPL539%')
        ORDER BY employee_code
        LIMIT 20
      """)
      print('NEAR:', [(a,b,c,d,dec(e)) for a,b,c,d,e in cur.fetchall()])
