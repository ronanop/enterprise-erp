"""Locate Kapil + security schema on test DB 156."""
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

cur.execute(
    """
    SELECT nspname FROM pg_namespace
    WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
    ORDER BY 1
    """
)
print("schemas:", [r[0] for r in cur.fetchall()])

cur.execute(
    """
    SELECT table_schema, table_name
    FROM information_schema.tables
    WHERE table_name ILIKE '%sec_user%'
       OR table_name ILIKE 'sec_%'
    ORDER BY 1, 2
    """
)
print("sec tables:")
for r in cur.fetchall():
    print(" ", r)

# Try common schemas
for schema in ("foundation", "auth", "public", "sec", "security", "erp"):
    cur.execute(
        """
        SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema=%s AND table_name='sec_user'
        )
        """,
        (schema,),
    )
    if cur.fetchone()[0]:
        print("FOUND sec_user in", schema)

cur.execute(
    """
    SELECT table_schema, table_name FROM information_schema.columns
    WHERE column_name = 'user_type' AND table_name ILIKE '%user%'
    ORDER BY 1,2
    """
)
print("user_type columns:", cur.fetchall())

# Employee again
cur.execute(
    """
    SELECT id, employee_code, first_name, last_name, user_id, tenant_id, company_id, status
    FROM master.master_employee
    WHERE upper(regexp_replace(employee_code, '[^A-Za-z0-9]', '', 'g')) = %s
    """,
    (CODE.upper(),),
)
print("emp:", cur.fetchone())

# Search email in users somehow - check if encrypted emails searchable via lookup
cur.execute(
    """
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'sec_user'
    ORDER BY ordinal_position
    """
)
print("sec_user cols anywhere:", cur.fetchall())

conn.close()
