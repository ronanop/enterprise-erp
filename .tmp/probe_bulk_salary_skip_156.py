"""Probe why bulk salary assign might skip CDPL codes on test DB 156."""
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

CODES = [
    "CDPL0204",
    "CDPL0215",
    "CDPL5178",
    "CDPL5348",
    "CDPL5379",
]

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
conn = psycopg.connect(
    host="172.16.200.156",
    port=u.port or 5432,
    user=u.username,
    password=u.password,
    dbname=u.path.lstrip("/"),
)
cur = conn.cursor()

for code in CODES:
    cur.execute(
        """
        SELECT e.employee_code, e.first_name, e.last_name, e.status, e.company_id,
               c.company_name, e.is_deleted
        FROM master.master_employee e
        LEFT JOIN organization.org_company c ON c.id = e.company_id
        WHERE upper(regexp_replace(e.employee_code, '[^A-Za-z0-9]', '', 'g'))
            = upper(regexp_replace(%s, '[^A-Za-z0-9]', '', 'g'))
        """,
        (code,),
    )
    rows = cur.fetchall()
    print(f"\n{code}: {len(rows)} emp")
    for r in rows:
        print(" ", r)
        struct_code = f"SS-{r[0]}".upper()[:50]
        cur.execute(
            """
            SELECT structure_code, structure_name, status, company_id, is_deleted
            FROM payroll.pay_salary_structure
            WHERE upper(structure_code)=%s OR upper(structure_code)=%s
            """,
            (struct_code, f"SS-{code}".upper()),
        )
        print("  structures:", cur.fetchall())
        cur.execute(
            """
            SELECT es.id, es.status, es.salary_structure_id
            FROM payroll.pay_employee_salary es
            WHERE es.employee_id = (
              SELECT id FROM master.master_employee
              WHERE upper(regexp_replace(employee_code,'[^A-Za-z0-9]','','g'))
                = upper(regexp_replace(%s,'[^A-Za-z0-9]','','g'))
              LIMIT 1
            )
            AND COALESCE(es.is_deleted,false)=false
            """,
            (code,),
        )
        print("  salaries:", cur.fetchall())

# Anil's company scopes
cur.execute(
    """
    SELECT u.email, s.company_id, c.company_name
    FROM foundation.sec_user u
    JOIN foundation.sec_user_org_scope s ON s.user_id = u.id
    LEFT JOIN organization.org_company c ON c.id = s.company_id
    WHERE lower(u.email) LIKE 'anil2%%'
    """
)
print("\nanil scopes:", cur.fetchall())

conn.close()
