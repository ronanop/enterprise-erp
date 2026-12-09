"""Backfill crm_lead from Leads_001.csv for production-ready Zoho data.

- Link company_account_id via Company..id / Converted Account.id / Company name
- Promote all sales fields onto first-class columns
- Persist full CSV snapshot in custom_fields (nothing dropped)
- Map Lead Status → status + blueprint_state from Zoho (Lead Lost → lost; else open)

Usage:
  docker exec -e ZOHO_DATA_DIR=/zoho/Data_001/Data erp-api \\
    python -m scripts.zoho_lead_fields_backfill
"""

from __future__ import annotations

import os
import sys
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from sqlalchemy import func, select, text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402
from modules.crm.models.company import CrmCompany  # noqa: E402
from modules.crm.models.lead import CrmLead  # noqa: E402
from scripts.zoho_crm_import_local import (  # noqa: E402
    DATA_DIR as _DEFAULT_DATA,
    clip,
    lead_source_id,
    load_ctx,
    load_id_maps,
    money,
    owner_uuid,
    parse_date,
    parse_dt,
    read_csv,
    refresh_lookups,
    refresh_owner_maps,
    slug_code,
    utcnow,
)

DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_DATA)))


def lead_custom_fields(row: dict) -> dict:
    out: dict = {"zoho_id": (row.get("Record Id") or "").strip(), "import_source": "zoho"}
    for k, v in row.items():
        if v is None or str(v).strip() == "":
            continue
        out[k] = str(v)[:2000]
    return out


def map_lead_status_zoho(raw: str | None) -> tuple[str, str]:
    """Return (status, blueprint_state) from Zoho Lead Status — no silent inventing."""
    s = (raw or "").strip()
    low = s.lower()
    if not s or low in {"-none-", "none"}:
        return "new", "open"
    if "lost" in low:
        return "lost", "lost"
    if "converted" in low:
        return "converted", "converted"
    if low in {"start", "boq not received", "boq received", "boq studied", "boq sent",
               "deal registered", "oem selected", "oem confirmed", "approved"}:
        return "new", "open"
    if "qualif" in low:
        return "qualified", "open"
    if "contact" in low:
        return "contacted", "open"
    return "new", "open"


def _int_or_none(raw: str | None) -> int | None:
    t = (raw or "").strip()
    if not t:
        return None
    try:
        return int(float(t))
    except ValueError:
        return None


def ensure_company_by_name(ctx, name: str) -> object | None:
    name = (name or "").strip()
    if not name:
        return None
    existing = ctx.db.scalar(
        select(CrmCompany).where(
            CrmCompany.company_id == ctx.org.id,
            CrmCompany.is_deleted.is_(False),
            func.lower(CrmCompany.customer_name) == name.lower(),
        ).limit(1)
    )
    if existing:
        return existing.id
    obj = CrmCompany(
        id=uuid4(),
        tenant_id=ctx.tenant.id,
        company_id=ctx.org.id,
        branch_id=ctx.branch.id,
        account_number=slug_code("ACC", name)[:50],
        customer_name=clip(name, 255, "Unnamed Account"),
        account_owner_id=ctx.default_owner,
        industry="Other",
        source="zoho_lead_backfill",
        customer_id_ext=None,
        billing_street="N/A",
        billing_city="N/A",
        billing_state="N/A",
        billing_code="000000",
        billing_country="India",
        status="active",
        locked=False,
        custom_fields={
            "import_source": "zoho_lead_backfill",
            "created_from_lead_company_name": name,
        },
        created_by=ctx.admin.id,
        updated_by=ctx.admin.id,
    )
    ctx.db.add(obj)
    ctx.db.flush()
    return obj.id


def resolve_account_id(ctx, row: dict, company_by_zoho: dict, company_by_name: dict) -> object | None:
    for key in ("Company..id", "Converted Account.id"):
        z = (row.get(key) or "").strip()
        if z and z in company_by_zoho:
            return company_by_zoho[z]
    name = (row.get("Company") or "").strip()
    if name:
        key = name.lower()
        if key in company_by_name:
            return company_by_name[key]
        # create / find
        aid = ensure_company_by_name(ctx, name)
        if aid:
            company_by_name[key] = aid
            return aid
    return None


