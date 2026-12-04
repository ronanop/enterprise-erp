from pathlib import Path
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        url = line.split("=", 1)[1].strip()
        break

engine = create_engine(url, connect_args={"connect_timeout": 15})
codes = []
import csv
for r in csv.DictReader(
    (Path(__file__).parent / "CO_Balance_IMPORT_READY_All_Entities.csv").open(encoding="utf-8")
):
    codes.append(r["employee_code"].strip().upper())

with engine.connect() as c:
    rows = c.execute(
        text(
            """
            select e.employee_code, e.first_name, e.last_name,
                   co.company_code,
                   b.opening_balance, b.accrued, b.used, b.closing_balance, b.balance_year
            from hr.hr_leave_balance b
            join hr.hr_leave_type lt on lt.id = b.leave_type_id
            join master.master_employee e on e.id = b.employee_id
            join organization.org_company co on co.id = b.company_id
            where coalesce(b.is_deleted, false) = false
              and upper(lt.leave_type_code) = 'CO'
              and b.status = 'open'
              and upper(e.employee_code) = any(:codes)
            order by co.company_code, e.employee_code
            """
        ),
        {"codes": codes},
    ).mappings().all()

    print(f"Seeded employees found with CO balance: {len(rows)} / {len(codes)}")
    rem = sum(float(r["closing_balance"]) for r in rows)
    used = sum(float(r["used"]) for r in rows)
    print(f"Sum remaining(closing)={rem:.2f} used={used:.2f}")
    by = {}
    for r in rows:
        by.setdefault(r["company_code"], {"n": 0, "rem": 0.0, "used": 0.0})
        by[r["company_code"]]["n"] += 1
        by[r["company_code"]]["rem"] += float(r["closing_balance"])
        by[r["company_code"]]["used"] += float(r["used"])
    for k, v in by.items():
        print(f"  {k}: n={v['n']} rem={v['rem']:.2f} used={v['used']:.2f}")

    # spot checks
    for code in ("CDPL5319", "CT1929", "CT5174", "CDPL5188"):
        hit = [r for r in rows if r["employee_code"].upper() == code]
        if hit:
            r = hit[0]
            print(
                f"CHECK {code}: company={r['company_code']} "
                f"opening={r['opening_balance']} used={r['used']} closing={r['closing_balance']}"
            )
        else:
            print(f"CHECK {code}: MISSING")
