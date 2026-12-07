"""Seed RS5197/5217/5218/5219 as active consultants on TEST + PROD.

No login / role / password — Super Admin People list only.
"""

from __future__ import annotations

import os
import sys
from datetime import date
from pathlib import Path
from uuid import UUID
from urllib.parse import quote_plus, urlparse

ROOT = Path(r"d:\erp-main\enterprise-erp")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")

from sqlalchemy import create_engine, select, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from core.config import settings  # noqa: E402
from modules.foundation.domain.value_objects import TenantContext  # noqa: E402
from modules.hr.service.employment_service import EmploymentService  # noqa: E402
from modules.master_data.service.employee_service import EmployeeService  # noqa: E402
from modules.organization.models.branch import OrgBranch  # noqa: E402
from modules.organization.models.company import OrgCompany  # noqa: E402
from modules.organization.models.hierarchy import OrgDepartment  # noqa: E402
from modules.master_data.models.employee import MasterEmployee  # noqa: E402
from modules.hr.models.employment import HrEmployment  # noqa: E402

TENANT_ID = UUID("860b11e8-e664-44ad-8996-52b399cf7d47")
SUPER_ADMIN_USER_ID = UUID("0d6307de-dbb2-4d24-ad06-d96a53988862")
JOINING = date(2026, 4, 1)

PEOPLE = [
    {
        "employee_code": "RS5197",
        "first_name": "Vinod",
        "last_name": "Pulyani",
        "email": "Vinod@cachedigitech.com",
        "mobile": "9000005197",
        "company_code": "DEMOCO",
    },
    {
        "employee_code": "RS5217",
        "first_name": "Geetanjali",
        "last_name": "S Kumar",
        "email": "geetanjali@cachedigitech.com",
        "mobile": "9000005217",
        "company_code": "DEMOCO",
    },
    {
        "employee_code": "RS5218",
        "first_name": "Naval",
        "last_name": "Kumar",
        "email": "Naval@cachedigitech.com",
        "mobile": "9000005218",
        "company_code": "DEMOCO",
    },
    {
        "employee_code": "RS5219",
        "first_name": "Lata",
        "last_name": "Singh",
        "email": "Lata@Vyuha.AI",
        "mobile": "9000005219",
        # Vyuha email → ENT-001; dept falls back to DEMOCO Technical (existing VPL pattern)
        "company_code": "ENT-001",
    },
]


def _targets() -> dict[str, str]:
    u = urlparse(settings.database_url)
    pw = quote_plus(u.password or "")
    user = u.username
    port = u.port or 5432
    return {
        "TEST": settings.database_url,
        "PROD": f"postgresql+psycopg://{user}:{pw}@172.16.200.159:{port}/hrms",
    }


def _ctx() -> TenantContext:
    return TenantContext(
        tenant_id=TENANT_ID,
        user_id=SUPER_ADMIN_USER_ID,
        user_type="super_admin",
        tenant_wide=True,
        all_companies=True,
    )


def _resolve_org(db, company_code: str) -> tuple[UUID, UUID, UUID]:
    company = db.scalar(
        select(OrgCompany).where(
            OrgCompany.company_code == company_code,
            OrgCompany.is_deleted.is_(False),
        )
    )
    if company is None:
        raise RuntimeError(f"company {company_code} missing")

    branch = db.scalar(
        select(OrgBranch)
        .where(
            OrgBranch.company_id == company.id,
            OrgBranch.is_deleted.is_(False),
        )
        .order_by(OrgBranch.created_at.asc())
        .limit(1)
    )
    if branch is None:
        raise RuntimeError(f"no branch for {company_code}")

    dept = db.scalar(
        select(OrgDepartment)
        .where(
            OrgDepartment.company_id == company.id,
            OrgDepartment.is_deleted.is_(False),
        )
        .order_by(OrgDepartment.created_at.asc())
        .limit(1)
    )
    if dept is None:
        # ENT-001 has no own depts — reuse DEMOCO Technical like existing VPL rows.
        democo = db.scalar(
            select(OrgCompany).where(
                OrgCompany.company_code == "DEMOCO",
                OrgCompany.is_deleted.is_(False),
            )
        )
        dept = db.scalar(
            select(OrgDepartment)
            .where(
                OrgDepartment.company_id == democo.id,
                OrgDepartment.department_code == "DEPT-TECHNICAL-DUP-67893e78",
                OrgDepartment.is_deleted.is_(False),
            )
            .limit(1)
        )
        if dept is None:
            dept = db.scalar(
                select(OrgDepartment)
                .where(
                    OrgDepartment.company_id == democo.id,
                    OrgDepartment.is_deleted.is_(False),
                )
                .order_by(OrgDepartment.created_at.asc())
                .limit(1)
            )
    if dept is None:
        raise RuntimeError(f"no department for {company_code}")
    return company.id, branch.id, dept.id


def seed_one(label: str, url: str) -> None:
    print(f"\n==== {label} ====")
    eng = create_engine(url, pool_pre_ping=True, connect_args={"connect_timeout": 10})
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False)
    db = Session()
    ctx = _ctx()
    employees = EmployeeService(db)
    employment = EmploymentService(db)
    try:
        for person in PEOPLE:
            code = person["employee_code"]
            existing = db.scalar(
                select(MasterEmployee).where(
                    MasterEmployee.tenant_id == TENANT_ID,
                    MasterEmployee.employee_code == code,
                    MasterEmployee.is_deleted.is_(False),
                )
            )
            if existing is not None:
                emp_row = db.scalar(
                    select(HrEmployment).where(
                        HrEmployment.employee_id == existing.id,
                        HrEmployment.is_deleted.is_(False),
                    )
                )
                print(
                    f"  SKIP {code} already exists id={existing.id} "
                    f"status={existing.status} employment={emp_row.employment_type if emp_row else None}"
                )
                continue

            company_id, branch_id, department_id = _resolve_org(db, person["company_code"])
            created = employees.create_employee(
                ctx,
                company_id=company_id,
                branch_id=branch_id,
                department_id=department_id,
                employee_code=code,
                first_name=person["first_name"],
                last_name=person["last_name"],
                email=person["email"],
                mobile=person["mobile"],
                designation="Consultant",
                date_of_joining=JOINING,
                status="active",
                hire_source="directory_sync",
                bypass_onboarding=True,
                skip_department_validation=True,
            )
            employment.create(
                ctx,
                branch_id=branch_id,
                employee_id=created.id,
                company_id=company_id,
                employment_type="consultant",
                date_of_joining=JOINING,
                status="active",
                payroll_eligible=False,
                lifecycle_source="manual_seed",
            )
            db.commit()
            print(
                f"  CREATED {code} {person['first_name']} {person['last_name']} "
                f"<{person['email']}> company={person['company_code']} id={created.id}"
            )

        # verify
        for person in PEOPLE:
            code = person["employee_code"]
            row = db.execute(
                text(
                    """
                    SELECT e.employee_code, e.first_name, e.last_name, e.status, e.is_deleted,
                           c.company_code, emp.employment_type, emp.status
                    FROM master.master_employee e
                    JOIN organization.org_company c ON c.id = e.company_id
                    LEFT JOIN hr.hr_employment emp
                      ON emp.employee_id = e.id AND emp.is_deleted = false
                    WHERE e.employee_code = :c AND e.is_deleted = false
                    """
                ),
                {"c": code},
            ).fetchone()
            print(f"  VERIFY {row}")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
        eng.dispose()


def main() -> None:
    for label, url in _targets().items():
        seed_one(label, url)


if __name__ == "__main__":
    main()
