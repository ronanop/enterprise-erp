"""Audit PSL-000094 and Dec 2026 payslips for LOP/gross/YTD/PF issues. Prints no secrets."""
from __future__ import annotations

import json
import os
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_env() -> None:
    env_path = ROOT / ".env"
    if not env_path.exists():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def money(v) -> float:
    try:
        return float(v or 0)
    except Exception:
        return 0.0


def decimate(obj):
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, dict):
        return {k: decimate(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [decimate(v) for v in obj]
    return obj


def main() -> None:
    load_env()
    url = (
        os.environ.get("DATABASE_URL")
        or os.environ.get("SQLALCHEMY_DATABASE_URI")
        or os.environ.get("POSTGRES_URL")
        or os.environ.get("DB_URL")
    )
    if not url:
        host = os.environ.get("POSTGRES_HOST") or os.environ.get("DB_HOST")
        name = os.environ.get("POSTGRES_DB") or os.environ.get("DB_NAME")
        user = os.environ.get("POSTGRES_USER") or os.environ.get("DB_USER")
        password = os.environ.get("POSTGRES_PASSWORD") or os.environ.get("DB_PASSWORD")
        port = os.environ.get("POSTGRES_PORT") or os.environ.get("DB_PORT") or "5432"
        if host and name and user:
            url = f"postgresql+psycopg://{user}:{password}@{host}:{port}/{name}"
        else:
            print(json.dumps({"error": "no_db_url"}))
            return

    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)

    from sqlalchemy import create_engine, text

    engine = create_engine(url)
    out: dict = {"target": "PSL-000094"}

    with engine.connect() as conn:
        slip = conn.execute(
            text(
                """
                SELECT
                  p.id, p.document_number, p.employee_id, p.payroll_run_line_id,
                  p.gross_salary, p.total_deductions, p.net_salary,
                  p.status, p.payment_status, p.payslip_json,
                  l.gross_earnings, l.total_deductions AS line_deductions, l.net_pay,
                  l.employer_contribution, l.paid_days, l.lop_days, l.period_days,
                  l.day_summary_json, l.component_breakdown_json,
                  per.period_code, per.start_date, per.end_date
                FROM payroll.pay_payslip p
                JOIN payroll.pay_payroll_run_line l ON l.id = p.payroll_run_line_id
                JOIN payroll.pay_payroll_period per ON per.id = p.payroll_period_id
                WHERE p.document_number = :code
                LIMIT 1
                """
            ),
            {"code": "PSL-000094"},
        ).mappings().first()

        if not slip:
            out["error"] = "slip_not_found"
            print(json.dumps(out, indent=2))
            return

        row = decimate(dict(slip))
        pj = row.pop("payslip_json", None) or {}
        bd = row.pop("component_breakdown_json", None) or {}
        day = row.pop("day_summary_json", None) or {}
        out["slip_core"] = row
        out["day_summary"] = day if isinstance(day, dict) else {"raw_type": type(day).__name__}
        out["payslip_json_summary"] = {
            "keys": sorted(pj.keys()) if isinstance(pj, dict) else type(pj).__name__,
            "earnings": (pj.get("earnings") if isinstance(pj, dict) else None),
            "deductions": (pj.get("deductions") if isinstance(pj, dict) else None),
            "summary": (pj.get("summary") if isinstance(pj, dict) else None),
            "attendance": {
                k: pj.get(k)
                for k in (
                    "payable_days",
                    "period_days",
                    "lop_days",
                    "present_days",
                    "paid_days",
                    "working_days",
                )
                if isinstance(pj, dict) and k in pj
            },
            "fy_summary": (pj.get("fy_summary") or pj.get("fySummary") if isinstance(pj, dict) else None),
            "employee": (pj.get("employee") if isinstance(pj, dict) else None),
        }
        out["breakdown"] = {
            k: bd.get(k)
            for k in (
                "gross",
                "basic",
                "hra",
                "special_allowance",
                "paid_days",
                "period_days",
                "prorated",
                "pf_employee",
                "pf_wage",
                "epf_wage",
                "eps_wage",
                "edli_wage",
                "pf_employer",
                "pf_employer_eps",
                "pf_employer_epf",
                "pf_employer_edli",
                "pf_employer_admin",
                "structure_wired",
                "monthly_ctc",
            )
            if isinstance(bd, dict)
        }

        # Expected prorated gross if structure monthly was credited full
        period = money(row.get("period_days")) or 30
        paid = money(row.get("paid_days"))
        lop = money(row.get("lop_days"))
        gross = money(row.get("gross_salary") or row.get("gross_earnings"))
        factor = (paid / period) if period and paid is not None else None
        out["lop_vs_gross"] = {
            "period_days": period,
            "paid_days": paid,
            "lop_days": lop,
            "gross": gross,
            "prorate_factor": round(factor, 6) if factor is not None else None,
            "implied_full_month_gross": round(gross / factor, 2) if factor else None,
            "expected_if_full_155257": round(155257 * (paid / period), 2) if period and paid else None,
            "gross_equals_full_month_structure": abs(gross - 155257) < 1,
            "should_have_been_prorated": bool(lop > 0 and paid + 0.01 < period and abs(gross - 155257) < 1),
        }

        emp_id = row["employee_id"]
        ytd = conn.execute(
            text(
                """
                SELECT
                  p.document_number, per.period_code, per.start_date,
                  p.gross_salary, p.total_deductions, p.net_salary, p.status,
                  l.paid_days, l.lop_days, l.period_days
                FROM payroll.pay_payslip p
                JOIN payroll.pay_payroll_run_line l ON l.id = p.payroll_run_line_id
                JOIN payroll.pay_payroll_period per ON per.id = p.payroll_period_id
                WHERE p.employee_id = :emp
                  AND per.start_date >= DATE '2026-08-01'
                  AND per.start_date < DATE '2027-01-01'
                  AND p.status IN ('generated','issued')
                ORDER BY per.start_date
                """
            ),
            {"emp": emp_id},
        ).mappings().all()
        ytd_rows = [decimate(dict(r)) for r in ytd]
        out["ytd_slips"] = ytd_rows
        out["ytd_sums"] = {
            "count": len(ytd_rows),
            "earnings": round(sum(money(r["gross_salary"]) for r in ytd_rows), 2),
            "deductions": round(sum(money(r["total_deductions"]) for r in ytd_rows), 2),
            "net": round(sum(money(r["net_salary"]) for r in ytd_rows), 2),
        }

        # Peer Dec slips with LOP but possibly full gross
        peers = conn.execute(
            text(
                """
                SELECT
                  p.document_number, p.gross_salary, p.total_deductions, p.net_salary,
                  l.paid_days, l.lop_days, l.period_days,
                  l.component_breakdown_json
                FROM payroll.pay_payslip p
                JOIN payroll.pay_payroll_run_line l ON l.id = p.payroll_run_line_id
                JOIN payroll.pay_payroll_period per ON per.id = p.payroll_period_id
                WHERE per.start_date >= DATE '2026-12-01'
                  AND per.start_date < DATE '2027-01-01'
                  AND p.status IN ('generated','issued')
                ORDER BY p.document_number
                """
            )
        ).mappings().all()

        full_with_lop = []
        pf_ceiling_ok = []
        pf_ceiling_odd = []
        for r in peers:
            d = decimate(dict(r))
            bd = d.get("component_breakdown_json") or {}
            period = money(d.get("period_days")) or 30
            paid = money(d.get("paid_days"))
            lop = money(d.get("lop_days"))
            gross = money(d.get("gross_salary"))
            pf_ee = money(bd.get("pf_employee")) if isinstance(bd, dict) else 0
            pf_wage = money(bd.get("pf_wage") or bd.get("epf_wage")) if isinstance(bd, dict) else 0
            item = {
                "code": d["document_number"],
                "gross": gross,
                "lop": lop,
                "paid": paid,
                "period": period,
                "pf_employee": pf_ee,
                "pf_wage": pf_wage,
                "prorated_flag": bd.get("prorated") if isinstance(bd, dict) else None,
                "breakdown_paid": money(bd.get("paid_days")) if isinstance(bd, dict) else None,
                "breakdown_gross": money(bd.get("gross")) if isinstance(bd, dict) else None,
            }
            if lop > 0 and paid + 0.01 < period:
                # Compare breakdown paid vs line paid; check if gross looks unprorated vs breakdown monthly
                monthly_hint = None
                if isinstance(bd, dict) and money(bd.get("period_days")) and money(bd.get("paid_days")):
                    bg = money(bd.get("gross"))
                    bp = money(bd.get("paid_days"))
                    bper = money(bd.get("period_days"))
                    if bp > 0 and abs(bp - paid) < 0.01 and bper > 0:
                        monthly_hint = round(bg / (bp / bper), 2) if bp < bper else bg
                # Heuristic: if breakdown says prorated false OR paid_days in breakdown == period while line has LOP
                suspicious = False
                reason = []
                if isinstance(bd, dict):
                    if bd.get("prorated") is False and lop > 0:
                        suspicious = True
                        reason.append("prorated_false_with_lop")
                    if money(bd.get("paid_days")) >= period - 0.01 and lop > 0:
                        suspicious = True
                        reason.append("breakdown_paid_full_period")
                    if abs(money(bd.get("gross")) - gross) < 1 and money(bd.get("paid_days")) + 0.01 < period:
                        # gross matches breakdown which claims it was prorated — OK if factor applied
                        pass
                    elif money(bd.get("paid_days")) + 0.01 < period and abs(
                        money(bd.get("gross")) - gross
                    ) < 1:
                        # check ratio
                        expected = money(bd.get("gross"))  # already stored
                        pass
                # Better: if line paid < period but gross / (paid/period) is a round structure amount
                if factor := (paid / period if period else 0):
                    implied = gross / factor
                    # if implied is within 1 of a "nice" full month and gross ~= full, flag
                    if abs(gross - implied * 1) < 1 and abs(paid - period) > 0.01:
                        # always true; instead flag when gross is NOT close to implied*factor wait gross IS factor*implied
                        # Flag when breakdown paid_days == period OR prorated false OR gross equals structure monthly
                        if isinstance(bd, dict) and (
                            bd.get("prorated") is False
                            or abs(money(bd.get("paid_days")) - period) < 0.01
                        ):
                            suspicious = True
                            reason.append("calc_used_full_days")
                        # Also flag when net ≈ gross - pf only and LOP exists (no LOP money deducted)
                        net = money(d.get("net_salary"))
                        ded = money(d.get("total_deductions"))
                        if lop > 0 and abs(gross - (net + ded)) < 2:
                            # check if LOP amount missing: expected gross reduced
                            # If paid/period * X = gross, then it WAS prorated. If gross looks like full CTC employee part...
                            # Use: if breakdown.prorated is True and paid matches, OK
                            if isinstance(bd, dict) and bd.get("prorated") is True and abs(
                                money(bd.get("paid_days")) - paid
                            ) < 0.01:
                                suspicious = False
                                reason = []
                            elif isinstance(bd, dict) and abs(money(bd.get("paid_days")) - period) < 0.01:
                                suspicious = True
                                reason.append("paid_days_not_applied")
                if suspicious:
                    item["reasons"] = reason
                    item["implied_full"] = round(gross / (paid / period), 2) if paid and period else None
                    full_with_lop.append(item)

            # PF ceiling after Sep 2026: wage capped 25000 => EE PF 3000
            if pf_wage > 0:
                if abs(pf_wage - 25000) < 1 or pf_wage <= 25000:
                    if pf_ee > 0 and abs(pf_ee - round(min(pf_wage, 25000) * 0.12)) <= 1:
                        pf_ceiling_ok.append(item["code"])
                    else:
                        pf_ceiling_odd.append({**item, "expected_ee": round(min(pf_wage, 25000) * 0.12)})
                elif pf_wage > 25000 + 1:
                    pf_ceiling_odd.append({**item, "issue": "pf_wage_above_ceiling"})

        # Simpler peer pass: compare line paid_days vs breakdown paid_days / prorated
        simple_flags = []
        for r in peers:
            d = decimate(dict(r))
            bd = d.get("component_breakdown_json") or {}
            period = money(d.get("period_days")) or 30
            paid = money(d.get("paid_days"))
            lop = money(d.get("lop_days"))
            gross = money(d.get("gross_salary"))
            b_paid = money(bd.get("paid_days")) if isinstance(bd, dict) else None
            b_prorated = bd.get("prorated") if isinstance(bd, dict) else None
            b_gross = money(bd.get("gross")) if isinstance(bd, dict) else None
            if lop <= 0 or paid >= period - 0.01:
                continue
            flag = {
                "code": d["document_number"],
                "lop": lop,
                "paid": paid,
                "period": period,
                "gross": gross,
                "breakdown_paid": b_paid,
                "breakdown_prorated": b_prorated,
                "breakdown_gross": b_gross,
            }
            if b_prorated is False or (b_paid is not None and abs(b_paid - period) < 0.01):
                flag["issue"] = "payroll_calc_used_full_period_despite_lop"
                simple_flags.append(flag)
            elif b_prorated is True and b_paid is not None and abs(b_paid - paid) < 0.01:
                # correctly prorated in calc — attendance on slip matches; gross should be reduced
                flag["issue"] = "ok_prorated"
                # still useful to count
                simple_flags.append(flag)
            else:
                flag["issue"] = "check_mismatch"
                simple_flags.append(flag)

        out["dec_peers"] = {
            "count": len(peers),
            "with_lop_short_pay": len([1 for r in peers if money(r["lop_days"]) > 0 and money(r["paid_days"]) + 0.01 < (money(r["period_days"]) or 30)]),
            "flags": simple_flags[:40],
            "flag_counts": {},
        }
        counts: dict[str, int] = {}
        for f in simple_flags:
            counts[f["issue"]] = counts.get(f["issue"], 0) + 1
        out["dec_peers"]["flag_counts"] = counts
        out["pf_ceiling"] = {
            "ok_count": len(pf_ceiling_ok),
            "odd_count": len(pf_ceiling_odd),
            "odd_samples": pf_ceiling_odd[:15],
        }

    print(json.dumps(out, default=str, indent=2))


if __name__ == "__main__":
    main()
