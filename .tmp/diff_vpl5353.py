from sqlalchemy import create_engine, text
from urllib.parse import urlparse, quote_plus
import sys
sys.path.insert(0, r"d:\erp-main\enterprise-erp\apps\api\src")
from core.config import settings

u = urlparse(settings.database_url)
src = create_engine(settings.database_url, connect_args={"connect_timeout": 8})
prod = create_engine(f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}@172.16.200.159:{u.port or 5432}/hrms", connect_args={"connect_timeout": 8})
CODE = "VPL5353"

def load(eng):
    with eng.connect() as c:
        punches = c.execute(text("""
            SELECT id::text, device_id::text, device_code, employee_id::text, tenant_id::text, company_id::text, branch_id::text,
                   punched_at, attendance_date, created_at, left(coalesce(notes,''),40)
            FROM hr.hr_biometric_punch
            WHERE is_deleted=false AND upper(employee_code_raw)=:code
            ORDER BY punched_at
        """), {"code": CODE}).fetchall()
        att = {}
        for r in c.execute(text("""
            SELECT a.id::text, a.attendance_date, a.attendance_status, a.source, a.check_in_at, a.check_out_at,
                   a.total_hours, a.tenant_id::text, a.company_id::text, a.branch_id::text, left(coalesce(a.notes,''),90)
            FROM hr.hr_attendance a JOIN master.master_employee e ON e.id=a.employee_id
            WHERE a.is_deleted=false AND upper(e.employee_code)=:code
            ORDER BY a.attendance_date
        """), {"code": CODE}):
            att[r[1]] = r
    return punches, att

tp, ta = load(src)
pp, pa = load(prod)

from collections import Counter, defaultdict
print(f"TEST punches={len(tp)} distinct(device,time)={len(set((p[2], p[7]) for p in tp))} distinct(time)={len(set(p[7] for p in tp))}")
print(f"PROD punches={len(pp)} distinct(device,time)={len(set((p[2], p[7]) for p in pp))} distinct(time)={len(set(p[7] for p in pp))}")

# duplicate punch keys in prod
cnt = Counter((p[2], p[7]) for p in pp)
dups = {k: v for k, v in cnt.items() if v > 1}
print(f"\nPROD duplicate (device,time) keys: {len(dups)} extra rows={sum(v-1 for v in dups.values())}")
for k, v in list(dups.items())[:10]:
    print("  DUPKEY", k, "x", v)
    for p in pp:
        if (p[2], p[7]) == k:
            print("    ", p)

cnt_t = Counter((p[2], p[7]) for p in tp)
dups_t = {k: v for k, v in cnt_t.items() if v > 1}
print(f"TEST duplicate keys: {len(dups_t)}")

# punch keys only in one side
tkeys = set((p[2], p[7]) for p in tp)
pkeys = set((p[2], p[7]) for p in pp)
print(f"\npunch keys only in TEST (missing in prod): {sorted(tkeys - pkeys)}")
print(f"punch keys only in PROD (extra): count={len(pkeys - tkeys)}")
for k in sorted(pkeys - tkeys):
    print("  PROD-ONLY", k)

print(f"\nTEST attendance dates={len(ta)} PROD attendance dates={len(pa)}")
print("attendance only in TEST (missing in prod):")
for d in sorted(set(ta) - set(pa)):
    print("  ", ta[d])
print("attendance only in PROD:")
for d in sorted(set(pa) - set(ta)):
    print("  ", pa[d])
print("attendance differing (same date, diff status/in/out/hours):")
for d in sorted(set(ta) & set(pa)):
    a, b = ta[d], pa[d]
    if (a[2], a[4], a[5], a[6]) != (b[2], b[4], b[5], b[6]):
        print(f"  {d}\n    TEST {a[2]} in={a[4]} out={a[5]} hrs={a[6]} src={a[3]}\n    PROD {b[2]} in={b[4]} out={b[5]} hrs={b[6]} src={b[3]}")
