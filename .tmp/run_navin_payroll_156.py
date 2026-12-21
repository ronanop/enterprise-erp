"""Navin (VPL5381): soft-delete old slips/runs, then payroll + payslips Apr..Nov 2026.

Usage:
  python .tmp/run_navin_payroll_156.py --payroll           # dry-run periods only
  python .tmp/run_navin_payroll_156.py --payroll --apply   # persist runs + slips
  python .tmp/run_navin_payroll_156.py --wipe --apply      # soft-delete prior Navin runs/slips
"""
from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path("apps/api/src").resolve()))

APPLY = "--apply" in sys.argv
DO_PAY = "--payroll" in sys.argv
DO_WIPE = "--wipe" in sys.argv

EMP = UUID("48f8e86f-ae04-403f-8efc-bb9d1c9708d5")
TENANT = UUID("860b11e8-e664-44ad-8996-52b399cf7d47")
CO = UUID("4a594594-fdce-4050-9d4b-11e3e5e147ac")
BRANCH = UUID("f0b36beb-260f-49e3-9e98-20710742571c")
USER = UUID("044627e6-c2ae-4d6f-975e-5a009144e129")
MONTHS = list(range(8, 13))  # Aug..Dec 2026 (DOJ 11-Aug-2026)

from database.session import SessionLocal, engine  # noqa: E402
from sqlalchemy import text  # noqa: E402

print("DB host:", engine.url.host, engine.url.database)


def wipe_navin_payroll() -> None:
    db = SessionLocal()
    try:
        now = datetime.now(timezone.utc)
        slips = db.execute(
            text(
                """
                select id, document_number, payroll_run_id
                  from payroll.pay_payslip
                 where employee_id=:e and coalesce(is_deleted,false)=false
                """
            ),
            {"e": EMP},
        ).fetchall()
        run_ids = {r[2] for r in slips if r[2]}
        # Also runs that targeted this employee with no slip yet
        extra = db.execute(
            text(
                """
                select id from payroll.pay_payroll_run
                 where company_id=:c and coalesce(is_deleted,false)=false
                   and (
                     target_employee_id=:e
                     or id in (
                       select payroll_run_id from payroll.pay_payroll_run_line
                        where employee_id=:e and coalesce(is_deleted,false)=false
                     )
                   )
                """
            ),
            {"c": CO, "e": EMP},
        ).fetchall()
        run_ids |= {r[0] for r in extra}
        print(f"wipe: active slips={len(slips)} runs={len(run_ids)}")
        if not APPLY:
            print("DRY RUN (wipe) — add --apply")
            return
        if slips:
            db.execute(
                text(
                    """
                    update payroll.pay_payslip
                       set is_deleted=true, deleted_at=:n, deleted_by=:u, updated_at=:n
                     where employee_id=:e and coalesce(is_deleted,false)=false
                    """
                ),
                {"n": now, "u": USER, "e": EMP},
            )
        for rid in run_ids:
            db.execute(
                text(
                    """
                    update payroll.pay_payroll_run_line
                       set is_deleted=true, deleted_at=:n, deleted_by=:u, updated_at=:n
                     where payroll_run_id=:r and coalesce(is_deleted,false)=false
                    """
                ),
                {"n": now, "u": USER, "r": rid},
            )
            db.execute(
                text(
                    """
                    update payroll.pay_payroll_run
                       set is_deleted=true, deleted_at=:n, deleted_by=:u, updated_at=:n
                     where id=:r and coalesce(is_deleted,false)=false
                    """
                ),
                {"n": now, "u": USER, "r": rid},
            )
        db.commit()
        print("wipe COMMITTED")
    finally:
        db.close()


def run_payroll() -> None:
    from modules.foundation.domain.value_objects import TenantContext
    from modules.payroll.service.payroll_period_service import PayrollPeriodService
    from modules.payroll.service.payroll_run_service import PayrollRunService
    from modules.payroll.service.payslip_service import PayslipService

    ctx = TenantContext(
        tenant_id=TENANT,
        user_id=USER,
        user_type="employee",
        company_id=CO,
        branch_id=None,
        scoped_company_ids=(CO,),
    )
    for month in MONTHS:
        db = SessionLocal()
        try:
            period = PayrollPeriodService(db).generate(
                ctx, company_id=CO, payroll_year=2026, payroll_month=month, count=1
            )[0]
            print(f"--- {period.period_code} {period.start_date} -> {period.end_date}")
            if not APPLY:
                db.rollback()
                continue
            run = PayrollRunService(db).create(
                ctx,
                branch_id=BRANCH,
                company_id=CO,
                payroll_period_id=period.id,
                run_date=period.end_date,
                run_type="regular",
                currency_code="INR",
                target_employee_id=EMP,
            )
            run = PayrollRunService(db).calculate(ctx, run.id)
            slips = PayslipService(db).generate_for_run(ctx, run.id, issue=True)
            db.commit()
            for s in slips:
                pj = s.payslip_json or {}
                att = pj.get("attendance") or {}
                ded = pj.get("deductions") or []
                print(
                    f"  run {run.document_number} slip {s.document_number} "
                    f"gross={s.gross_salary} ded={s.total_deductions} net={s.net_salary}"
                )
                print(
                    "    att:",
                    {
                        k: att.get(k)
                        for k in (
                            "period_days",
                            "payable_days",
                            "paid_days",
                            "lop_days",
                            "present_days",
                        )
                        if k in att
                    }
                    or list(att.keys())[:8],
                )
                if isinstance(ded, list):
                    print(
                        "    ded:",
                        [(d.get("label") or d.get("code"), d.get("amount")) for d in ded][:8],
                    )
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            print("  FAILED:", type(exc).__name__, exc)
            raise
        finally:
            db.close()


if DO_WIPE:
    wipe_navin_payroll()
if DO_PAY:
    run_payroll()
if not (DO_WIPE or DO_PAY):
    print("use --wipe and/or --payroll (+ --apply)")
