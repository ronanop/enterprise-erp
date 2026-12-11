"""One-off read-only query: Ritesh OD requests on prod. Do not commit secrets."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
env_path = ROOT / ".env"
url = None
with env_path.open(encoding="utf-8") as f:
    for line in f:
        if line.startswith("DATABASE_URL=") and "FALLBACK" not in line:
            url = line.split("=", 1)[1].strip().strip('"').strip("'")
            break
if not url:
    print("DATABASE_URL not found", file=sys.stderr)
    sys.exit(1)

u = url.replace("postgresql+psycopg://", "postgresql://")
import psycopg

sql = """
SELECT o.id, o.status, o.duty_date, o.end_date, o.portion, o.duty_location,
       LEFT(COALESCE(o.purpose,''), 120) AS purpose,
       LEFT(COALESCE(o.reason,''), 120) AS reason,
       o.decided_at, o.created_at,
       e.employee_code,
       TRIM(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')) AS emp_name
FROM hr.hr_on_duty_request o
JOIN master.master_employee e ON e.id = o.employee_id
WHERE (
  LOWER(COALESCE(e.first_name,'')) LIKE '%ritesh%'
  OR LOWER(COALESCE(e.last_name,'')) LIKE '%ritesh%'
  OR LOWER(TRIM(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,''))) LIKE '%ritesh%'
  OR LOWER(COALESCE(e.employee_code,'')) LIKE '%ritesh%'
)
AND COALESCE(o.is_deleted, false) = false
ORDER BY o.created_at DESC NULLS LAST
LIMIT 50
"""

with psycopg.connect(u) as conn:
    with conn.cursor() as cur:
        # discover name columns if first_name/last_name missing
        cur.execute(
            """
            SELECT column_name FROM information_schema.columns
            WHERE table_schema='master' AND table_name='master_employee'
            ORDER BY ordinal_position
            """
        )
        cols = {r[0] for r in cur.fetchall()}
        print("employee_cols_sample:", sorted(list(cols))[:40])

        # Prefer display_name / full_name if present
        name_expr = "TRIM(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,''))"
        if "display_name" in cols:
            name_expr = "COALESCE(NULLIF(TRIM(e.display_name),''), " + name_expr + ")"
        elif "full_name" in cols:
            name_expr = "COALESCE(NULLIF(TRIM(e.full_name),''), " + name_expr + ")"
        elif "name" in cols and "first_name" not in cols:
            name_expr = "COALESCE(e.name,'')"

        code_col = "employee_code" if "employee_code" in cols else ("code" if "code" in cols else None)
        if not code_col:
            print("No employee_code column", file=sys.stderr)
            sys.exit(2)

        q = f"""
SELECT o.id, o.status, o.duty_date, o.end_date, o.portion, o.duty_location,
       LEFT(COALESCE(o.purpose,''), 120) AS purpose,
       LEFT(COALESCE(o.reason,''), 120) AS reason,
       o.decided_at, o.created_at,
       e.{code_col} AS employee_code,
       {name_expr} AS emp_name
FROM hr.hr_on_duty_request o
JOIN master.master_employee e ON e.id = o.employee_id
WHERE (
  LOWER({name_expr}) LIKE '%ritesh%'
  OR LOWER(COALESCE(e.{code_col}::text,'')) LIKE '%ritesh%'
)
AND COALESCE(o.is_deleted, false) = false
ORDER BY o.created_at DESC NULLS LAST
LIMIT 50
"""
        cur.execute(q)
        rows = cur.fetchall()
        colnames = [d[0] for d in cur.description]
        print("COUNT:", len(rows))
        for r in rows:
            print("---")
            for c, v in zip(colnames, r):
                print(f"{c}: {v}")
