"""READ-ONLY: Kapil module assignments on 156."""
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
    SELECT e.employee_code, u.id, u.email, u.user_type
    FROM master.master_employee e
    JOIN foundation.sec_user u ON u.id = e.user_id
    WHERE upper(regexp_replace(e.employee_code,'[^A-Za-z0-9]','','g'))='VPL5352'
    """
)
user = cur.fetchone()
print("user:", user)
if user:
    cur.execute(
        """
        SELECT module_key, role, is_deleted
        FROM foundation.sec_user_module
        WHERE user_id=%s
        ORDER BY module_key
        """,
        (user[1],),
    )
    print("modules:", cur.fetchall())
conn.close()
