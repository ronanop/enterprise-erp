from sqlalchemy import create_engine, text
from urllib.parse import urlparse, quote_plus
import sys
sys.path.insert(0, r"d:\erp-main\enterprise-erp\apps\api\src")
from core.config import settings

u = urlparse(settings.database_url)
src = create_engine(settings.database_url, connect_args={"connect_timeout": 8})
prod = create_engine(f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}@172.16.200.159:{u.port or 5432}/hrms", connect_args={"connect_timeout": 8})
CODE = "VPL5353"
COMP = {"34698d92-cfb5-4ad2-be9b-0f918bd61e6e": "CACHETECH", "4a594594-fdce-4050-9d4b-11e3e5e147ac": "VYUHA"}

for label, eng in [("TEST", src), ("PROD", prod)]:
    print(f"\n===== {label} per-day punches by company =====")
    with eng.connect() as c:
        for r in c.execute(text("""
            SELECT attendance_date, company_id::text, count(*),
                   min((punched_at AT TIME ZONE 'Asia/Kolkata')::time),
                   max((punched_at AT TIME ZONE 'Asia/Kolkata')::time)
            FROM hr.hr_biometric_punch
            WHERE is_deleted=false AND upper(employee_code_raw)=:code
              AND attendance_date BETWEEN '2026-11-02' AND '2026-12-04'
            GROUP BY attendance_date, company_id ORDER BY attendance_date, company_id
        """), {"code": CODE}):
            print(f"  {r[0]} {COMP.get(r[1], r[1])} n={r[2]} {str(r[3])[:5]}->{str(r[4])[:5]}")
