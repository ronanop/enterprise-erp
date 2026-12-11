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
users = {
  'Shweta': '81709749-ef7c-4b44-8cd3-195f58177913',
  'Anupama': '9b4219ec-1578-4742-bf5c-b76357e08d78',
}
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='foundation' AND table_name='sec_user' ORDER BY ordinal_position
    """)
    print('SEC_USER_COLS', [r[0] for r in cur.fetchall()])

    for label, uid in users.items():
      print('\n====', label, uid, '====')
      cur.execute("""
        SELECT id, email, display_name, user_type, status, mfa_enabled,
               last_login_at, failed_login_count, locked_until, employee_id,
               must_change_password, is_deleted, password_hash IS NOT NULL AS has_password,
               LEFT(password_hash,20) AS hash_prefix,
               created_at, updated_at
        FROM foundation.sec_user WHERE id=%s::uuid
      """, (uid,))
      row=cur.fetchone()
      cols=['id','email','display_name','user_type','status','mfa_enabled','last_login_at','failed_login_count','locked_until','employee_id','must_change_password','is_deleted','has_password','hash_prefix','created_at','updated_at']
      if not row:
        print('USER_NOT_FOUND'); continue
      d=dict(zip(cols,row))
      d['email_plain']=dec(d['email'])
      for k,v in d.items():
        print(f'  {k}: {v}')

      # roles
      cur.execute("""
        SELECT ur.status, ur.is_deleted, r.role_code, r.role_name, r.status AS role_status, r.is_deleted AS role_del
        FROM foundation.sec_user_role ur
        JOIN foundation.sec_role r ON r.id=ur.role_id
        WHERE ur.user_id=%s::uuid
        ORDER BY r.role_code
      """, (uid,))
      roles=cur.fetchall()
      print('  ROLES:', roles if roles else 'NONE')

      # modules
      cur.execute("""
        SELECT column_name FROM information_schema.columns
        WHERE table_schema='foundation' AND table_name='sec_user_module' ORDER BY 1
      """)
      mod_cols=[r[0] for r in cur.fetchall()]
      print('  MODULE_COLS', mod_cols)
      cur.execute("""
        SELECT * FROM foundation.sec_user_module WHERE user_id=%s::uuid
      """, (uid,))
      mcols=[d[0] for d in cur.description]
      mods=cur.fetchall()
      print('  MODULES_COUNT', len(mods))
      for m in mods:
        print('   ', dict(zip(mcols,m)))

      # org scope
      cur.execute("""
        SELECT * FROM foundation.sec_user_org_scope WHERE user_id=%s::uuid
      """, (uid,))
      scols=[d[0] for d in cur.description]
      scopes=cur.fetchall()
      print('  SCOPES_COUNT', len(scopes))
      for s in scopes:
        print('   ', {k:v for k,v in dict(zip(scols,s)).items() if k in ('id','user_id','company_id','branch_id','status','is_deleted','access_level','scope_type') or 'company' in k or 'branch' in k or 'status' in k or 'deleted' in k})

      # hr access role if any
      cur.execute("""
        SELECT column_name FROM information_schema.columns
        WHERE table_schema='hr' AND table_name='hr_access_role' ORDER BY 1
      """)
      print('  HR_ACCESS_COLS', [r[0] for r in cur.fetchall()])
