"""Seed Comp Off day history into hr_leave_adjustment (display-only, no balance change).

Rows are status=approved with reason prefix [history:...] so the leave-balance
drawer can show when CO was earned / later availed. Balances were already seeded
separately — this script must NOT call apply_adjustment.
"""

from __future__ import annotations

import csv
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
ATTACH = Path(
    r"c:\Users\anil2\.cursor\projects\d-erp-main-enterprise-erp\attachments"
    r"\279297d5-34c7-4f83-97cf-62debb183d58"
)
SOURCES = [
    ("Cache Digitech", ATTACH / "CO_Summary_Digitech.csv"),
    ("Cache Technologies", ATTACH / "CO_Summary_Technologies__2_.csv"),
]
HISTORY_PREFIX = "[history:"


def load_url() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("DATABASE_URL missing")


def parse_worked(raw: str) -> date | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y"):
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
    return None


def fmt_day(d: date) -> str:
    return d.strftime("%d %b %Y")


def main() -> None:
    url = load_url()
    engine = create_engine(url, connect_args={"connect_timeout": 15})
    now = datetime.now(timezone.utc)
    user = uuid4()

    events: list[dict] = []
    for _entity, path in SOURCES:
        with path.open(encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                if (r.get("Status") or "").strip() != "Approved":
                    continue
                code = (r.get("Code") or "").strip().upper()
                if not code:
                    continue
                worked = parse_worked(r.get("WorkedOn") or "")
                if worked is None:
                    continue
                earned = Decimal(str(r.get("CO Earned") or 0))
                availed = Decimal(str(r.get("Availed Leave") or 0))
                applied = Decimal(str(r.get("Applied Leave") or 0))
                bal = Decimal(str(r.get("Bal Leave") or 0))
                day_name = (r.get("Day") or "").strip() or worked.strftime("%A")
                hours = (r.get("WorkHrs") or "").strip() or "—"
                entry = (r.get("Entry From") or "").strip() or "Time Sheet"
                if earned <= 0:
                    continue

                if bal > 0:
                    avail_note = f"Still available: {bal} day(s)."
                elif availed > 0:
                    avail_note = "Later fully availed / used."
                elif applied > 0:
                    avail_note = f"Leave applied against it ({applied} day(s)); not in open balance."
                else:
                    avail_note = "No open balance left on this entry."

                events.append(
                    {
                        "code": code,
                        "worked": worked,
                        "kind": "co_earned",
                        "days": earned,
                        "reason": (
                            f"{HISTORY_PREFIX}co_earned] Comp Off earned on {fmt_day(worked)} "
                            f"({day_name}) — worked {hours} hrs → {earned} day(s) credited "
                            f"via {entry}. {avail_note}"
                        ),
                    }
                )
                if availed > 0:
                    events.append(
                        {
                            "code": code,
                            "worked": worked,
                            "kind": "co_availed",
                            "days": -availed,
                            "reason": (
                                f"{HISTORY_PREFIX}co_availed] Comp Off of {availed} day(s) "
                                f"(from work on {fmt_day(worked)}, {day_name}) was availed / used."
                            ),
                        }
                    )

    print(f"History events to seed: {len(events)}")

    with engine.begin() as conn:
        # Remove prior history seed for idempotent re-run
        deleted = conn.execute(
            text(
                """
                update hr.hr_leave_adjustment
                set is_deleted = true,
                    deleted_at = :now,
                    deleted_by = :user,
                    updated_at = :now,
                    updated_by = :user,
                    version = coalesce(version, 1) + 1
                where is_deleted = false
                  and reason like :prefix
                """
            ),
            {"now": now, "user": user, "prefix": HISTORY_PREFIX + "%"},
        ).rowcount
        print(f"Soft-deleted previous history rows: {deleted}")

        emps = {
            str(r["employee_code"]).strip().upper(): r
            for r in conn.execute(
                text(
                    """
                    select id, employee_code, company_id, branch_id, tenant_id
                    from master.master_employee
                    where coalesce(is_deleted, false) = false
                    """
                )
            ).mappings()
        }
        co_by_company = {
            r["company_id"]: r
            for r in conn.execute(
                text(
                    """
                    select id, company_id, tenant_id
                    from hr.hr_leave_type
                    where coalesce(is_deleted, false) = false
                      and upper(leave_type_code) = 'CO'
                    """
                )
            ).mappings()
        }

        inserted = 0
        skipped = 0
        for ev in events:
            emp = emps.get(ev["code"])
            if emp is None:
                skipped += 1
                continue
            lt = co_by_company.get(emp["company_id"])
            if lt is None:
                skipped += 1
                continue
            conn.execute(
                text(
                    """
                    insert into hr.hr_leave_adjustment (
                      id, tenant_id, company_id, branch_id, employee_id, leave_type_id,
                      adjustment_month, days_delta, reason, status,
                      approved_by, decided_at,
                      created_at, created_by, updated_at, updated_by, version, is_deleted
                    ) values (
                      :id, :tenant_id, :company_id, :branch_id, :employee_id, :leave_type_id,
                      :adjustment_month, :days_delta, :reason, 'approved',
                      :user, :now,
                      :now, :user, :now, :user, 1, false
                    )
                    """
                ),
                {
                    "id": uuid4(),
                    "tenant_id": emp["tenant_id"] or lt["tenant_id"],
                    "company_id": emp["company_id"],
                    "branch_id": emp["branch_id"],
                    "employee_id": emp["id"],
                    "leave_type_id": lt["id"],
                    "adjustment_month": date(ev["worked"].year, ev["worked"].month, 1),
                    "days_delta": ev["days"],
                    "reason": ev["reason"],
                    "user": user,
                    "now": now,
                },
            )
            inserted += 1

        total = conn.execute(
            text(
                """
                select count(*) from hr.hr_leave_adjustment
                where is_deleted = false and reason like :prefix
                """
            ),
            {"prefix": HISTORY_PREFIX + "%"},
        ).scalar()
        print(f"Inserted: {inserted}, skipped: {skipped}, history rows now: {total}")


if __name__ == "__main__":
    main()
