"""Anil user type / modules / scopes on 156."""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlparse

import psycopg

ROOT = Path(r"d:\erp-main\enterprise-erp")
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
conn = psycopg.connect(
    host="172.16.200.156",
    port=u.port or 5432,
    user=u.username,
    password=u.password,
    dbname=u.path.lstrip("/"),
)
cur = conn.cursor()
cur.execute(
    """
    SELECT id, email, user_type, status
    FROM foundation.sec_user
    WHERE lower(email) LIKE 'anil2%%' OR lower(email) LIKE 'anil%%cache%%'
    """
)
users = cur.fetchall()
print("users:", users)
for uid, email, ut, st in users:
    cur.execute(
        "SELECT module_key, role FROM foundation.sec_user_module WHERE user_id=%s ORDER BY 1",
        (uid,),
    )
    print(email, "modules:", cur.fetchall())
    cur.execute(
        """
        SELECT c.company_code, c.company_name
        FROM foundation.sec_user_org_scope s
        JOIN organization.org_company c ON c.id = s.company_id
        WHERE s.user_id=%s
        """,
        (uid,),
    )
    print(email, "scopes:", cur.fetchall())
    cur.execute(
        """
        SELECT r.role_code FROM foundation.sec_user_role ur
        JOIN foundation.sec_role r ON r.id = ur.role_id
        WHERE ur.user_id=%s
        """,
        (uid,),
    )
    print(email, "roles:", cur.fetchall())

cur.execute(
    "SELECT id, company_code, company_name FROM organization.org_company WHERE COALESCE(is_deleted,false)=false ORDER BY company_code"
)
print("all companies:", cur.fetchall())
conn.close()
