"""Server-side CRM global search — categorized ILIKE across sales entities."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from database.session import SessionLocal
from modules.crm.models.company import CrmCompany
from modules.crm.models.contact import CrmContact
from modules.crm.models.lead import CrmLead
from modules.crm.models.oem import CrmOem
from modules.crm.models.opportunity import CrmOpportunity
from modules.crm.models.ovf import CrmOvf
from modules.crm.models.product import CrmProduct
from modules.crm.models.quote import CrmQuote
from modules.crm.repository.base import CrmScopedRepository
from modules.crm.service.crm_record_visibility import CrmRecordVisibility
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.models.employee import MasterEmployee

DEFAULT_LIMIT = 40
MAX_LIMIT = 100
MIN_QUERY_LEN = 2


def _escape_like(raw: str) -> str:
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _like(pattern: str):
    return pattern


class GlobalSearchService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = CrmScopeValidator(db)
        self._visibility = CrmRecordVisibility(db)

    def search(
        self,
        ctx: TenantContext,
        query: str,
        *,
        company_id: UUID | None = None,
        limit_per_kind: int = DEFAULT_LIMIT,
    ) -> dict:
        q = (query or "").strip()
        if len(q) < MIN_QUERY_LEN:
            return {
                "query": q,
                "companies": [],
                "codes": [],
                "leads": [],
                "opportunities": [],
                "quotes": [],
                "ovfs": [],
                "contacts": [],
                "products": [],
                "oems": [],
                "totals": {},
            }

        cid = self._scope.resolve_list_company_id(ctx, company_id)
        limit = max(1, min(int(limit_per_kind or DEFAULT_LIMIT), MAX_LIMIT))
        pattern = f"%{_escape_like(q)}%"
        creator_id: UUID | None = None
        if self._visibility.requires_creator_scope(ctx):
            creator_id = self._visibility.current_user_id(ctx)

        # One company scan → both company hits and account-code hits.
        companies, codes = self._search_companies_and_codes(
            ctx, cid, pattern, limit, creator_id
        )
        company_ids = {UUID(str(c["id"])) for c in companies}

        # Remaining entity searches run in parallel on dedicated sessions.
        leads: list[dict] = []
        opportunities: list[dict] = []
        quotes: list[dict] = []
        ovfs: list[dict] = []
        contacts: list[dict] = []
        products: list[dict] = []
        oems: list[dict] = []

        def _run(kind: str):
            db = SessionLocal()
            try:
                svc = GlobalSearchService(db)
                if kind == "leads":
                    return kind, svc._search_leads(
                        ctx, cid, pattern, limit, creator_id, company_ids
                    )
                if kind == "opportunities":
                    return kind, svc._search_opportunities(
                        ctx, cid, pattern, limit, creator_id, company_ids
                    )
                if kind == "quotes":
                    return kind, svc._search_quotes(
                        ctx, cid, pattern, limit, creator_id, company_ids
                    )
                if kind == "ovfs":
                    return kind, svc._search_ovfs(
                        ctx, cid, pattern, limit, creator_id, company_ids
                    )
                if kind == "contacts":
                    return kind, svc._search_contacts(
                        ctx, cid, pattern, limit, creator_id, company_ids
                    )
                if kind == "products":
                    return kind, svc._search_products(ctx, cid, pattern, limit)
                return kind, svc._search_oems(ctx, cid, pattern, limit)
            finally:
                db.close()

        kinds = (
            "leads",
            "opportunities",
            "quotes",
            "ovfs",
            "contacts",
            "products",
            "oems",
        )
        with ThreadPoolExecutor(max_workers=len(kinds)) as pool:
            futures = [pool.submit(_run, kind) for kind in kinds]
            for fut in as_completed(futures):
                kind, rows = fut.result()
                if kind == "leads":
                    leads = rows
                elif kind == "opportunities":
                    opportunities = rows
                elif kind == "quotes":
                    quotes = rows
                elif kind == "ovfs":
                    ovfs = rows
                elif kind == "contacts":
                    contacts = rows
                elif kind == "products":
                    products = rows
                else:
                    oems = rows

        return {
            "query": q,
            "companies": companies,
            "codes": codes,
            "leads": leads,
            "opportunities": opportunities,
            "quotes": quotes,
            "ovfs": ovfs,
            "contacts": contacts,
            "products": products,
            "oems": oems,
            "totals": {
                "companies": len(companies),
                "codes": len(codes),
                "leads": len(leads),
                "opportunities": len(opportunities),
                "quotes": len(quotes),
                "ovfs": len(ovfs),
                "contacts": len(contacts),
                "products": len(products),
                "oems": len(oems),
            },
        }

    def _base(self, model, ctx: TenantContext, company_id: UUID | None):
        stmt = select(model).where(model.is_deleted.is_(False))
        stmt = CrmScopedRepository.apply_optional_company_filter(stmt, model, company_id)
        stmt = CrmScopedRepository.apply_crm_filter(stmt, model, ctx, branch_scoped=False)
        return stmt

    def _maybe_creator(self, stmt, model, creator_id: UUID | None):
        if creator_id is not None and hasattr(model, "created_by"):
            stmt = stmt.where(model.created_by == creator_id)
        return stmt

    def _employee_names(self, ctx: TenantContext, employee_ids: set[UUID]) -> dict[UUID, str]:
        ids = [eid for eid in employee_ids if eid]
        if not ids:
            return {}
        stmt = select(MasterEmployee).where(
            MasterEmployee.tenant_id == ctx.tenant_id,
            MasterEmployee.is_deleted.is_(False),
            MasterEmployee.id.in_(ids),
        )
        out: dict[UUID, str] = {}
        for emp in self._db.scalars(stmt).all():
            name = f"{(emp.first_name or '').strip()} {(emp.last_name or '').strip()}".strip()
            if name:
                out[emp.id] = name
        return out

    def _search_companies_and_codes(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
        creator_id: UUID | None,
    ) -> tuple[list[dict], list[dict]]:
        """Single company ILIKE scan; derive both company hits and code hits."""
        stmt = self._base(CrmCompany, ctx, company_id)
        stmt = self._maybe_creator(stmt, CrmCompany, creator_id)
        stmt = stmt.where(
            or_(
                CrmCompany.customer_name.ilike(_like(pattern), escape="\\"),
                CrmCompany.account_number.ilike(_like(pattern), escape="\\"),
                CrmCompany.customer_id_ext.ilike(_like(pattern), escape="\\"),
                CrmCompany.customer_email.ilike(_like(pattern), escape="\\"),
                CrmCompany.phone.ilike(_like(pattern), escape="\\"),
                CrmCompany.billing_city.ilike(_like(pattern), escape="\\"),
                CrmCompany.industry.ilike(_like(pattern), escape="\\"),
            )
        ).order_by(CrmCompany.customer_name.asc()).limit(limit)
        rows = list(self._db.scalars(stmt).all())
        owner_names = self._employee_names(
            ctx, {r.account_owner_id for r in rows if r.account_owner_id}
        )
        needle = pattern.strip("%").lower()
        companies: list[dict] = []
        codes: list[dict] = []
        for r in rows:
            owner = owner_names.get(r.account_owner_id) if r.account_owner_id else None

            def _place(raw: str | None) -> str | None:
                t = (raw or "").strip().strip(",").strip()
                if not t or t.upper() == "N/A":
                    return None
                return t

            location = ", ".join(
                p for p in [_place(r.billing_city), _place(r.billing_state)] if p
            )
            subtitle_bits = [
                r.account_number,
                f"Owner: {owner}" if owner else None,
                r.industry if r.industry and r.industry.lower() != "other" else None,
                location or None,
                r.status,
            ]
            companies.append(
                {
                    "id": str(r.id),
                    "kind": "company",
                    "title": r.customer_name,
                    "subtitle": " · ".join(p for p in subtitle_bits if p) or "Company",
                    "href": f"/crm/companies/{r.id}",
                    "meta": {
                        "account_number": r.account_number,
                        "customer_id_ext": r.customer_id_ext,
                        "status": r.status,
                        "account_owner_id": str(r.account_owner_id)
                        if r.account_owner_id
                        else None,
                        "account_owner": owner,
                        "industry": r.industry,
                        "billing_city": r.billing_city,
                        "billing_state": r.billing_state,
                        "phone": r.phone,
                        "customer_email": r.customer_email,
                        "account_type": r.account_type,
                        "source": r.source,
                    },
                }
            )

            code = None
            code_label = None
            if r.account_number and needle in (r.account_number or "").lower():
                code = r.account_number
                code_label = "Account number"
            elif r.customer_id_ext and needle in (r.customer_id_ext or "").lower():
                code = r.customer_id_ext
                code_label = "External ID"
            if code and len(codes) < limit:
                codes.append(
                    {
                        "id": f"code-{r.id}",
                        "kind": "code",
                        "title": code,
                        "subtitle": " · ".join(
                            p
                            for p in [
                                code_label,
                                r.customer_name,
                                f"Owner: {owner}" if owner else None,
                            ]
                            if p
                        ),
                        "href": f"/crm/companies/{r.id}",
                        "meta": {
                            "account_number": r.account_number,
                            "customer_id_ext": r.customer_id_ext,
                            "company_id": str(r.id),
                            "account_owner": owner,
                        },
                    }
                )
        return companies, codes

    def _search_leads(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
        creator_id: UUID | None,
        matched_company_ids: set[UUID],
    ) -> list[dict]:
        stmt = (
            select(CrmLead, CrmCompany.customer_name)
            .outerjoin(CrmCompany, CrmCompany.id == CrmLead.company_account_id)
            .where(CrmLead.is_deleted.is_(False))
        )
        stmt = CrmScopedRepository.apply_optional_company_filter(stmt, CrmLead, company_id)
        stmt = CrmScopedRepository.apply_crm_filter(stmt, CrmLead, ctx, branch_scoped=False)
        stmt = self._maybe_creator(stmt, CrmLead, creator_id)
        name_expr = func.concat(
            func.coalesce(CrmLead.first_name, ""),
            " ",
            func.coalesce(CrmLead.last_name, ""),
        )
        text_match = or_(
            name_expr.ilike(_like(pattern), escape="\\"),
            CrmLead.lead_code.ilike(_like(pattern), escape="\\"),
            CrmLead.mobile.ilike(_like(pattern), escape="\\"),
            CrmLead.email.ilike(_like(pattern), escape="\\"),
            CrmLead.company_name.ilike(_like(pattern), escape="\\"),
            CrmLead.project_title.ilike(_like(pattern), escape="\\"),
            CrmLead.entity_name.ilike(_like(pattern), escape="\\"),
            CrmLead.end_customer_name.ilike(_like(pattern), escape="\\"),
            CrmLead.dr_number.ilike(_like(pattern), escape="\\"),
            CrmCompany.customer_name.ilike(_like(pattern), escape="\\"),
        )
        if matched_company_ids:
            stmt = stmt.where(
                or_(text_match, CrmLead.company_account_id.in_(matched_company_ids))
            )
        else:
            stmt = stmt.where(text_match)
        stmt = stmt.order_by(CrmLead.created_at.desc()).limit(limit)
        rows = self._db.execute(stmt).all()
        out: list[dict] = []
        for lead, account_name in rows:
            title = " ".join(
                p for p in [lead.first_name, lead.last_name] if p and str(p).strip()
            ).strip() or lead.lead_code
            account = account_name or lead.company_name
            out.append(
                {
                    "id": str(lead.id),
                    "kind": "lead",
                    "title": title,
                    "subtitle": " · ".join(
                        p for p in [lead.lead_code, account, lead.status] if p
                    ),
                    "href": f"/crm/leads/{lead.id}",
                    "meta": {
                        "status": lead.status,
                        "company_account_id": str(lead.company_account_id)
                        if lead.company_account_id
                        else None,
                    },
                }
            )
        return out

    def _search_opportunities(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
        creator_id: UUID | None,
        matched_company_ids: set[UUID],
    ) -> list[dict]:
        stmt = (
            select(CrmOpportunity, CrmCompany.customer_name)
            .outerjoin(CrmCompany, CrmCompany.id == CrmOpportunity.company_account_id)
            .where(CrmOpportunity.is_deleted.is_(False))
        )
        stmt = CrmScopedRepository.apply_optional_company_filter(stmt, CrmOpportunity, company_id)
        stmt = CrmScopedRepository.apply_crm_filter(stmt, CrmOpportunity, ctx, branch_scoped=False)
        stmt = self._maybe_creator(stmt, CrmOpportunity, creator_id)
        text_match = or_(
            CrmOpportunity.opportunity_name.ilike(_like(pattern), escape="\\"),
            CrmOpportunity.opportunity_code.ilike(_like(pattern), escape="\\"),
            CrmOpportunity.project_title.ilike(_like(pattern), escape="\\"),
            CrmOpportunity.current_stage.ilike(_like(pattern), escape="\\"),
            CrmOpportunity.status.ilike(_like(pattern), escape="\\"),
            CrmCompany.customer_name.ilike(_like(pattern), escape="\\"),
        )
        if matched_company_ids:
            stmt = stmt.where(
                or_(
                    text_match,
                    CrmOpportunity.company_account_id.in_(matched_company_ids),
                )
            )
        else:
            stmt = stmt.where(text_match)
        stmt = stmt.order_by(CrmOpportunity.created_at.desc()).limit(limit)
        rows = self._db.execute(stmt).all()
        return [
            {
                "id": str(opp.id),
                "kind": "opportunity",
                "title": opp.opportunity_name,
                "subtitle": " · ".join(
                    p
                    for p in [
                        opp.opportunity_code,
                        account_name,
                        (opp.current_stage or "").replace("_", " "),
                    ]
                    if p
                ),
                "href": f"/crm/opportunities/{opp.id}",
                "meta": {
                    "status": opp.status,
                    "stage": opp.current_stage,
                    "company_account_id": str(opp.company_account_id)
                    if opp.company_account_id
                    else None,
                },
            }
            for opp, account_name in rows
        ]

    def _search_quotes(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
        creator_id: UUID | None,
        matched_company_ids: set[UUID],
    ) -> list[dict]:
        stmt = self._base(CrmQuote, ctx, company_id)
        stmt = self._maybe_creator(stmt, CrmQuote, creator_id)
        text_match = or_(
            CrmQuote.quote_no.ilike(_like(pattern), escape="\\"),
            CrmQuote.subject.ilike(_like(pattern), escape="\\"),
            CrmQuote.account_name.ilike(_like(pattern), escape="\\"),
            CrmQuote.project_title.ilike(_like(pattern), escape="\\"),
            CrmQuote.entity_name.ilike(_like(pattern), escape="\\"),
        )
        if matched_company_ids and hasattr(CrmQuote, "company_account_id"):
            stmt = stmt.where(
                or_(text_match, CrmQuote.company_account_id.in_(matched_company_ids))
            )
        else:
            stmt = stmt.where(text_match)
        stmt = stmt.order_by(CrmQuote.created_at.desc()).limit(limit)
        rows = list(self._db.scalars(stmt).all())
        return [
            {
                "id": str(r.id),
                "kind": "quote",
                "title": r.quote_no,
                "subtitle": " · ".join(
                    p for p in [r.subject, r.account_name, r.quote_stage] if p
                )
                or "Quote",
                "href": f"/crm/quotes/{r.id}",
                "meta": {"stage": r.quote_stage},
            }
            for r in rows
        ]

    def _search_ovfs(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
        creator_id: UUID | None,
        matched_company_ids: set[UUID],
    ) -> list[dict]:
        stmt = self._base(CrmOvf, ctx, company_id)
        stmt = self._maybe_creator(stmt, CrmOvf, creator_id)
        text_match = or_(
            CrmOvf.ovf_no.ilike(_like(pattern), escape="\\"),
            CrmOvf.po_number.ilike(_like(pattern), escape="\\"),
            CrmOvf.customer_name.ilike(_like(pattern), escape="\\"),
            CrmOvf.quote_name.ilike(_like(pattern), escape="\\"),
        )
        if matched_company_ids and hasattr(CrmOvf, "company_account_id"):
            stmt = stmt.where(
                or_(text_match, CrmOvf.company_account_id.in_(matched_company_ids))
            )
        else:
            stmt = stmt.where(text_match)
        stmt = stmt.order_by(CrmOvf.created_at.desc()).limit(limit)
        rows = list(self._db.scalars(stmt).all())
        return [
            {
                "id": str(r.id),
                "kind": "ovf",
                "title": r.ovf_no,
                "subtitle": " · ".join(
                    p for p in [r.po_number, r.customer_name, r.blueprint_state] if p
                )
                or "OVF",
                "href": f"/crm/ovf/{r.id}",
                "meta": {"blueprint_state": r.blueprint_state},
            }
            for r in rows
        ]

    def _search_contacts(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
        creator_id: UUID | None,
        matched_company_ids: set[UUID],
    ) -> list[dict]:
        stmt = (
            select(CrmContact, CrmCompany.customer_name)
            .outerjoin(CrmCompany, CrmCompany.id == CrmContact.company_account_id)
            .where(CrmContact.is_deleted.is_(False))
        )
        stmt = CrmScopedRepository.apply_optional_company_filter(stmt, CrmContact, company_id)
        stmt = CrmScopedRepository.apply_crm_filter(stmt, CrmContact, ctx, branch_scoped=False)
        stmt = self._maybe_creator(stmt, CrmContact, creator_id)
        name_expr = func.concat(
            func.coalesce(CrmContact.first_name, ""),
            " ",
            func.coalesce(CrmContact.last_name, ""),
        )
        text_match = or_(
            name_expr.ilike(_like(pattern), escape="\\"),
            CrmContact.email.ilike(_like(pattern), escape="\\"),
            CrmContact.phone.ilike(_like(pattern), escape="\\"),
            CrmContact.mobile.ilike(_like(pattern), escape="\\"),
            CrmContact.title.ilike(_like(pattern), escape="\\"),
            CrmCompany.customer_name.ilike(_like(pattern), escape="\\"),
        )
        if matched_company_ids:
            stmt = stmt.where(
                or_(text_match, CrmContact.company_account_id.in_(matched_company_ids))
            )
        else:
            stmt = stmt.where(text_match)
        stmt = stmt.order_by(CrmContact.created_at.desc()).limit(limit)
        rows = self._db.execute(stmt).all()
        out: list[dict] = []
        for contact, account_name in rows:
            title = " ".join(
                p for p in [contact.first_name, contact.last_name] if p and str(p).strip()
            ).strip() or "Contact"
            href = (
                f"/crm/companies/{contact.company_account_id}/contacts"
                if contact.company_account_id
                else "/crm/contacts"
            )
            out.append(
                {
                    "id": str(contact.id),
                    "kind": "contact",
                    "title": title,
                    "subtitle": " · ".join(
                        p for p in [account_name, contact.email, contact.mobile] if p
                    )
                    or "Contact",
                    "href": href,
                    "meta": {"company_account_id": str(contact.company_account_id)},
                }
            )
        return out

    def _search_products(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
    ) -> list[dict]:
        stmt = self._base(CrmProduct, ctx, company_id)
        stmt = stmt.where(
            or_(
                CrmProduct.product_name.ilike(_like(pattern), escape="\\"),
                CrmProduct.product_code.ilike(_like(pattern), escape="\\"),
                CrmProduct.product_type.ilike(_like(pattern), escape="\\"),
                CrmProduct.hsn_sac.ilike(_like(pattern), escape="\\"),
            )
        ).order_by(CrmProduct.product_name.asc()).limit(limit)
        rows = list(self._db.scalars(stmt).all())
        return [
            {
                "id": str(r.id),
                "kind": "product",
                "title": r.product_name,
                "subtitle": " · ".join(
                    p for p in [r.product_code, getattr(r, "product_type", None)] if p
                )
                or "Product",
                "href": "/crm/products",
                "meta": {"product_code": r.product_code},
            }
            for r in rows
        ]

    def _search_oems(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        pattern: str,
        limit: int,
    ) -> list[dict]:
        stmt = self._base(CrmOem, ctx, company_id)
        stmt = stmt.where(
            or_(
                CrmOem.oem_name.ilike(_like(pattern), escape="\\"),
                CrmOem.oem_code.ilike(_like(pattern), escape="\\"),
                CrmOem.contact_person.ilike(_like(pattern), escape="\\"),
                CrmOem.contact_email.ilike(_like(pattern), escape="\\"),
            )
        ).order_by(CrmOem.oem_name.asc()).limit(limit)
        rows = list(self._db.scalars(stmt).all())
        return [
            {
                "id": str(r.id),
                "kind": "oem",
                "title": r.oem_name,
                "subtitle": " · ".join(
                    p for p in [r.oem_code, r.contact_person] if p
                )
                or "OEM",
                "href": "/crm/oem",
                "meta": {"oem_code": r.oem_code},
            }
            for r in rows
        ]
