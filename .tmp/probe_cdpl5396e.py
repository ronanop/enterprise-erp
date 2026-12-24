import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(r"D:/erp-main/enterprise-erp")
load_dotenv(ROOT / ".env")
import psycopg
from psycopg.rows import dict_row

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://").replace("172.16.200.156", "172.16.200.159")
COMPANY = "b8b92e3e-6215-47ef-b9a5-4c4e482122bc"

def show(cur, title, sql, params=()):
    cur.execute(sql, params)
    rows = cur.fetchall()
    print("==", title)
    for r in rows:
        print(" ", {k: (str(v) if v is not None else None) for k, v in r.items()})

with psycopg.connect(url, connect_timeout=15, row_factory=dict_row) as conn:
    cur = conn.cursor()
    show(cur, "designations", """
      SELECT designation_code, designation_name, job_level, status, branch_id
      FROM hr.hr_designation
      WHERE company_id=%s AND COALESCE(is_deleted,false)=false
        AND (designation_name ILIKE '%%lead%%' OR designation_name ILIKE '%%comp%%' OR designation_code ILIKE '%%LEAD%%')
      ORDER BY designation_name
    """, (COMPANY,))
    show(cur, "desig sample codes", """
      SELECT designation_code, designation_name, branch_id
      FROM hr.hr_designation
      WHERE company_id=%s AND COALESCE(is_deleted,false)=false
      ORDER BY created_at DESC LIMIT 6
    """, (COMPANY,))
    show(cur, "desig constraints", """
      SELECT conname, pg_get_constraintdef(oid)
      FROM pg_constraint
      WHERE conrelid IN ('hr.hr_designation'::regclass, 'hr.hr_designation_assignment'::regclass, 'hr.hr_shift_assignment'::regclass, 'hr.hr_leave_balance'::regclass)
    """)
    show(cur, "shift", """
      SELECT id, shift_code, shift_name, start_time, end_time, status, company_id, branch_id
      FROM hr.hr_shift WHERE id='27b79d95-f98c-49a8-abaf-d25add7ca72b'
    """)
    show(cur, "shift docs", """
      SELECT document_number FROM hr.hr_shift_assignment
      WHERE company_id=%s
      ORDER BY document_number DESC LIMIT 5
    """, (COMPANY,))
    show(cur, "leave types", """
      SELECT lt.id, lt.leave_type_code, lt.leave_type_name, lt.status, lt.is_deleted, lt.company_id
      FROM hr.hr_leave_type lt
      WHERE lt.company_id=%s
      ORDER BY lt.leave_type_code
    """, (COMPANY,))
    show(cur, "branch", """
      SELECT * FROM organization.org_branch WHERE id='41ee1a43-efc9-410e-9a7b-bc82f8c29645'
    """)
    show(cur, "emp docs", """
      SELECT document_number, company_id FROM hr.hr_employment
      WHERE document_number LIKE 'EMPL-2026-%%'
      ORDER BY document_number DESC LIMIT 3
    """)
    show(cur, "manager flag", """
      SELECT employee_code, is_manager FROM master.master_employee WHERE employee_code='CDPL5195'
    """)
    show(cur, "actor", """
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='foundation' AND table_name='sec_user'
        AND column_name IN ('id','email','username','status','is_deleted')
    """)
