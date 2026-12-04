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

def load_att(eng):
    with eng.connect() as c:
        emp_id = c.execute(text("SELECT id FROM master.master_employee WHERE upper(employee_code)=:code AND is_deleted=false"), {"code": CODE}).scalar()
        rows = {}
        for r in c.execute(text("""
            SELECT attendance_date, company_id::text, attendance_status, source, check_in_at, check_out_at, total_hours, branch_id::text
            FROM hr.hr_attendance WHERE is_deleted=false AND employee_id=:eid ORDER BY attendance_date, company_id
        """), {"eid": emp_id}):
            rows[(r[0], r[1])] = r
        punches = {}
        for r in c.execute(text("""
            SELECT company_id::text, device_code, punched_at, count(*) FROM hr.hr_biometric_punch
            WHERE is_deleted=false AND upper(employee_code_raw)=:code
            GROUP BY company_id, device_code, punched_at ORDER BY punched_at
        """), {"code": CODE}):
            punches[(r[0], r[1], r[2])] = r[3]
    return rows, punches

ta, tp = load_att(src)
pa, pp = load_att(prod)

print(f"TEST attendance rows={len(ta)}  PROD attendance rows={len(pa)}")
print("\n-- attendance (date,company) ONLY in TEST --")
for k in sorted(set(ta) - set(pa)):
    r = ta[k]
    print(f"  {k[0]} {COMP.get(k[1],k[1])} status={r[2]} in={r[4]} out={r[5]} hrs={r[6]} src={r[3]}")
print("\n-- attendance (date,company) ONLY in PROD --")
for k in sorted(set(pa) - set(ta)):
    r = pa[k]
    print(f"  {k[0]} {COMP.get(k[1],k[1])} status={r[2]} in={r[4]} out={r[5]} hrs={r[6]} src={r[3]}")
print("\n-- attendance DIFFERING (date,company in both) --")
for k in sorted(set(ta) & set(pa)):
    a, b = ta[k], pa[k]
    if (a[2], a[4], a[5], str(a[6])) != (b[2], b[4], b[5], str(b[6])):
        print(f"  {k[0]} {COMP.get(k[1],k[1])}\n    TEST {a[2]} in={a[4]} out={a[5]} hrs={a[6]}\n    PROD {b[2]} in={b[4]} out={b[5]} hrs={b[6]}")

print(f"\nTEST punch distinct(company,device,time)={len(tp)} total={sum(tp.values())}")
print(f"PROD punch distinct(company,device,time)={len(pp)} total={sum(pp.values())}")
print("\n-- punch keys ONLY in TEST --")
for k in sorted(set(tp) - set(pp), key=lambda x: x[2]):
    print(f"  {COMP.get(k[0],k[0])} {k[1]} {k[2]}")
print("\n-- punch keys ONLY in PROD --")
for k in sorted(set(pp) - set(tp), key=lambda x: x[2]):
    print(f"  {COMP.get(k[0],k[0])} {k[1]} {k[2]}")
print("\n-- punch duplicate counts within a DB (same company+device+time >1) --")
print("  TEST:", {k: v for k, v in tp.items() if v > 1})
print("  PROD:", {k: v for k, v in pp.items() if v > 1})
# duplicate across companies: same device+time under 2 companies
def by_dt(p):
    from collections import defaultdict
    d = defaultdict(set)
    for (comp, dev, t) in p:
        d[(dev, t)].add(comp)
    return {k: v for k, v in d.items() if len(v) > 1}
print(f"\nTEST same punch under 2 companies: {len(by_dt(tp))} keys")
print(f"PROD same punch under 2 companies: {len(by_dt(pp))} keys")
for k in sorted(by_dt(pp), key=lambda x: x[1])[-10:]:
    print("  PROD-XCOMP", k)
