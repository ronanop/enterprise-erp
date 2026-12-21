"""Local-only Zoho CRM → iConnect CRM importer (Docker Postgres / MinIO).

Usage (from apps/api, host):
  $env:DATABASE_URL='postgresql+psycopg://erp-postgres:erp-postgres@localhost:5433/erp'
  $env:PII_ENCRYPTION_KEY=(docker exec erp-api printenv PII_ENCRYPTION_KEY)
  .venv\\Scripts\\python.exe -m scripts.zoho_crm_import_local --phase all

Phases: owners | lookups | companies | contacts | leads | opportunities | quotes | notes | attachments | all
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import UUID, uuid4

from sqlalchemy import select, text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402
from modules.crm.models.company import CrmCompany  # noqa: E402
from modules.crm.models.contact import CrmContact  # noqa: E402
from modules.crm.models.lead import CrmLead  # noqa: E402
from modules.crm.models.lead_source import CrmLeadSource  # noqa: E402
from modules.crm.models.opportunity import CrmOpportunity  # noqa: E402
from modules.crm.models.pipeline import CrmPipeline  # noqa: E402
from modules.crm.models.quote import CrmQuote, CrmQuoteLine  # noqa: E402
from modules.crm.models.lead_activity import CrmLeadActivity  # noqa: E402
from modules.foundation.models.security import (  # noqa: E402
    SecTenant,
    SecUser,
    SecUserOrgScope,
)
from modules.foundation.service.user_service import UserService  # noqa: E402
from modules.master_data.models.employee import MasterEmployee  # noqa: E402
from modules.organization.models.branch import OrgBranch  # noqa: E402
from modules.organization.models.company import OrgCompany  # noqa: E402
from modules.organization.models.hierarchy import OrgDepartment  # noqa: E402
from scripts.zoho_blueprint_mapping import map_stage  # noqa: E402
from security.field_crypto import pii_lookup  # noqa: E402
from security.password import PasswordHasher  # noqa: E402

# Host default; in Docker set ZOHO_DATA_DIR=/zoho/Data_001/Data
_DEFAULT_ZOHO = Path(r"C:\Users\cache\Downloads\zoho") / "Data_001(1)" / "Data"
DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_ZOHO)))
USERS_CSV = DATA_DIR / "Users_001.csv"
ZOHO_ROOT = Path(os.environ.get("ZOHO_ROOT", str(_DEFAULT_ZOHO.parent.parent)))

TENANT_CODE = "BOOTSTRAP"
ORG_COMPANY_CODE = "DEMOCO"
IMPORT_PASSWORD = "ZohoImport1!"
NIL = UUID("00000000-0000-0000-0000-000000000000")

# Typos / aliases in Zoho export → preferred local email
EMAIL_ALIASES = {
    "deeksha@chachedigitech.com": "deeksha@cachedigitech.com",
    "shraddha@cachedigitech.com": "shraddha.gupta@cachedigitech.com",
}

LEAD_STATUS_MAP = {
    "attempted to contact": "contacted",
    "contact in future": "contacted",
    "contacted": "contacted",
    "junk lead": "unqualified",
    "lost lead": "lost",
    "not contacted": "new",
    "pre-qualified": "qualified",
    "not qualified": "unqualified",
    "qualified": "qualified",
    "converted": "converted",
    "new": "new",
}

OPP_STAGE_MAP = {
    "qualification": "qualification",
    "needs analysis": "discovery",
    "value proposition": "discovery",
    "id. decision makers": "discovery",
    "perception analysis": "discovery",
    "proposal/price quote": "proposal",
    "proposal": "proposal",
    "negotiation/review": "negotiation",
    "negotiation": "negotiation",
    "closed won": "won",
    "closed lost": "lost",
    "closed-won": "won",
    "closed-lost": "lost",
}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def norm_email(raw: str | None) -> str:
    e = (raw or "").strip().lower()
    return EMAIL_ALIASES.get(e, e)


def parse_dt(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    s = str(raw).strip()
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
        "%Y-%m-%d",
    ):
        try:
            dt = datetime.strptime(s.replace("+05:30", "+0530"), fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt
        except ValueError:
            continue
    return None


_PARSE_DATE_SENTINEL = object()


def parse_date(raw: str | None, default: date | None | object = _PARSE_DATE_SENTINEL) -> date | None:
    """Parse a date.

    - Omit ``default`` → fall back to ``date.today()`` (legacy import behaviour).
    - Pass ``default=None`` → return None when parse fails (no invented date).
    - Pass a date → use that fallback.
    """
    dt = parse_dt(raw)
    if dt:
        return dt.date()
    if default is _PARSE_DATE_SENTINEL:
        return date.today()
    return default  # type: ignore[return-value]


def money(raw: str | None) -> Decimal:
    if raw is None or str(raw).strip() == "":
        return Decimal("0")
    try:
        return Decimal(str(raw).replace(",", "").strip())
    except InvalidOperation:
        return Decimal("0")


def clip(s: str | None, n: int, fallback: str = "") -> str:
    t = (s or "").strip() or fallback
    return t[:n]


def slug_code(prefix: str, zoho_id: str) -> str:
    tail = re.sub(r"[^A-Za-z0-9]", "", zoho_id)[-12:] or uuid4().hex[:12]
    return f"{prefix}-{tail}"[:50]


class Ctx:
    def __init__(self, db):
        self.db = db
        self.tenant: SecTenant | None = None
        self.org: OrgCompany | None = None
        self.branch: OrgBranch | None = None
        self.dept: OrgDepartment | None = None
        self.admin: SecUser | None = None
        self.owner_by_zoho: dict[str, UUID] = {}  # zoho user record id → employee id
        self.owner_by_email: dict[str, UUID] = {}
        self.default_owner: UUID | None = None
        self.lead_sources: dict[str, UUID] = {}  # code → id
        self.default_lead_source: UUID | None = None
        self.pipeline_id: UUID | None = None
        self.id_map: dict[str, dict[str, UUID]] = {
            "company": {},
            "contact": {},
            "lead": {},
            "opportunity": {},
            "quote": {},
        }


def load_ctx(db) -> Ctx:
    ctx = Ctx(db)
    ctx.tenant = db.scalar(select(SecTenant).where(SecTenant.tenant_code == TENANT_CODE))
    if not ctx.tenant:
        raise RuntimeError("BOOTSTRAP tenant missing")
    ctx.org = db.scalar(
        select(OrgCompany).where(
            OrgCompany.tenant_id == ctx.tenant.id,
            OrgCompany.company_code == ORG_COMPANY_CODE,
            OrgCompany.is_deleted.is_(False),
        )
    )
    ctx.branch = db.scalar(
        select(OrgBranch).where(
            OrgBranch.company_id == ctx.org.id,
            OrgBranch.branch_code == "HQ",
            OrgBranch.is_deleted.is_(False),
        )
    )
    ctx.dept = db.scalar(
        select(OrgDepartment).where(
            OrgDepartment.company_id == ctx.org.id,
            OrgDepartment.is_deleted.is_(False),
        )
    )
    ctx.admin = db.scalar(
        select(SecUser).where(
            SecUser.tenant_id == ctx.tenant.id,
            SecUser.email == "admin@example.com",
            SecUser.is_deleted.is_(False),
        )
    ) or db.scalar(
        select(SecUser).where(
            SecUser.tenant_id == ctx.tenant.id,
            SecUser.email == "admin@cachedigitech.com",
            SecUser.is_deleted.is_(False),
        )
    )
    if not all([ctx.org, ctx.branch, ctx.dept, ctx.admin]):
        raise RuntimeError("DEMOCO org/branch/dept/admin incomplete")
    return ctx


def ensure_org_scope(ctx: Ctx, user_id: UUID) -> None:
    exists = ctx.db.scalar(
        select(SecUserOrgScope).where(
            SecUserOrgScope.user_id == user_id,
            SecUserOrgScope.company_id == ctx.org.id,
        )
    )
    if exists:
        return
    ctx.db.add(
        SecUserOrgScope(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            user_id=user_id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            is_default=True,
            assigned_at=utcnow(),
            assigned_by=ctx.admin.id,
        )
    )


def ensure_user_employee(ctx: Ctx, email: str, first: str, last: str, zoho_user_id: str) -> UUID:
    email = norm_email(email)
    first = clip(first, 100, "Zoho")
    last = clip(last, 100, "User")
    display = f"{first} {last}".strip()

    user = ctx.db.scalar(
        select(SecUser).where(
            SecUser.tenant_id == ctx.tenant.id,
            SecUser.email == email,
            SecUser.is_deleted.is_(False),
        )
    )
    if user is None:
        created = UserService(ctx.db).create_user(
            tenant_id=ctx.tenant.id,
            email=email,
            password=IMPORT_PASSWORD,
            display_name=display,
            user_type="employee",
            created_by=ctx.admin.id,
        )
        user = ctx.db.scalar(select(SecUser).where(SecUser.id == created.id))
    else:
        user.password_hash = PasswordHasher.hash_password(IMPORT_PASSWORD)
        user.status = "active"
        user.failed_login_count = 0
        user.locked_until = None

    ensure_org_scope(ctx, user.id)

    emp = ctx.db.scalar(
        select(MasterEmployee).where(
            MasterEmployee.company_id == ctx.org.id,
            MasterEmployee.user_id == user.id,
            MasterEmployee.is_deleted.is_(False),
        )
    )
    if emp is None:
        email_key = pii_lookup(email)
        if email_key:
            emp = ctx.db.scalar(
                select(MasterEmployee).where(
                    MasterEmployee.company_id == ctx.org.id,
                    MasterEmployee.email_lookup == email_key,
                    MasterEmployee.is_deleted.is_(False),
                )
            )
    if emp is None:
        # unique employee_code per company
        code = slug_code("ZOHO", zoho_user_id)
        clash = ctx.db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.company_id == ctx.org.id,
                MasterEmployee.employee_code == code,
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if clash:
            code = f"ZOHO-{uuid4().hex[:10]}"
        # unique mobile_lookup — avoid all ZOHO owners sharing 9999999999
        mobile = f"9{abs(hash(email)) % 10_000_000_000:010d}"[:10]
        emp = MasterEmployee(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            department_id=ctx.dept.id,
            employee_code=code,
            first_name=first,
            last_name=last,
            email=email,
            mobile=mobile,
            designation="Zoho CRM Import Owner",
            date_of_joining=date(2020, 1, 1),
            status="active",
            user_id=user.id,
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(emp)
        ctx.db.flush()
    else:
        if emp.user_id is None:
            emp.user_id = user.id
        emp.status = "active"
    user.employee_id = emp.id
    ctx.owner_by_email[email] = emp.id
    ctx.owner_by_zoho[zoho_user_id] = emp.id
    return emp.id


def phase_owners(ctx: Ctx) -> None:
    rows = read_csv(USERS_CSV)
    created = 0
    linked = 0
    for r in rows:
        email = norm_email(r.get("Email"))
        zid = (r.get("Record Id") or "").strip()
        if not email or not zid:
            continue
        before = ctx.db.scalar(
            select(MasterEmployee.id)
            .join(SecUser, SecUser.id == MasterEmployee.user_id)
            .where(
                SecUser.email == email,
                MasterEmployee.company_id == ctx.org.id,
                MasterEmployee.is_deleted.is_(False),
            )
        )
        emp_id = ensure_user_employee(
            ctx,
            email=email,
            first=r.get("First Name") or "",
            last=r.get("Last Name") or "",
            zoho_user_id=zid,
        )
        if before:
            linked += 1
        else:
            created += 1
        ctx.owner_by_zoho[zid] = emp_id
    # default owner = admin employee or first zoho
    admin_emp = ctx.db.scalar(
        select(MasterEmployee).where(
            MasterEmployee.company_id == ctx.org.id,
            MasterEmployee.user_id == ctx.admin.id,
            MasterEmployee.is_deleted.is_(False),
        )
    )
    if admin_emp:
        ctx.default_owner = admin_emp.id
    elif ctx.owner_by_zoho:
        ctx.default_owner = next(iter(ctx.owner_by_zoho.values()))
    else:
        raise RuntimeError("No default owner employee")
    ctx.db.commit()
    print(f"owners: created_or_ensured={created + linked} newish={created} default={ctx.default_owner}")


def refresh_owner_maps(ctx: Ctx) -> None:
    rows = read_csv(USERS_CSV)
    for r in rows:
        email = norm_email(r.get("Email"))
        zid = (r.get("Record Id") or "").strip()
        if not email or not zid:
            continue
        emp = ctx.db.scalar(
            select(MasterEmployee)
            .join(SecUser, SecUser.id == MasterEmployee.user_id)
            .where(
                SecUser.email == email,
                MasterEmployee.company_id == ctx.org.id,
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if emp:
            ctx.owner_by_zoho[zid] = emp.id
            ctx.owner_by_email[email] = emp.id
    admin_emp = ctx.db.scalar(
        select(MasterEmployee).where(
            MasterEmployee.company_id == ctx.org.id,
            MasterEmployee.user_id == ctx.admin.id,
            MasterEmployee.is_deleted.is_(False),
        )
    )
    ctx.default_owner = admin_emp.id if admin_emp else next(iter(ctx.owner_by_zoho.values()))


def owner_uuid(ctx: Ctx, zoho_user_id: str | None) -> UUID:
    zid = (zoho_user_id or "").strip()
    if zid and zid in ctx.owner_by_zoho:
        return ctx.owner_by_zoho[zid]
    return ctx.default_owner  # type: ignore[return-value]


def phase_lookups(ctx: Ctx) -> None:
    # Lead sources from Zoho distinct values + defaults
    sources = {
        "OTHER": "Other",
        "WEB": "Website",
        "REFERRAL": "Referral",
        "COLD_CALL": "Cold Call",
        "EVENT": "Event",
        "ADVERTISEMENT": "Advertisement",
        "MULTI_TIER": "Multi-Tier",
    }
    for path_name in ("Leads_001.csv", "Opportunities_001.csv", "Contacts_001.csv"):
        p = DATA_DIR / path_name
        if not p.exists():
            continue
        for r in read_csv(p):
            raw = (r.get("Lead Source") or "").strip()
            if not raw:
                continue
            code = re.sub(r"[^A-Z0-9]+", "_", raw.upper())[:40] or "OTHER"
            sources.setdefault(code, raw[:100])

    for code, name in sources.items():
        row = ctx.db.scalar(
            select(CrmLeadSource).where(
                CrmLeadSource.company_id == ctx.org.id,
                CrmLeadSource.source_code == code,
                CrmLeadSource.is_deleted.is_(False),
            )
        )
        if not row:
            row = CrmLeadSource(
                id=uuid4(),
                tenant_id=ctx.tenant.id,
                company_id=ctx.org.id,
                source_code=code,
                source_name=name,
                status="active",
                created_by=ctx.admin.id,
                updated_by=ctx.admin.id,
            )
            ctx.db.add(row)
            ctx.db.flush()
        ctx.lead_sources[code] = row.id
    ctx.default_lead_source = ctx.lead_sources.get("OTHER") or next(iter(ctx.lead_sources.values()))

    pipe = ctx.db.scalar(
        select(CrmPipeline).where(
            CrmPipeline.company_id == ctx.org.id,
            CrmPipeline.is_deleted.is_(False),
            CrmPipeline.is_default.is_(True),
        )
    )
    if not pipe:
        pipe = ctx.db.scalar(
            select(CrmPipeline).where(
                CrmPipeline.company_id == ctx.org.id,
                CrmPipeline.is_deleted.is_(False),
            )
        )
    if not pipe:
        stages = [
            {"code": "qualification", "name": "Qualification"},
            {"code": "discovery", "name": "Discovery"},
            {"code": "proposal", "name": "Proposal"},
            {"code": "negotiation", "name": "Negotiation"},
            {"code": "won", "name": "Won"},
            {"code": "lost", "name": "Lost"},
        ]
        pipe = CrmPipeline(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            pipeline_code="ZOHO_DEFAULT",
            pipeline_name="Zoho Import Default",
            stages_json={"stages": stages},
            is_default=True,
            status="active",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(pipe)
        ctx.db.flush()
    ctx.pipeline_id = pipe.id
    ctx.db.commit()
    print(f"lookups: lead_sources={len(ctx.lead_sources)} pipeline={ctx.pipeline_id}")


def refresh_lookups(ctx: Ctx) -> None:
    for row in ctx.db.scalars(
        select(CrmLeadSource).where(
            CrmLeadSource.company_id == ctx.org.id,
            CrmLeadSource.is_deleted.is_(False),
        )
    ):
        ctx.lead_sources[row.source_code] = row.id
    ctx.default_lead_source = ctx.lead_sources.get("OTHER") or next(iter(ctx.lead_sources.values()))
    pipe = ctx.db.scalar(
        select(CrmPipeline).where(
            CrmPipeline.company_id == ctx.org.id,
            CrmPipeline.is_deleted.is_(False),
            CrmPipeline.is_default.is_(True),
        )
    ) or ctx.db.scalar(
        select(CrmPipeline).where(
            CrmPipeline.company_id == ctx.org.id,
            CrmPipeline.is_deleted.is_(False),
        )
    )
    ctx.pipeline_id = pipe.id


def lead_source_id(ctx: Ctx, raw: str | None) -> UUID:
    raw = (raw or "").strip()
    if not raw:
        return ctx.default_lead_source  # type: ignore[return-value]
    code = re.sub(r"[^A-Z0-9]+", "_", raw.upper())[:40] or "OTHER"
    if code not in ctx.lead_sources:
        row = CrmLeadSource(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            source_code=code,
            source_name=raw[:100],
            status="active",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(row)
        ctx.db.flush()
        ctx.lead_sources[code] = row.id
    return ctx.lead_sources[code]


def existing_by_zoho(ctx: Ctx, table: str, zoho_id: str) -> UUID | None:
    # Prefer in-memory + DB custom_fields / customer_id_ext
    if zoho_id in ctx.id_map.get(table, {}):
        return ctx.id_map[table][zoho_id]
    if table == "company":
        row = ctx.db.scalar(
            select(CrmCompany.id).where(
                CrmCompany.company_id == ctx.org.id,
                CrmCompany.customer_id_ext == zoho_id,
                CrmCompany.is_deleted.is_(False),
            )
        )
        return row
    sql = {
        "contact": "SELECT id FROM crm.crm_contact WHERE company_id=:c AND is_deleted=false AND custom_fields->>'zoho_id'=:z LIMIT 1",
        "lead": "SELECT id FROM crm.crm_lead WHERE company_id=:c AND is_deleted=false AND custom_fields->>'zoho_id'=:z LIMIT 1",
        "opportunity": "SELECT id FROM crm.crm_opportunity WHERE company_id=:c AND is_deleted=false AND custom_fields->>'zoho_id'=:z LIMIT 1",
        "quote": "SELECT id FROM crm.crm_quote WHERE company_id=:c AND is_deleted=false AND custom_fields->>'zoho_id'=:z LIMIT 1",
    }.get(table)
    if not sql:
        return None
    return ctx.db.execute(text(sql), {"c": str(ctx.org.id), "z": zoho_id}).scalar()


def zoho_extras(row: dict, mapped_keys: set[str]) -> dict:
    out = {"zoho_id": (row.get("Record Id") or "").strip(), "import_source": "zoho"}
    for k, v in row.items():
        if k in mapped_keys:
            continue
        if v is None or str(v).strip() == "":
            continue
        out[k] = str(v)[:2000]
    return out


def phase_companies(ctx: Ctx) -> None:
    rows = read_csv(DATA_DIR / "Company_001.csv")
    mapped = {
        "Record Id",
        "Account Name",
        "Account Number",
        "Phone",
        "Website",
        "Account Type",
        "Industry",
        "Account Owner.id",
        "Billing Street",
        "Billing City",
        "Billing State",
        "Billing Code",
        "Billing Country",
        "Shipping Street",
        "Shipping City",
        "Shipping State",
        "Shipping Code",
        "Shipping Country",
        "Description",
        "Rating",
    }
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        ex = existing_by_zoho(ctx, "company", zid)
        if ex:
            ctx.id_map["company"][zid] = ex
            n_skip += 1
            continue
        # Zoho often repeats "0" / blanks — always key uniqueness off zoho id
        raw_acct = clip(r.get("Account Number"), 40)
        acct_no = slug_code("ACC", zid)
        if raw_acct and raw_acct not in ("0", "00", "000"):
            candidate = f"{raw_acct}-{acct_no[-8:]}"[:50]
            clash = ctx.db.scalar(
                select(CrmCompany.id).where(
                    CrmCompany.company_id == ctx.org.id,
                    CrmCompany.account_number == candidate,
                    CrmCompany.is_deleted.is_(False),
                )
            )
            if not clash:
                acct_no = candidate
        obj = CrmCompany(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            account_number=acct_no,
            customer_name=clip(r.get("Account Name"), 255, "Unnamed Account"),
            account_owner_id=owner_uuid(ctx, r.get("Account Owner.id")),
            account_type=clip(r.get("Account Type"), 50) or None,
            industry=clip(r.get("Industry"), 100, "Other"),
            source="zoho_import",
            rating=clip(r.get("Rating"), 30) or None,
            phone=clip(r.get("Phone"), 30) or None,
            website=clip(r.get("Website"), 255) or None,
            customer_id_ext=zid,
            billing_street=clip(r.get("Billing Street"), 255, "N/A"),
            billing_city=clip(r.get("Billing City"), 100, "N/A"),
            billing_state=clip(r.get("Billing State"), 100, "N/A"),
            billing_code=clip(r.get("Billing Code"), 30, "000000"),
            billing_country=clip(r.get("Billing Country"), 100, "India"),
            shipping_street=clip(r.get("Shipping Street"), 255) or None,
            shipping_city=clip(r.get("Shipping City"), 100) or None,
            shipping_state=clip(r.get("Shipping State"), 100) or None,
            shipping_code=clip(r.get("Shipping Code"), 30) or None,
            shipping_country=clip(r.get("Shipping Country"), 100) or None,
            description=r.get("Description") or None,
            status="active",
            locked=False,
            custom_fields=zoho_extras(r, mapped),
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        created = parse_dt(r.get("Created Time"))
        if created:
            obj.created_at = created
        ctx.db.add(obj)
        ctx.id_map["company"][zid] = obj.id
        n_new += 1
        if i % 200 == 0:
            ctx.db.flush()
            print(f"  companies progress {i}/{len(rows)}")
    ctx.db.commit()
    print(f"companies: new={n_new} skipped={n_skip} mapped={len(ctx.id_map['company'])}")


def phase_contacts(ctx: Ctx) -> None:
    rows = read_csv(DATA_DIR / "Contacts_001.csv")
    mapped = {
        "Record Id",
        "First Name",
        "Last Name",
        "Email",
        "Phone",
        "Mobile",
        "Title",
        "Account Name.id",
        "Contact Owner.id",
    }
    n_new = n_skip = n_orphan = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        ex = existing_by_zoho(ctx, "contact", zid)
        if ex:
            ctx.id_map["contact"][zid] = ex
            n_skip += 1
            continue
        parent_z = (r.get("Account Name.id") or "").strip()
        parent_id = ctx.id_map["company"].get(parent_z) or existing_by_zoho(ctx, "company", parent_z)
        if not parent_id:
            n_orphan += 1
            continue
        obj = CrmContact(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            company_account_id=parent_id,
            first_name=clip(r.get("First Name"), 100, "Unknown"),
            last_name=clip(r.get("Last Name"), 100) or None,
            email=clip(r.get("Email"), 255) or None,
            phone=clip(r.get("Phone"), 30) or None,
            mobile=clip(r.get("Mobile"), 30) or None,
            title=clip(r.get("Title"), 100) or None,
            owner_id=owner_uuid(ctx, r.get("Contact Owner.id")),
            is_primary=False,
            status="active",
            custom_fields=zoho_extras(r, mapped),
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        ctx.id_map["contact"][zid] = obj.id
        n_new += 1
        if i % 200 == 0:
            ctx.db.flush()
            print(f"  contacts progress {i}/{len(rows)}")
    ctx.db.commit()
    print(f"contacts: new={n_new} skipped={n_skip} orphan_no_account={n_orphan}")


def map_lead_status(raw: str | None) -> str:
    s = (raw or "").strip().lower()
    return LEAD_STATUS_MAP.get(s, "new")


def phase_leads(ctx: Ctx) -> None:
    """Import leads with company link + full Zoho field snapshot.

    Full field promotion / company linking for existing rows is handled by
    ``python -m scripts.zoho_lead_fields_backfill`` (run after companies).
    """
    rows = read_csv(DATA_DIR / "Leads_001.csv")
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        ex = existing_by_zoho(ctx, "lead", zid)
        if ex:
            ctx.id_map["lead"][zid] = ex
            n_skip += 1
            continue
        acct_z = (r.get("Company..id") or r.get("Converted Account.id") or "").strip()
        acct_id = ctx.id_map["company"].get(acct_z) or existing_by_zoho(ctx, "company", acct_z)
        status_raw = (r.get("Lead Status") or "").strip().lower()
        status = "lost" if "lost" in status_raw else map_lead_status(r.get("Lead Status"))
        blueprint = "lost" if status == "lost" else "open"
        mobile = clip(r.get("Mobile") or r.get("Phone"), 50, "0000000000")
        # Persist every CSV column (including mapped) so nothing is dropped.
        extras = {"zoho_id": zid, "import_source": "zoho"}
        for k, v in r.items():
            if v is None or str(v).strip() == "":
                continue
            extras[k] = str(v)[:2000]
        obj = CrmLead(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            department_id=ctx.dept.id,
            lead_code=slug_code("LEAD", zid),
            document_date=parse_date(r.get("Created Time")),
            first_name=clip(r.get("First Name"), 100, "Unknown"),
            last_name=clip(r.get("Last Name"), 100) or None,
            salutation=clip(r.get("Salutation"), 20) or None,
            designation=clip(r.get("Title"), 100) or None,
            company_name=clip(r.get("Company"), 255) or None,
            company_account_id=acct_id,
            email=clip(r.get("Email") or r.get("Company Email"), 255) or None,
            mobile=mobile,
            lead_source_id=lead_source_id(ctx, r.get("Lead Source")),
            owner_employee_id=owner_uuid(ctx, r.get("Lead Owner.id")),
            industry=clip(r.get("Industry") or r.get("Industry."), 100) or None,
            status=status,
            blueprint_state=blueprint,
            project_title=clip(r.get("Client's Project Name") or r.get("Customer's Project Tittle"), 255) or None,
            product_type=clip(r.get("Product Type"), 500) or None,
            purchase_model=clip(r.get("Purchase Model"), 100) or None,
            requirement_type=clip(r.get("Requirement Type"), 100) or None,
            sub_product=clip(r.get("Sub Product"), 100) or None,
            sub_product_category=clip(r.get("Sub Product Category") or r.get("Sub"), 500) or None,
            dr_number=clip(r.get("DR Number") or r.get("Cache Lead ID"), 100) or None,
            new_dr_number=clip(r.get("New DR Number"), 100) or None,
            deal_type=clip(r.get("Type"), 500) or None,
            expected_amount=money(r.get("Expected Business Amount")) if (r.get("Expected Business Amount") or "").strip() else None,
            expected_closure_date=parse_date(r.get("Expected Closure Date"), default=None) if (r.get("Expected Closure Date") or "").strip() else None,
            street=clip(r.get("Street"), 255) or None,
            city=clip(r.get("City"), 100) or None,
            state=clip(r.get("State"), 100) or None,
            zip=clip(r.get("Zip Code"), 30) or None,
            country=clip(r.get("Country"), 100) or None,
            notes=clip(r.get("Description") or r.get("Detail"), 5000) or None,
            end_customer_name=clip(r.get("End Customer") or r.get("Customer Name"), 255) or None,
            entity_email=clip(r.get("Entity Email"), 255) or None,
            entity_address=clip(r.get("Entity Address"), 2000) or None,
            entity_gst=clip(r.get("Entity GST No."), 30) or None,
            entity_contact=clip(r.get("Entity Contact Number"), 100) or None,
            oem_name=clip(r.get("OEM Name"), 255) or None,
            locked=(r.get("Locked") or "").strip().lower() in {"true", "1", "yes"},
            custom_fields=extras,
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        created = parse_dt(r.get("Created Time"))
        if created:
            obj.created_at = created
        ctx.db.add(obj)
        ctx.id_map["lead"][zid] = obj.id
        n_new += 1
        if i % 100 == 0:
            ctx.db.flush()
    ctx.db.commit()
    print(f"leads: new={n_new} skipped={n_skip}")


def map_opp_stage(raw: str | None) -> tuple[str, str]:
    s = (raw or "").strip().lower()
    stage = OPP_STAGE_MAP.get(s)
    if not stage:
        if "won" in s:
            stage = "won"
        elif "lost" in s:
            stage = "lost"
        elif "propos" in s:
            stage = "proposal"
        elif "negot" in s:
            stage = "negotiation"
        else:
            stage = "qualification"
    status = "won" if stage == "won" else "lost" if stage == "lost" else "open"
    return stage, status


def _truthy_zoho(raw: str | None) -> bool:
    s = (raw or "").strip().lower()
    return s in {"yes", "y", "true", "1", "received", "done"}


def _purchase_model(raw: str | None) -> str | None:
    s = (raw or "").strip().lower()
    if s in {"capex", "opex"}:
        return s
    if "capex" in s or "outright" in s:
        return "capex"
    if "opex" in s or "lease" in s:
        return "opex"
    return None


def _product_flags(product_type: str | None) -> tuple[bool, bool, bool]:
    parts = {p.strip().lower() for p in (product_type or "").replace("&", ",").split(",") if p.strip()}
    return ("hardware" in parts, "software" in parts, "services" in parts or "service" in parts)


def opportunity_custom_fields_from_row(row: dict) -> dict:
    """Persist every non-empty Opportunities CSV column (including mapped ones)."""
    out: dict = {"zoho_id": (row.get("Record Id") or "").strip(), "import_source": "zoho"}
    for k, v in row.items():
        if v is None or str(v).strip() == "":
            continue
        out[k] = str(v)[:2000]
    return out


def apply_opportunity_csv_row(obj: CrmOpportunity, r: dict, *, owner_id, acct_id) -> None:
    """Map Opportunities_001.csv columns onto first-class opportunity fields.

    Deal Process New ``Stage`` drives ``blueprint_state`` via
    ``zoho_blueprint_mapping``. Classic ``OPP_STAGE_MAP`` only fills legacy
    ``current_stage`` labels and must not clear blueprint. Raw Zoho Stage is
    always stored as ``custom_fields.zoho_stage``.
    """
    zoho_stage_raw = (r.get("Stage") or "").strip()
    heal = map_stage(zoho_stage_raw)
    stage, status = map_opp_stage(zoho_stage_raw)
    # Prefer Deal Process New operational status when mapped.
    if heal.band != "quarantine" and heal.opp_status:
        status = heal.opp_status
        if heal.opp_status == "won":
            stage = "won"
        elif heal.opp_status == "lost":
            stage = "lost"
    prob_raw = (r.get("Probability (%)") or "").strip()
    try:
        prob = max(0, min(100, int(float(prob_raw)))) if prob_raw else (100 if stage == "won" else 0)
    except ValueError:
        prob = 0
    revenue = money(r.get("Expected Revenue") or r.get("Amount"))
    business_amt = money(r.get("Expected Business Amount"))
    if revenue == 0 and business_amt > 0:
        revenue = business_amt
    close = None
    if (r.get("Closing Date") or "").strip():
        close = parse_date(r.get("Closing Date"), default=None)
    elif (r.get("Expected Closure Date") or "").strip():
        close = parse_date(r.get("Expected Closure Date"), default=None)
    product_type = clip(r.get("Product Type"), 255) or None
    hw, sw, svc = _product_flags(product_type)
    project_title = (
        clip(r.get("Client's Project Name"), 255)
        or clip(r.get("Deal Name"), 255)
        or None
    )
    deal_reg = (
        clip(r.get("DR Number"), 100)
        or clip(r.get("New DR Number"), 100)
        or clip(r.get("Opportunity Auto No."), 100)
        or None
    )
    lost_reason = clip(r.get("Reason - Loss") or r.get("Reason For Loss"), 255) or None
    won_amt_raw = (r.get("Deal Won Amount") or "").strip()
    deal_won = money(won_amt_raw) if won_amt_raw else None
    purchase = _purchase_model(r.get("Purchase Model"))
    sub_product = (
        clip(r.get("Sub Product Category"), 100)
        or clip(r.get("Sub Product Category.."), 100)
        or None
    )
    notes = clip(r.get("Description") or r.get("Description ."), 5000) or None

    obj.opportunity_name = clip(r.get("Deal Name"), 255, "Unnamed Deal")
    obj.document_date = parse_date(r.get("Created Time"))
    obj.current_stage = stage
    obj.status = status
    if heal.band != "quarantine" and heal.opp_blueprint:
        obj.blueprint_state = heal.opp_blueprint
    obj.expected_revenue = revenue
    obj.probability_percent = prob
    obj.expected_close_date = close
    obj.owner_employee_id = owner_id
    obj.company_account_id = acct_id
    obj.project_title = project_title
    obj.product_type = product_type
    obj.has_hardware = hw
    obj.has_software = sw
    obj.has_services = svc
    obj.purchase_model = purchase
    obj.deal_reg_number = deal_reg
    obj.notes = notes
    obj.lost_reason = lost_reason
    obj.deal_won_amount = deal_won
    obj.cloud_sub_product = sub_product
    obj.boq_attached = obj.boq_attached or _truthy_zoho(r.get("BOQ recieved yes"))
    obj.sow_attached = obj.sow_attached or _truthy_zoho(r.get("Sow recieved yes"))
    obj.oem_quotation_received = obj.oem_quotation_received or _truthy_zoho(
        r.get("OEM Quotation Rec.")
    )
    obj.oem_quote_attached = obj.oem_quote_attached or obj.oem_quotation_received
    for flag in heal.set_flags:
        if hasattr(obj, flag):
            setattr(obj, flag, True)
    if heal.complete_po_gates:
        obj.customer_po_attached = True
        obj.customer_po_approved = True
        obj.sales_terms_accepted = True
        obj.po_finance_status = "approved"
        obj.po_terms_status = "approved"
    locked_raw = (r.get("Locked") or "").strip().lower()
    if locked_raw in {"true", "yes", "1"} or status in ("won", "lost"):
        obj.locked = True
    cf = opportunity_custom_fields_from_row(r)
    if zoho_stage_raw:
        cf["zoho_stage"] = zoho_stage_raw
    obj.custom_fields = cf
    created = parse_dt(r.get("Created Time"))
    if created:
        obj.created_at = created


def phase_opportunities(ctx: Ctx) -> None:
    rows = read_csv(DATA_DIR / "Opportunities_001.csv")
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        ex = existing_by_zoho(ctx, "opportunity", zid)
        if ex:
            ctx.id_map["opportunity"][zid] = ex
            n_skip += 1
            continue
        acct_z = (r.get("Account Name.id") or "").strip()
        acct_id = ctx.id_map["company"].get(acct_z) or existing_by_zoho(ctx, "company", acct_z)
        obj = CrmOpportunity(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            opportunity_code=slug_code("OPP", zid),
            pipeline_id=ctx.pipeline_id,
            po_finance_status="not_required",
            po_terms_status="not_required",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        apply_opportunity_csv_row(
            obj,
            r,
            owner_id=owner_uuid(ctx, r.get("Deal Owner.id")),
            acct_id=acct_id,
        )
        ctx.db.add(obj)
        ctx.id_map["opportunity"][zid] = obj.id
        n_new += 1
        if i % 200 == 0:
            ctx.db.flush()
            print(f"  opportunities progress {i}/{len(rows)}")
    ctx.db.commit()
    print(f"opportunities: new={n_new} skipped={n_skip}")


def _quote_stage(raw: str | None) -> str:
    stage_map = {
        "draft": "draft",
        "negotiation": "negotiation",
        "delivered": "sent_to_customer",
        "on hold": "draft",
        "confirmed": "accepted",
        "accepted": "accepted",
        "rejected": "lost",
        "lost": "lost",
    }
    return stage_map.get((raw or "").strip().lower(), "draft")


def _quote_display_no(r: dict) -> str:
    """Prefer human QN/... (Quote Auto Number); Zoho 'Quote Number' is a numeric id."""
    zid = (r.get("Record Id") or "").strip()
    return (
        clip(r.get("Quote Auto Number"), 50)
        or clip(r.get("Quote No."), 50)
        or clip(r.get("Quote Number"), 50)
        or slug_code("Q", zid)
    )


def ensure_stub_opportunity(
    ctx: Ctx,
    *,
    zoho_ref: str,
    name: str,
    acct_id: UUID | None,
    created: datetime | None = None,
    revenue: Decimal | None = None,
) -> UUID:
    """Create / reuse a stub opportunity so quotes & OVFs without a Deal still import."""
    refresh_lookups(ctx)
    refresh_owner_maps(ctx)
    code = slug_code("OPPSTUB", zoho_ref)
    existing = ctx.db.execute(
        text(
            "SELECT id FROM crm.crm_opportunity WHERE company_id=:c AND is_deleted=false "
            "AND (opportunity_code=:code OR custom_fields->>'zoho_stub_for'=:z) LIMIT 1"
        ),
        {"c": str(ctx.org.id), "code": code, "z": zoho_ref},
    ).scalar()
    if existing:
        return existing
    doc = created.date() if created else date.today()
    obj = CrmOpportunity(
        id=uuid4(),
        tenant_id=ctx.tenant.id,
        company_id=ctx.org.id,
        branch_id=ctx.branch.id,
        opportunity_code=code,
        opportunity_name=clip(name, 255, "Zoho import (no deal link)"),
        document_date=doc,
        pipeline_id=ctx.pipeline_id,
        current_stage="proposal",
        status="open",
        expected_revenue=revenue or Decimal("0"),
        probability_percent=0,
        owner_employee_id=ctx.default_owner,
        company_account_id=acct_id,
        custom_fields={
            "import_source": "zoho",
            "zoho_stub_for": zoho_ref,
            "stub_reason": "missing_deal_or_opportunity_link",
        },
        po_finance_status="not_required",
        po_terms_status="not_required",
        locked=False,
        created_by=ctx.admin.id,
        updated_by=ctx.admin.id,
    )
    if created:
        obj.created_at = created
    ctx.db.add(obj)
    ctx.db.flush()
    return obj.id


def phase_quotes(ctx: Ctx) -> None:
    """Import + refresh all Zoho quotes (including Deal-less rows via stub opportunities)."""
    refresh_owner_maps(ctx)
    refresh_lookups(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "Quotes_001.csv")
    mapped = {
        "Record Id",
        "Quote Number",
        "Quote Auto Number",
        "Quote No.",
        "Subject",
        "Quote Stage",
        "Grand Total",
        "Valid Until",
        "Deal Name.id",
        "Account Name.id",
        "Contact Name.id",
        "Quote Owner.id",
        "Created Time",
        "Billing Street",
        "Billing City",
        "Billing State",
        "Billing Code",
        "Billing Country",
        "Shipping Street",
        "Shipping City",
        "Shipping State",
        "Shipping Code",
        "Shipping Country",
        "Description",
        "Terms and Conditions",
        "Freight Charges",
        "Grand Total include Freight Charges",
    }
    n_new = n_upd = n_stub_opp = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        deal_z = (r.get("Deal Name.id") or "").strip()
        opp_id = ctx.id_map["opportunity"].get(deal_z) or existing_by_zoho(ctx, "opportunity", deal_z)
        acct_z = (r.get("Account Name.id") or "").strip()
        acct_id = ctx.id_map["company"].get(acct_z) or existing_by_zoho(ctx, "company", acct_z)
        contact_z = (r.get("Contact Name.id") or "").strip()
        contact_id = ctx.id_map["contact"].get(contact_z) or existing_by_zoho(ctx, "contact", contact_z)
        created = parse_dt(r.get("Created Time"))
        if not opp_id:
            opp_id = ensure_stub_opportunity(
                ctx,
                zoho_ref=f"quote:{zid}",
                name=f"Stub for quote {(r.get('Quote Auto Number') or zid)}",
                acct_id=acct_id,
                created=created,
                revenue=money(r.get("Grand Total")),
            )
            n_stub_opp += 1

        qno = _quote_display_no(r)
        # Avoid unique collisions if another row already holds this QN (rare)
        clash = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_quote WHERE company_id=:c AND is_deleted=false "
                "AND quote_no=:q AND coalesce(custom_fields->>'zoho_id','')<>:zid LIMIT 1"
            ),
            {"c": str(ctx.org.id), "q": qno, "zid": zid},
        ).scalar()
        if clash:
            qno = f"{qno}-{zid[-6:]}"[:50]

        acct_name = None
        if acct_id:
            acct_name = ctx.db.execute(
                text(
                    "SELECT customer_name FROM crm.crm_company "
                    "WHERE id=:id AND is_deleted=false"
                ),
                {"id": str(acct_id)},
            ).scalar()

        extras = zoho_extras(r, mapped)
        extras["zoho_quote_number_raw"] = (r.get("Quote Number") or "").strip()
        extras["zoho_quote_auto_number"] = (r.get("Quote Auto Number") or "").strip()

        fields = dict(
            quote_no=qno,
            opportunity_id=opp_id,
            company_account_id=acct_id,
            contact_id=contact_id,
            quote_stage=_quote_stage(r.get("Quote Stage")),
            grand_total=money(r.get("Grand Total")),
            valid_until=parse_date(r.get("Valid Until"), default=None) if r.get("Valid Until") else None,
            subject=clip(r.get("Subject"), 255) or None,
            account_name=clip(acct_name, 255) or None,
            billing_street=clip(r.get("Billing Street"), 255) or None,
            billing_city=clip(r.get("Billing City"), 100) or None,
            billing_state=clip(r.get("Billing State"), 100) or None,
            billing_zip=clip(r.get("Billing Code"), 20) or None,
            billing_country=clip(r.get("Billing Country"), 100) or None,
            shipping_street=clip(r.get("Shipping Street"), 255) or None,
            shipping_city=clip(r.get("Shipping City"), 100) or None,
            shipping_state=clip(r.get("Shipping State"), 100) or None,
            shipping_zip=clip(r.get("Shipping Code"), 20) or None,
            shipping_country=clip(r.get("Shipping Country"), 100) or None,
            freight=money(r.get("Freight Charges")),
            description=(r.get("Description") or None),
            terms=(r.get("Terms and Conditions") or None),
            custom_fields=extras,
            approval_status="not_required",
            updated_by=ctx.admin.id,
        )

        existing_id = existing_by_zoho(ctx, "quote", zid)
        if existing_id:
            obj = ctx.db.get(CrmQuote, existing_id)
            if obj is None:
                existing_id = None
            else:
                for k, v in fields.items():
                    setattr(obj, k, v)
                if created:
                    obj.created_at = created
                ctx.id_map["quote"][zid] = obj.id
                n_upd += 1
        if not existing_id:
            obj = CrmQuote(
                id=uuid4(),
                tenant_id=ctx.tenant.id,
                company_id=ctx.org.id,
                branch_id=ctx.branch.id,
                created_by=ctx.admin.id,
                **fields,
            )
            if created:
                obj.created_at = created
            ctx.db.add(obj)
            ctx.id_map["quote"][zid] = obj.id
            n_new += 1
        if i % 200 == 0:
            ctx.db.commit()
            print(f"  quotes {i}/{len(rows)} new={n_new} upd={n_upd} stub_opp={n_stub_opp}")
    ctx.db.commit()
    print(f"quotes: new={n_new} updated={n_upd} stub_opportunities={n_stub_opp}")


def phase_notes(ctx: Ctx) -> None:
    """Attach Zoho notes to leads when Parent Id.Module == Leads; else stash on related opp/company via lead_activity if lead-linked only.

    CrmLeadActivity is lead-scoped. For non-lead notes we store a synthetic lead activity skip and
    keep count in report — full polymorphic notes can come in a follow-up.
    """
    path = DATA_DIR / "Notes_001.csv"
    if not path.exists():
        print("notes: file missing, skip")
        return
    rows = read_csv(path)
    n = 0
    skipped = 0
    for r in rows:
        parent_mod = (r.get("Parent Id.Module") or r.get("Parent Id.module") or "").strip()
        parent_id = (r.get("Parent Id") or r.get("Parent.id") or "").strip()
        if parent_mod not in ("Leads", "leads") or not parent_id:
            skipped += 1
            continue
        lead_uuid = ctx.id_map["lead"].get(parent_id) or existing_by_zoho(ctx, "lead", parent_id)
        if not lead_uuid:
            skipped += 1
            continue
        title = clip(r.get("Note Title") or "Note", 200, "Note")
        body = (r.get("Note Content") or r.get("Note Title") or "").strip()
        act = CrmLeadActivity(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            lead_id=lead_uuid,
            activity_type="note",
            subject=title,
            notes=body[:5000] if body else title,
            activity_at=parse_dt(r.get("Created Time")) or utcnow(),
            owner_employee_id=owner_uuid(ctx, r.get("Created By.id") or r.get("Owner.id")),
            status="completed",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(act)
        n += 1
    ctx.db.commit()
    print(f"notes: lead_notes={n} skipped_non_lead_or_orphan={skipped}")


def phase_attachments(ctx: Ctx) -> None:
    print(
        "attachments: deferred to next step (MinIO upload of ~7.7k files). "
        "Say 'attachments chalao' after verifying companies/leads/opps in UI."
    )


def load_id_maps(ctx: Ctx) -> None:
    for zid, iid in ctx.db.execute(
        text(
            "SELECT customer_id_ext, id FROM crm.crm_company "
            "WHERE company_id=:c AND is_deleted=false AND customer_id_ext IS NOT NULL"
        ),
        {"c": str(ctx.org.id)},
    ):
        ctx.id_map["company"][str(zid)] = iid
    for table, key in (
        ("contact", "contact"),
        ("lead", "lead"),
        ("opportunity", "opportunity"),
        ("quote", "quote"),
    ):
        sql = f"SELECT custom_fields->>'zoho_id', id FROM crm.crm_{table} WHERE company_id=:c AND is_deleted=false AND custom_fields ? 'zoho_id'"
        # table names: crm_contact etc — opportunity is crm_opportunity
        tname = {
            "contact": "crm_contact",
            "lead": "crm_lead",
            "opportunity": "crm_opportunity",
            "quote": "crm_quote",
        }[table]
        sql = f"SELECT custom_fields->>'zoho_id', id FROM crm.{tname} WHERE company_id=:c AND is_deleted=false AND custom_fields ? 'zoho_id'"
        for zid, iid in ctx.db.execute(text(sql), {"c": str(ctx.org.id)}):
            if zid:
                ctx.id_map[key][str(zid)] = iid


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--phase",
        default="all",
        choices=[
            "owners",
            "lookups",
            "companies",
            "contacts",
            "leads",
            "opportunities",
            "quotes",
            "notes",
            "attachments",
            "all",
            "core",
        ],
    )
    args = ap.parse_args()
    if not USERS_CSV.exists():
        raise SystemExit(f"Zoho data missing: {USERS_CSV}")

    db = SessionLocal()
    try:
        ctx = load_ctx(db)
        print(f"target org={ctx.org.company_code} {ctx.org.company_name} tenant={ctx.tenant.tenant_code}")
        phases = []
        if args.phase == "all":
            phases = [
                "owners",
                "lookups",
                "companies",
                "contacts",
                "leads",
                "opportunities",
                "quotes",
                "notes",
                "attachments",
            ]
        elif args.phase == "core":
            phases = ["owners", "lookups", "companies", "contacts", "leads", "opportunities"]
        else:
            phases = [args.phase]

        for ph in phases:
            print(f"=== phase {ph} ===")
            if ph == "owners":
                phase_owners(ctx)
            elif ph == "lookups":
                refresh_owner_maps(ctx)
                phase_lookups(ctx)
            elif ph == "companies":
                refresh_owner_maps(ctx)
                phase_companies(ctx)
            elif ph == "contacts":
                refresh_owner_maps(ctx)
                load_id_maps(ctx)
                phase_contacts(ctx)
            elif ph == "leads":
                refresh_owner_maps(ctx)
                refresh_lookups(ctx)
                phase_leads(ctx)
            elif ph == "opportunities":
                refresh_owner_maps(ctx)
                refresh_lookups(ctx)
                load_id_maps(ctx)
                phase_opportunities(ctx)
            elif ph == "quotes":
                refresh_owner_maps(ctx)
                load_id_maps(ctx)
                phase_quotes(ctx)
            elif ph == "notes":
                refresh_owner_maps(ctx)
                load_id_maps(ctx)
                phase_notes(ctx)
            elif ph == "attachments":
                phase_attachments(ctx)
        print("DONE")
    finally:
        db.close()


if __name__ == "__main__":
    main()
