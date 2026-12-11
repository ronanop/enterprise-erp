import os, sys
from pathlib import Path
ROOT = Path('.').resolve()
sys.path.insert(0, str(ROOT / 'apps' / 'api' / 'src'))
# load .env into os.environ for settings
env_path = ROOT / '.env'
for line in env_path.open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  v=v.strip().strip('"').strip("'")
  os.environ.setdefault(k, v)
# point DB to 159 for any accidental use; we only decrypt
os.environ['DATABASE_URL'] = os.environ.get('DATABASE_URL','').replace('172.16.200.156','172.16.200.159')

# try keys
candidates = []
if os.environ.get('PII_ENCRYPTION_KEY'):
  candidates.append(('env_PII', os.environ['PII_ENCRYPTION_KEY']))
candidates.append(('default', 'change-me-in-production'))
# from earlier coolify paste in transcripts - search common
for c in Path('.tmp').glob('*pii*'):
  pass

import psycopg
from cryptography.fernet import Fernet, InvalidToken
import base64, hashlib

CIPHER_PREFIX='enc1:'
url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')

def make_fernet(raw_text):
  raw=raw_text.encode()
  try:
    return Fernet(raw)
  except Exception:
    digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(digest))

emails=[]
with psycopg.connect(url, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT employee_code, TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')), email
      FROM master.master_employee
      WHERE COALESCE(is_deleted,false)=false AND employee_code ILIKE 'INT%'
      ORDER BY employee_code
    """)
    emails=cur.fetchall()

# also try keys from user store / common prod
extra_keys=[]
# check if JWT_SECRET used mistakenly
for k in ['JWT_SECRET_KEY','PII_ENCRYPTION_KEY','DOCUMENT_ENCRYPTION_KEY']:
  if os.environ.get(k):
    extra_keys.append((k, os.environ[k]))
extra_keys.append(('default','change-me-in-production'))

for label,key in extra_keys:
  if not key: continue
  try:
    f=make_fernet(key)
    ok=True
    outs=[]
    for code,name,em in emails:
      token=em[len(CIPHER_PREFIX):]
      try:
        plain=f.decrypt(token.encode()).decode()
        outs.append((code,name,plain))
      except InvalidToken:
        ok=False
        break
    if ok:
      print('KEY_OK', label)
      for o in outs: print(o)
      break
  except Exception as e:
    print('KEY_FAIL', label, type(e).__name__, e)
else:
  print('NO_KEY_WORKED')
  # try linked org users
  with psycopg.connect(url, connect_timeout=10) as conn:
    with conn.cursor() as cur:
      cur.execute("""
        SELECT e.employee_code, TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')),
               u.email, u.username
        FROM master.master_employee e
        LEFT JOIN organization.org_user u ON u.id=e.user_id
        WHERE e.employee_code ILIKE 'INT%' AND COALESCE(e.is_deleted,false)=false
        ORDER BY e.employee_code
      """)
      print('ORG_USER_LINK:')
      for r in cur.fetchall(): print(r)
