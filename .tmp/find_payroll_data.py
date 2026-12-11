from __future__ import annotations

import json
import os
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


def main() -> None:
    load_env()
    url = (
        os.environ.get("DATABASE_URL")
        or os.environ.get("SQLALCHEMY_DATABASE_URI")
        or os.environ.get("POSTGRES_URL")
        or os.environ.get("DB_URL")
    )
    if url and url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    # mask host only
    host = url.split("@")[-1].split("/")[0] if url and "@" in url else "?"
    engine = create_engine(url)
    out = {"db_host_db": host}
    with engine.connect() as c:
        for label, sql in [
            ("payslip_count", "SELECT COUNT(*) FROM payroll.pay_payslip"),
            ("run_line_count", "SELECT COUNT(*) FROM payroll.pay_payroll_run_line"),
            ("run_count", "SELECT COUNT(*) FROM payroll.pay_payroll_run"),
            ("period_count", "SELECT COUNT(*) FROM payroll.pay_payroll_period"),
            ("employee_swati", """
                SELECT employee_code, first_name, last_name, date_of_joining, id
                FROM master.master_employee
                WHERE employee_code ILIKE '%5379%'
                   OR (first_name ILIKE '%Swati%' AND last_name ILIKE '%Dimri%')
                   OR last_name ILIKE '%Dimri%'
                LIMIT 20
            """),
        ]:
            try:
                rows = c.execute(text(sql)).fetchall()
                out[label] = [list(r) for r in rows]
            except Exception as exc:
                out[label] = f"ERR {exc}"

        # periods
        try:
            out["periods"] = [
                {"code": r[0], "start": str(r[1]), "end": str(r[2])}
                for r in c.execute(
                    text(
                        "SELECT period_code, start_date, end_date FROM payroll.pay_payroll_period ORDER BY start_date DESC LIMIT 12"
                    )
                )
            ]
        except Exception as exc:
            out["periods"] = str(exc)

        # sample run lines Dec-ish
        try:
            out["dec_lines"] = [
                {
                    "emp": str(r[0]),
                    "paid": float(r[1] or 0),
                    "lop": float(r[2] or 0),
                    "period": float(r[3] or 0),
                    "gross": float(r[4] or 0),
                    "net": float(r[5] or 0),
                    "pf": (r[6] or {}).get("pf_employee") if isinstance(r[6], dict) else None,
                    "prorated": (r[6] or {}).get("prorated") if isinstance(r[6], dict) else None,
                    "b_paid": (r[6] or {}).get("paid_days") if isinstance(r[6], dict) else None,
                }
                for r in c.execute(
                    text(
                        """
                        SELECT l.employee_id, l.paid_days, l.lop_days, l.period_days,
                               l.gross_earnings, l.net_pay, l.component_breakdown_json
                        FROM payroll.pay_payroll_run_line l
                        JOIN payroll.pay_payroll_run r ON r.id = l.payroll_run_id
                        JOIN payroll.pay_payroll_period per ON per.id = r.payroll_period_id
                        WHERE per.start_date >= DATE '2026-12-01' AND per.start_date < DATE '2027-01-01'
                        ORDER BY l.gross_earnings DESC
                        LIMIT 30
                        """
                    )
                )
            ]
        except Exception as exc:
            out["dec_lines"] = str(exc)

        # find swati line
        try:
            emp = c.execute(
                text(
                    """
                    SELECT id, employee_code, first_name, last_name, date_of_joining
                    FROM master.master_employee
                    WHERE employee_code = 'CDPL5379'
                       OR (first_name ILIKE '%Swati%' AND last_name ILIKE '%Katyal%')
                    LIMIT 5
                    """
                )
            ).fetchall()
            out["swati_emp"] = [list(r) for r in emp]
            if emp:
                eid = emp[0][0]
                out["swati_lines"] = [
                    {
                        "period": r[0],
                        "paid": float(r[1] or 0),
                        "lop": float(r[2] or 0),
                        "period_days": float(r[3] or 0),
                        "gross": float(r[4] or 0),
                        "ded": float(r[5] or 0),
                        "net": float(r[6] or 0),
                        "breakdown": r[7],
                        "day_summary": r[8],
                    }
                    for r in c.execute(
                        text(
                            """
                            SELECT per.period_code, l.paid_days, l.lop_days, l.period_days,
                                   l.gross_earnings, l.total_deductions, l.net_pay,
                                   l.component_breakdown_json, l.day_summary_json
                            FROM payroll.pay_payroll_run_line l
                            JOIN payroll.pay_payroll_run r ON r.id = l.payroll_run_id
                            JOIN payroll.pay_payroll_period per ON per.id = r.payroll_period_id
                            WHERE l.employee_id = :eid
                            ORDER BY per.start_date
                            """
                        ),
                        {"eid": eid},
                    )
                ]
                out["swati_slips"] = [
                    {"doc": r[0], "gross": float(r[1] or 0), "net": float(r[2] or 0), "status": r[3]}
                    for r in c.execute(
                        text(
                            """
                            SELECT document_number, gross_salary, net_salary, status
                            FROM payroll.pay_payslip WHERE employee_id = :eid
                            ORDER BY document_number
                            """
                        ),
                        {"eid": eid},
                    )
                ]
        except Exception as exc:
            out["swati_err"] = str(exc)

    Path(ROOT / ".tmp" / "find_payroll_out.json").write_text(
        json.dumps(out, default=str, indent=2), encoding="utf-8"
    )
    print("wrote .tmp/find_payroll_out.json")
    print(json.dumps({k: out[k] for k in out if k != "dec_lines"}, default=str, indent=2)[:4000])
    print("--- dec_lines sample ---")
    print(json.dumps(out.get("dec_lines", [])[:8], default=str, indent=2))


if __name__ == "__main__":
    main()