def resolve_lookup_name(zid: str | None, lookup: dict[str, str]) -> str | None:
    z = (zid or "").strip()
    if not z:
        return None
    return lookup.get(z)


def apply_lead_csv_row(
    ctx,
    obj: CrmLead,
    r: dict,
    *,
    acct_id,
    company_names: dict,
    oem_names: dict,
    dist_names: dict,
    entity_names: dict,
    entity_meta: dict | None = None,
) -> None:
    status, blueprint = map_lead_status_zoho(r.get("Lead Status"))
    mobile = clip(r.get("Mobile") or r.get("Phone"), 50, "0000000000")
    project = (
        clip(r.get("Client's Project Name"), 255)
        or clip(r.get("Customer's Project Tittle"), 255)
        or None
    )
    oem_name = (
        clip(r.get("OEM Name"), 255)
        or resolve_lookup_name(r.get("OEM Name ..id") or r.get("OEM Name..id"), oem_names)
        or resolve_lookup_name(r.get("OEM Name ..id") or r.get("OEM Name..id"), company_names)
    )
    dist_name = resolve_lookup_name(r.get("Distributor Name.id"), dist_names) or resolve_lookup_name(
        r.get("Distributor Name.id"), company_names
    )
    entity_zid = (r.get("Entity Name.id") or "").strip()
    entity_name = resolve_lookup_name(entity_zid, entity_names) or resolve_lookup_name(
        entity_zid, company_names
    )
    meta = (entity_meta or {}).get(entity_zid) or {}

    obj.company_account_id = acct_id
    obj.first_name = clip(r.get("First Name"), 100, "Unknown")
    obj.last_name = clip(r.get("Last Name"), 100) or None
    obj.salutation = clip(r.get("Salutation"), 20) or None
    obj.designation = clip(r.get("Title"), 100) or None
    obj.company_name = clip(r.get("Company"), 255) or None
    obj.email = clip(r.get("Email") or r.get("Company Email"), 255) or None
    obj.mobile = mobile
    obj.lead_source_id = lead_source_id(ctx, r.get("Lead Source"))
    obj.owner_employee_id = owner_uuid(ctx, r.get("Lead Owner.id"))
    obj.assign_to_id = owner_uuid(ctx, r.get("Assign To.id")) if (r.get("Assign To.id") or "").strip() else obj.assign_to_id
    obj.industry = clip(r.get("Industry") or r.get("Industry."), 100) or None
    obj.status = status
    obj.blueprint_state = blueprint
    obj.locked = (r.get("Locked") or "").strip().lower() in {"true", "1", "yes"}
    obj.project_title = project
    obj.requirement_type = clip(r.get("Requirement Type"), 100) or None
    obj.product_type = clip(r.get("Product Type"), 500) or None
    obj.purchase_model = clip(r.get("Purchase Model"), 100) or None
    obj.sub_product = clip(r.get("Sub Product"), 100) or None
    obj.sub_product_category = clip(r.get("Sub Product Category") or r.get("Sub"), 500) or None
    obj.engagement_score = _int_or_none(r.get("Engagement Score"))
    obj.portal_link = clip(r.get("Portal Link"), 500) or None
    obj.dr_number = clip(r.get("DR Number") or r.get("Cache Lead ID"), 100) or None
    obj.new_dr_number = clip(r.get("New DR Number"), 100) or None
    obj.deal_type = clip(r.get("Type"), 500) or None
    obj.expected_amount = money(r.get("Expected Business Amount")) if (r.get("Expected Business Amount") or "").strip() else None
    obj.expected_closure_date = (
        parse_date(r.get("Expected Closure Date"), default=None)
        if (r.get("Expected Closure Date") or "").strip()
        else None
    )
    obj.assigned_date = (
        parse_date(r.get("Assigned Date"), default=None)
        if (r.get("Assigned Date") or "").strip()
        else None
    )
    obj.street = clip(r.get("Street"), 255) or None
    obj.city = clip(r.get("City"), 100) or None
    obj.state = clip(r.get("State"), 100) or None
    obj.zip = clip(r.get("Zip Code"), 30) or None
    obj.country = clip(r.get("Country"), 100) or None
    obj.notes = clip(r.get("Description") or r.get("Description .") or r.get("Detail"), 5000) or None
    obj.oem_name = oem_name
    obj.oem_contact_person = clip(r.get("OEM Contact Person"), 255) or None
    obj.oem_contact_number = clip(r.get("OEM Contact No.") or r.get("OEM Contact Number") or r.get("OEM Contact Phone"), 100) or None
    obj.oem_contact_email = clip(r.get("OEM Contact Email") or r.get("OEM Contact Email."), 255) or None
    obj.distributor_name = dist_name
    obj.distributor_contact_person = clip(r.get("Distributor Contact Person"), 255) or None
    obj.distributor_contact = clip(r.get("Distributor Contact No.") or r.get("Distributor Contact Number"), 100) or None
    obj.distributor_contact_email = clip(
        r.get("Distributor Contact Email") or r.get("Distributor Contact Email."), 255
    ) or None
    obj.distributor_department = clip(r.get("Department"), 150) or None
    obj.end_customer_name = clip(r.get("End Customer") or r.get("Customer Name"), 255) or None
    obj.end_customer_location = clip(r.get("Company Location"), 255) or None
    obj.entity_name = entity_name or clip(r.get("Entity Name"), 255) or None
    obj.entity_email = clip(r.get("Entity Email"), 255) or clip(meta.get("email"), 255) or None
    obj.entity_address = clip(r.get("Entity Address"), 2000) or clip(meta.get("address"), 2000) or None
    obj.entity_gst = clip(r.get("Entity GST No."), 30) or clip(meta.get("gst"), 30) or None
    obj.entity_contact = (
        clip(r.get("Entity Contact Number"), 100) or clip(meta.get("contact"), 100) or None
    )
    obj.document_date = parse_date(r.get("Lead Date") or r.get("Created Time"))
    cf = lead_custom_fields(r)
    if entity_name:
        cf["Entity Name"] = entity_name
    if oem_name and "OEM Name" not in cf:
        cf["OEM Name"] = oem_name
    if dist_name and "Distributor Name" not in cf:
        cf["Distributor Name"] = dist_name
    obj.custom_fields = cf
    created = parse_dt(r.get("Created Time"))
    if created:
        obj.created_at = created
    obj.updated_at = utcnow()
    obj.updated_by = ctx.admin.id


