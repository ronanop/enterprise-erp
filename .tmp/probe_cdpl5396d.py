import os, json
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(r"D:/erp-main/enterprise-erp")
load_dotenv(ROOT / ".env")
import psycopg
from psycopg.rows import dict_row

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://").replace("172.16.200.156", "172.16.200.159")
COMPANY = "b8b92e3e-6215-47ef-b9a5-4c4e482122bc"
PEER = "1382b0e2-16a9-4680-9610-6e918db15ad9"  # CDPL5370

def show(cur, title, sql, params=()):
    cur.execute(sql, params)
    rows = cur.fetchall()
    print("==", title)
    for r in rows:
        print(" ", {k: (str(v) if v is not None else None) for k, v in r.items()})

with psycopg.connect(url, connect_timeout=15, row_factory=dict_row) as conn:
    cur = conn.cursor()
    for table in ("hr.hr_designation", "hr.hr_designation_assignment", "hr.hr_shift_assignment", "hr.hr_leave_balance", "hr.hr_shift", "hr.hr_leave_type", "foundation.fnd_document_sequence", "organization.org_location"):
        schema, name = table.split(".")
        show(cur, f"cols {table}", """
          SELECT column_name, is_nullable, data_type, column_default
          FROM information_schema.columns
          WHERE table_schema=%s AND table_name=%s
          ORDER BY ordinal_position
        """, (schema, name))

    show(cur, "designations digitech", """
      SELECT id, designation_name, is_deleted, status
      FROM hr.hr_designation
      WHERE company_id=%s
      ORDER BY designation_name
    """, (COMPANY,))

    show(cur, "peer designation", "SELECT * FROM hr.hr_designation_assignment WHERE employee_id=%s", (PEER,))
    show(cur, "peer shift", "SELECT * FROM hr.hr_shift_assignment WHERE employee_id=%s", (PEER,))
    show(cur, "peer leave", "SELECT * FROM hr.hr_leave_balance WHERE employee_id=%s", (PEER,))
    show(cur, "peer employment", "SELECT * FROM hr.hr_employment WHERE employee_id=%s", (PEER,))
    show(cur, "peer profile meta", """
      SELECT gender IS NOT NULL AS has_gender, date_of_birth IS NOT NULL AS has_dob, skills_json, status
      FROM hr.hr_employee_profile WHERE employee_id=%s
    """, (PEER,))
    show(cur, "sequences", "SELECT * FROM foundation.fnd_document_sequence ORDER BY 1 LIMIT 30")
