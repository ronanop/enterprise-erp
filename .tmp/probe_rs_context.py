"""Read-only: find company/branch/dept for RS* codes and existing consultants."""
from sqlalchemy import create_engine, text
from urllib.parse import urlparse, quote_plus
import sys
sys.path.insert(0, r"d:\erp-main\enterprise-erp\apps\api\src")
from core.config import settings

u = urlparse(settings.database_url)
targets = {
    "TEST": settings.database_url,
    "PROD": f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}@172.16.200.159:{u.port or 5432}/hrms",
}
codes = ["RS5197", "RS5217", "RS5218", "RS5219"]

for label, url in targets.items():
    print(f"\n==== {label} ====")
    eng = create_engine(url, connect_args={"connect_timeout": 8})
    with eng.connect() as c:
        print("companies:")
        for r in c.execute(text("""
            SELECT id::text, company_code, company_name, employee_code_prefix, tenant_id::text
            FROM organization.org_company WHERE is_deleted=false ORDER BY company_code
        """)):
            print(" ", r)
        print("existing RS* / these codes:")
        for r in c.execute(text("""
            SELECT employee_code, first_name, last_name, email, status, company_id::text, is_deleted
            FROM master.master_employee
            WHERE upper(employee_code) LIKE 'RS%' OR upper(employee_code)=ANY(:codes)
            ORDER BY employee_code
        """), {"codes": codes}):
            print(" ", r)
        # sample RS company if any historical
        sample = c.execute(text("""
            SELECT e.employee_code, e.company_id::text, c.company_code, e.branch_id::text, e.department_id::text, e.status
            FROM master.master_employee e
            JOIN organization.org_company c ON c.id=e.company_id
            WHERE e.is_deleted=false AND upper(e.employee_code) LIKE 'RS%'
            LIMIT 5
        """)).fetchall()
        print("RS sample:", sample)
        # depts/branches for ENT companies
        for prefix in ("RS", "CDPL", "CT", "VPL"):
            row = c.execute(text("""
                SELECT c.company_code, count(*) FILTER (WHERE e.is_deleted=false)
                FROM organization.org_company c
                LEFT JOIN master.master_employee e ON e.company_id=c.id
                WHERE c.is_deleted=false AND (
                  upper(coalesce(c.employee_code_prefix,''))=:p
                  OR EXISTS (SELECT 1 FROM master.master_employee x WHERE x.company_id=c.id AND upper(x.employee_code) LIKE :like AND x.is_deleted=false)
                )
                GROUP BY c.company_code
            """), {"p": prefix, "like": prefix + "%"}).fetchall()
            if row:
                print(f" prefix {prefix}:", row)
