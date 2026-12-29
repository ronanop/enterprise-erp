"""CRM report service - summary + custom saved reports."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from types import SimpleNamespace
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.exceptions import ConflictException, ForbiddenException, NotFoundException, ValidationException
from modules.crm.models.saved_report import CrmSavedReport
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.crm.repository.lead_repository import LeadRepository
from modules.crm.service.activity_service import FollowupService, MeetingService
from modules.crm.service.attachment_service import AttachmentService
from modules.crm.service.contact_service import ContactService
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.crm.service.kyc_record_service import KycRecordService
from modules.crm.service.lead_service import LeadService
from modules.crm.service.oem_service import OemService
from modules.crm.service.opportunity_service import OpportunityService
from modules.crm.service.crm_record_visibility import CrmRecordVisibility
from modules.crm.service.ovf_service import OvfService
from modules.crm.service.product_service import ProductService
from modules.crm.service.quote_service import QuoteService
from modules.crm.service import report_catalog
from modules.crm.service.report_field_fill import (
    custom_overlay_namespace,
    display_report_value,
    first_amount,
    first_date,
    first_text,
    index_by_zoho_tail,
    is_amount_key,
    lookup_name,
    parse_money,
    pick_account_contact,
)
from modules.crm.service.selling_entity_service import SellingEntityService
from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.repository.employee_repository import EmployeeRepository

_EMPLOYEE_NAME_COLUMNS = frozenset(
    {
        "owner_employee_id",
        "presales_owner_id",
        "assign_to_id",
        "account_owner_id",
        "organizer_employee_id",
        "tagged_employee_id",
        "owner_id",
    }
)
_USER_NAME_COLUMNS = frozenset({"created_by", "updated_by"})


def _is_opportunities_report_stub(opp) -> bool:
    """Quote/OVF placeholder opportunities are not Zoho deals."""
    cf = getattr(opp, "custom_fields", None) or {}
    if isinstance(cf, dict) and str(cf.get("zoho_stub_for") or "").strip():
        return True
    if isinstance(cf, dict) and str(cf.get("zoho_absent_from_current_report") or "").strip().lower() in {
        "1",
        "true",
        "yes",
    }:
        return True
    for value in (
        getattr(opp, "opportunity_code", None),
        getattr(opp, "opportunity_name", None),
        getattr(opp, "project_title", None),
    ):
        text = str(value or "").strip()
        if text.casefold().startswith("stub for ") or text.upper().startswith("OPPSTUB"):
            return True
    return False


def _is_opportunities_report_test(opp, account_label: str | None) -> bool:
    account = str(account_label or "").strip().casefold()
    title = str(
        getattr(opp, "project_title", None) or getattr(opp, "opportunity_name", None) or ""
    ).strip().casefold()
    if account.startswith("test"):
        return True
    if title in {"test", "test 6", "test 7", "kjh", "mmm", "fasfa", "vb"} and (
        not account or account.startswith("test")
    ):
        return True
    return False


def _row_get(row, key: str, default=None):
    """Read a report field from ORM models, dict payloads, or SimpleNamespace."""
    if row is None:
        return default
    if isinstance(row, dict):
        return row[key] if key in row else default
    if isinstance(row, _ReportRow):
        return row.__getattr__(key)
    return getattr(row, key, default)


class _ReportRow:
    """Attribute lookup across primary row + enrichment sources.

    First source with a non-None value wins, so opportunity fields override
    lead fields when both exist (e.g. product_type / project_title).
    """

    __slots__ = ("_sources",)

    def __init__(self, *sources) -> None:
        self._sources = sources

    @staticmethod
    def _present(value, key: str | None = None) -> bool:
        if value is None:
            return False
        if isinstance(value, str) and value.strip() == "":
            return False
        # Defaulted 0 amounts must not hide a later real commercial value.
        if key and is_amount_key(key):
            amount = parse_money(value)
            if amount is not None and amount == 0:
                return False
        return True

    @staticmethod
    def _source_get(source, key: str):
        if source is None:
            return None, False
        if isinstance(source, dict):
            if key in source:
                return source.get(key), True
            return None, False
        if hasattr(source, key):
            return getattr(source, key), True
        return None, False

    def __getattr__(self, key: str):
        found = False
        last = None
        for source in self._sources:
            value, has_key = self._source_get(source, key)
            if not has_key:
                continue
            found = True
            if self._present(value, key):
                return value
            last = value
        if found:
            return last
        return None


def _usable_person_label(value) -> bool:
    """True when value is a real display name (not blank / UUID residue)."""
    if value is None:
        return False
    text = str(value).strip()
    if not text:
        return False
    try:
        UUID(text)
        return False
    except ValueError:
        return True


class CRMReportService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._leads = LeadService(db)
        self._opportunities = OpportunityService(db)
        self._scope = CrmScopeValidator(db)
        self._visibility = CrmRecordVisibility(db)
        self._employees = EmployeeRepository(db)

    def summary(self, ctx: TenantContext, company_id: UUID | None = None) -> dict:
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        leads = self._leads.list(ctx, cid)
        opps = self._opportunities.list(ctx, cid)
        return {
            "lead_count": len(leads),
            "converted_leads": sum(1 for lead in leads if lead.status == "converted"),
            "open_opportunities": sum(1 for opp in opps if opp.status == "open"),
            "won_opportunities": sum(1 for opp in opps if opp.status == "won"),
            "pipeline_value": float(sum((opp.forecast_amount or 0) for opp in opps if opp.status == "open")),
        }

    def list_modules(self) -> list[dict]:
        return report_catalog.list_modules()

    def list_columns(self, module_key: str) -> list[dict]:
        return report_catalog.list_columns(module_key)

    def list_saved(self, ctx: TenantContext, company_id: UUID | None = None) -> list[CrmSavedReport]:
        """List the current user's saved reports (owner-scoped personal library).

        Company filter is optional: when list scope is tenant/multi-company
        (``cid is None``), do not compare ``company_id == None`` — that hid every
        saved report after create for CRM admins and multi-entity users.
        """
        if ctx.user_id is None:
            return []
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        stmt = select(CrmSavedReport).where(
            CrmSavedReport.is_deleted.is_(False),
            CrmSavedReport.owner_user_id == ctx.user_id,
        )
        stmt = CrmScopedRepository.apply_crm_filter(stmt, CrmSavedReport, ctx)
        stmt = CrmScopedRepository.apply_optional_company_filter(stmt, CrmSavedReport, cid)
        stmt = stmt.order_by(CrmSavedReport.updated_at.desc())
        return list(self._db.scalars(stmt).all())

    def get_saved(self, ctx: TenantContext, report_id: UUID) -> CrmSavedReport:
        row = self._db.scalar(
            select(CrmSavedReport).where(
                CrmSavedReport.id == report_id,
                CrmSavedReport.is_deleted.is_(False),
            )
        )
        if row is None or row.tenant_id != ctx.tenant_id:
            raise NotFoundException("Saved report not found")
        self._scope.validate_company_access(ctx, row.company_id)
        if ctx.user_id is None or row.owner_user_id != ctx.user_id:
            raise ForbiddenException("You can only access your own saved reports")
        return row

    def create_saved(
        self,
        ctx: TenantContext,
        *,
        report_name: str,
        primary_module: str,
        columns: list[str],
        filters: list | None = None,
        folder_name: str | None = None,
        description: str | None = None,
        company_id: UUID | None = None,
    ) -> CrmSavedReport:
        cid = self._scope.resolve_company_id(ctx, company_id)
        valid_cols = report_catalog.validate_columns(primary_module, columns)
        labels = {c["key"]: c["label"] for c in report_catalog.list_columns(primary_module)}
        definition = {
            "columns": valid_cols,
            "column_labels": {k: labels[k] for k in valid_cols},
            "filters": self._normalize_filters(primary_module, filters),
        }
        code = self._next_report_code(cid)
        if ctx.user_id is None:
            raise ValidationException("User context required to save a report")
        row = CrmSavedReport(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=cid,
            report_code=code,
            report_name=report_name.strip(),
            primary_module=primary_module,
            folder_name=(folder_name or "").strip() or None,
            description=(description or "").strip() or None,
            definition_json=definition,
            owner_user_id=ctx.user_id,
            status="active",
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._db.add(row)
        self._db.flush()
        return row

    def update_saved(self, ctx: TenantContext, report_id: UUID, **fields) -> CrmSavedReport:
        row = self.get_saved(ctx, report_id)

        version = fields.pop("version", None)
        if version is not None and int(row.version or 1) != int(version):
            raise ConflictException("Report was modified by another user")

        columns = fields.pop("columns", None)
        filters = fields.pop("filters", None)
        if columns is not None or filters is not None:
            current = dict(row.definition_json or {})
            if columns is not None:
                valid_cols = report_catalog.validate_columns(row.primary_module, columns)
                labels = {c["key"]: c["label"] for c in report_catalog.list_columns(row.primary_module)}
                current["columns"] = valid_cols
                current["column_labels"] = {k: labels[k] for k in valid_cols}
            if filters is not None:
                current["filters"] = self._normalize_filters(row.primary_module, filters)
            row.definition_json = current

        if "report_name" in fields and fields["report_name"] is not None:
            row.report_name = str(fields["report_name"]).strip()
        if "folder_name" in fields:
            folder = fields["folder_name"]
            row.folder_name = (str(folder).strip() if folder else None) or None
        if "description" in fields:
            desc = fields["description"]
            row.description = (str(desc).strip() if desc else None) or None

        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self._db.flush()
        return row

    def delete_saved(self, ctx: TenantContext, report_id: UUID) -> None:
        row = self.get_saved(ctx, report_id)
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self._db.flush()

    def clone_saved(
        self,
        ctx: TenantContext,
        report_id: UUID,
        *,
        report_name: str | None = None,
    ) -> CrmSavedReport:
        src = self.get_saved(ctx, report_id)
        cols = list((src.definition_json or {}).get("columns") or [])
        filters = list((src.definition_json or {}).get("filters") or [])
        name = (report_name or "").strip() or f"{src.report_name} (Copy)"
        return self.create_saved(
            ctx,
            report_name=name,
            primary_module=src.primary_module,
            columns=cols,
            filters=filters,
            folder_name=src.folder_name,
            description=src.description,
            company_id=src.company_id,
        )

    def run(
        self,
        ctx: TenantContext,
        *,
        primary_module: str,
        columns: list[str],
        filters: list | None = None,
        company_id: UUID | None = None,
        preview_limit: int | None = None,
    ) -> dict:
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        valid_cols = report_catalog.validate_columns(primary_module, columns)
        module_label = report_catalog.get_module_label(primary_module)
        col_meta = [
            c for c in report_catalog.list_columns(primary_module) if c["key"] in valid_cols
        ]
        # Preserve requested column order
        order = {k: i for i, k in enumerate(valid_cols)}
        col_meta.sort(key=lambda c: order.get(c["key"], 999))

        rows = self._load_module_rows(ctx, primary_module, cid, columns=valid_cols)
        rows = self._apply_non_admin_scope(ctx, primary_module, rows)
        rows = self._apply_filters(primary_module, rows, filters)
        name_map = self._employee_name_map(ctx, rows, valid_cols)
        name_map.update(self._user_name_map(ctx, rows, valid_cols))
        projected = [self._row_to_dict(row, valid_cols, name_map=name_map) for row in rows]
        record_count = len(projected)
        if preview_limit is not None and preview_limit >= 0:
            projected = projected[:preview_limit]

        return {
            "columns": col_meta,
            "rows": projected,
            "record_count": record_count,
            "primary_module": primary_module,
            "module_label": module_label,
            "generated_at": utcnow().isoformat(),
        }

    def run_saved(
        self,
        ctx: TenantContext,
        report_id: UUID,
        *,
        preview_limit: int | None = None,
    ) -> dict:
        row = self.get_saved(ctx, report_id)
        cols = list((row.definition_json or {}).get("columns") or [])
        filters = list((row.definition_json or {}).get("filters") or [])
        return self.run(
            ctx,
            primary_module=row.primary_module,
            columns=cols,
            filters=filters,
            company_id=row.company_id,
            preview_limit=preview_limit,
        )

    _FILTER_OPS = frozenset(
        {
            "eq",
            "neq",
            "contains",
            "not_contains",
            "starts_with",
            "is_empty",
            "is_not_empty",
            "in",
            "gte",
            "lte",
            "in_month",
            "in_year",
        }
    )

    @staticmethod
    def _normalize_filters(primary_module: str, filters: list | None) -> list[dict]:
        """Accept filters against any catalog column for the module."""
        if not filters:
            return []
        try:
            allowed = {c["key"] for c in report_catalog.list_columns(primary_module)}
        except ValidationException:
            return []
        out: list[dict] = []
        for raw in filters:
            if hasattr(raw, "model_dump"):
                item = raw.model_dump()
            elif isinstance(raw, dict):
                item = raw
            else:
                continue
            field = str(item.get("field") or "").strip()
            if field not in allowed:
                continue
            op = str(item.get("op") or "eq").strip().lower()
            if op not in CRMReportService._FILTER_OPS:
                continue
            value = item.get("value")
            out.append({"field": field, "op": op, "value": value})
        return out

    def _apply_filters(self, primary_module: str, rows: list, filters: list | None) -> list:
        normalized = self._normalize_filters(primary_module, filters)
        if not normalized:
            return rows

        def parse_dt(raw) -> datetime | None:
            if raw is None:
                return None
            if isinstance(raw, datetime):
                return raw
            if isinstance(raw, date):
                return datetime.combine(raw, time.min)
            text = str(raw).strip()
            if not text:
                return None
            try:
                return datetime.fromisoformat(text.replace("Z", "+00:00"))
            except ValueError:
                return None

        def as_text(raw) -> str:
            if raw is None:
                return ""
            if isinstance(raw, bool):
                return "true" if raw else "false"
            return str(raw).strip()

        def is_empty(raw) -> bool:
            if raw is None:
                return True
            if isinstance(raw, str) and raw.strip() == "":
                return True
            return False

        def as_bool(raw) -> bool | None:
            if isinstance(raw, bool):
                return raw
            if raw is None:
                return None
            text = str(raw).strip().lower()
            if text in {"1", "true", "yes", "y"}:
                return True
            if text in {"0", "false", "no", "n"}:
                return False
            return None

        def matches(row, spec: dict) -> bool:
            field = spec["field"]
            op = spec["op"]
            expected = spec.get("value")
            actual = _row_get(row, field)

            if op == "is_empty":
                return is_empty(actual)
            if op == "is_not_empty":
                return not is_empty(actual)

            if op in {"gte", "lte"}:
                left = parse_dt(actual)
                right = parse_dt(expected)
                if left is not None and right is not None:
                    if left.tzinfo is not None:
                        left = left.replace(tzinfo=None)
                    if right.tzinfo is not None:
                        right = right.replace(tzinfo=None)
                    return left >= right if op == "gte" else left <= right
                try:
                    ln = float(actual)
                    rn = float(expected)  # type: ignore[arg-type]
                except (TypeError, ValueError):
                    return False
                return ln >= rn if op == "gte" else ln <= rn

            if op in {"in_month", "in_year"}:
                left = parse_dt(actual)
                needle = as_text(expected)
                if left is None or not needle:
                    return False
                iso = left.date().isoformat()
                if op == "in_year":
                    return iso.startswith(needle[:4])
                return iso.startswith(needle[:7])

            if op == "in":
                values = expected if isinstance(expected, list) else [expected]
                needle = {as_text(v).lower() for v in values if v is not None and as_text(v)}
                return as_text(actual).lower() in needle

            left_text = as_text(actual).lower()
            right_text = as_text(expected).lower()

            if op == "contains":
                return bool(right_text) and right_text in left_text
            if op == "not_contains":
                return not right_text or right_text not in left_text
            if op == "starts_with":
                return bool(right_text) and left_text.startswith(right_text)
            if op == "neq":
                if field in {"shared_to_scm", "deal_won", "locked"} or isinstance(expected, bool):
                    lb = as_bool(actual)
                    rb = as_bool(expected)
                    if lb is not None and rb is not None:
                        return lb is not rb
                return left_text != right_text

            # eq
            if field in {"shared_to_scm", "deal_won", "locked"} or isinstance(expected, bool):
                lb = as_bool(actual)
                rb = as_bool(expected)
                if lb is not None and rb is not None:
                    return lb is rb
            return left_text == right_text

        return [row for row in rows if all(matches(row, spec) for spec in normalized)]

    def _employee_name_map(self, ctx: TenantContext, rows: list, columns: list[str]) -> dict[str, str]:
        """Resolve owner/assign columns to names — includes soft-deleted employees.

        Zoho ISR / sales owners are often soft-deleted later; reports still need
        their historical name instead of a blank / UUID cell.
        """
        needed = _EMPLOYEE_NAME_COLUMNS.intersection(columns)
        if not needed:
            return {}
        ids: set[UUID] = set()
        for row in rows:
            for key in needed:
                raw = _row_get(row, key)
                if raw is None:
                    continue
                try:
                    ids.add(raw if isinstance(raw, UUID) else UUID(str(raw)))
                except ValueError:
                    continue
        if not ids:
            return {}

        from modules.foundation.models.security import SecUser
        from modules.master_data.models.employee import MasterEmployee

        out: dict[str, str] = {}
        emp_rows = list(
            self._db.scalars(
                select(MasterEmployee).where(
                    MasterEmployee.id.in_(list(ids)),
                    MasterEmployee.tenant_id == ctx.tenant_id,
                )
            ).all()
        )
        user_ids = {row.user_id for row in emp_rows if row.user_id is not None}
        user_labels: dict[UUID, str] = {}
        if user_ids:
            for user in self._db.scalars(
                select(SecUser).where(
                    SecUser.id.in_(list(user_ids)),
                    SecUser.tenant_id == ctx.tenant_id,
                )
            ).all():
                label = (user.display_name or user.email or "").strip()
                if label:
                    user_labels[user.id] = label
        for emp in emp_rows:
            name = f"{emp.first_name or ''} {emp.last_name or ''}".strip()
            if not name and emp.user_id is not None:
                name = user_labels.get(emp.user_id, "")
            label = name or (emp.employee_code or "")
            if label:
                out[str(emp.id)] = label

        # Fallback: some legacy rows store user_id in an employee-id column.
        missing = [uid for uid in ids if str(uid) not in out]
        if missing:
            for emp in self._db.scalars(
                select(MasterEmployee).where(
                    MasterEmployee.user_id.in_(missing),
                    MasterEmployee.tenant_id == ctx.tenant_id,
                )
            ).all():
                if emp.user_id is None:
                    continue
                name = f"{emp.first_name or ''} {emp.last_name or ''}".strip() or (
                    emp.employee_code or ""
                )
                if name:
                    out[str(emp.user_id)] = name
        return out

    def _user_name_map(self, ctx: TenantContext, rows: list, columns: list[str]) -> dict[str, str]:
        """Resolve audit user ids (created_by / updated_by) to employee or user names."""
        needed = _USER_NAME_COLUMNS.intersection(columns)
        if not needed:
            return {}
        ids: set[UUID] = set()
        for row in rows:
            for key in needed:
                raw = _row_get(row, key)
                if raw is None:
                    continue
                try:
                    ids.add(raw if isinstance(raw, UUID) else UUID(str(raw)))
                except ValueError:
                    continue
        if not ids:
            return {}

        from modules.foundation.models.security import SecUser
        from modules.master_data.models.employee import MasterEmployee

        out: dict[str, str] = {}
        emp_rows = list(
            self._db.scalars(
                select(MasterEmployee).where(
                    MasterEmployee.user_id.in_(list(ids)),
                    MasterEmployee.tenant_id == ctx.tenant_id,
                    MasterEmployee.is_deleted.is_(False),
                )
            ).all()
        )
        for emp in emp_rows:
            if emp.user_id is None:
                continue
            label = f"{emp.first_name or ''} {emp.last_name or ''}".strip() or (
                emp.employee_code or ""
            )
            if label:
                out[str(emp.user_id)] = label

        missing = [uid for uid in ids if str(uid) not in out]
        if missing:
            for user in self._db.scalars(
                select(SecUser).where(
                    SecUser.id.in_(missing),
                    SecUser.tenant_id == ctx.tenant_id,
                    SecUser.is_deleted.is_(False),
                )
            ).all():
                label = (user.display_name or user.email or "").strip()
                if label:
                    out[str(user.id)] = label
        return out

    def _next_report_code(self, company_id: UUID) -> str:
        count = self._db.scalar(
            select(func.count()).select_from(CrmSavedReport).where(
                CrmSavedReport.company_id == company_id,
            )
        )
        return f"RPT-{int(count or 0) + 1:04d}"

    def _current_employee_id(self, ctx: TenantContext) -> UUID | None:
        if ctx.user_id is None:
            return None
        emp = self._employees.get_by_user_id(ctx, ctx.user_id)
        return emp.id if emp is not None else None

    def _apply_non_admin_scope(self, ctx: TenantContext, module_key: str, rows: list) -> list:
        """Defense-in-depth for shared master catalogs only.

        Transactional CRM modules already apply owner/grant/creator visibility in
        their loaders — re-filtering by created_by alone would hide granted rows.
        """
        if self._visibility.is_admin(ctx):
            return rows
        visibility_scoped = {
            "companies",
            "leads",
            "opportunities",
            "quotes",
            "ovf",
            "contacts",
            "meetings",
            "customer_followups",
            "kyc",
            "oem_quotes",
            "boq",
            "sow",
            "purchase_orders",
            "distributors",
            "end_customers",
        }
        if module_key in visibility_scoped:
            return rows
        if ctx.user_id is None:
            return []
        filtered: list = []
        for row in rows:
            created_by = _row_get(row, "created_by")
            if created_by is not None and created_by == ctx.user_id:
                filtered.append(row)
                continue
            # Shared masters without a creator stay visible when already listed.
            if created_by is None and _row_get(row, "owner_employee_id") is None:
                filtered.append(row)
                continue
        return filtered

    def _list_companies_for_report(self, ctx: TenantContext, company_id: UUID) -> list:
        """Return ORM company rows (not annotated API dicts) for report projection."""
        from modules.crm.repository.company_repository import CompanyRepository

        allowed = self._visibility.company_account_ids_for_user(ctx, company_id)
        return list(
            CompanyRepository(self._db).list_companies(
                ctx, company_id, account_ids=allowed
            )
        )

    def _enrich_companies_for_report(self, ctx: TenantContext, company_id: UUID) -> list:
        """Fill blank company email / phone from the account's contacts."""
        from modules.crm.repository.contact_repository import ContactRepository

        companies = self._list_companies_for_report(ctx, company_id)
        contacts_by_account: dict[str, list] = {}
        for contact in ContactRepository(self._db).list_contacts(ctx, company_id):
            key = str(getattr(contact, "company_account_id", "") or "")
            if key:
                contacts_by_account.setdefault(key, []).append(contact)
        rows: list = []
        for company in companies:
            overlay = custom_overlay_namespace(company, "companies")
            contact = pick_account_contact(contacts_by_account.get(str(company.id), []))
            filled = SimpleNamespace(
                customer_email=first_text(
                    getattr(company, "customer_email", None),
                    getattr(overlay, "customer_email", None),
                    getattr(contact, "email", None) if contact is not None else None,
                ),
                phone=first_text(
                    getattr(company, "phone", None),
                    getattr(overlay, "phone", None),
                    getattr(contact, "mobile", None) if contact is not None else None,
                    getattr(contact, "phone", None) if contact is not None else None,
                ),
                first_name=first_text(
                    getattr(company, "first_name", None),
                    getattr(contact, "first_name", None) if contact is not None else None,
                ),
                last_name=first_text(
                    getattr(company, "last_name", None),
                    getattr(contact, "last_name", None) if contact is not None else None,
                ),
            )
            rows.append(_ReportRow(filled, company, overlay))
        return rows

    def _load_module_rows_raw(
        self,
        ctx: TenantContext,
        module_key: str,
        company_id: UUID,
        *,
        columns: list[str] | None = None,
    ) -> list:
        if module_key == "companies":
            return self._enrich_companies_for_report(ctx, company_id)
        if module_key == "leads":
            return self._enrich_leads_with_company(ctx, company_id)
        if module_key == "opportunities":
            return self._enrich_opportunities_with_lead(ctx, company_id, columns=columns)
        if module_key == "quotes":
            return self._enrich_quotes_for_report(ctx, company_id)
        if module_key == "ovf":
            return self._enrich_ovfs_for_report(ctx, company_id)
        if module_key == "contacts":
            return ContactService(self._db).list(ctx, company_id)
        if module_key == "products":
            return ProductService(self._db).list(ctx, company_id)
        if module_key == "meetings":
            return self._enrich_meetings_with_company(ctx, company_id)
        if module_key == "customer_followups":
            return FollowupService(self._db).list(ctx, company_id)
        if module_key == "oem":
            return OemService(self._db).list(ctx, company_id)
        if module_key == "kyc":
            return KycRecordService(self._db).list(ctx, company_id)
        if module_key == "entities":
            return SellingEntityService(self._db).list(ctx, company_id)
        if module_key in ("oem_quotes", "boq", "sow", "purchase_orders"):
            category_map = {
                "oem_quotes": "oem_quote",
                "boq": "boq",
                "sow": "sow",
                "purchase_orders": "customer_po",
            }
            return AttachmentService(self._db).list_by_category(
                ctx, category=category_map[module_key], company_id=company_id
            )
        if module_key == "distributors":
            rows = self._derive_from_leads(ctx, company_id, kind="distributors")
        elif module_key == "end_customers":
            rows = self._derive_from_leads(ctx, company_id, kind="end_customers")
        else:
            rows = []
        return rows

    def _load_module_rows(
        self,
        ctx: TenantContext,
        module_key: str,
        company_id: UUID,
        *,
        columns: list[str] | None = None,
    ) -> list:
        rows = self._load_module_rows_raw(ctx, module_key, company_id, columns=columns)
        return self._apply_custom_overlays(module_key, rows)

    def _apply_custom_overlays(self, module_key: str, rows: list) -> list:
        """Append Zoho custom_fields so blank / zero native columns still fill."""
        out: list = []
        for row in rows:
            overlay = custom_overlay_namespace(row, module_key)
            if isinstance(row, _ReportRow):
                out.append(_ReportRow(*row._sources, overlay))
            else:
                out.append(_ReportRow(row, overlay))
        return out

    def _companies_by_id(self, ctx: TenantContext, company_id: UUID) -> dict[str, object]:
        return {str(c.id): c for c in self._list_companies_for_report(ctx, company_id)}

    def _companies_by_account_ids(
        self, ctx: TenantContext, company_id: UUID, account_ids: set[UUID]
    ) -> dict[str, object]:
        """Label lookup for report enrichment — bypasses visibility trim.

        Visibility may hide a company row while the user still sees a linked
        lead/opportunity; name columns must still resolve.
        """
        if not account_ids:
            return {}
        from modules.crm.repository.company_repository import CompanyRepository

        rows = CompanyRepository(self._db).list_companies(
            ctx, company_id, account_ids=list(account_ids)
        )
        return {str(c.id): c for c in rows}

    @staticmethod
    def _account_label(account) -> str | None:
        if account is None:
            return None
        name = _row_get(account, "customer_name")
        if isinstance(name, str) and name.strip():
            return name.strip()
        return None

    @staticmethod
    def _company_sales_owner_id(account) -> UUID | None:
        """Salesperson the company is assigned to (not ISR working the lead).

        Prefer Assigned Ownership, then Account Manager Owner.
        """
        if account is None:
            return None
        for key in ("account_ownership_id", "account_owner_id"):
            raw = _row_get(account, key)
            if raw is None:
                continue
            try:
                return raw if isinstance(raw, UUID) else UUID(str(raw))
            except ValueError:
                continue
        return None

    def _opportunity_owner_and_account_maps(
        self, ctx: TenantContext, company_id: UUID, opportunity_ids: set[UUID]
    ) -> tuple[dict[str, UUID | None], dict[str, UUID | None]]:
        """Map opportunity_id → owner_employee_id / company_account_id."""
        if not opportunity_ids:
            return {}, {}
        from modules.crm.models.opportunity import CrmOpportunity

        owner_by_opp: dict[str, UUID | None] = {}
        account_by_opp: dict[str, UUID | None] = {}
        for row in self._db.scalars(
            select(CrmOpportunity).where(
                CrmOpportunity.tenant_id == ctx.tenant_id,
                CrmOpportunity.company_id == company_id,
                CrmOpportunity.id.in_(list(opportunity_ids)),
                CrmOpportunity.is_deleted.is_(False),
            )
        ).all():
            owner_by_opp[str(row.id)] = row.owner_employee_id
            account_by_opp[str(row.id)] = row.company_account_id
        return owner_by_opp, account_by_opp

    def _names_for_employee_ids(self, ctx: TenantContext, employee_ids: set[UUID]) -> dict[str, str]:
        """Resolve employee display names including soft-deleted rows."""
        if not employee_ids:
            return {}
        rows = [SimpleNamespace(owner_employee_id=eid) for eid in employee_ids]
        return self._employee_name_map(ctx, rows, ["owner_employee_id"])

    def _resolve_report_sales_owner(
        self,
        *,
        account,
        fallback_owner_id: UUID | None,
        name_map: dict[str, str],
        stored_owner_name: str | None = None,
    ) -> tuple[UUID | None, str | None]:
        """Prefer company-assigned salesperson over ISR / deal-owner snapshot."""
        owner_id = self._company_sales_owner_id(account) or fallback_owner_id
        owner_label = name_map.get(str(owner_id)) if owner_id else None
        if not _usable_person_label(owner_label):
            owner_label = None
        if owner_label is None and self._company_sales_owner_id(account) is None:
            if _usable_person_label(stored_owner_name):
                owner_label = str(stored_owner_name).strip()
        return owner_id, owner_label

    def _enrich_quotes_for_report(self, ctx: TenantContext, company_id: UUID) -> list:
        quotes = QuoteService(self._db).list(ctx, company_id)
        opp_ids = {
            oid if isinstance(oid, UUID) else UUID(str(oid))
            for quote in quotes
            for oid in [_row_get(quote, "opportunity_id")]
            if oid is not None
        }
        opp_title_by_id: dict[str, str | None] = {}
        if opp_ids:
            from modules.crm.models.opportunity import CrmOpportunity

            for opp in self._db.scalars(
                select(CrmOpportunity).where(
                    CrmOpportunity.tenant_id == ctx.tenant_id,
                    CrmOpportunity.company_id == company_id,
                    CrmOpportunity.id.in_(list(opp_ids)),
                    CrmOpportunity.is_deleted.is_(False),
                )
            ).all():
                opp_title_by_id[str(opp.id)] = first_text(opp.project_title, opp.opportunity_name)
        owner_by_opp, account_by_opp = self._opportunity_owner_and_account_maps(ctx, company_id, opp_ids)
        account_ids: set[UUID] = set()
        for quote in quotes:
            for raw in (
                _row_get(quote, "company_account_id"),
                account_by_opp.get(str(_row_get(quote, "opportunity_id") or "")),
            ):
                if raw is None:
                    continue
                try:
                    account_ids.add(raw if isinstance(raw, UUID) else UUID(str(raw)))
                except ValueError:
                    continue
        companies = self._companies_by_account_ids(ctx, company_id, account_ids)
        owner_ids: set[UUID] = {oid for oid in owner_by_opp.values() if oid is not None}
        for account in companies.values():
            sales_id = self._company_sales_owner_id(account)
            if sales_id is not None:
                owner_ids.add(sales_id)
        name_map = self._names_for_employee_ids(ctx, owner_ids)
        rows: list = []
        for quote in quotes:
            opp_key = str(_row_get(quote, "opportunity_id") or "")
            account_id = _row_get(quote, "company_account_id") or account_by_opp.get(opp_key)
            account = companies.get(str(account_id)) if account_id else None
            label = self._account_label(account)
            owner_id, owner_label = self._resolve_report_sales_owner(
                account=account,
                fallback_owner_id=owner_by_opp.get(opp_key),
                name_map=name_map,
                stored_owner_name=_row_get(quote, "owner_name"),
            )
            overlay = custom_overlay_namespace(quote, "quotes")
            extras = SimpleNamespace(
                account_name=first_text(label, _row_get(quote, "account_name")),
                company_name=label,
                company_account_name=label,
                owner_name=owner_label,
                owner_employee_id=owner_id,
                project_title=first_text(
                    _row_get(quote, "project_title"),
                    _row_get(quote, "subject"),
                    opp_title_by_id.get(opp_key),
                ),
                grand_total=first_amount(
                    _row_get(quote, "grand_total"),
                    getattr(overlay, "grand_total", None),
                ),
                entity_name=first_text(
                    _row_get(quote, "entity_name"),
                    getattr(overlay, "entity_name", None),
                ),
                entity_email=first_text(
                    _row_get(quote, "entity_email"),
                    getattr(overlay, "entity_email", None),
                ),
            )
            if owner_label:
                # First source wins — company salesperson overrides ISR snapshot.
                rows.append(_ReportRow(extras, SimpleNamespace(owner_name=owner_label), quote, overlay))
            else:
                rows.append(_ReportRow(extras, quote, overlay))
        return rows

    def _ovf_sale_purchase_totals(
        self, ctx: TenantContext, ovf_ids: list[UUID]
    ) -> dict[str, tuple[Decimal, Decimal]]:
        """Batch Total Sale Value (customer) / Total Purchase Value (vendor) per OVF."""
        if not ovf_ids:
            return {}
        from modules.crm.repository.ovf_repository import OvfLineRepository

        totals: dict[str, list[Decimal]] = {
            str(oid): [Decimal("0"), Decimal("0")] for oid in ovf_ids
        }
        for line in OvfLineRepository(self._db).list_for_ovf_ids(ctx, ovf_ids):
            key = str(line.ovf_id)
            bucket = totals.get(key)
            if bucket is None:
                continue
            amount = (
                Decimal(str(line.line_total))
                if line.line_total is not None
                else Decimal(str(line.qty or 0)) * Decimal(str(line.unit_price or 0))
            )
            side = (line.side or "").strip().lower()
            if side == "customer_po":
                bucket[0] += amount
            elif side == "vendor":
                bucket[1] += amount
        return {key: (vals[0], vals[1]) for key, vals in totals.items()}

    def _enrich_ovfs_for_report(self, ctx: TenantContext, company_id: UUID) -> list:
        ovfs = OvfService(self._db).list(ctx, company_id)
        opp_ids = {
            oid if isinstance(oid, UUID) else UUID(str(oid))
            for ovf in ovfs
            for oid in [_row_get(ovf, "opportunity_id")]
            if oid is not None
        }
        owner_by_opp, account_by_opp = self._opportunity_owner_and_account_maps(ctx, company_id, opp_ids)
        account_ids: set[UUID] = set()
        for ovf in ovfs:
            for raw in (
                _row_get(ovf, "company_account_id"),
                account_by_opp.get(str(_row_get(ovf, "opportunity_id") or "")),
            ):
                if raw is None:
                    continue
                try:
                    account_ids.add(raw if isinstance(raw, UUID) else UUID(str(raw)))
                except ValueError:
                    continue
        companies = self._companies_by_account_ids(ctx, company_id, account_ids)
        owner_ids: set[UUID] = {oid for oid in owner_by_opp.values() if oid is not None}
        for account in companies.values():
            sales_id = self._company_sales_owner_id(account)
            if sales_id is not None:
                owner_ids.add(sales_id)
        name_map = self._names_for_employee_ids(ctx, owner_ids)
        ovf_ids = [
            oid if isinstance(oid, UUID) else UUID(str(oid))
            for ovf in ovfs
            for oid in [_row_get(ovf, "id")]
            if oid is not None
        ]
        sale_purchase = self._ovf_sale_purchase_totals(ctx, ovf_ids)
        rows: list = []
        for ovf in ovfs:
            opp_key = str(_row_get(ovf, "opportunity_id") or "")
            account_id = _row_get(ovf, "company_account_id") or account_by_opp.get(opp_key)
            account = companies.get(str(account_id)) if account_id else None
            label = self._account_label(account)
            owner_id, owner_label = self._resolve_report_sales_owner(
                account=account,
                fallback_owner_id=owner_by_opp.get(opp_key),
                name_map=name_map,
                stored_owner_name=_row_get(ovf, "owner_name"),
            )
            sale_value, purchase_value = sale_purchase.get(
                str(_row_get(ovf, "id") or ""), (Decimal("0"), Decimal("0"))
            )
            extras = SimpleNamespace(
                account_name=label,
                customer_name=label,
                company_name=label,
                company_account_name=label,
                owner_name=owner_label,
                owner_employee_id=owner_id,
                total_sale_value=sale_value,
                total_purchase_value=purchase_value,
            )
            if owner_label:
                rows.append(_ReportRow(SimpleNamespace(owner_name=owner_label), ovf, extras))
            else:
                rows.append(_ReportRow(ovf, extras))
        return rows

    def _enrich_meetings_with_company(self, ctx: TenantContext, company_id: UUID) -> list:
        meetings = MeetingService(self._db).list(ctx, company_id)
        account_ids = {
            aid if isinstance(aid, UUID) else UUID(str(aid))
            for meeting in meetings
            for aid in [_row_get(meeting, "company_account_id")]
            if aid is not None
        }
        companies = self._companies_by_account_ids(ctx, company_id, account_ids)
        rows: list = []
        for meeting in meetings:
            account_id = _row_get(meeting, "company_account_id")
            account = companies.get(str(account_id)) if account_id else None
            label = self._account_label(account)
            rows.append(
                _ReportRow(
                    meeting,
                    SimpleNamespace(
                        company_account_name=label,
                        company_name=label,
                    ),
                )
            )
        return rows

    def _enrich_leads_with_company(self, ctx: TenantContext, company_id: UUID) -> list:
        leads = self._leads.list(ctx, company_id)
        account_ids = {
            aid if isinstance(aid, UUID) else UUID(str(aid))
            for lead in leads
            for aid in [_row_get(lead, "company_account_id")]
            if aid is not None
        }
        companies = self._companies_by_account_ids(ctx, company_id, account_ids)
        rows: list = []
        for lead in leads:
            account_id = _row_get(lead, "company_account_id")
            account = companies.get(str(account_id)) if account_id else None
            label = self._account_label(account)
            sales_owner_id = self._company_sales_owner_id(account)
            sources: list = []
            if sales_owner_id is not None:
                # Prefer company-assigned salesperson over ISR lead owner.
                sources.append(SimpleNamespace(owner_employee_id=sales_owner_id))
            sources.append(lead)
            sources.append(
                SimpleNamespace(
                    company_account_name=label,
                    # Fill Company Name when lead.company_name is blank (Zoho).
                    company_name=label,
                )
            )
            rows.append(_ReportRow(*sources))
        return rows

    def _best_quote_amount_by_opportunity(self, ctx: TenantContext, company_id: UUID) -> dict[str, Decimal]:
        from modules.crm.repository.quote_repository import QuoteRepository

        best: dict[str, Decimal] = {}
        for quote in QuoteRepository(self._db).list_quotes(ctx, company_id):
            opp_id = getattr(quote, "opportunity_id", None)
            if opp_id is None:
                continue
            overlay = custom_overlay_namespace(quote, "quotes")
            amount = first_amount(
                getattr(quote, "grand_total", None),
                getattr(overlay, "grand_total", None),
            )
            if amount is None or amount == 0:
                continue
            key = str(opp_id)
            prev = best.get(key)
            if prev is None or amount > prev:
                best[key] = amount
        return best

    def _best_ovf_amounts_by_opportunity(
        self, ctx: TenantContext, company_id: UUID
    ) -> dict[str, tuple[Decimal | None, Decimal | None]]:
        from modules.crm.repository.ovf_repository import OvfRepository

        ovfs = OvfRepository(self._db).list_ovfs(ctx, company_id)
        ovf_ids = [ovf.id for ovf in ovfs if getattr(ovf, "id", None)]
        line_totals = self._ovf_sale_purchase_totals(ctx, ovf_ids)
        best: dict[str, tuple[Decimal | None, Decimal | None]] = {}
        for ovf in ovfs:
            opp_id = getattr(ovf, "opportunity_id", None)
            if opp_id is None:
                continue
            overlay = custom_overlay_namespace(ovf, "ovf")
            sale_lines, purchase_lines = line_totals.get(str(ovf.id), (Decimal("0"), Decimal("0")))
            sale = first_amount(
                sale_lines,
                getattr(overlay, "total_sale_value", None),
                getattr(ovf, "deal_won_amount", None),
            )
            purchase = first_amount(
                purchase_lines,
                getattr(overlay, "total_purchase_value", None),
            )
            won = first_amount(getattr(ovf, "deal_won_amount", None), sale)
            key = str(opp_id)
            prev_sale, prev_won = best.get(key, (None, None))
            next_sale = first_amount(prev_sale, sale, purchase)
            next_won = first_amount(prev_won, won)
            best[key] = (next_sale, next_won)
        return best

    def _enrich_opportunities_with_lead(
        self,
        ctx: TenantContext,
        company_id: UUID,
        *,
        columns: list[str] | None = None,
    ) -> list:
        """Merge opportunity + linked lead (and company name) so report columns
        include lead-creation fields shown on the opportunity detail page.

        Converted leads are excluded from LeadService.list (Leads module UX), so
        we load linked leads by id - including converted - for report joins.

        Zoho opportunities usually have no lead_id. Identity / commercial columns
        then fill from custom_fields, the sales account, contacts, quotes, OVFs.

        When ``current_stage`` is selected, override it with the latest Timeline
        Current State title (same labels as the opportunity Timeline panel).
        """
        from modules.crm.repository.contact_repository import ContactRepository
        from modules.crm.repository.oem_repository import OemRepository
        from modules.crm.repository.selling_entity_repository import SellingEntityRepository
        from modules.crm.service.opportunity_timeline_service import OpportunityTimelineService

        opps = OpportunityService(self._db).list(ctx, company_id)
        lead_repo = LeadRepository(self._db)
        lead_ids = [opp.lead_id for opp in opps if getattr(opp, "lead_id", None)]
        leads_by_id = {
            str(lead.id): lead
            for lead in lead_repo.list_by_ids(ctx, company_id, lead_ids)
        }
        leads_by_opp: dict[str, object] = {}
        opp_ids = [opp.id for opp in opps if getattr(opp, "id", None)]
        for lead in lead_repo.list_by_converted_opportunity_ids(ctx, company_id, opp_ids):
            converted = getattr(lead, "converted_opportunity_id", None)
            if converted is not None:
                leads_by_opp[str(converted)] = lead
        account_ids: set[UUID] = set()
        for opp in opps:
            lead = leads_by_id.get(str(opp.lead_id)) if getattr(opp, "lead_id", None) else None
            if lead is None:
                lead = leads_by_opp.get(str(opp.id))
            for raw in (
                _row_get(opp, "company_account_id"),
                _row_get(lead, "company_account_id") if lead is not None else None,
            ):
                if raw is None:
                    continue
                try:
                    account_ids.add(raw if isinstance(raw, UUID) else UUID(str(raw)))
                except ValueError:
                    continue
        companies = self._companies_by_account_ids(ctx, company_id, account_ids)
        all_companies = self._list_companies_for_report(ctx, company_id)
        contacts_by_account: dict[str, list] = {}
        for contact in ContactRepository(self._db).list_contacts(ctx, company_id):
            account_key = str(getattr(contact, "company_account_id", "") or "")
            if account_key:
                contacts_by_account.setdefault(account_key, []).append(contact)
        oem_tail, oem_ids = index_by_zoho_tail(
            OemRepository(self._db).list_oems(ctx, None),
            code_attr="oem_code",
            name_attr="oem_name",
        )
        entity_tail, entity_ids = index_by_zoho_tail(
            SellingEntityRepository(self._db).list_entities(ctx, None),
            code_attr="entity_code",
            name_attr="entity_name",
        )
        company_tail, company_zoho = index_by_zoho_tail(
            all_companies,
            code_attr="account_number",
            name_attr="customer_name",
        )
        quote_amount = self._best_quote_amount_by_opportunity(ctx, company_id)
        ovf_amounts = self._best_ovf_amounts_by_opportunity(ctx, company_id)
        need_timeline_stage = "current_stage" in set(columns or [])
        stage_by_opp: dict[UUID, str | None] = {}
        if need_timeline_stage and opps:
            stage_by_opp = OpportunityTimelineService(self._db).current_milestone_titles_batch(
                ctx, company_id, opps
            )
        rows: list = []
        for opp in opps:
            if _is_opportunities_report_stub(opp):
                continue
            lead = leads_by_id.get(str(opp.lead_id)) if getattr(opp, "lead_id", None) else None
            if lead is None:
                lead = leads_by_opp.get(str(opp.id))
            account_id = _row_get(opp, "company_account_id") or (
                _row_get(lead, "company_account_id") if lead is not None else None
            )
            account = companies.get(str(account_id)) if account_id else None
            label = self._account_label(account)
            if _is_opportunities_report_test(opp, label):
                continue
            sales_owner_id = self._company_sales_owner_id(account)
            contact = pick_account_contact(
                contacts_by_account.get(str(account_id), []) if account_id else []
            )
            opp_cf = custom_overlay_namespace(opp, "opportunities")
            lead_cf = custom_overlay_namespace(lead, "leads") if lead is not None else SimpleNamespace()
            oem_name = first_text(
                getattr(lead, "oem_name", None),
                getattr(lead_cf, "oem_name", None),
                getattr(opp_cf, "oem_name", None),
                lookup_name(getattr(opp_cf, "_oem_zoho_id", None), oem_tail, oem_ids),
            )
            distributor_name = first_text(
                getattr(lead, "distributor_name", None),
                getattr(lead_cf, "distributor_name", None),
                getattr(opp_cf, "distributor_name", None),
                lookup_name(
                    getattr(opp_cf, "_distributor_zoho_id", None),
                    company_tail,
                    company_zoho,
                ),
            )
            entity_name = first_text(
                getattr(lead, "entity_name", None),
                getattr(lead_cf, "entity_name", None),
                getattr(opp_cf, "entity_name", None),
                lookup_name(getattr(opp_cf, "_entity_zoho_id", None), entity_tail, entity_ids),
            )
            ovf_sale, ovf_won = ovf_amounts.get(str(opp.id), (None, None))
            raw_cf = getattr(opp, "custom_fields", None) or {}
            imported = bool(str(raw_cf.get("zoho_id") or "").strip()) if isinstance(raw_cf, dict) else False
            if imported:
                expected_revenue = parse_money(
                    raw_cf.get("Expected Business Amount")
                    if "Expected Business Amount" in raw_cf
                    else getattr(opp, "expected_revenue", None)
                )
                if "Deal Won Amount" in raw_cf:
                    deal_won_amount = parse_money(raw_cf.get("Deal Won Amount"))
                else:
                    deal_won_amount = parse_money(getattr(opp, "deal_won_amount", None))
            else:
                expected_revenue = first_amount(
                    getattr(opp, "expected_revenue", None),
                    getattr(opp_cf, "expected_revenue", None),
                    getattr(opp_cf, "expected_amount", None),
                    getattr(lead, "expected_amount", None),
                    getattr(lead_cf, "expected_amount", None),
                    getattr(opp, "forecast_amount", None),
                    getattr(opp, "deal_won_amount", None),
                    getattr(opp_cf, "deal_won_amount", None),
                    ovf_won,
                    ovf_sale,
                    quote_amount.get(str(opp.id)),
                )
                deal_won_amount = first_amount(
                    getattr(opp, "deal_won_amount", None),
                    getattr(opp_cf, "deal_won_amount", None),
                    ovf_won,
                )
                status = str(getattr(opp, "status", "") or "").strip().lower()
                stage = str(getattr(opp, "current_stage", "") or "").strip().lower()
                if (deal_won_amount is None or deal_won_amount == 0) and (
                    status == "won" or stage == "won"
                ):
                    deal_won_amount = first_amount(ovf_sale, quote_amount.get(str(opp.id)), expected_revenue)
            filled = SimpleNamespace(
                company_account_name=first_text(label, getattr(opp_cf, "company_name", None)),
                company_name=first_text(
                    label,
                    getattr(opp_cf, "company_name", None),
                    getattr(lead, "company_name", None),
                    getattr(lead_cf, "company_name", None),
                ),
                email=first_text(
                    getattr(lead, "email", None),
                    getattr(lead_cf, "email", None),
                    getattr(opp_cf, "email", None),
                    getattr(contact, "email", None) if contact is not None else None,
                    getattr(account, "customer_email", None) if account is not None else None,
                ),
                mobile=first_text(
                    getattr(lead, "mobile", None),
                    getattr(lead_cf, "mobile", None),
                    getattr(opp_cf, "mobile", None),
                    getattr(contact, "mobile", None) if contact is not None else None,
                    getattr(contact, "phone", None) if contact is not None else None,
                    getattr(account, "phone", None) if account is not None else None,
                ),
                first_name=first_text(
                    getattr(lead, "first_name", None),
                    getattr(opp_cf, "first_name", None),
                    getattr(contact, "first_name", None) if contact is not None else None,
                    getattr(account, "first_name", None) if account is not None else None,
                ),
                last_name=first_text(
                    getattr(lead, "last_name", None),
                    getattr(opp_cf, "last_name", None),
                    getattr(contact, "last_name", None) if contact is not None else None,
                    getattr(account, "last_name", None) if account is not None else None,
                ),
                designation=first_text(
                    getattr(lead, "designation", None),
                    getattr(contact, "title", None) if contact is not None else None,
                ),
                project_title=first_text(
                    getattr(opp, "project_title", None),
                    getattr(opp, "opportunity_name", None),
                    getattr(opp_cf, "project_title", None),
                    getattr(lead, "project_title", None),
                    getattr(lead_cf, "project_title", None),
                ),
                product_type=first_text(
                    getattr(opp, "product_type", None),
                    getattr(opp_cf, "product_type", None),
                    getattr(lead, "product_type", None),
                    getattr(lead_cf, "product_type", None),
                ),
                sub_product_category=first_text(
                    getattr(lead, "sub_product_category", None),
                    getattr(opp, "cloud_sub_product", None),
                    getattr(opp_cf, "sub_product_category", None),
                    getattr(lead_cf, "sub_product_category", None),
                ),
                purchase_model=first_text(
                    getattr(opp, "purchase_model", None),
                    getattr(opp_cf, "purchase_model", None),
                    getattr(lead, "purchase_model", None),
                    getattr(lead_cf, "purchase_model", None),
                ),
                requirement_type=first_text(
                    getattr(lead, "requirement_type", None),
                    getattr(opp_cf, "requirement_type", None),
                    getattr(lead_cf, "requirement_type", None),
                ),
                expected_close_date=(
                    first_date(raw_cf.get("Expected Closure Date"), raw_cf.get("Closing Date"))
                    if imported
                    else first_date(
                        getattr(opp, "expected_close_date", None),
                        getattr(opp_cf, "expected_close_date", None),
                        getattr(lead, "expected_closure_date", None),
                        getattr(lead_cf, "expected_closure_date", None),
                    )
                ),
                expected_revenue=expected_revenue,
                deal_won_amount=deal_won_amount,
                committed_amount=(
                    parse_money(raw_cf.get("Committed Amount"))
                    if imported
                    else first_amount(
                        getattr(lead, "committed_amount", None),
                        getattr(lead_cf, "committed_amount", None),
                        getattr(opp_cf, "committed_amount", None),
                    )
                ),
                forecast_amount=first_amount(
                    getattr(opp, "forecast_amount", None),
                    expected_revenue,
                ),
                oem_name=oem_name,
                distributor_name=distributor_name,
                end_customer_name=first_text(
                    getattr(lead, "end_customer_name", None),
                    getattr(lead_cf, "end_customer_name", None),
                    getattr(opp_cf, "end_customer_name", None),
                    label,
                ),
                entity_name=entity_name,
                entity_email=first_text(
                    getattr(lead, "entity_email", None),
                    getattr(opp_cf, "entity_email", None),
                    getattr(lead_cf, "entity_email", None),
                ),
                entity_address=first_text(
                    getattr(lead, "entity_address", None),
                    getattr(opp_cf, "entity_address", None),
                ),
                entity_gst=first_text(
                    getattr(lead, "entity_gst", None),
                    getattr(opp_cf, "entity_gst", None),
                ),
                entity_contact=first_text(
                    getattr(lead, "entity_contact", None),
                    getattr(opp_cf, "entity_contact", None),
                ),
                industry=first_text(
                    getattr(lead, "industry", None),
                    getattr(opp_cf, "industry", None),
                    getattr(account, "industry", None) if account is not None else None,
                ),
                street=first_text(
                    getattr(lead, "street", None),
                    getattr(opp_cf, "street", None),
                    getattr(account, "billing_street", None) if account is not None else None,
                ),
                city=first_text(
                    getattr(lead, "city", None),
                    getattr(opp_cf, "city", None),
                    getattr(account, "billing_city", None) if account is not None else None,
                ),
                state=first_text(
                    getattr(lead, "state", None),
                    getattr(opp_cf, "state", None),
                    getattr(account, "billing_state", None) if account is not None else None,
                ),
                zip=first_text(
                    getattr(lead, "zip", None),
                    getattr(opp_cf, "zip", None),
                    getattr(account, "billing_code", None) if account is not None else None,
                ),
                country=first_text(
                    getattr(lead, "country", None),
                    getattr(opp_cf, "country", None),
                    getattr(account, "billing_country", None) if account is not None else None,
                ),
                deal_reg_number=first_text(
                    getattr(opp, "deal_reg_number", None),
                    getattr(opp_cf, "deal_reg_number", None),
                    getattr(lead, "dr_number", None),
                ),
                notes=first_text(
                    getattr(opp, "notes", None),
                    getattr(opp_cf, "notes", None),
                    getattr(lead, "notes", None),
                ),
                convert_remark=first_text(
                    getattr(lead, "convert_remark", None),
                    getattr(opp, "notes", None),
                    getattr(opp_cf, "notes", None),
                ),
                lost_reason=first_text(
                    getattr(opp, "lost_reason", None),
                    getattr(opp_cf, "lost_reason", None),
                ),
                presales_owner_id=first_text(
                    getattr(opp_cf, "presales_owner_name", None),
                    getattr(lead_cf, "presales_owner_name", None),
                )
                or getattr(opp, "presales_owner_id", None)
                or getattr(lead, "presales_owner_id", None),
                deal_type=first_text(
                    getattr(lead, "deal_type", None),
                    getattr(opp, "service_sourcing_channel", None),
                    getattr(opp_cf, "lead_source", None),
                ),
                lead_code=first_text(getattr(lead, "lead_code", None)),
            )
            extras = SimpleNamespace(
                company_account_name=label,
                company_name=label,
            )
            sources: list = [filled]
            zoho_owner = ""
            if imported:
                zoho_owner = str(raw_cf.get("Deal Owner") or "").strip()
            if zoho_owner:
                # Imported Zoho deals keep the Zoho Deal Owner on the report.
                sources.append(SimpleNamespace(owner_employee_id=zoho_owner))
            elif sales_owner_id is not None:
                # Prefer company-assigned salesperson over ISR deal owner.
                sources.append(SimpleNamespace(owner_employee_id=sales_owner_id))
            sources.append(opp)
            sources.append(extras)
            if lead is not None:
                sources.append(lead)
                sources.append(lead_cf)
            if contact is not None:
                sources.append(contact)
            sources.append(opp_cf)
            stage_title = stage_by_opp.get(opp.id) if need_timeline_stage else None
            if stage_title:
                # First source wins — put timeline stage ahead of ORM current_stage.
                sources.insert(0, SimpleNamespace(current_stage=stage_title))
            rows.append(_ReportRow(*sources))
        return rows

    def _derive_from_leads(self, ctx: TenantContext, company_id: UUID, *, kind: str) -> list:
        leads = self._leads.list(ctx, company_id)
        account_ids = {
            aid if isinstance(aid, UUID) else UUID(str(aid))
            for lead in leads
            for aid in [_row_get(lead, "company_account_id")]
            if aid is not None
        }
        companies = self._companies_by_account_ids(ctx, company_id, account_ids)
        seen: set[str] = set()
        rows: list = []
        for lead in leads:
            account_id = _row_get(lead, "company_account_id")
            account = companies.get(str(account_id)) if account_id else None
            owner_id = self._company_sales_owner_id(account) or getattr(
                lead, "owner_employee_id", None
            )
            if kind == "distributors":
                name = (getattr(lead, "distributor_name", None) or "").strip()
                if not name or name.lower() in seen:
                    continue
                seen.add(name.lower())
                rows.append(
                    SimpleNamespace(
                        distributor_name=name,
                        distributor_contact=getattr(lead, "distributor_contact", None),
                        distributor_contact_person=getattr(lead, "distributor_contact_person", None),
                        distributor_contact_email=getattr(lead, "distributor_contact_email", None),
                        distributor_department=getattr(lead, "distributor_department", None),
                        lead_code=getattr(lead, "lead_code", None),
                        company_name=getattr(lead, "company_name", None),
                        created_by=getattr(lead, "created_by", None),
                        owner_employee_id=owner_id,
                    )
                )
            else:
                name = (getattr(lead, "end_customer_name", None) or "").strip()
                if not name or name.lower() in seen:
                    continue
                seen.add(name.lower())
                rows.append(
                    SimpleNamespace(
                        end_customer_name=name,
                        end_customer_location=getattr(lead, "end_customer_location", None),
                        lead_code=getattr(lead, "lead_code", None),
                        company_name=getattr(lead, "company_name", None),
                        oem_name=getattr(lead, "oem_name", None),
                        distributor_name=getattr(lead, "distributor_name", None),
                        created_by=getattr(lead, "created_by", None),
                        owner_employee_id=owner_id,
                    )
                )
        return rows

    @staticmethod
    def _format_value(value):
        if value is None:
            return None
        if isinstance(value, UUID):
            return str(value)
        if isinstance(value, Decimal):
            # Emit JSON numbers so Excel export can Sum amount columns.
            try:
                return float(value)
            except (TypeError, ValueError, OverflowError):
                return str(value)
        if isinstance(value, datetime):
            return value.isoformat()
        if isinstance(value, date):
            return value.isoformat()
        if isinstance(value, time):
            return value.isoformat()
        return value

    def _row_to_dict(self, row, columns: list[str], *, name_map: dict[str, str] | None = None) -> dict:
        resolve_keys = _EMPLOYEE_NAME_COLUMNS | _USER_NAME_COLUMNS
        out: dict = {}
        record_id = _row_get(row, "id")
        if record_id is not None:
            out["_record_id"] = str(record_id)
        for key in columns:
            value = _row_get(row, key)
            if key in resolve_keys and value is not None and name_map:
                label = name_map.get(str(value))
                out[key] = label if label else self._format_value(value)
            else:
                out[key] = self._format_value(value)
            out[key] = display_report_value(key, out[key])
        return out
