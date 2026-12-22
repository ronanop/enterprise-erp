"""Sales Account (Company) application service.

Product rule #1: Company first - a Lead can ONLY be created from a Company.
``create_lead`` below is therefore the single supported entry point for
creating a sales-process lead; ``LeadService.create`` (used by the legacy
CRM UI) remains untouched for backward compatibility, but the new
``/crm/companies/{id}/leads`` endpoint is the only route wired to sales-lead
creation.
"""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import AppException, ConflictException, ForbiddenException, NotFoundException
from modules.crm.domain.enums import CrmEntityType, LeadStatus
from modules.crm.models import CrmCompany
from modules.crm.repository.company_repository import CompanyRepository
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.crm.service.crm_record_visibility import CrmRecordVisibility
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.crm.service.document_number_service import DocumentNumberService
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from shared.text_safety import assert_safe_plain_text, contains_unsafe_markup, scrub_unsafe_markup

_COMPANY_TEXT_FIELDS = (
    "customer_name",
    "first_name",
    "last_name",
    "customer_email",
    "phone",
    "website",
    "industry",
    "other_industries",
    "portal_id",
    "source",
    "partner_names",
    "rating",
    "customer_id_ext",
    "role",
    "billing_street",
    "billing_city",
    "billing_state",
    "billing_code",
    "billing_country",
    "shipping_street",
    "shipping_city",
    "shipping_state",
    "shipping_code",
    "shipping_country",
    "description",
)


