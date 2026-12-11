"""Read-only: structure/salary for Nisha + Swati + Dec-relevant masters. No writes."""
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
    url = os.environ.get("DATABASE_URL") or ""
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    eng = create_engine(url)
    codes = ("CDPL5298", "CDPL5379")
    out = {}
    with eng.connect() as c:
        for code in codes:
            emp = c.execute(
                text(
                    """
                    SELECT id, employee_code, first_name, last_name, date_of_joining,
                           company_id, branch_id, designation, status
                    FROM master.master_employee
                    WHERE employee_code = :code AND COALESCE(is_deleted,false)=false
                    LIMIT 5
                    """
                ),
                {"code": code},
            ).mappings().all()
            out[code] = {"employees": [dict(r) for r in emp]}
            for e in emp:
                sal = c.execute(
                    text(
                        """
                        SELECT id, gross_amount, ctc_amount, salary_structure_id, status
                        FROM payroll.pay_employee_salary
                        WHERE employee_id = :eid AND COALESCE(is_deleted,false)=false
                        ORDER BY updated_at DESC NULLS LAST
                        LIMIT 5
                        """
                    ),
                    {"eid": e["id"]},
                ).mappings().all()
                structs = []
                for s in sal:
                    st = None
                    if s["salary_structure_id"]:
                        st = c.execute(
                            text(
                                """
                                SELECT id, structure_code, structure_name, basic_amount, hra_amount,
                                       special_allowance, telephone_allowance, employer_contribution,
                                       gross_ctc, ctc_amount, status
                                FROM payroll.pay_salary_structure
                                WHERE id = :id
                                """
                            ),
                            {"id": s["salary_structure_id"]},
                        ).mappings().first()
                    structs.append({"salary": dict(s), "structure": dict(st) if st else None})
                out[code]["salaries"] = structs
                # location if any
                loc = c.execute(
                    text(
                        """
                        SELECT column_name FROM information_schema.columns
                        WHERE table_schema='master' AND table_name='master_employee'
                          AND column_name ILIKE '%loc%'
                        """
                    )
                ).fetchall()
                out[code]["loc_cols"] = [r[0] for r in loc]

        # any payslips at all recently?
        out["payslip_count"] = c.execute(text("SELECT COUNT(*) FROM payroll.pay_payslip")).scalar()
        out["run_line_count"] = c.execute(text("SELECT COUNT(*) FROM payroll.pay_payroll_run_line")).scalar()

    path = ROOT / ".tmp" / "audit_masters_out.json"
    path.write_text(json.dumps(out, default=str, indent=2), encoding="utf-8")
    print(path.read_text(encoding="utf-8")[:8000])


if __name__ == "__main__":
    main()
