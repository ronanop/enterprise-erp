"""Audit payslips on DATABASE_URL_FALLBACK (local). No secret printing."""
from __future__ import annotations

import json
import os
from decimal import Decimal
from pathlib import Path

from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[1]


def load_env() -> None:
    for raw in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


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
    url = os.environ.get("DATABASE_URL_FALLBACK") or os.environ.get("DATABASE_URL")
    if not url:
        print(json.dumps({"error": "no url"}))
        return
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    host = url.split("@")[-1] if "@" in url else url
    engine = create_engine(url)
    out: dict = {"host": host}

    with engine.connect() as c:
        out["counts"] = {
            "payslip": c.execute(text("SELECT COUNT(*) FROM payroll.pay_payslip")).scalar(),
            "run_line": c.execute(text("SELECT COUNT(*) FROM payroll.pay_payroll_run_line")).scalar(),
            "run": c.execute(text("SELECT COUNT(*) FROM payroll.pay_payroll_run")).scalar(),
        }

        slip = c.execute(
            text(
                """
                SELECT
                  p.document_number, p.employee_id, p.gross_salary, p.total_deductions, p.net_salary,
                  p.status, p.payslip_json,
                  l.paid_days, l.lop_days, l.period_days, l.gross_earnings, l.net_pay,
                  l.component_breakdown_json, l.day_summary_json,
                  per.period_code, per.start_date,
                  e.employee_code, e.first_name, e.last_name, e.date_of_joining
                FROM payroll.pay_payslip p
                JOIN payroll.pay_payroll_run_line l ON l.id = p.payroll_run_line_id
                JOIN payroll.pay_payroll_period per ON per.id = p.payroll_period_id
                JOIN master.master_employee e ON e.id = p.employee_id
                WHERE p.document_number = :code
                   OR e.employee_code = 'CDPL5379'
                   OR (e.first_name ILIKE 'Swati' AND e.last_name ILIKE '%Dimri%')
                ORDER BY p.document_number
                LIMIT 20
                """
            ),
            {"code": "PSL-000094"},
        ).mappings().all()
        out["swati_or_094"] = []
        for r in slip:
            d = decimate(dict(r))
            pj = d.pop("payslip_json", None) or {}
            bd = d.pop("component_breakdown_json", None) or {}
            day = d.pop("day_summary_json", None) or {}
            out["swati_or_094"].append(
                {
                    "core": d,
                    "breakdown_subset": {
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
                            "pf_employer_edli",
                            "pf_employer_admin",
                        )
                    },
                    "day_summary_keys": sorted(day.keys()) if isinstance(day, dict) else type(day).__name__,
                    "fy_summary": pj.get("fy_summary") if isinstance(pj, dict) else None,
                    "pj_earnings": pj.get("earnings") if isinstance(pj, dict) else None,
                    "pj_deductions": pj.get("deductions") if isinstance(pj, dict) else None,
                }
            )

        # All Dec slips with LOP vs proration
        peers = c.execute(
            text(
                """
                SELECT
                  p.document_number, e.employee_code,
                  p.gross_salary, p.total_deductions, p.net_salary,
                  l.paid_days, l.lop_days, l.period_days,
                  l.component_breakdown_json
                FROM payroll.pay_payslip p
                JOIN payroll.pay_payroll_run_line l ON l.id = p.payroll_run_line_id
                JOIN payroll.pay_payroll_period per ON per.id = p.payroll_period_id
                JOIN master.master_employee e ON e.id = p.employee_id
                WHERE per.start_date >= DATE '2026-12-01'
                  AND per.start_date < DATE '2027-01-01'
                  AND p.status IN ('generated','issued')
                ORDER BY p.document_number
                """
            )
        ).mappings().all()

        flags = []
        pf_odd = []
        pf_ok = 0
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
            pf_wage = money(bd.get("pf_wage") or bd.get("epf_wage")) if isinstance(bd, dict) else 0
            pf_ee = money(bd.get("pf_employee")) if isinstance(bd, dict) else 0

            if pf_wage > 0:
                expected = round(min(pf_wage, 25000) * 0.12)
                if pf_wage > 25000 + 1:
                    pf_odd.append({"code": d["document_number"], "pf_wage": pf_wage, "issue": "above_ceiling"})
                elif abs(pf_ee - expected) <= 1:
                    pf_ok += 1
                else:
                    pf_odd.append(
                        {
                            "code": d["document_number"],
                            "pf_wage": pf_wage,
                            "pf_ee": pf_ee,
                            "expected": expected,
                        }
                    )

            if lop <= 0 or paid >= period - 0.01:
                continue
            issue = "check"
            if b_prorated is False or (b_paid is not None and abs(b_paid - period) < 0.01):
                issue = "calc_full_despite_lop"
            elif b_prorated is True and b_paid is not None and abs(b_paid - paid) < 0.01:
                # Detect if gross equals unprorated structure: compare gross vs b_gross and factor
                issue = "ok_prorated"
                if b_gross and abs(b_gross - gross) < 1 and paid < period - 0.01:
                    # both stored gross match; if prorated flag true, amounts should already be scaled
                    implied_full = gross / (paid / period)
                    # if line gross == breakdown gross and prorated, OK
                    issue = "ok_prorated"
            flags.append(
                {
                    "code": d["document_number"],
                    "emp": d["employee_code"],
                    "lop": lop,
                    "paid": paid,
                    "period": period,
                    "gross": gross,
                    "b_paid": b_paid,
                    "b_prorated": b_prorated,
                    "b_gross": b_gross,
                    "implied_full": round(gross / (paid / period), 2) if paid and period else None,
                    "issue": issue,
                }
            )

        # YTD completeness: employees with join before Dec who have only 1 slip in Aug-Dec
        ytd_thin = c.execute(
            text(
                """
                WITH slips AS (
                  SELECT p.employee_id, e.employee_code, e.date_of_joining,
                         COUNT(*) AS slip_count,
                         MIN(per.start_date) AS first_period,
                         MAX(per.start_date) AS last_period,
                         SUM(p.gross_salary) AS ytd_gross
                  FROM payroll.pay_payslip p
                  JOIN payroll.pay_payroll_period per ON per.id = p.payroll_period_id
                  JOIN master.master_employee e ON e.id = p.employee_id
                  WHERE per.start_date >= DATE '2026-08-01'
                    AND per.start_date < DATE '2027-01-01'
                    AND p.status IN ('generated','issued')
                    AND e.date_of_joining IS NOT NULL
                    AND e.date_of_joining < DATE '2026-12-01'
                  GROUP BY p.employee_id, e.employee_code, e.date_of_joining
                )
                SELECT employee_code, date_of_joining, slip_count, first_period, last_period, ytd_gross
                FROM slips
                WHERE slip_count = 1
                ORDER BY employee_code
                LIMIT 50
                """
            )
        ).mappings().all()

        out["dec"] = {
            "count": len(peers),
            "lop_short_pay": len(flags),
            "flag_counts": {},
            "flags_sample": flags[:30],
            "pf_ok": pf_ok,
            "pf_odd": pf_odd[:20],
        }
        counts: dict[str, int] = {}
        for f in flags:
            counts[f["issue"]] = counts.get(f["issue"], 0) + 1
        out["dec"]["flag_counts"] = counts
        out["ytd_only_one_slip_joined_before_dec"] = [decimate(dict(r)) for r in ytd_thin]
        out["ytd_only_one_slip_count"] = len(ytd_thin)

    path = ROOT / ".tmp" / "audit_fallback_out.json"
    path.write_text(json.dumps(out, default=str, indent=2), encoding="utf-8")
    print(f"wrote {path}")
    print(json.dumps({k: out[k] for k in ("host", "counts", "dec", "ytd_only_one_slip_count")}, indent=2, default=str))
    print("--- swati ---")
    print(json.dumps(out.get("swati_or_094"), indent=2, default=str)[:5000])
    print("--- ytd thin sample ---")
    print(json.dumps(out.get("ytd_only_one_slip_joined_before_dec", [])[:15], indent=2, default=str))


if __name__ == "__main__":
    main()
