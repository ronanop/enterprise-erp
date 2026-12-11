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
    cur.execute('SELECT inet_server_addr(), current_database()')
    print('CONNECTED', cur.fetchone())

    # discover role tables
    cur.execute("""
      SELECT table_schema||'.'||table_name FROM information_schema.tables
      WHERE table_schema IN ('foundation','organization','hr','master')
        AND (table_name ILIKE '%role%' OR table_name ILIKE '%user%' OR table_name ILIKE '%module%' OR table_name ILIKE '%permission%')
      ORDER BY 1
    """)
    print('TABLES:')
    for r in cur.fetchall(): print(' ', r[0])

    cur.execute("""
      SELECT e.id, e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, e.user_id, e.email, e.is_deleted,
             c.company_code
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      WHERE COALESCE(e.is_deleted,false)=false
        AND (
          LOWER(COALESCE(e.first_name,'')) LIKE '%shweta%'
          OR LOWER(COALESCE(e.last_name,'')) LIKE '%shweta%'
          OR LOWER(COALESCE(e.first_name,'')) LIKE '%anupama%'
          OR LOWER(COALESCE(e.last_name,'')) LIKE '%anupama%'
        )
      ORDER BY e.employee_code
    """)
    emps=cur.fetchall()
    print('EMPS', len(emps))
    for r in emps:
      print('EMP', r[1], r[2], 'status', r[3], 'user_id', r[4], 'email', dec(r[5]), 'co', r[7], 'id', r[0])
