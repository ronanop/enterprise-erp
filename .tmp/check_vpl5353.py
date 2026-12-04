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
    print(f"\n==== {label} {CODE} ====")
    with eng.connect() as c:
        emp = c.execute(text("""
            SELECT id::text, employee_code, status, tenant_id::text, company_id::text, branch_id::text, is_deleted
            FROM master.master_employee WHERE upper(employee_code)=:code
        """), {"code": CODE}).fetchall()
        print("employee rows:", emp)
        print(f"punch total active: {c.execute(text('SELECT count(*) FROM hr.hr_biometric_punch WHERE is_deleted=false AND upper(employee_code_raw)=:code'), {'code': CODE}).scalar()}")
        print(f"punch range: {c.execute(text('SELECT min(punched_at), max(punched_at) FROM hr.hr_biometric_punch WHERE is_deleted=false AND upper(employee_code_raw)=:code'), {'code': CODE}).fetchone()}")
        print("-- punches 2026-11-25..2026-12-04 --")
        for r in c.execute(text("""
            SELECT attendance_date, device_code, (punched_at AT TIME ZONE 'Asia/Kolkata') AS ist
            FROM hr.hr_biometric_punch
            WHERE is_deleted=false AND upper(employee_code_raw)=:code
              AND attendance_date BETWEEN '2026-11-25' AND '2026-12-04'
            ORDER BY attendance_date, punched_at
        """), {"code": CODE}):
            print("  PUNCH", tuple(r))
        print("-- attendance 2026-11-25..2026-12-04 --")
        for r in c.execute(text("""
            SELECT a.attendance_date, a.attendance_status, a.source, a.check_in_at, a.check_out_at,
                   a.total_hours, left(coalesce(a.notes,''),80)
            FROM hr.hr_attendance a
            JOIN master.master_employee e ON e.id=a.employee_id
            WHERE a.is_deleted=false AND upper(e.employee_code)=:code
              AND a.attendance_date BETWEEN '2026-11-25' AND '2026-12-04'
            ORDER BY a.attendance_date
        """), {"code": CODE}):
            print("  ATT", tuple(r))
        print(f"attendance total active: {c.execute(text('SELECT count(*) FROM hr.hr_attendance a JOIN master.master_employee e ON e.id=a.employee_id WHERE a.is_deleted=false AND upper(e.employee_code)=:code'), {'code': CODE}).scalar()}")
