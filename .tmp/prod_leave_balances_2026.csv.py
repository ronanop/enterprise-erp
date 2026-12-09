"""Read-only export of prod leave balances to CSV (no DB writes)."""
from __future__ import annotations

import csv
import os
import sys
from pathlib import Path
from urllib.parse import quote_plus, urlparse

ROOT = Path(r"d:\erp-main\enterprise-erp")
env_path = ROOT / ".env"
if env_path.exists():
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))

from sqlalchemy import create_engine, text
from core.config import settings

u = urlparse(settings.database_url)
prod_url = (
    f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}"
    f"@172.16.200.159:{u.port or 5432}/hrms"
)
out = ROOT / ".tmp" / "prod_leave_balances_2026.csv"
engine = create_engine(prod_url, connect_args={"connect_timeout": 12})

SQL = text(
    """
    SELECT
        e.employee_code,
        trim(concat_ws(' ', e.first_name, e.last_name)) AS employee_name,
        coalesce(c.company_code, '') AS company,
        b.balance_year,
        lt.leave_type_code,
        lt.leave_type_name,
        b.opening_balance,
        b.accrued,
        b.used,
        b.closing_balance,
        b.status,
        b.last_accrual_yyyymm
    FROM hr.hr_leave_balance b
    JOIN master.master_employee e
      ON e.id = b.employee_id AND e.is_deleted IS FALSE
    JOIN hr.hr_leave_type lt
      ON lt.id = b.leave_type_id AND lt.is_deleted IS FALSE
    LEFT JOIN organization.org_company c
      ON c.id = b.company_id AND c.is_deleted IS FALSE
    WHERE b.is_deleted IS FALSE
    ORDER BY e.employee_code, lt.leave_type_code
    """
)

with engine.connect() as conn:
    conn.execute(text("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY"))
    rows = list(conn.execute(SQL).mappings())

out.parent.mkdir(parents=True, exist_ok=True)
with out.open("w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else [])
    w.writeheader()
    for r in rows:
        w.writerow(dict(r))
print(f"wrote {len(rows)} rows -> {out}")
