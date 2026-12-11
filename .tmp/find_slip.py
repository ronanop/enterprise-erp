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
    engine = create_engine(url)
    out = {}
    with engine.connect() as c:
        out["latest"] = [
            {"document_number": r[0], "status": r[1]}
            for r in c.execute(
                text(
                    "SELECT document_number, status FROM payroll.pay_payslip ORDER BY created_at DESC NULLS LAST LIMIT 40"
                )
            )
        ]
        out["like094"] = [
            r[0]
            for r in c.execute(
                text("SELECT document_number FROM payroll.pay_payslip WHERE document_number ILIKE :q LIMIT 20"),
                {"q": "%094%"},
            )
        ]
        # discover employee columns
        cols = [
            r[0]
            for r in c.execute(
                text(
                    """
                    SELECT column_name FROM information_schema.columns
                    WHERE table_schema='master' AND table_name='master_employee'
                    ORDER BY ordinal_position
                    """
                )
            )
        ]
        out["employee_columns"] = cols
        name_col = "full_name" if "full_name" in cols else ("employee_name" if "employee_name" in cols else None)
        code_col = "employee_code" if "employee_code" in cols else ("code" if "code" in cols else None)
        if name_col and code_col:
            sql = f"""
                SELECT e.{code_col}, e.{name_col}, p.document_number, p.gross_salary, p.net_salary
                FROM payroll.pay_payslip p
                JOIN master.master_employee e ON e.id = p.employee_id
                WHERE e.{code_col} ILIKE :c OR e.{name_col} ILIKE :n
                ORDER BY p.document_number
                LIMIT 30
            """
            out["emp_hits"] = [
                {
                    "code": r[0],
                    "name": r[1],
                    "slip": r[2],
                    "gross": float(r[3] or 0),
                    "net": float(r[4] or 0),
                }
                for r in c.execute(text(sql), {"c": "%5379%", "n": "%Swati%Katyal%"})
            ]
            out["dimri"] = [
                {
                    "code": r[0],
                    "name": r[1],
                    "slip": r[2],
                    "gross": float(r[3] or 0),
                    "net": float(r[4] or 0),
                }
                for r in c.execute(
                    text(sql),
                    {"c": "%CDPL%", "n": "%Dimri%"},
                )
            ]
    print(json.dumps(out, default=str, indent=2))


if __name__ == "__main__":
    main()
