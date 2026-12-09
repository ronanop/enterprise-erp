"""CRM OEM partner master service."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import AppException, ConflictException, NotFoundException
from modules.crm.domain.enums import CrmEntityType
from modules.crm.models.oem import CrmOem
from modules.crm.repository.oem_repository import OemRepository
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.crm.service.document_number_service import DocumentNumberService
from modules.foundation.domain.value_objects import TenantContext


class OemService:
    def __init__(self, db: Session) -> None:
        self._repo = OemRepository(db)
        self._scope = CrmScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._admin = CrmModuleAdminService(db)

    def list(
        self, ctx: TenantContext, company_id: UUID | None = None, *, active_only: bool = False
    ):
        # OEM Settings is a tenant master list — default to all companies in scope.
        cid = self._scope.resolve_list_company_id(ctx, company_id) if company_id else None
        return self._repo.list_oems(ctx, cid, active_only=active_only)

    def list_active_names(self, ctx: TenantContext, company_id: UUID | None = None) -> list[str]:
        """Distinct active OEM names for lead dropdowns (tenant master list)."""
        # Master OEM list is shared across org companies — ignore company pin.
        _ = company_id
        rows = self.list(ctx, None, active_only=True)
        seen: set[str] = set()
        names: list[str] = []
        for row in rows:
            name = (row.oem_name or "").strip()
            if not name:
                continue
            key = name.lower()
            if key in seen:
                continue
            seen.add(key)
            names.append(name)
        return names

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("OEM not found")
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        self._admin.ensure_admin(ctx)
        cid = self._scope.resolve_company_id(ctx, company_id)
        name = (fields.get("oem_name") or "").strip()
        if not name:
            raise AppException("OEM name is required")
        fields["oem_name"] = name
        # Tenant-wide uniqueness so the lead dropdown stays duplicate-free.
        existing = self._repo.find_by_name(ctx, None, name)
        if existing is not None:
            raise ConflictException(f"OEM '{name}' already exists")
        if not fields.get("oem_code"):
            fields["oem_code"] = self._numbers.generate(CrmEntityType.OEM, cid, CrmOem, "oem_code")
        fields.setdefault("status", "active")
        for key in ("contact_person", "contact_number", "contact_email"):
            if key in fields and isinstance(fields[key], str):
                fields[key] = fields[key].strip() or None
        return self._repo.create(ctx, company_id=cid, **fields)

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self._admin.ensure_admin(ctx)
        if "oem_name" in fields and fields["oem_name"] is not None:
            fields["oem_name"] = str(fields["oem_name"]).strip()
            if not fields["oem_name"]:
                raise AppException("OEM name is required")
            row = self._repo.get(ctx, row_id)
            if row is None:
                raise NotFoundException("OEM not found")
            duplicate = self._repo.find_by_name(ctx, None, fields["oem_name"])
            if duplicate is not None and duplicate.id != row_id:
                raise ConflictException(f"OEM '{fields['oem_name']}' already exists")
        if "status" in fields and fields["status"] is not None:
            status = str(fields["status"]).strip().lower()
            if status not in ("active", "inactive"):
                raise AppException("OEM status must be active or inactive")
            fields["status"] = status
        for key in ("contact_person", "contact_number", "contact_email"):
            if key in fields and isinstance(fields[key], str):
                fields[key] = fields[key].strip() or None
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("OEM not found")
        return row

    def soft_delete(self, ctx: TenantContext, row_id: UUID) -> None:
        self._admin.ensure_admin(ctx)
        if not self._repo.soft_delete(ctx, row_id):
            raise NotFoundException("OEM not found")

    def seed_stock(
        self, ctx: TenantContext, names: list[str], company_id: UUID | None = None
    ) -> dict:
        """Import OEM names for CRM admin (skips case-insensitive duplicates)."""
        self._admin.ensure_admin(ctx)
        cid = self._scope.resolve_company_id(ctx, company_id)
        created = 0
        skipped = 0
        for raw in names:
            name = (raw or "").strip()
            if not name:
                continue
            if self._repo.find_by_name(ctx, None, name) is not None:
                skipped += 1
                continue
            code = self._numbers.generate(CrmEntityType.OEM, cid, CrmOem, "oem_code")
            self._repo.create(
                ctx,
                company_id=cid,
                oem_code=code,
                oem_name=name,
                status="active",
            )
            created += 1
        return {"created": created, "skipped": skipped}
