import os
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))
import psycopg

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
users = {
  'Shweta CT2661': '81709749-ef7c-4b44-8cd3-195f58177913',
  'Anupama CT5213': '9b4219ec-1578-4742-bf5c-b76357e08d78',
}
# also a known working admin for compare if possible
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    for t in ['sec_user_role','sec_role','sec_user_module','sec_user_org_scope','sec_role_permission']:
      cur.execute("""
        SELECT column_name FROM information_schema.columns
        WHERE table_schema='foundation' AND table_name=%s ORDER BY ordinal_position
      """, (t,))
      print(t, [r[0] for r in cur.fetchall()])

    for label, uid in users.items():
      print('\n====', label, '====')
      cur.execute("""
        SELECT email, display_name, user_type, status, mfa_enabled, last_login_at,
               failed_login_count, locked_until, employee_id, must_change_password,
               is_deleted, password_hash IS NOT NULL AS has_password, updated_at
        FROM foundation.sec_user WHERE id=%s::uuid
      """, (uid,))
      u=cur.fetchone()
      print('USER', u)

      cur.execute("""
        SELECT ur.is_deleted, r.role_code, r.role_name, r.status, r.is_deleted
        FROM foundation.sec_user_role ur
        JOIN foundation.sec_role r ON r.id=ur.role_id
        WHERE ur.user_id=%s::uuid
        ORDER BY r.role_code
      """, (uid,))
      print('ROLES', cur.fetchall())

      cur.execute("""
        SELECT module_code, access_level, status, is_deleted
        FROM foundation.sec_user_module WHERE user_id=%s::uuid
        ORDER BY module_code
      """, (uid,))
      # columns may differ