class CompanyService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = CompanyRepository(db)
        self._scope = CrmScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._audit = PlatformAuditFacade(db)
        self._crm_admin = CrmModuleAdminService(db)
        self._visibility = CrmRecordVisibility(db)

    def list(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        scope: str = "mine",
        q: str | None = None,
        filters: list | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        scope_key = (scope or "mine").strip().lower()
        if scope_key not in {"mine", "all"}:
            raise AppException("scope must be 'mine' or 'all'")

        if scope_key == "all":
            # Directory browse: every sales account in scope (Request Access for others).
            rows = self._repo.list_companies(
                ctx, cid, account_ids=None, q=q, filters=filters, offset=offset, limit=limit
            )
        else:
            allowed = self._visibility.company_account_ids_for_user(ctx, cid)
            rows = self._repo.list_companies(
                ctx, cid, account_ids=allowed, q=q, filters=filters, offset=offset, limit=limit
            )

        healed = [self._heal_unsafe_fields(row) for row in rows]
        return self._annotate_access(ctx, healed)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmCompany:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Company account not found")
        self._visibility.ensure_company_access(ctx, row)
        row = self._heal_unsafe_fields(row)
        self._attach_owner_names(ctx, [row])
        return row

    def peek_next_account_number(self, ctx: TenantContext, company_id: UUID | None = None) -> str:
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._numbers.generate(CrmEntityType.COMPANY, cid, CrmCompany, "account_number")

    def create(self, ctx: TenantContext, *, branch_id: UUID, company_id: UUID | None = None, **fields) -> CrmCompany:
        from modules.crm.service.crm_settings_service import CrmSettingsService

        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        code = self._numbers.generate(CrmEntityType.COMPANY, cid, CrmCompany, "account_number")
        fields.setdefault("status", "active")
        if "custom_fields" in fields:
            effective = CrmSettingsService(self._db).get_effective(ctx, require_erp_admin=False)
            fields["custom_fields"] = CrmSettingsService.sanitize_custom_fields(
                effective, "company", fields.get("custom_fields")
            )
        fields = self._assert_safe_fields(fields)
        row = self._repo.create(ctx, company_id=cid, branch_id=branch_id, account_number=code, **fields)
        from modules.crm.service.company_access_service import CompanyAccessService

        CompanyAccessService(self._db).ensure_creator_grant(ctx, row)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="crm_company",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        self._attach_owner_names(ctx, [row])
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmCompany:
        from modules.crm.service.crm_settings_service import CrmSettingsService

        existing = self.get(ctx, row_id)
        if existing.locked:
            raise ConflictException("Company account is locked pending approval")
        if "account_owner_id" in fields:
            next_owner = fields.get("account_owner_id")
            if next_owner != existing.account_owner_id and not self._crm_admin.is_admin(ctx):
                raise ForbiddenException("Only CRM admins can change Account Manager Owner")
        if "custom_fields" in fields:
            effective = CrmSettingsService(self._db).get_effective(ctx, require_erp_admin=False)
            fields["custom_fields"] = CrmSettingsService.sanitize_custom_fields(
                effective, "company", fields.get("custom_fields")
            )
        fields = self._assert_safe_fields(fields)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("Company account not found")
        self._attach_owner_names(ctx, [row])
        return row

    def _attach_owner_names(self, ctx: TenantContext, rows: list[CrmCompany]) -> None:
        """Resolve owner display names in one query (owners may have no CRM login)."""
        from modules.master_data.repository.employee_repository import EmployeeRepository

        ids: set[UUID] = set()
        for row in rows:
            for value in (row.account_owner_id, row.account_ownership_id):
                if value is not None:
                    ids.add(value)
        names = EmployeeRepository(self._db).display_names_by_ids(ctx, ids) if ids else {}
        for row in rows:
            row.account_owner_name = names.get(row.account_owner_id) if row.account_owner_id else None
            row.account_ownership_name = (
                names.get(row.account_ownership_id) if row.account_ownership_id else None
            )

    @staticmethod
    def _assert_safe_fields(fields: dict) -> dict:
        cleaned: dict = {}
        for key, value in fields.items():
            if key in _COMPANY_TEXT_FIELDS and isinstance(value, str):
                try:
                    cleaned[key] = assert_safe_plain_text(value, field=key)
                except ValueError as exc:
                    raise AppException(str(exc)) from exc
            else:
                cleaned[key] = value
        return cleaned

    def _heal_unsafe_fields(self, row: CrmCompany) -> CrmCompany:
        """Persist scrubbed values for legacy XSS payloads so list/API retests stay clean."""
        patched = False
        for key in _COMPANY_TEXT_FIELDS:
            current = getattr(row, key, None)
            if not isinstance(current, str) or not contains_unsafe_markup(current):
                continue
            fallback = (row.account_number or "[invalid]") if key == "customer_name" else "[invalid]"
            setattr(row, key, scrub_unsafe_markup(current, fallback=fallback))
            patched = True
        if patched:
            self._db.flush()
        return row

    def delete(self, ctx: TenantContext, row_id: UUID) -> None:
        self._crm_admin.ensure_admin(ctx)
        existing = self.get(ctx, row_id)
        if existing.locked:
            raise ConflictException("Company account is locked pending approval")
        if not self._repo.soft_delete(ctx, row_id):
            raise NotFoundException("Company account not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="crm_company",
            entity_id=row_id,
            operation="delete",
            performed_by=ctx.user_id,
        )

    def create_lead(self, ctx: TenantContext, company_account_id: UUID, *, branch_id: UUID, **lead_fields):
        """The ONLY supported path to create a sales-process lead (rule #1)."""
        account = self.get(ctx, company_account_id)
        if account.status != "active":
            raise ConflictException("Cannot create a lead for an inactive company account")

        from modules.crm.service.lead_service import LeadService

        # ``lead_fields`` typically comes from a Pydantic ``model_dump()`` so
        # missing values arrive as explicit ``None`` keys - use ``or``
        # fallbacks (not ``setdefault``) so company defaults still apply.
        # Clip to crm_lead varchar limits — Zoho-imported account names/roles can
        # exceed first_name(100) / designation(100) and otherwise raise DataError.
        def _clip(value: object | None, limit: int) -> str | None:
            if value is None:
                return None
            text = str(value).strip()
            if not text:
                return None
            return text if len(text) <= limit else text[:limit]

        lead_fields["first_name"] = _clip(
            lead_fields.get("first_name") or account.first_name or account.customer_name,
            100,
        ) or "Unknown"
        lead_fields["last_name"] = _clip(lead_fields.get("last_name") or account.last_name, 100)
        lead_fields["designation"] = _clip(lead_fields.get("designation") or account.role, 100) or "Other"
        lead_fields["company_name"] = _clip(account.customer_name, 255)
        lead_fields["email"] = _clip(lead_fields.get("email") or account.customer_email, 255)
        lead_fields["mobile"] = _clip(lead_fields.get("mobile") or account.phone, 50) or ""
        lead_fields["industry"] = _clip(lead_fields.get("industry") or account.industry, 100)
        lead_fields["street"] = _clip(lead_fields.get("street") or account.billing_street, 255)
        lead_fields["city"] = _clip(lead_fields.get("city") or account.billing_city, 100)
        lead_fields["state"] = _clip(lead_fields.get("state") or account.billing_state, 100)
        lead_fields["zip"] = _clip(lead_fields.get("zip") or account.billing_code, 30)
        lead_fields["country"] = _clip(lead_fields.get("country") or account.billing_country, 100)
        lead_fields["entity_name"] = _clip(
            lead_fields.get("entity_name") or account.customer_name, 255
        )
        lead_fields["entity_email"] = _clip(
            lead_fields.get("entity_email") or account.customer_email, 255
        )
        lead_fields["entity_contact"] = _clip(
            lead_fields.get("entity_contact") or account.phone, 100
        )
        if lead_fields.get("portal_link") in (None, ""):
            lead_fields["portal_link"] = _clip(getattr(account, "website", None), 500)
        else:
            lead_fields["portal_link"] = _clip(lead_fields.get("portal_link"), 500)
        lead_fields["entity_gst"] = _clip(lead_fields.get("entity_gst"), 30)
        lead_fields["sub_product"] = _clip(lead_fields.get("sub_product"), 100)
        lead_fields["sub_product_other"] = _clip(lead_fields.get("sub_product_other"), 100)
        lead_fields["requirement_type"] = _clip(lead_fields.get("requirement_type"), 100)
        lead_fields["purchase_model"] = _clip(lead_fields.get("purchase_model"), 100)
        lead_fields["project_title"] = _clip(lead_fields.get("project_title"), 255)
        lead_fields["end_customer_name"] = _clip(lead_fields.get("end_customer_name"), 255)
        lead_fields["sale_type"] = _clip(lead_fields.get("sale_type"), 30)
        lead_fields["lead_type"] = _clip(lead_fields.get("lead_type"), 20)
        lead_fields["bid_type"] = _clip(lead_fields.get("bid_type"), 20)
        lead_fields["tender_id"] = _clip(lead_fields.get("tender_id"), 100)
        if lead_fields.get("lead_type") != "RFP":
            lead_fields["bid_type"] = None
            lead_fields["tender_id"] = None
            lead_fields["submission_due_date"] = None
            lead_fields["emd_amount"] = None
        if not lead_fields.get("partner_names") and account.source in ("multi_tier", "partner"):
            lead_fields["partner_names"] = account.partner_names
        if not lead_fields.get("marketing_event_id") and account.source == "event":
            lead_fields["marketing_event_id"] = account.marketing_event_id
        if not lead_fields.get("entity_address"):
            billing_address = ", ".join(
                str(value)
                for value in (
                    account.billing_street,
                    account.billing_city,
                    account.billing_state,
                    account.billing_code,
                    account.billing_country,
                )
                if value
            )
            lead_fields["entity_address"] = billing_address or None
        lead_fields["assigned_date"] = lead_fields.get("assigned_date") or date.today()
        lead_fields["status"] = LeadStatus.NEW.value
        lead_fields["company_account_id"] = company_account_id
        lead_fields["blueprint_state"] = "open"

        oem_name = (lead_fields.get("oem_name") or "").strip()
        if not oem_name:
            raise AppException("OEM name is required")
        lead_fields["oem_name"] = oem_name

        if "custom_fields" in lead_fields:
            from modules.crm.service.crm_settings_service import CrmSettingsService

            effective = CrmSettingsService(self._db).get_effective(ctx, require_erp_admin=False)
            lead_fields["custom_fields"] = CrmSettingsService.sanitize_custom_fields(
                effective, "lead", lead_fields.get("custom_fields")
            )

        return LeadService(self._db).create(
            ctx,
            branch_id=branch_id,
            company_id=account.company_id,
            **lead_fields,
        )

    def owner_dashboard(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        created_from: date | None = None,
        created_to: date | None = None,
        owner_employee_id: UUID | None = None,
        unassigned_only: bool = False,
        sort_by: str = "owner_name",
        sort_dir: str = "asc",
    ) -> dict:
        """Admin owner-wise company counts + optional owner company drilldown."""
        from datetime import datetime, time, timezone

        from sqlalchemy import func, select

        from modules.crm.models import CrmLead, CrmOpportunity
        from modules.master_data.repository.employee_repository import EmployeeRepository

        if not self._crm_admin.is_admin(ctx):
            raise ForbiddenException("Owner dashboard is available to CRM admins only")

        cid = self._scope.resolve_list_company_id(ctx, company_id)
        stmt = select(CrmCompany).where(
            CrmCompany.company_id == cid,
            CrmCompany.is_deleted.is_(False),
            CrmCompany.tenant_id == ctx.tenant_id,
        )
        if created_from is not None:
            start = datetime.combine(created_from, time.min, tzinfo=timezone.utc)
            stmt = stmt.where(CrmCompany.created_at >= start)
        if created_to is not None:
            end = datetime.combine(created_to, time.max, tzinfo=timezone.utc)
            stmt = stmt.where(CrmCompany.created_at <= end)

        # Date-filtered universe for owner aggregates (keep full owner list on drilldown).
        all_companies = list(self._db.scalars(stmt).all())
        employees = EmployeeRepository(self._db)

        by_owner: dict[UUID | None, list[CrmCompany]] = {}
        for company in all_companies:
            by_owner.setdefault(company.account_owner_id, []).append(company)

        owner_rows: list[dict] = []
        for owner_id, owned in by_owner.items():
            if owner_id is None:
                owner_name = "Unassigned"
                owner_code = None
            else:
                emp = employees.get_by_id(ctx, owner_id)
                owner_name = (
                    " ".join(
                        part for part in [getattr(emp, "first_name", None), getattr(emp, "last_name", None)] if part
                    ).strip()
                    if emp is not None
                    else str(owner_id)
                ) or str(owner_id)
                owner_code = getattr(emp, "employee_code", None) if emp is not None else None

            account_ids = [c.id for c in owned]
            lead_count = (
                int(
                    self._db.scalar(
                        select(func.count())
                        .select_from(CrmLead)
                        .where(
                            CrmLead.company_id == cid,
                            CrmLead.is_deleted.is_(False),
                            CrmLead.company_account_id.in_(account_ids),
                        )
                    )
                    or 0
                )
                if account_ids
                else 0
            )
            opp_count = (
                int(
                    self._db.scalar(
                        select(func.count())
                        .select_from(CrmOpportunity)
                        .where(
                            CrmOpportunity.company_id == cid,
                            CrmOpportunity.is_deleted.is_(False),
                            CrmOpportunity.company_account_id.in_(account_ids),
                        )
                    )
                    or 0
                )
                if account_ids
                else 0
            )

            owner_rows.append(
                {
                    "owner_employee_id": str(owner_id) if owner_id else None,
                    "owner_name": owner_name,
                    "owner_code": owner_code,
                    "company_count": len(owned),
                    "lead_count": lead_count,
                    "opportunity_count": opp_count,
                }
            )

        key = sort_by if sort_by in {"owner_name", "company_count", "lead_count", "opportunity_count"} else "owner_name"
        reverse = (sort_dir or "asc").lower() == "desc"
        owner_rows.sort(
            key=lambda r: (r[key] is None, r[key] if isinstance(r[key], str) else r[key] or 0),
            reverse=reverse,
        )

        company_rows: list[dict] = []
        if owner_employee_id is not None or unassigned_only:
            if unassigned_only:
                drill_companies = [c for c in all_companies if c.account_owner_id is None]
            else:
                drill_companies = [c for c in all_companies if c.account_owner_id == owner_employee_id]

            for company in drill_companies:
                emp = (
                    employees.get_by_id(ctx, company.account_owner_id)
                    if company.account_owner_id
                    else None
                )
                owner_name = (
                    " ".join(
                        part for part in [getattr(emp, "first_name", None), getattr(emp, "last_name", None)] if part
                    ).strip()
                    if emp is not None
                    else ("Unassigned" if company.account_owner_id is None else str(company.account_owner_id))
                )
                company_rows.append(
                    {
                        "id": str(company.id),
                        "account_number": company.account_number,
                        "customer_name": company.customer_name,
                        "account_owner_id": str(company.account_owner_id) if company.account_owner_id else None,
                        "owner_name": owner_name or "Unassigned",
                        "status": company.status,
                        "created_at": company.created_at.isoformat() if company.created_at else None,
                        "industry": company.industry,
                    }
                )

            ckey = (
                sort_by
                if sort_by in {"customer_name", "account_number", "owner_name", "created_at"}
                else "customer_name"
            )
            company_rows.sort(
                key=lambda r: (
                    r.get(ckey) is None,
                    str(r.get(ckey) or ""),
                ),
                reverse=reverse,
            )

        return {
            "owners": owner_rows,
            "companies": company_rows,
            "filters": {
                "created_from": created_from.isoformat() if created_from else None,
                "created_to": created_to.isoformat() if created_to else None,
                "owner_employee_id": str(owner_employee_id) if owner_employee_id else None,
                "unassigned_only": unassigned_only,
                "sort_by": sort_by,
                "sort_dir": sort_dir,
            },
        }

    def _annotate_access(self, ctx: TenantContext, rows: list[CrmCompany]) -> list[dict]:
        """Attach has_access / pending request status for list responses.

        Access flags are resolved in bulk (not per-row ``can_access_company``)
        so directory browse stays fast with thousands of sales accounts.
        """
        from modules.crm.repository.company_access_repository import CompanyAccessRepository
        from modules.crm.schemas import CompanyResponse

        is_admin = self._visibility.is_admin(ctx)
        pending_by_account: dict[UUID, str] = {}
        if ctx.user_id is not None and rows:
            pending_by_account = CompanyAccessRepository(self._db).list_pending_statuses_for_user(
                ctx, ctx.user_id, [row.id for row in rows]
            )

        # Batch the same rules as can_access_company (creator / grants / lead / opp).
        accessible_ids: set[UUID] | None
        if is_admin:
            accessible_ids = None  # all
        elif not rows or ctx.user_id is None:
            accessible_ids = set()
        else:
            allowed = self._visibility.company_account_ids_for_user(ctx, rows[0].company_id)
            accessible_ids = None if allowed is None else set(allowed)

        self._attach_owner_names(ctx, rows)
        payload: list[dict] = []
        for row in rows:
            has_access = accessible_ids is None or row.id in accessible_ids
            item = CompanyResponse.model_validate(row).model_dump()
            item["has_access"] = has_access
            item["access_request_status"] = pending_by_account.get(row.id)
            # Non-admins without company access: only company name is public.
            # Phone / email / owner / source / timestamps stay admin-only.
            # Keep schema-required types valid (source is str; custom_fields is dict).
            if not is_admin and not has_access:
                item["phone"] = None
                item["customer_email"] = None
                item["account_owner_id"] = None
                item["account_owner_name"] = None
                item["account_ownership_name"] = None
                item["source"] = ""
                item["created_at"] = None
                item["updated_at"] = None
                item["custom_fields"] = {}
            payload.append(item)
        return payload
