"""One-shot: provision CL/SL on Cache companies and import leave-balance CSV."""

from __future__ import annotations

import csv
import sys
from decimal import Decimal
from pathlib import Path
from uuid import UUID

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

# apps/api as cwd; PYTHONPATH=src
from core.config import settings
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models import HrLeaveType
from modules.hr.service.leave_service import LeaveBalanceService
from modules.organization.models.company import OrgCompany

CSV_CANDIDATES = [
    Path(r"C:\Users\anil2\Downloads\leave-balance-import-ready-CL-SL-only.csv"),
    Path(__file__).resolve().parents[3] / "var" / "leave-balance-import-ready-CL-SL-only.csv",
]

TARGET_COMPANY_CODES = ("CACHETECH", "DEMOCO")
STANDARD = {
    "CL": {
        "leave_type_name": "Casual Leave",
        "max_days_per_year": Decimal("12"),
        "monthly_credit_days": Decimal("1"),
        "is_paid": True,
    },
    "SL": {
        "leave_type_name": "Sick Leave",
        "max_days_per_year": Decimal("5"),
        "monthly_credit_days": Decimal("0"),
        "is_paid": True,
    },
}


def main() -> int:
    csv_path = next((p for p in CSV_CANDIDATES if p.is_file()), None)
    if csv_path is None:
        print("CSV not found:", CSV_CANDIDATES, file=sys.stderr)
        return 1

    engine = create_engine(settings.database_url, connect_args={"connect_timeout": 10})
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    db: Session = SessionLocal()

    try:
        from modules.foundation.models.security import SecUser

        admin_row = db.scalar(
            select(SecUser).where(
                SecUser.email == "admin@iconnectplus.com",
                SecUser.is_deleted.is_(False),
            )
        )
        if admin_row is None:
            print("Admin user not found", file=sys.stderr)
            return 1

        tenant_id = admin_row.tenant_id
        ctx = TenantContext(
            tenant_id=tenant_id,
            user_id=admin_row.id,
            user_type="super_admin",
        )

        companies = list(
            db.scalars(
                select(OrgCompany).where(
                    OrgCompany.tenant_id == tenant_id,
                    OrgCompany.is_deleted.is_(False),
                    OrgCompany.company_code.in_(TARGET_COMPANY_CODES),
                )
            ).all()
        )
        if not companies:
            print("Target companies not found", file=sys.stderr)
            return 1

        # Clone templates from any company that already has CL/SL (e.g. Vyuha).
        templates: dict[str, HrLeaveType] = {}
        for lt in db.scalars(
            select(HrLeaveType).where(
                HrLeaveType.tenant_id == tenant_id,
                HrLeaveType.is_deleted.is_(False),
                HrLeaveType.leave_type_code.in_(("CL", "SL")),
            )
        ).all():
            templates[lt.leave_type_code.upper()] = lt

        created_types = 0
        for company in companies:
            existing = {
                str(lt.leave_type_code).upper(): lt
                for lt in db.scalars(
                    select(HrLeaveType).where(
                        HrLeaveType.tenant_id == tenant_id,
                        HrLeaveType.company_id == company.id,
                        HrLeaveType.is_deleted.is_(False),
                    )
                ).all()
            }
            for code, defaults in STANDARD.items():
                if code in existing:
                    continue
                tmpl = templates.get(code)
                fields = {
                    "company_id": company.id,
                    "leave_type_code": code,
                    "status": "active",
                    "requires_attachment": False,
                    "carry_forward_allowed": False,
                    "encashment_allowed": False,
                    "sandwich_rule_enabled": False,
                    "leave_cycle_start_day": 1,
                    **defaults,
                }
                if tmpl is not None:
                    fields.update(
                        {
                            "leave_type_name": tmpl.leave_type_name,
                            "is_paid": bool(tmpl.is_paid),
                            "max_days_per_year": tmpl.max_days_per_year,
                            "monthly_credit_days": tmpl.monthly_credit_days,
                            "requires_attachment": bool(tmpl.requires_attachment),
                            "carry_forward_allowed": bool(tmpl.carry_forward_allowed),
                            "max_carry_forward_days": tmpl.max_carry_forward_days,
                            "encashment_allowed": bool(tmpl.encashment_allowed),
                            "sandwich_rule_enabled": bool(tmpl.sandwich_rule_enabled),
                            "leave_cycle_start_day": int(tmpl.leave_cycle_start_day or 1),
                        }
                    )
                row = HrLeaveType(
                    tenant_id=tenant_id,
                    created_by=admin_row.id,
                    updated_by=admin_row.id,
                    **fields,
                )
                db.add(row)
                created_types += 1
                print(f"Created {code} on {company.company_code} ({company.company_name})")

        db.flush()

        rows: list[dict] = []
        with csv_path.open(newline="", encoding="utf-8-sig") as f:
            for raw in csv.DictReader(f):
                rows.append(
                    {
                        "employee_code": (raw.get("employee_code") or "").strip(),
                        "leave_type_code": (raw.get("leave_type_code") or "").strip().upper(),
                        "remaining": raw.get("remaining"),
                        "used": raw.get("used") or 0,
                        "balance_year": raw.get("balance_year") or 2026,
                    }
                )

        result = LeaveBalanceService(db).import_rows(ctx, rows)
        db.commit()
        print(
            f"Import from {csv_path.name}: created={result['created']} "
            f"updated={result['updated']} skipped={result['skipped']} "
            f"leave_types_created={created_types}"
        )
        if result.get("warnings"):
            print("warnings sample:", result["warnings"][:5])
        if result.get("errors"):
            print("errors sample:", result["errors"][:10])
            return 2 if result["created"] == 0 and result["updated"] == 0 else 0
        return 0
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        print("FAILED:", exc, file=sys.stderr)
        raise
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
