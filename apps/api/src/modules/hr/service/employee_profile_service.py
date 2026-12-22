"""Employee profile application service."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.hr.adapters.master_data_port import HrMasterDataAdapter
from modules.hr.domain.kyc_validators import normalize_kyc_fields
from modules.hr.repository.employee_profile_repository import EmployeeProfileRepository
from modules.hr.schemas import EmployeeProfileResponse
from modules.hr.service.engines import EmployeeProfileEngine
from modules.hr.service.hr_scope_validator import HrScopeValidator
from modules.master_data.published import EmployeeRead


class EmployeeProfileService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = EmployeeProfileRepository(db)
        self._scope = HrScopeValidator(db)
        self._engine = EmployeeProfileEngine()
        self._master = HrMasterDataAdapter(db)
        self._audit = PlatformAuditFacade(db)

    def _apply_employee(self, payload: EmployeeProfileResponse, emp) -> EmployeeProfileResponse:
        if emp is None:
            return payload
        payload.employee_code = emp.employee_code
        payload.first_name = emp.first_name
        payload.last_name = emp.last_name
        payload.employee_name = f"{emp.first_name} {emp.last_name}".strip()
        payload.email = emp.email
        payload.designation = emp.designation
        return payload

    def _enrich(self, row) -> EmployeeProfileResponse:
        emp = self._db.scalar(
            select(EmployeeRead).where(
                EmployeeRead.id == row.employee_id,
                EmployeeRead.is_deleted.is_(False),
            )
        )
        return self._apply_employee(EmployeeProfileResponse.model_validate(row), emp)

    def _enrich_many(self, rows: list) -> list[EmployeeProfileResponse]:
        if not rows:
            return []
        emp_ids = {row.employee_id for row in rows if getattr(row, "employee_id", None)}
        employees = {
            emp.id: emp
            for emp in self._db.scalars(
                select(EmployeeRead).where(
                    EmployeeRead.id.in_(list(emp_ids)),
                    EmployeeRead.is_deleted.is_(False),
                )
            ).all()
        } if emp_ids else {}
        return [
            self._apply_employee(
                EmployeeProfileResponse.model_validate(row),
                employees.get(row.employee_id),
            )
            for row in rows
        ]

    def list(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        offset: int | None = None,
        limit: int | None = None,
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._enrich_many(self._repo.list_rows(ctx, cid, offset=offset, limit=limit))

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Employee profile not found")
        return self._enrich(row)

    def get_by_employee_id(self, ctx: TenantContext, employee_id: UUID):
        row = self._repo.get_by_employee_id(ctx, employee_id)
        if row is None:
            raise NotFoundException("Employee profile not found")
        return self._enrich(row)

    def find_by_employee_id(self, ctx: TenantContext, employee_id: UUID):
        """Return enriched profile or None (no exception) for list?employee_id= lookups."""
        row = self._repo.get_by_employee_id(ctx, employee_id)
        return self._enrich(row) if row is not None else None

    def get_orm_by_employee_id(self, ctx: TenantContext, employee_id: UUID):
        row = self._repo.get_by_employee_id(ctx, employee_id)
        if row is None:
            raise NotFoundException("Employee profile not found")
        return row

    def create(
        self,
        ctx: TenantContext,
        *,
        branch_id: UUID,
        employee_id: UUID,
        company_id: UUID | None = None,
        **fields,
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        self._master.get_employee(ctx, employee_id)
        fields = normalize_kyc_fields(fields)
        row = self._repo.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            employee_id=employee_id,
            **fields,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_employee_profile",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return self._enrich(row)

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        orm = self._repo.get(ctx, row_id)
        if orm is None:
            raise NotFoundException("Employee profile not found")
        self._engine.validate_writable(orm)
        fields = normalize_kyc_fields(fields)
        changed_fields = sorted(fields.keys())
        updated = self._repo.update(ctx, row_id, **fields)
        if updated is None:
            raise NotFoundException("Employee profile not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_employee_profile",
            entity_id=updated.id,
            operation="update",
            performed_by=ctx.user_id,
            new_value={"changed_fields": changed_fields},
        )
        return self._enrich(updated)
