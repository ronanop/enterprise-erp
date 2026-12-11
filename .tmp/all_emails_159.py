"""Read-only: decrypt all employee emails on prod 159; classify local/import vs official vs personal."""
import os, sys, csv
from pathlib import Path
from collections import Counter
ROOT = Path('.').resolve()
sys.path.insert(0, str(ROOT / 'apps' / 'api' / 'src'))
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))

import psycopg
from cryptography.fernet import Fernet, InvalidToken
import base64, hashlib

CIPHER='enc1:'
def fernet(key='change-me-in-production'):
  raw=key.encode()
  try: return Fernet(raw)
  except Exception:
    digest=hashlib.pbkdf2_hmac('sha256', raw, b'erp-hr-pii-v1', 120_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(digest))

F=fernet()
def dec(v):
  if v is None: return None
  s=str(v)
  if not s: return ''
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return f'<decrypt_fail:{s[:20]}...>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
out_path = ROOT/'.tmp'/'prod159_employee_emails.csv'

OFFICIAL_DOMAINS = (
  'cachedigitech.com','cachetechnologies.com','cachetech','cache.local','import.cache.local',
  'vyuha','calipers'
)

with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status,
             c.company_code,
             e.email AS emp_email_enc,
             u.email AS org_user_email,
             u.username AS org_username
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN organization.org_user u ON u.id=e.user_id
      WHERE COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()

records=[]
cats=Counter()
cache_local=[]
for code,name,status,ccode,emp_enc,org_email,uname in rows:
  emp_mail = dec(emp_enc)
  org_mail = dec(org_email) if org_email and str(org_email).startswith(CIPHER) else (org_email or '')
  # classify emp mail
  low=(emp_mail or '').lower()
  if not low:
    kind='missing'
  elif 'import.cache.local' in low or low.endswith('@cache.local') or '@cache.local' in low:
    kind='import_cache_local'
  elif any(d in low for d in ('cachedigitech.com','cachetechnologies.in','cachetechnologies.com')):
    kind='official_company'
  elif '@' in low:
    kind='personal_or_other'
  else:
    kind='invalid'
  cats[kind]+=1
  rec={
    'employee_code': code,
    'name': name,
    'status': status,
    'company': ccode,
    'employee_email': emp_mail or '',
    'org_user_email': org_mail or '',
    'org_username': uname or '',
    'email_kind': kind,
  }
  records.append(rec)
  if kind=='import_cache_local':
    cache_local.append(rec)

with out_path.open('w', newline='', encoding='utf-8') as f:
  w=csv.DictWriter(f, fieldnames=list(records[0].keys()))
  w.writeheader(); w.writerows(records)

print('HOST 172.16.200.159')
print('TOTAL_ACTIVE_EMPLOYEES', len(records))
print('KIND_COUNTS', dict(cats))
print('CACHE_LOCAL_COUNT', len(cache_local))
print('CSV', out_path)
print('--- IMPORT/@cache.local ---')
for r in cache_local:
  print(f"{r['employee_code']}|{r['name']}|emp={r['employee_email']}|org_user={r['org_user_email']}|company={r['company']}|status={r['status']}")
print('--- SAMPLE official ---')
n=0
for r in records:
  if r['email_kind']=='official_company':
    print(f"{r['employee_code']}|{r['name']}|{r['employee_email']}|org={r['org_user_email']}")
    n+=1
    if n>=15: break
print('--- employees with BOTH emp email and org_user email different ---')
both=0
for r in records:
  a=(r['employee_email'] or '').lower().strip()
  b=(r['org_user_email'] or '').lower().strip()
  if a and b and a!=b:
    print(f"{r['employee_code']}|{r['name']}|emp={r['employee_email']}|login={r['org_user_email']}")
    both+=1
print('DIFF_COUNT', both)
print('--- employees with org_user but missing/placeholder emp ---')
for r in records:
  if r['org_user_email'] and (r['email_kind'] in ('import_cache_local','missing') or not r['employee_email']):
    print(f"{r['employee_code']}|{r['name']}|emp={r['employee_email']}|login={r['org_user_email']}")
