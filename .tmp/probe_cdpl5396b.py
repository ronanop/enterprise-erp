import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(r"D:/erp-main/enterprise-erp")
load_dotenv(ROOT / ".env")
import psycopg

url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://").replace("172.16.200.156", "172.16.200.159")
COMPANY = "b8b92e3e-6215-47ef-b9a5-4c4e482122bc"

with psycopg.connect(url, connect_timeout=15) as conn:
    cur = conn.cursor()
    cur.execute("""
      SELECT table_schema, table_name, column_name, is_nullable, data_type, column_default
      FROM information_schema.columns
      WHERE (table_schema, table_name) IN (
        ('master','master_employee'),
        ('hr','hr_employee_profile'),
        ('hr','hr_employment')
      )
      ORDER BY table_schema, table_name, ordinal_position
    """)
    print("COLS")
    for r in cur.fetchall():
        print(" ", r)

    cur.execute("""
      SELECT n.nspname, c.relname, a.attname
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(con.conkey)
      JOIN pg_class rc ON rc.oid = con.confrelid
      JOIN pg_namespace rn ON rn.oid = rc.relnamespace
      WHERE con.contype='f' AND rn.nspname='master' AND rc.relname='master_employee'
      ORDER BY 1,2,3
    """)
    print("FKS_TO_EMPLOYEE")
    for r in cur.fetchall():
        print(" ", r)

    cur.execute("""
      SELECT e.employee_code, TRIM(e.first_name||' '||e.last_name), e.designation, e.status,
             d.department_name, b.branch_name, e.date_of_joining, e.user_id IS NOT NULL,
             p.skills_json, p.status, emp.employment_type, emp.work_location_text, emp.lifecycle_source,
             emp.payroll_eligible, emp.status, emp.management_group_id
      FROM master.master_employee e
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      LEFT JOIN organization.org_branch b ON b.id=e.branch_id
      LEFT JOIN hr.hr_employee_profile p ON p.employee_id=e.id AND COALESCE(p.is_deleted,false)=false
      LEFT JOIN hr.hr_employment emp ON emp.employee_id=e.id AND COALESCE(emp.is_deleted,false)=false
      WHERE e.reporting_manager_id='86c18e1d-3f56-4d98-9890-3070b89f50c7'
        AND COALESCE(e.is_deleted,false)=false
      ORDER BY e.created_at DESC
      LIMIT 12
    """)
    print("REPORTS_TO_SOURABH")
    for r in cur.fetchall():
        print(" ", r)

    cur.execute("""
      SELECT e.employee_code, e.designation, d.department_name, p.skills_json,
             emp.employment_type, emp.work_location_text, emp.lifecycle_source, emp.payroll_eligible, emp.status
      FROM master.master_employee e
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      LEFT JOIN hr.hr_employee_profile p ON p.employee_id=e.id AND COALESCE(p.is_deleted,false)=false
      LEFT JOIN hr.hr_employment emp ON emp.employee_id=e.id AND COALESCE(emp.is_deleted,false)=false
      WHERE e.company_id=%s AND COALESCE(e.is_deleted,false)=false
      ORDER BY e.created_at DESC
      LIMIT 8
    """, (COMPANY,))
    print("RECENT_DIGITECH")
    for r in cur.fetchall():
        print(" ", r)
