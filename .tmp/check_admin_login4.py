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
  'Shweta CT2661': ('81709749-ef7c-4b44-8cd3-195f58177913', '93865cbc-9841-48bc-a929-02e3956e01a7'),
  'Anupama CT5213': ('9b4219ec-1578-4742-bf5c-b76357e08d78', 'f190d228-084d-4f65-99fa-1c1b60086717'),
}
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    for label,(uid,eid) in users.items():
      print('\n====', label, '====')
      cur.execute("""
        SELECT email, display_name, user_type, status, mfa_enabled, last_login_at,
               failed_login_count, locked_until, employee_id, must_change_password,
               is_deleted, password_hash IS NOT NULL AS has_password
        FROM foundation.sec_user WHERE id=%s::uuid
      """, (uid,))
      print('USER', cur.fetchone())

      cur.execute("""
        SELECT e.employee_code, e.user_id, e.status
        FROM master.master_employee e WHERE e.id=%s::uuid
      """, (eid,))
      print('EMP_LINK', cur.fetchone())

      cur.execute("""
        SELECT r.role_code, r.role_name, r.status, r.is_deleted, ur.expires_at
        FROM foundation.sec_user_role ur
        JOIN foundation.sec_role r ON r.id=ur.role_id
        WHERE ur.user_id=%s::uuid
        ORDER BY r.role_code
      """, (uid,))
      print('ROLES', cur.fetchall() or 'NONE')

      cur.execute("""
        SELECT module_key, role FROM foundation.sec_user_module
        WHERE user_id=%s::uuid ORDER BY module_key
      """, (uid,))
      mods=cur.fetchall()
      print('MODULES', mods or 'NONE')

      cur.execute("""
        SELECT company_id, branch_id, department_id, is_default
        FROM foundation.sec_user_org_scope WHERE user_id=%s::uuid
      """, (uid,))
      scopes=cur.fetchall()
      print('SCOPES_RAW', scopes or 'NONE')
      if scopes:
        for s in scopes:
          cur.execute("SELECT company_code, company_name, status FROM organization.org_company WHERE id=%s::uuid", (s[0],))
          print('  company', cur.fetchone())
          if s[1]:
            cur.execute("SELECT branch_code, branch_name, status FROM organization.org_branch WHERE id=%s::uuid", (s[1],))
            print('  branch', cur.fetchone())

      # role permissions count for assigned roles
      cur.execute("""
        SELECT r.role_code, COUNT(rp.permission_id) AS perm_count
        FROM foundation.sec_user_role ur
        JOIN foundation.sec_role r ON r.id=ur.role_id
        LEFT JOIN foundation.sec_role_permission rp ON rp.role_id=r.id
        WHERE ur.user_id=%s::uuid
        GROUP BY r.role_code ORDER BY 1
      """, (uid,))
      print('ROLE_PERMS', cur.fetchall())

    # compare with a known working admin briefly
    cur.execute("""
      SELECT u.id, u.email, u.user_type, u.status, u.must_change_password, u.employee_id, u.last_login_at
      FROM foundation.sec_user u
      JOIN foundation.sec_user_role ur ON ur.user_id=u.id
      JOIN foundation.sec_role r ON r.id=ur.role_id
      WHERE r.role_code ILIKE '%ADMIN%' AND COALESCE(u.is_deleted,false)=false AND u.status='active'
        AND u.last_login_at IS NOT NULL
      ORDER BY u.last_login_at DESC LIMIT 3
    """)
    print('\nSAMPLE_WORKING_ADMINS', cur.fetchall())
