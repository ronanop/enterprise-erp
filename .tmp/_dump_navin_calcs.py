import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path("apps/api/src").resolve()))
from database.session import SessionLocal
from sqlalchemy import text

db = SessionLocal()
EMP = "48f8e86f-ae04-403f-8efc-bb9d1c9708d5"

print("=== STRUCTURE COLS ===")
cols = db.execute(
    text(
        "select column_name from information_schema.columns "
        "where table_schema='payroll' and table_name='pay_salary_structure' order by 1"
    )
).fetchall()
print([c[0] for c in cols])

print("=== SALARY / STRUCTURE ===")
for r in db.execute(
    text(
        """
select s.gross_amount, s.ctc_amount, st.basic_amount, st.hra_amount,
  st.gross_ctc, st.ctc_amount as st_ctc, st.employer_contribution
from payroll.pay_employee_salary s
left join payroll.pay_salary_structure st on st.id=s.salary_structure_id
where s.employee_id=:e and coalesce(s.is_deleted,false)=false
"""
    ),
    {"e": EMP},
):
    print(dict(r._mapping))

print("=== SLIPS DETAIL ===")
for r in db.execute(
    text(
        """
select document_number,
  payslip_json->'period'->>'code' as period,
  payslip_json->'attendance' as att,
  payslip_json->'earnings' as earn,
  payslip_json->'deductions' as ded,
  payslip_json->'summary' as summary,
  payslip_json->'component_breakdown' as bd,
  gross_salary, total_deductions, net_salary
from payroll.pay_payslip
where employee_id=:e and coalesce(is_deleted,false)=false and status='issued'
order by document_number
"""
    ),
    {"e": EMP},
):
    d = dict(r._mapping)
    print(
        "---",
        d["document_number"],
        d["period"],
        "gross",
        float(d["gross_salary"]),
        "ded",
        float(d["total_deductions"]),
        "net",
        float(d["net_salary"]),
    )
    print(" att", json.dumps(d["att"]))
    print(" earn", json.dumps(d["earn"]))
    print(" ded", json.dumps(d["ded"]))
    print(" summary", json.dumps(d["summary"]))
    bd = d["bd"] or {}
    keys = [
        "basic",
        "hra",
        "special_allowance",
        "telephone_allowance",
        "pf_employee",
        "pf_employer",
        "monthly_ctc",
        "structure_employer_contribution",
        "paid_days",
        "period_days",
        "gross",
        "prorated",
    ]
    print(" bd", {k: bd.get(k) for k in keys})
