from sqlalchemy import create_engine, text
from urllib.parse import urlparse, quote_plus
import sys
sys.path.insert(0, r"d:\erp-main\enterprise-erp\apps\api\src")
from core.config import settings

u = urlparse(settings.database_url)
src = create_engine(settings.database_url, connect_args={"connect_timeout": 8})
prod = create_engine(f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}@172.16.200.159:{u.port or 5432}/hrms", connect_args={"connect_timeout": 8})
CODE = "VPL5353"

for label, eng in [("TEST 156", src), ("PROD 159", prod)]:
    print(f"\n======== {label} ========")
    with eng.connect() as c:
        print("-- companies present in DB (relevant) --")
        try:
            for r in c.execute(text("SELECT id::text, company_code, company_name FROM organization.org_company WHERE is_deleted=false ORDER BY company_name")):
                print("  COMP", tuple(r))
        except Exception as e:
            print("  company lookup:", str(e)[:200])
        emp = c.execute(text("SELECT id, tenant_id, company_id, branch_id FROM master.master_employee WHERE upper(employee_code)=:code AND is_deleted=false"), {"code": CODE}).fetchone()
        print("employee (id, tenant, company, branch):", emp)
        print("-- ALL attendance rows for employee, by date (incl company) --")
        for r in c.execute(text("""
            SELECT a.attendance_date, a.attendance_status, a.company_id::text, a.branch_id::text,
                   a.check_in_at, a.check_out_at, a.total_hours, a.created_at, a.updated_at,
                   left(coalesce(a.notes,''),70), a.id::text
            FROM hr.hr_attendance a
            WHERE a.is_deleted=false AND a.employee_id=:eid
            ORDER BY a.attendance_date DESC, a.company_id, a.created_at
        """), {"eid": emp[0]}):
            print("  ATT", tuple(r))
        print("-- attendance row count per (date,company) duplicates --")
        for r in c.execute(text("""
            SELECT attendance_date, company_id::text, count(*) FROM hr.hr_attendance
            WHERE is_deleted=false AND employee_id=:eid
            GROUP BY attendance_date, company_id HAVING count(*)>1 ORDER BY attendance_date
        """), {"eid": emp[0]}):
            print("  DUP-ATT", tuple(r))
        print("-- devices --")
        for r in c.execute(text("SELECT id::text, device_code, company_id::text, branch_id::text, tenant_id::text FROM hr.hr_biometric_device WHERE is_deleted=false")):
            print("  DEV", tuple(r))
        print("-- punch count per company --")
        for r in c.execute(text("""
            SELECT company_id::text, count(*), count(DISTINCT punched_at) FROM hr.hr_biometric_punch
            WHERE is_deleted=false AND upper(employee_code_raw)=:code GROUP BY company_id
        """), {"code": CODE}):
            print("  PUNCH-BY-COMPANY", tuple(r))