def main() -> None:
    path = DATA_DIR / "Leads_001.csv"
    if not path.exists():
        raise SystemExit(f"Missing {path}")

    db = SessionLocal()
    ctx = load_ctx(db)
    refresh_owner_maps(ctx)
    refresh_lookups(ctx)
    load_id_maps(ctx)

    company_by_zoho: dict[str, object] = {}
    company_by_name: dict[str, object] = {}
    company_names: dict[str, str] = {}
    for row in db.execute(
        text(
            "SELECT id, customer_id_ext, lower(customer_name) AS n, customer_name "
            "FROM crm.crm_company WHERE company_id=:c AND is_deleted=false"
        ),
        {"c": str(ctx.org.id)},
    ).mappings():
        if row["customer_id_ext"]:
            company_by_zoho[str(row["customer_id_ext"])] = row["id"]
            company_names[str(row["customer_id_ext"])] = row["customer_name"]
        if row["n"]:
            company_by_name[str(row["n"])] = row["id"]

    # OEM / distributor contact name maps from Zoho CSVs when present
    oem_names: dict[str, str] = {}
    oem_path = DATA_DIR / "OEM_C_001.csv"
    if oem_path.exists():
        for r in read_csv(oem_path):
            zid = (r.get("Record Id") or "").strip()
            name = (r.get("OEM Name") or r.get("Name") or r.get("Account Name") or "").strip()
            if zid and name:
                oem_names[zid] = name

    dist_names = dict(company_names)
    # Zoho "Entity Name.id" points at Entity Info_C_001, not Company.
    entity_names: dict[str, str] = {}
    entity_meta: dict[str, dict[str, str]] = {}
    entity_path = DATA_DIR / "Entity Info_C_001.csv"
    if entity_path.exists():
        for r in read_csv(entity_path):
            zid = (r.get("Record Id") or "").strip()
            name = (r.get("Company Name  (Entity )") or r.get("Company Name (Entity)") or "").strip()
            if not zid or not name:
                continue
            entity_names[zid] = name
            entity_meta[zid] = {
                "email": (r.get("Email") or "").strip(),
                "gst": (r.get("GST No.") or "").strip(),
                "address": (r.get("Address") or "").strip(),
                "contact": (r.get("Contact Number") or "").strip(),
            }
    # Fall back to company zoho map only if Entity Info miss
    for zid, name in company_names.items():
        entity_names.setdefault(zid, name)

    by_zoho = {
        str((r.custom_fields or {}).get("zoho_id") or ""): r
        for r in db.query(CrmLead)
        .filter(CrmLead.company_id == ctx.org.id, CrmLead.is_deleted.is_(False))
        .all()
        if (r.custom_fields or {}).get("zoho_id")
    }

    rows = read_csv(path)
    updated = linked = created_cos = created_leads = 0
    for i, csv_row in enumerate(rows, 1):
        zid = (csv_row.get("Record Id") or "").strip()
        if not zid:
            continue
        obj = by_zoho.get(zid)
        is_new = obj is None
        if is_new:
            mobile = clip(csv_row.get("Mobile") or csv_row.get("Phone"), 50, "0000000000")
            obj = CrmLead(
                id=uuid4(),
                tenant_id=ctx.tenant.id,
                company_id=ctx.org.id,
                branch_id=ctx.branch.id,
                department_id=ctx.dept.id,
                lead_code=slug_code("LEAD", zid),
                first_name=clip(csv_row.get("First Name"), 100, "Unknown"),
                mobile=mobile,
                status="new",
                blueprint_state="open",
                custom_fields={"zoho_id": zid, "import_source": "zoho"},
                created_by=ctx.admin.id,
                updated_by=ctx.admin.id,
            )
            db.add(obj)
            by_zoho[zid] = obj
            created_leads += 1
        before = obj.company_account_id
        name_count_before = len(company_by_name)
        acct_id = resolve_account_id(ctx, csv_row, company_by_zoho, company_by_name)
        if len(company_by_name) > name_count_before:
            created_cos += 1
        # Prefer Zoho Company..id as customer_id_ext when creating by name
        company_zid = (csv_row.get("Company..id") or csv_row.get("Converted Account.id") or "").strip()
        if acct_id and company_zid and company_zid not in company_by_zoho:
            co = db.get(CrmCompany, acct_id)
            if co is not None and not co.customer_id_ext:
                co.customer_id_ext = company_zid
                company_by_zoho[company_zid] = acct_id
                company_names[company_zid] = co.customer_name
        apply_lead_csv_row(
            ctx,
            obj,
            csv_row,
            acct_id=acct_id,
            company_names=company_names,
            oem_names=oem_names,
            dist_names=dist_names,
            entity_names=entity_names,
            entity_meta=entity_meta,
        )
        if acct_id and company_names.get(str(csv_row.get("Company..id") or "").strip()):
            obj.custom_fields = {
                **(obj.custom_fields or {}),
                "Account Name": company_names.get(str(csv_row.get("Company..id") or "").strip()),
            }
        elif acct_id and (csv_row.get("Company") or "").strip():
            obj.custom_fields = {
                **(obj.custom_fields or {}),
                "Account Name": (csv_row.get("Company") or "").strip(),
            }
        updated += 1
        if acct_id and before != acct_id:
            linked += 1
        if i % 100 == 0:
            db.flush()
            print(f"  leads backfill {i}/{len(rows)} updated={updated} linked={linked} created={created_leads}")

    db.commit()
    still_null = db.execute(
        text(
            "SELECT count(*) FROM crm.crm_lead WHERE company_id=:c AND is_deleted=false "
            "AND company_account_id IS NULL"
        ),
        {"c": str(ctx.org.id)},
    ).scalar()
    print(
        f"lead backfill done: updated={updated} newly_linked={linked} "
        f"leads_created={created_leads} companies_created={created_cos} "
        f"still_unlinked={still_null} data={DATA_DIR}"
    )
    db.close()


if __name__ == "__main__":
    main()
