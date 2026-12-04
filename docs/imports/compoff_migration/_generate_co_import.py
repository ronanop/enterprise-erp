"""One-shot: Timelabs CO Summary → iConnect leave-balance import CSVs."""

from __future__ import annotations

import csv
from datetime import date
from pathlib import Path

base = Path(
    r"c:\Users\anil2\.cursor\projects\d-erp-main-enterprise-erp\attachments"
    r"\279297d5-34c7-4f83-97cf-62debb183d58"
)
out = Path(__file__).resolve().parent
out.mkdir(parents=True, exist_ok=True)


def fy(on: date) -> int:
    """Mar–Feb financial year start (same as leave_financial_year)."""
    return on.year if on.month >= 3 else on.year - 1


BALANCE_YEAR = fy(date(2026, 12, 4))

sources = [
    ("Cache Digitech", "CO_Summary_Digitech.csv"),
    ("Cache Technologies", "CO_Summary_Technologies__2_.csv"),
]


def load_summary(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


agg: dict[tuple[str, str], dict] = {}
ledger_rows: list[dict] = []

for entity, fname in sources:
    for r in load_summary(base / fname):
        code = (r.get("Code") or "").strip().upper()
        if not code:
            continue
        name = (r.get("Name") or r.get("Employee") or "").strip()
        status = (r.get("Status") or "").strip()
        earned = float(r.get("CO Earned") or 0)
        availed = float(r.get("Availed Leave") or 0)
        applied = float(r.get("Applied Leave") or 0)
        bal = float(r.get("Bal Leave") or 0)
        worked = (r.get("WorkedOn") or "").strip()
        day = (r.get("Day") or "").strip()
        hours = (r.get("WorkHrs") or "").strip()
        entry = (r.get("Entry From") or "").strip()
        month = (r.get("Month") or "").strip()
        dept = (r.get("Department") or "").strip()

        key = (entity, code)
        if key not in agg:
            agg[key] = {
                "entity": entity,
                "employee_code": code,
                "employee_name": name,
                "department": dept,
                "earned_approved": 0.0,
                "availed_approved": 0.0,
                "applied_approved": 0.0,
                "remaining_approved": 0.0,
                "earned_pending": 0.0,
                "remaining_pending": 0.0,
                "earned_rejected": 0.0,
                "remaining_rejected": 0.0,
                "earned_submitted": 0.0,
                "remaining_submitted": 0.0,
            }
        a = agg[key]
        if name and not a["employee_name"]:
            a["employee_name"] = name
        if dept and not a["department"]:
            a["department"] = dept

        st = status.lower()
        if st == "approved":
            a["earned_approved"] += earned
            a["availed_approved"] += availed
            a["applied_approved"] += applied
            a["remaining_approved"] += bal
            ledger_rows.append(
                {
                    "entity": entity,
                    "employee_code": code,
                    "employee_name": name,
                    "department": dept,
                    "month": month,
                    "worked_on": worked,
                    "day": day,
                    "work_hrs": hours,
                    "entry_from": entry,
                    "status": status,
                    "co_earned": f"{earned:.2f}",
                    "availed": f"{availed:.2f}",
                    "applied": f"{applied:.2f}",
                    "remaining_on_row": f"{bal:.2f}",
                    "counts_toward_import_remaining": "Y" if bal > 0 else "N",
                }
            )
        elif st == "pending":
            a["earned_pending"] += earned
            a["remaining_pending"] += bal
        elif st == "rejected":
            a["earned_rejected"] += earned
            a["remaining_rejected"] += bal
        elif st == "submitted":
            a["earned_submitted"] += earned
            a["remaining_submitted"] += bal

import_rows: list[dict] = []
detail_rows: list[dict] = []

for key in sorted(agg.keys(), key=lambda k: (k[0], k[1])):
    a = agg[key]
    rem = round(float(a["remaining_approved"]), 2)
    used = round(float(a["availed_approved"]), 2)
    earned = round(float(a["earned_approved"]), 2)
    applied = round(float(a["applied_approved"]), 2)
    if rem <= 0 and used <= 0 and earned <= 0:
        continue
    detail_rows.append(
        {
            "entity": a["entity"],
            "employee_code": a["employee_code"],
            "employee_name": a["employee_name"],
            "department": a["department"],
            "leave_type_code": "CO",
            "balance_year": BALANCE_YEAR,
            "co_earned_approved": f"{earned:.2f}",
            "co_availed_used": f"{used:.2f}",
            "co_applied_not_yet_used": f"{applied:.2f}",
            "co_remaining_import": f"{rem:.2f}",
            "pending_submitted_not_imported": (
                f"{round(a['remaining_pending'] + a['remaining_submitted'], 2):.2f}"
            ),
            "rejected_excluded": f"{round(a['remaining_rejected'], 2):.2f}",
            "import_action": "IMPORT" if (rem > 0 or used > 0) else "SKIP_ZERO",
        }
    )
    if rem > 0 or used > 0:
        import_rows.append(
            {
                "employee_code": a["employee_code"],
                "leave_type_code": "CO",
                "remaining": f"{rem:.2f}",
                "used": f"{used:.2f}",
                "accrued": "0",
                "balance_year": str(BALANCE_YEAR),
                "entity": a["entity"],
                "employee_name": a["employee_name"],
            }
        )

pure_path = out / "CO_Balance_IMPORT_READY_All_Entities.csv"
with pure_path.open("w", encoding="utf-8", newline="") as f:
    w = csv.DictWriter(
        f,
        fieldnames=["employee_code", "leave_type_code", "remaining", "used", "balance_year"],
    )
    w.writeheader()
    for r in import_rows:
        w.writerow(
            {
                "employee_code": r["employee_code"],
                "leave_type_code": r["leave_type_code"],
                "remaining": r["remaining"],
                "used": r["used"],
                "balance_year": r["balance_year"],
            }
        )

rich_path = out / "CO_Balance_IMPORT_with_names_All_Entities.csv"
with rich_path.open("w", encoding="utf-8", newline="") as f:
    w = csv.DictWriter(
        f,
        fieldnames=[
            "entity",
            "employee_code",
            "employee_name",
            "leave_type_code",
            "remaining",
            "used",
            "accrued",
            "balance_year",
        ],
    )
    w.writeheader()
    w.writerows(import_rows)

for entity, slug in (
    ("Cache Digitech", "Digitech"),
    ("Cache Technologies", "Technologies"),
):
    path = out / f"CO_Balance_IMPORT_READY_{slug}.csv"
    subset = [r for r in import_rows if r["entity"] == entity]
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(
            f,
            fieldnames=["employee_code", "leave_type_code", "remaining", "used", "balance_year"],
        )
        w.writeheader()
        for r in subset:
            w.writerow(
                {
                    "employee_code": r["employee_code"],
                    "leave_type_code": r["leave_type_code"],
                    "remaining": r["remaining"],
                    "used": r["used"],
                    "balance_year": r["balance_year"],
                }
            )

summary_path = out / "CO_Balance_AUDIT_Employee_Summary.csv"
with summary_path.open("w", encoding="utf-8", newline="") as f:
    fields = list(detail_rows[0].keys()) if detail_rows else []
    w = csv.DictWriter(f, fieldnames=fields)
    w.writeheader()
    w.writerows(detail_rows)

ledger_path = out / "CO_Balance_AUDIT_Approved_Day_Ledger.csv"
with ledger_path.open("w", encoding="utf-8", newline="") as f:
    fields = list(ledger_rows[0].keys()) if ledger_rows else []
    w = csv.DictWriter(f, fieldnames=fields)
    w.writeheader()
    w.writerows(ledger_rows)

dig = [r for r in import_rows if r["entity"] == "Cache Digitech"]
tech = [r for r in import_rows if r["entity"] == "Cache Technologies"]
dig_rem = sum(float(r["remaining"]) for r in dig)
tech_rem = sum(float(r["remaining"]) for r in tech)
dig_used = sum(float(r["used"]) for r in dig)
tech_used = sum(float(r["used"]) for r in tech)

(out / "README_IMPORT.txt").write_text(
    f"""Comp Off migration files (from Timelabs CO Summary exports)
================================================================================
Balance year: {BALANCE_YEAR} (FY Mar-Feb)
Source: CO_Summary_*.csv only (NOT the Not Availed files)
Filter: Status=Approved only
  remaining = SUM(Bal Leave)
  used      = SUM(Availed Leave)
Excluded from remaining: Pending, Submitted, Rejected
Applied Leave already reduces Bal Leave in Summary — those days are not double-counted.

IMPORT THIS (Leave Balance bulk import UI, or POST /hr/leave-balances/bulk-import):
  CO_Balance_IMPORT_READY_All_Entities.csv
  Columns: employee_code,leave_type_code,remaining,used,balance_year

Per entity:
  CO_Balance_IMPORT_READY_Digitech.csv
  CO_Balance_IMPORT_READY_Technologies.csv

Review / audit (do not import day ledger as balances):
  CO_Balance_IMPORT_with_names_All_Entities.csv
  CO_Balance_AUDIT_Employee_Summary.csv
  CO_Balance_AUDIT_Approved_Day_Ledger.csv

Totals (Approved only):
  Digitech:      {len(dig)} employees | remaining {dig_rem:.2f} | used {dig_used:.2f}
  Technologies:  {len(tech)} employees | remaining {tech_rem:.2f} | used {tech_used:.2f}
  ALL:           {len(import_rows)} employees | remaining {dig_rem + tech_rem:.2f} | used {dig_used + tech_used:.2f}

Before import:
  1) Ensure leave type CO exists on BOTH companies.
  2) Employee codes must match master employee codes (CDPL* / CT*).
  3) Import once — re-import UPSERTs (overwrites) open CO balance for that year.
  4) After go-live, new iConnect Comp Off ADDS on top of this balance.
""",
    encoding="utf-8",
)

print("Wrote to", out)
for p in sorted(out.iterdir()):
    if p.name.startswith("_"):
        continue
    print(f"  {p.name} ({p.stat().st_size} bytes)")
print(f"Import rows: {len(import_rows)}")
print(f"Digitech rem={dig_rem:.2f} used={dig_used:.2f} emps={len(dig)}")
print(f"Tech rem={tech_rem:.2f} used={tech_used:.2f} emps={len(tech)}")
print("Sample:")
for r in import_rows[:8]:
    print(" ", r["entity"], r["employee_code"], "rem", r["remaining"], "used", r["used"])
