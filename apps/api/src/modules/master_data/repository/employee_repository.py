"""Employee repository."""

from datetime import date
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.domain.entities import EmployeeEntity
from modules.master_data.models.employee import MasterEmployee
from modules.master_data.repository.base import MasterScopedRepository, utcnow


class EmployeeRepository(MasterScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def list_employees(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        branch_id: UUID | None = None,
    ) -> list[EmployeeEntity]:
        stmt = select(MasterEmployee)
        stmt = self.apply_master_filter(stmt, MasterEmployee, ctx, branch_scoped=True)
        if company_id:
            stmt = stmt.where(MasterEmployee.company_id == company_id)
        if branch_id:
            stmt = stmt.where(MasterEmployee.branch_id == branch_id)
        return [self._to_entity(r) for r in self.db.scalars(stmt).all()]

    def get_by_id(self, ctx: TenantContext, employee_id: UUID) -> EmployeeEntity | None:
        stmt = select(MasterEmployee).where(
            MasterEmployee.id == employee_id,
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.is_deleted.is_(False),
        )
        row = self.db.scalar(stmt)
        return self._to_entity(row) if row else None

    def get_by_user_id(self, ctx: TenantContext, user_id: UUID) -> EmployeeEntity | None:
        stmt = select(MasterEmployee).where(
            MasterEmployee.user_id == user_id,
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.is_deleted.is_(False),
        )
        row = self.db.scalar(stmt)
        return self._to_entity(row) if row else None

    def get_by_code(
        self, ctx: TenantContext, company_id: UUID, employee_code: str
    ) -> MasterEmployee | None:
        code = (employee_code or "").strip()
        if not code:
            return None
        stmt = select(MasterEmployee).where(
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.company_id == company_id,
            MasterEmployee.is_deleted.is_(False),
        )
        # Exact first, then case-insensitive (K40 user ids often match employee_code).
        row = self.db.scalar(stmt.where(MasterEmployee.employee_code == code))
        if row is not None:
            return row
        # Machine codes sometimes include spaces ("CT 5156").
        compact = "".join(code.split())
        if compact != code:
            row = self.db.scalar(stmt.where(MasterEmployee.employee_code.ilike(compact)))
            if row is not None:
                return row
        return self.db.scalar(
            stmt.where(MasterEmployee.employee_code.ilike(code))
        )

    def find_by_code_digits(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None,
        digit_key: str,
        limit: int = 25,
    ) -> list[MasterEmployee]:
        """Match Emp IDs by numeric suffix (CDPL5356 ↔ CT5356)."""
        dig = (digit_key or "").strip()
        if not dig:
            return []
        # Compare digit-only forms, ignoring leading zeros.
        code_digits = func.regexp_replace(MasterEmployee.employee_code, r"\D", "", "g")
        norm_code = func.nullif(func.ltrim(code_digits, "0"), "")
        stmt = select(MasterEmployee).where(
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.is_deleted.is_(False),
            norm_code == dig,
        )
        if company_id is not None:
            stmt = stmt.where(MasterEmployee.company_id == company_id)
        stmt = stmt.order_by(MasterEmployee.employee_code.asc()).limit(max(1, min(limit, 50)))
        return list(self.db.scalars(stmt).all())

    def find_by_exact_code(
        self,
        ctx: TenantContext,
        employee_code: str,
        *,
        company_id: UUID | None = None,
        limit: int = 10,
    ) -> list[MasterEmployee]:
        """Exact / case-insensitive employee_code match (optional company scope)."""
        code = (employee_code or "").strip()
        if not code:
            return []
        compact = "".join(code.split())
        stmt = select(MasterEmployee).where(
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.is_deleted.is_(False),
        )
        if company_id is not None:
            stmt = stmt.where(MasterEmployee.company_id == company_id)
        # Prefer exact, then compact/ilike.
        rows = list(
            self.db.scalars(
                stmt.where(MasterEmployee.employee_code == code).limit(max(1, min(limit, 25)))
            ).all()
        )
        if rows:
            return rows
        if compact and compact != code:
            rows = list(
                self.db.scalars(
                    stmt.where(MasterEmployee.employee_code.ilike(compact)).limit(
                        max(1, min(limit, 25))
                    )
                ).all()
            )
            if rows:
                return rows
        return list(
            self.db.scalars(
                stmt.where(MasterEmployee.employee_code.ilike(code)).limit(max(1, min(limit, 25)))
            ).all()
        )

    def create(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        branch_id: UUID,
        department_id: UUID,
        employee_code: str,
        first_name: str,
        last_name: str,
        email: str,
        mobile: str,
        designation: str,
        date_of_joining: date,
        reporting_manager_id: UUID | None = None,
        date_of_leaving: date | None = None,
        user_id: UUID | None = None,
        status: str = "draft",
    ) -> EmployeeEntity:
        row = MasterEmployee(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=company_id,
            branch_id=branch_id,
            department_id=department_id,
            employee_code=employee_code,
            first_name=first_name,
            last_name=last_name,
            email=email,
            mobile=mobile,
            designation=designation,
            date_of_joining=date_of_joining,
            reporting_manager_id=reporting_manager_id,
            date_of_leaving=date_of_leaving,
            user_id=user_id,
            status=status,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self.db.add(row)
        self.db.flush()
        return self._to_entity(row)

    def update(
        self, ctx: TenantContext, employee_id: UUID, **fields: object
    ) -> EmployeeEntity | None:
        stmt = select(MasterEmployee).where(
            MasterEmployee.id == employee_id,
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.is_deleted.is_(False),
        )
        row = self.db.scalar(stmt)
        if row is None:
            return None
        for key, value in fields.items():
            if hasattr(row, key) and value is not None:
                setattr(row, key, value)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version += 1
        self.db.flush()
        return self._to_entity(row)

    def soft_delete(self, ctx: TenantContext, employee_id: UUID) -> bool:
        stmt = select(MasterEmployee).where(
            MasterEmployee.id == employee_id,
            MasterEmployee.tenant_id == ctx.tenant_id,
        )
        row = self.db.scalar(stmt)
        if row is None or row.is_deleted:
            return False
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        self.db.flush()
        return True

    @staticmethod
    def _to_entity(row: MasterEmployee) -> EmployeeEntity:
        return EmployeeEntity(
            id=row.id,
            tenant_id=row.tenant_id,
            company_id=row.company_id,
            branch_id=row.branch_id,
            department_id=row.department_id,
            employee_code=row.employee_code,
            first_name=row.first_name,
            last_name=row.last_name,
            email=row.email,
            mobile=row.mobile,
            designation=row.designation,
            date_of_joining=row.date_of_joining,
            reporting_manager_id=row.reporting_manager_id,
            date_of_leaving=row.date_of_leaving,
            user_id=row.user_id,
            is_hiring_manager=bool(getattr(row, "is_hiring_manager", False)),
            is_manager=bool(getattr(row, "is_manager", False)),
            is_recruiter=bool(getattr(row, "is_recruiter", False)),
            is_hr=bool(getattr(row, "is_hr", False)),
            status=row.status,
            version=row.version,
            is_deleted=row.is_deleted,
        )
