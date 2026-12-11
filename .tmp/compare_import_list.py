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
  if v is None: return ''
  s=str(v)
  if not s: return ''
  if not s.startswith(CIPHER): return s
  try: return F.decrypt(s[len(CIPHER):].encode()).decode()
  except InvalidToken: return '<decrypt_fail>'

user_list = [
'CT5245','CT5387','CT2600','CDPL5329','CT5372','CT2026','CT5386','CT2653','CT5322','CT5350',
'CT5323','CT5284','CT5385','CT2714','CT5332','CT5373','CT5304','CDPL5394','CT2614','CT5265','CT5280'
]
user_set={c.upper() for c in user_list}

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    # fetch all active with emails
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, c.company_code, e.email, u.email AS login_email
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN foundation.sec_user u ON u.id=e.user_id
      WHERE COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()

by_code={}
all_import=[]
for code,name,status,cc,em,login in rows:
  emp=dec(em); log=dec(login) if login else ''
  low=emp.lower()
  is_imp = ('import.cache.local' in low) or ('@cache.local' in low)
  rec=dict(code=code,name=name,status=status,company=cc or '',emp_email=emp,login_email=log,is_import=is_imp)
  by_code[code.upper()]=rec
  if is_imp: all_import.append(rec)

print('=== YOUR 21 CODES vs PROD ===')
print('code|name|employee_email(DB)|login_email|still_import?|company')
missing_from_db=[]
still_import=[]
fixed=[]
for code in user_list:
  r=by_code.get(code)
  if not r:
    missing_from_db.append(code)
    print(f'{code}|NOT_FOUND_IN_PROD||||')
    continue
  flag='YES' if r['is_import'] else 'NO'
  if r['is_import']: still_import.append(r)
  else: fixed.append(r)
  print(f"{r['code']}|{r['name']}|{r['emp_email']}|{r['login_email'] or '-'}|{flag}|{r['company']}")

print()
print('YOUR_LIST_COUNT', len(user_list))
print('STILL_IMPORT_IN_YOUR_LIST', len(still_import))
print('FIXED_IN_YOUR_LIST', len(fixed))
print('NOT_FOUND', missing_from_db)

print()
print('=== PROD import.cache.local NOT in your 21 (left / extra) ===')
extra=[r for r in all_import if r['code'].upper() not in user_set]
for r in extra:
  print(f"{r['code']}|{r['name']}|{r['emp_email']}|{r['company']}")
print('EXTRA_COUNT', len(extra))
print('PROD_TOTAL_IMPORT', len(all_import))

print()
print('NOTE: master_employee has only ONE email field. For import.cache.local rows, personal/official second email is NOT stored in DB.')
