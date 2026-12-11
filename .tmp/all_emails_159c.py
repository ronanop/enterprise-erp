import os
from pathlib import Path
from collections import Counter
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
  if v is None: return ''
  s=str(v)
  if not s: return ''
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return '<decrypt_fail>'

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='foundation' AND table_name='sec_user' ORDER BY ordinal_position
    """)
    cols=[r[0] for r in cur.fetchall()]
    print('SEC_USER_COLS', cols)
    # pick identity cols
    login_bits=[]
    if 'email' in cols: login_bits.append('u.email AS user_email')
    else: login_bits.append('NULL::text AS user_email')
    if 'login_id' in cols: login_bits.append('u.login_id AS login_id')
    elif 'user_name' in cols: login_bits.append('u.user_name AS login_id')
    elif 'username' in cols: login_bits.append('u.username AS login_id')
    else: login_bits.append('NULL::text AS login_id')
    sel=', '.join(login_bits)
    cur.execute(f"""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status,
             c.company_code,
             e.email AS emp_email_enc,
             {sel}
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN foundation.sec_user u ON u.id=e.user_id
      WHERE COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()

cats=Counter()
records=[]
for code,name,status,ccode,emp_enc,user_email,login_id in rows:
  emp_mail=dec(emp_enc)
  login_mail=dec(user_email) if user_email else ''
  low=(emp_mail or '').lower()
  if not low: kind='missing'
  elif 'import.cache.local' in low or '@cache.local' in low: kind='import_cache_local'
  elif any(d in low for d in ('cachedigitech.com','cachetechnologies.com','cachetechnologies.in')): kind='official_company'
  elif '@' in low: kind='personal_or_other'
  else: kind='invalid'
  cats[kind]+=1
  records.append((code,name,status,ccode or '',emp_mail,login_mail,login_id or '',kind))

print('HOST=172.16.200.159 TOTAL=', len(records))
print('KIND_COUNTS', dict(cats))
print()
print('=== A) IMPORT / @cache.local placeholders ===')
for r in records:
  if r[7]=='import_cache_local':
    print(f"{r[0]}|{r[1]}|employee_email={r[4]}|login_email={r[5]}|login_id={r[6]}|company={r[3]}|{r[2]}")
print()
print('=== B) OFFICIAL company-domain emails ===')
for r in records:
  if r[7]=='official_company':
    print(f"{r[0]}|{r[1]}|employee_email={r[4]}|login_email={r[5]}")
print()
print('=== C) PERSONAL / other emails ===')
for r in records:
  if r[7]=='personal_or_other':
    print(f"{r[0]}|{r[1]}|employee_email={r[4]}|login_email={r[5]}")
print()
print('=== D) MISSING employee.email ===')
for r in records:
  if r[7]=='missing':
    print(f"{r[0]}|{r[1]}|login_email={r[5]}|login_id={r[6]}|company={r[3]}")
print()
print('=== E) login email differs from employee email ===')
diff=0
for r in records:
  a=(r[4] or '').lower().strip(); b=(r[5] or '').lower().strip()
  if a and b and a!=b:
    print(f"{r[0]}|{r[1]}|employee={r[4]}|login={r[5]}")
    diff+=1
print('DIFF_COUNT', diff)
print('NOTE: DB has only one employee email field (master_employee.email). Separate official vs personal is NOT stored as two columns.')
