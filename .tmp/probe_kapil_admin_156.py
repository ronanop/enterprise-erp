"""READ-ONLY: locate Kapil VPL5352 on test DB 156 and show current admin state."""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(r"d:\erp-main\enterprise-erp")
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

import psycopg

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
HOST = "172.16.200.156"
EMAIL = "kapilbuddhakoti@cachedigitech.com"
CODE = "VPL5352"

conn = psycopg.connect(
    host=HOST,
    port=u.port or 5432,
    user=u.username,
    password=u.password,
    dbname=u.path.lstrip("/"),
)
cur = conn.cursor()
print("db:", HOST, u.path)

# Find employee
cur.execute(
    """
    SELECT id, employee_code, first_name, last_name, email, user_id, status, is_deleted
    FROM master.master_employee
    WHERE upper(regexp_replace(employee_code, '[^A-Za-z0-9]', '', 'g')) = %s
       OR lower(email) = %s
    ORDER BY employee_code
    """,
    (CODE.upper(), EMAIL.lower()),
)
emps = cur.fetchall()
print("employees:", len(emps))
for r in emps:
    print(" ", r)

# Find user by email / linked
cur.execute(
    """
    SELECT id, email, display_name, user_type, status, is_deleted, tenant_id
    FROM security.sec_user
    WHERE lower(email) = %s OR id IN (
      SELECT user_id FROM master.master_employee
      WHERE upper(regexp_replace(employee_code, '[^A-Za-z0-9]', '', 'g')) = %s
        AND user_id IS NOT NULL
    )
    """,
    (EMAIL.lower(), CODE.upper()),
)
users = cur.fetchall()
print("users:", len(users))
for r in users:
    print(" ", r)
    uid = r[0]
    cur.execute(
        """
        SELECT r.role_code, r.role_name, ur.is_deleted
        FROM security.sec_user_role ur
        JOIN security.sec_role r ON r.id = ur.role_id
        WHERE ur.user_id = %s
        """,
        (uid,),
    )
    print("  roles:", cur.fetchall())
    cur.execute(
        """
        SELECT module_key, role, is_deleted
        FROM security.sec_user_module
        WHERE user_id = %s
        ORDER BY module_key
        """,
        (uid,),
    )
    print("  modules:", cur.fetchall())

# Sample existing admins for reference
cur.execute(
    """
    SELECT email, user_type, status
    FROM security.sec_user
    WHERE user_type IN ('super_admin','tenant_admin') AND COALESCE(is_deleted,false)=false
    ORDER BY email
    LIMIT 15
    """
)
print("sample admins:", cur.fetchall())

cur.execute(
    """
    SELECT role_code, role_name, id
    FROM security.sec_role
    WHERE role_code IN ('SUPER_ADMIN','TENANT_ADMIN','ADMIN')
       OR lower(role_name) LIKE '%admin%'
    ORDER BY role_code
    LIMIT 20
    """
)
print("admin roles:", cur.fetchall())
conn.close()
