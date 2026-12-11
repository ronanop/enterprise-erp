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
  if not v: return ''
  s=str(v)
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return '<fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()')
    print('HOST', cur.fetchone()[0])
    # employee by CT5357 and any leftover INT002
    for code in ('CT5357','INT002'):
      cur.execute("""
        SELECT id, employee_code, first_name, last_name, status, is_deleted, email,
               updated_at, version, company_id
        FROM master.master_employee WHERE employee_code=%s
      """, (code,))
      rows=cur.fetchall()
      print(f'CODE_{code}_ROWS', len(rows))
      for r in rows:
        print(' ', r[0], r[1], r[2], r[3], 'status', r[4], 'del', r[5], 'email', dec(r[6]), 'upd', r[7], 'ver', r[8])

    eid='8b7b285b-d0c2-4529-951f-b2329ba6abb4'
    cur.execute("""
      SELECT employee_code, first_name, last_name, status, email, updated_at, version
      FROM master.master_employee WHERE id=%s::uuid
    """, (eid,))
    r=cur.fetchone()
    print('BY_UUID', r[0] if r else None, r[1] if r else None, r[2] if r else None, 'email', dec(r[4]) if r else None, 'upd', r[5] if r else None)

    # any text refs to INT002
    cur.execute("""
      SELECT 'biometric_punch' AS src, count(*) FROM hr.hr_biometric_punch
      WHERE employee_code_raw ILIKE '%INT002%' OR employee_id=%s::uuid
    """, (eid,))
    print('BIO', cur.fetchone())
    cur.execute("""
      SELECT employee_code_raw, count(*) FROM hr.hr_biometric_punch
      WHERE employee_id=%s::uuid GROUP BY 1
    """, (eid,))
    print('BIO_RAW_CODES', cur.fetchall())

    # integration key / sync markers?
    cur.execute("""
      SELECT table_schema||'.'||table_name, column_name
      FROM information_schema.columns
      WHERE column_name ILIKE '%external%' OR column_name ILIKE '%remote%' OR column_name ILIKE '%ess_remote%'
      ORDER BY 1,2 LIMIT 40
    """)
    print('EXT_COLS sample:')
    for x in cur.fetchall()[:30]: print(' ', x)
