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
with psycopg.connect(url, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT e.employee_code, e.email, u.email AS login_email, c.company_code
      FROM master.master_employee e
      LEFT JOIN foundation.sec_user u ON u.id=e.user_id
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      WHERE e.employee_code='CT5357' AND COALESCE(e.is_deleted,false)=false
    """)
    r=cur.fetchone()
    print('code', r[0], 'company', r[3])
    print('employee_email', dec(r[1]))
    print('login_email', dec(r[2]) if r[2] else '(none)')
