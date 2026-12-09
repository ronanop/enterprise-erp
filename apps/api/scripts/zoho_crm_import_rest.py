"""Remaining Zoho → local CRM import phases (products, quote lines, meetings, notes, OEM, KYC, OVF).

Run inside erp-api (scripts are bind-mounted):
  ZOHO_DATA_DIR=/zoho/Data_001/Data python -m scripts.zoho_crm_import_rest --phase all
"""

from __future__ import annotations

import argparse
import csv
import os
import re
import sys
from datetime import date, datetime, time, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import UUID, uuid4

from sqlalchemy import select, text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402
from modules.crm.models.call_log import CrmCallLog  # noqa: E402
from modules.crm.models.interaction import CrmInteraction  # noqa: E402
from modules.crm.models.kyc_record import CrmKycRecord  # noqa: E402
from modules.crm.models.meeting import CrmMeeting  # noqa: E402
from modules.crm.models.oem import CrmOem  # noqa: E402
from modules.crm.models.ovf import CrmOvf  # noqa: E402
from modules.crm.models.product import CrmProduct  # noqa: E402
from modules.crm.models.quote import CrmQuote, CrmQuoteLine  # noqa: E402
from scripts.zoho_ovf_lines_from_quotes import seed_ovf_lines  # noqa: E402
from modules.crm.models.task import CrmTask  # noqa: E402
from modules.foundation.models.security import SecTenant, SecUser  # noqa: E402
from modules.master_data.models.employee import MasterEmployee  # noqa: E402
from modules.organization.models.branch import OrgBranch  # noqa: E402
from modules.organization.models.company import OrgCompany  # noqa: E402
from scripts.zoho_crm_import_local import (  # noqa: E402
    DATA_DIR as _DEFAULT_DATA,
    clip,
    ensure_stub_opportunity,
    money,
    norm_email,
    owner_uuid,
    parse_date,
    parse_dt,
    phase_quotes,
    read_csv,
    refresh_lookups,
    refresh_owner_maps,
    slug_code,
    utcnow,
    load_ctx,
    load_id_maps,
)

DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_DATA)))


def dec(raw, default="0") -> Decimal:
    try:
        if raw is None or str(raw).strip() == "":
            return Decimal(default)
        return Decimal(str(raw).replace(",", "").strip())
    except InvalidOperation:
        return Decimal(default)


def product_type(raw: str | None) -> str:
    s = (raw or "").lower()
    if "soft" in s or "license" in s:
        return "software"
    if "service" in s or "amc" in s or "support" in s:
        return "services"
    return "hardware"


def phase_products(ctx) -> None:
    rows = read_csv(DATA_DIR / "Products_001.csv")
    # existing by zoho in custom? products have no custom_fields — use product_code = ZOHO-…
    existing = {
        r[0]: r[1]
        for r in ctx.db.execute(
            text(
                "SELECT product_code, id FROM crm.crm_product "
                "WHERE company_id=:c AND is_deleted=false AND product_code LIKE 'ZOHO-%'"
            ),
            {"c": str(ctx.org.id)},
        )
    }
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        code = slug_code("ZOHO", zid)
        if code in existing:
            ctx.id_map.setdefault("product", {})[zid] = existing[code]
            n_skip += 1
            continue
        obj = CrmProduct(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            product_code=code,
            product_name=clip(r.get("Product Name"), 255, "Product"),
            product_type=product_type(r.get("Product Category")),
            unit_price=dec(r.get("Unit Price")),
            status="active" if (r.get("Product Active") or "true").lower() in ("true", "1", "yes", "") else "inactive",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        # store zoho id via description-less path: encode in product_code already; keep map
        ctx.db.add(obj)
        ctx.id_map.setdefault("product", {})[zid] = obj.id
        existing[code] = obj.id
        n_new += 1
        if i % 500 == 0:
            ctx.db.commit()
            print(f"  products {i}/{len(rows)}")
    ctx.db.commit()
    print(f"products: new={n_new} skipped={n_skip}")


def load_product_map(ctx) -> None:
    ctx.id_map.setdefault("product", {})
    # Rebuild from zoho slug
    for code, iid in ctx.db.execute(
        text(
            "SELECT product_code, id FROM crm.crm_product "
            "WHERE company_id=:c AND is_deleted=false AND product_code LIKE 'ZOHO-%'"
        ),
        {"c": str(ctx.org.id)},
    ):
        # reverse slug not perfect — keep code→id; quote lines resolve by Product Name.id via map file
        pass
    # Prefer CSV rebuild of zid→uuid using same slug_code
    for r in read_csv(DATA_DIR / "Products_001.csv"):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        code = slug_code("ZOHO", zid)
        row = ctx.db.scalar(
            select(CrmProduct.id).where(
                CrmProduct.company_id == ctx.org.id,
                CrmProduct.product_code == code,
                CrmProduct.is_deleted.is_(False),
            )
        )
        if row:
            ctx.id_map["product"][zid] = row


def phase_quote_lines(ctx) -> None:
    load_id_maps(ctx)
    load_product_map(ctx)
    rows = read_csv(DATA_DIR / "Quoted Items_001.csv")
    # skip if quote already has lines
    existing_quotes = {
        r[0]
        for r in ctx.db.execute(
            text(
                "SELECT DISTINCT quote_id FROM crm.crm_quote_line ql "
                "JOIN crm.crm_quote q ON q.id=ql.quote_id "
                "WHERE q.company_id=:c AND ql.is_deleted=false"
            ),
            {"c": str(ctx.org.id)},
        )
    }
    n_new = n_skip = n_orphan = 0
    for i, r in enumerate(rows, 1):
        parent_z = (r.get("Parent.id") or "").strip()
        quote_id = ctx.id_map["quote"].get(parent_z)
        if not quote_id:
            n_orphan += 1
            continue
        if quote_id in existing_quotes:
            n_skip += 1
            continue
        prod_z = (r.get("Product Name.id") or "").strip()
        prod_id = ctx.id_map.get("product", {}).get(prod_z)
        prod_name = None
        if prod_id:
            prod_name = ctx.db.execute(
                text("SELECT product_name FROM crm.crm_product WHERE id=:id"),
                {"id": str(prod_id)},
            ).scalar()
        qty = dec(r.get("Quantity"), "1")
        unit_sell = dec(
            r.get("Selling Price")
            or r.get("Unit Price.")
            or r.get("List Price")
            or None
        )
        if unit_sell == 0 and qty:
            total = dec(r.get("Total Amount wih GST") or r.get("Total") or r.get("Amount"))
            # Prefer pre-GST total when available
            unit_sell = (total / qty) if qty else total
        unit_cost = dec(r.get("Cost Price.") or r.get("Cost Price"))
        line_total = dec(r.get("Total") or r.get("Amount") or (unit_sell * qty))
        tax = dec(r.get("Total GST") or r.get("Tax"))
        gst_pct = dec(r.get("GST"), "0")
        if gst_pct == 0:
            gst_pct = Decimal("18") if tax or line_total else Decimal("0")
        margin_amt = unit_sell - unit_cost
        margin_pct = (margin_amt / unit_sell * 100) if unit_sell else Decimal("0")
        name = clip(
            r.get("Item Description")
            or r.get("Part Number")
            or r.get("Description")
            or prod_name,
            255,
            "Line item",
        )
        obj = CrmQuoteLine(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            quote_id=quote_id,
            line_no=int(float(r.get("S.NO") or i)) if str(r.get("S.NO") or "").strip() else 1,
            product_id=prod_id,
            product_name=name,
            item_code=clip(r.get("Part Number"), 32) or None,
            description=clip(r.get("Item Description") or r.get("Description") or prod_name, 2000)
            or None,
            line_type=product_type(r.get("Product Category") or prod_name),
            qty=qty or Decimal("1"),
            unit_cost=unit_cost,
            unit_sell=unit_sell,
            margin_pct=margin_pct,
            margin_amount=margin_amt * qty,
            gst_pct=gst_pct,
            gst_amount=tax,
            line_total=line_total or (unit_sell * qty),
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n_new += 1
        if i % 400 == 0:
            ctx.db.commit()
            print(f"  quote_lines {i}/{len(rows)}")
    ctx.db.commit()
    print(f"quote_lines: new={n_new} skipped_existing={n_skip} orphan={n_orphan}")


def phase_meetings(ctx) -> None:
    refresh_owner_maps(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "Meetings_001.csv")
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        exists = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_meeting WHERE company_id=:c AND meeting_code=:code AND is_deleted=false"
            ),
            {"c": str(ctx.org.id), "code": slug_code("MTG", zid)},
        ).scalar()
        if exists:
            n_skip += 1
            continue
        related = (r.get("Related To.id") or "").strip()
        opp_id = ctx.id_map["opportunity"].get(related)
        lead_id = ctx.id_map["lead"].get(related)
        acct_id = ctx.id_map["company"].get(related)
        start = parse_dt(r.get("From")) or utcnow()
        end = parse_dt(r.get("To"))
        obj = CrmMeeting(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            meeting_code=slug_code("MTG", zid),
            title=clip(r.get("Title"), 255, "Meeting"),
            meeting_date=start.date(),
            end_date=end.date() if end else None,
            start_time=start.time() if start else None,
            end_time=end.time() if end else None,
            all_day=(r.get("All day") or "").lower() == "true",
            location=clip(r.get("Location"), 255) or None,
            opportunity_id=opp_id,
            lead_id=lead_id,
            company_account_id=acct_id,
            organizer_employee_id=owner_uuid(ctx, r.get("Host.id")),
            status="completed" if end and end < utcnow() else "scheduled",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n_new += 1
        if i % 300 == 0:
            ctx.db.commit()
            print(f"  meetings {i}/{len(rows)}")
    ctx.db.commit()
    print(f"meetings: new={n_new} skipped={n_skip}")


def _task_status(raw: str | None) -> str:
    s = (raw or "").strip().lower()
    if s in {"completed", "complete"}:
        return "completed"
    if s in {"cancelled", "canceled", "deferred"}:
        return "cancelled"
    if s in {"in progress", "in_progress", "working on it"}:
        return "in_progress"
    return "pending"


def _task_priority(raw: str | None) -> str:
    s = (raw or "").strip().lower()
    if s in {"highest", "urgent"}:
        return "highest"
    if s == "high":
        return "high"
    if s == "low":
        return "low"
    return "medium"


def phase_tasks(ctx) -> None:
    refresh_owner_maps(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "Tasks_001.csv")
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        code = slug_code("TSK", zid)
        exists = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_task WHERE company_id=:c AND task_code=:code AND is_deleted=false"
            ),
            {"c": str(ctx.org.id), "code": code},
        ).scalar()
        if exists:
            n_skip += 1
            continue
        related = (r.get("Related To.id") or "").strip()
        opp_id = ctx.id_map["opportunity"].get(related)
        lead_id = ctx.id_map["lead"].get(related)
        due = parse_dt(r.get("Due Date")) or parse_dt(r.get("Reminder"))
        closed = parse_dt(r.get("Closed Time"))
        rem = parse_dt(r.get("Reminder"))
        status = _task_status(r.get("Status"))
        obj = CrmTask(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            task_code=code,
            title=clip(r.get("Subject"), 255, "Task"),
            description=clip(r.get("Description"), 4000) or None,
            lead_id=lead_id,
            opportunity_id=opp_id,
            owner_employee_id=owner_uuid(ctx, r.get("Task Owner.id")),
            assigned_to_employee_id=owner_uuid(ctx, r.get("Task Owner.id")),
            due_at=due,
            reminder_date=rem.date() if rem else None,
            reminder_time=rem.time() if rem else None,
            priority=_task_priority(r.get("Priority")),
            status=status,
            completed_at=closed if status == "completed" else None,
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n_new += 1
        if i % 300 == 0:
            ctx.db.commit()
            print(f"  tasks {i}/{len(rows)}")
    ctx.db.commit()
    print(f"tasks: new={n_new} skipped={n_skip}")


def _call_direction(raw: str | None) -> str:
    s = (raw or "").strip().lower()
    if "in" in s:
        return "inbound"
    return "outbound"


def _call_status(raw: str | None, duration_s: int | None) -> str:
    s = (raw or "").strip().lower()
    if "miss" in s:
        return "missed"
    if "cancel" in s:
        return "cancelled"
    if duration_s == 0:
        return "missed"
    return "completed"


def phase_calls(ctx) -> None:
    refresh_owner_maps(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "Calls_001.csv")
    n_new = n_skip = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        # no unique code column — dedupe via notes prefix zoho id
        exists = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_call_log WHERE company_id=:c AND is_deleted=false "
                "AND notes LIKE :pat LIMIT 1"
            ),
            {"c": str(ctx.org.id), "pat": f"[zoho:{zid}]%"},
        ).scalar()
        if exists:
            n_skip += 1
            continue
        related = (r.get("Related To.id") or "").strip()
        opp_id = ctx.id_map["opportunity"].get(related)
        lead_id = ctx.id_map["lead"].get(related)
        called_at = parse_dt(r.get("Call Start Time")) or parse_dt(r.get("Created Time")) or utcnow()
        dur_raw = (r.get("Call Duration (in seconds)") or "").strip()
        try:
            duration_s = int(float(dur_raw)) if dur_raw else None
        except ValueError:
            duration_s = None
        if duration_s is None:
            # fallback HH:MM or MM:SS
            parts = (r.get("Call Duration") or "").strip().split(":")
            try:
                if len(parts) == 2:
                    duration_s = int(parts[0]) * 60 + int(parts[1])
                elif len(parts) == 3:
                    duration_s = int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
            except ValueError:
                duration_s = None
        subj = clip(r.get("Subject"), 200) or ""
        desc = clip(r.get("Description"), 3500) or ""
        notes = f"[zoho:{zid}] {subj}".strip()
        if desc:
            notes = f"{notes}\n{desc}"[:4000]
        phone = clip(
            r.get("Customer Number") or r.get("Dialled Number") or r.get("To Number") or r.get("From Number"),
            50,
        ) or None
        obj = CrmCallLog(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            lead_id=lead_id,
            opportunity_id=opp_id,
            employee_id=owner_uuid(ctx, r.get("Call Owner.id")),
            called_at=called_at,
            duration_seconds=duration_s,
            direction=_call_direction(r.get("Call Type")),
            phone_number=phone,
            outcome=clip(r.get("Call Result") or r.get("Call Purpose"), 100) or None,
            notes=notes,
            status=_call_status(r.get("Outgoing Call Status"), duration_s),
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n_new += 1
        if i % 300 == 0:
            ctx.db.commit()
            print(f"  calls {i}/{len(rows)}")
    ctx.db.commit()
    print(f"calls: new={n_new} skipped={n_skip}")


def phase_notes_rest(ctx) -> None:
    """Non-lead notes → crm_interaction (esp. Potentials)."""
    refresh_owner_maps(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "Notes_001.csv")
    n = n_skip = 0
    for r in rows:
        mod = (r.get("Parent Id.Module") or "").strip()
        parent = (r.get("Parent.id") or "").strip()
        if mod in ("Leads", "leads"):
            n_skip += 1
            continue
        opp_id = lead_id = None
        if mod in ("Potentials", "Deals", "") or not mod:
            opp_id = ctx.id_map["opportunity"].get(parent)
        if mod == "Leads":
            lead_id = ctx.id_map["lead"].get(parent)
        if not opp_id and not lead_id:
            # try opp anyway for empty module
            opp_id = ctx.id_map["opportunity"].get(parent)
        if not opp_id and not lead_id:
            n_skip += 1
            continue
        zid = (r.get("Record Id") or "").strip()
        code = slug_code("NOTE", zid or parent)
        exists = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_interaction WHERE company_id=:c AND interaction_code=:code AND is_deleted=false"
            ),
            {"c": str(ctx.org.id), "code": code},
        ).scalar()
        if exists:
            n_skip += 1
            continue
        body = (r.get("Note Content") or r.get("Note Title") or "").strip()
        obj = CrmInteraction(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            interaction_code=code,
            interaction_type="note",
            interaction_at=parse_dt(r.get("Created Time")) or utcnow(),
            opportunity_id=opp_id,
            lead_id=lead_id,
            owner_employee_id=owner_uuid(ctx, r.get("Note Owner.id") or r.get("Created By.id")),
            subject=clip(r.get("Note Title") or "Note", 255, "Note"),
            summary=body[:5000] if body else None,
            status="completed",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n += 1
    ctx.db.commit()
    print(f"notes_rest(interactions): new={n} skipped={n_skip}")


def phase_oem(ctx) -> None:
    rows = read_csv(DATA_DIR / "OEM_C_001.csv")
    # uk_crm_oem_company_name — Zoho has duplicate OEM Name rows; dedupe in-batch too
    seen = {
        (n or "").casefold()
        for n in ctx.db.scalars(
            select(CrmOem.oem_name).where(
                CrmOem.company_id == ctx.org.id,
                CrmOem.is_deleted.is_(False),
            )
        )
    }
    n_new = n_skip = 0
    for r in rows:
        name = clip(r.get("OEM Name"), 255)
        if not name:
            continue
        key = name.casefold()
        if key in seen:
            n_skip += 1
            continue
        seen.add(key)
        zid = (r.get("Record Id") or "").strip()
        obj = CrmOem(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            oem_code=slug_code("OEM", zid or name),
            oem_name=name,
            contact_person=clip(r.get("OEM Contact Person"), 255) or None,
            contact_email=clip(r.get("Email"), 255) or None,
            status="active",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n_new += 1
    ctx.db.commit()
    print(f"oem: new={n_new} skipped={n_skip}")


def phase_kyc(ctx) -> None:
    refresh_owner_maps(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "KYC_C_001.csv")
    n_new = n_skip = n_orphan = 0
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        code = slug_code("KYC", zid)
        exists = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_kyc_record WHERE company_id=:c AND kyc_code=:code AND is_deleted=false"
            ),
            {"c": str(ctx.org.id), "code": code},
        ).scalar()
        if exists:
            n_skip += 1
            continue
        acct_z = (r.get("Company Name.id") or r.get("company.id") or "").strip()
        acct_id = ctx.id_map["company"].get(acct_z)
        if not acct_id:
            n_orphan += 1
            continue
        quote_z = (r.get("Quote.id") or "").strip()
        quote_id = ctx.id_map["quote"].get(quote_z)
        form = {k: v for k, v in r.items() if v and str(v).strip()}
        form["zoho_id"] = zid
        obj = CrmKycRecord(
            id=uuid4(),
            tenant_id=ctx.tenant.id,
            company_id=ctx.org.id,
            branch_id=ctx.branch.id,
            kyc_code=code,
            company_account_id=acct_id,
            owner_employee_id=owner_uuid(ctx, r.get("KYC Owner.id")),
            quote_id=quote_id,
            form_data=form,
            status="active",
            created_by=ctx.admin.id,
            updated_by=ctx.admin.id,
        )
        ctx.db.add(obj)
        n_new += 1
    ctx.db.commit()
    print(f"kyc: new={n_new} skipped={n_skip} orphan={n_orphan}")


def _pct(raw: str | None) -> Decimal:
    if raw is None or str(raw).strip() == "":
        return Decimal("0")
    s = str(raw).replace(",", "").replace("%", "").strip()
    if not s or s.lower() in {"nan", "inf", "+inf", "-inf", "infinity", "-infinity", "#div/0!", "#value!"}:
        return Decimal("0")
    try:
        v = Decimal(s)
    except InvalidOperation:
        return Decimal("0")
    if not v.is_finite():
        return Decimal("0")
    # Keep outrageous Zoho % dumps in custom_fields; clamp column to a sane UI range.
    if abs(v) > Decimal("1000000"):
        return Decimal("0")
    return v


def _money_finite(raw: str | None) -> Decimal:
    v = money(raw)
    return v if v.is_finite() else Decimal("0")


def _first(*vals: str | None) -> str:
    for v in vals:
        if v is not None and str(v).strip():
            return str(v).strip()
    return ""


def _ovf_blueprint(stage: str, scm_flag: str, approval: str) -> str:
    """Data-driven OVF state from Zoho Stages / SCM / Approval (no blind defaults)."""
    from scripts.zoho_ovf_states_backfill import ovf_blueprint_from_zoho

    return ovf_blueprint_from_zoho(stage, scm_flag, approval)


def _ovf_approval(raw: str) -> str:
    s = (raw or "").strip().lower()
    if s == "approved":
        return "approved"
    if s == "rejected":
        return "rejected"
    if s:
        return "pending"
    return "not_required"


def _parse_payment_days(raw: str | None) -> int:
    m = re.search(r"(\d+)", raw or "")
    return int(m.group(1)) if m else 0


def _ensure_stub_quote(
    ctx,
    *,
    opp_id: UUID,
    acct_id: UUID | None,
    zoho_ref: str,
    quote_no: str | None,
    subject: str | None,
    grand_total: Decimal,
    created: datetime | None,
) -> UUID:
    """Placeholder quote so OVFs without a Zoho quote still satisfy quote_id NOT NULL."""
    code = clip(quote_no, 50) or slug_code("QSTUB", zoho_ref)
    existing = ctx.db.execute(
        text(
            "SELECT id FROM crm.crm_quote WHERE company_id=:c AND is_deleted=false "
            "AND (custom_fields->>'zoho_stub_for'=:z OR "
            "(opportunity_id=:o AND quote_no=:q)) "
            "ORDER BY CASE WHEN custom_fields->>'zoho_stub_for'=:z THEN 0 ELSE 1 END "
            "LIMIT 1"
        ),
        {"c": str(ctx.org.id), "z": zoho_ref, "o": str(opp_id), "q": code},
    ).scalar()
    if existing:
        return existing
    # unique quote_no
    clash = ctx.db.execute(
        text(
            "SELECT 1 FROM crm.crm_quote WHERE company_id=:c AND is_deleted=false AND quote_no=:q"
        ),
        {"c": str(ctx.org.id), "q": code},
    ).scalar()
    if clash:
        code = slug_code("QSTUB", zoho_ref)
    obj = CrmQuote(
        id=uuid4(),
        tenant_id=ctx.tenant.id,
        company_id=ctx.org.id,
        branch_id=ctx.branch.id,
        quote_no=code[:50],
        opportunity_id=opp_id,
        company_account_id=acct_id,
        quote_stage="draft",
        approval_status="not_required",
        grand_total=grand_total,
        subject=clip(subject, 255) or "Zoho import placeholder (no quote in export)",
        custom_fields={
            "import_source": "zoho",
            "zoho_stub_for": zoho_ref,
            "stub_reason": "ovf_missing_quote",
        },
        created_by=ctx.admin.id,
        updated_by=ctx.admin.id,
    )
    if created:
        obj.created_at = created
    ctx.db.add(obj)
    ctx.db.flush()
    return obj.id


def _resolve_ovf_quote_id(ctx, *, opp_id: UUID, quote_no: str | None) -> UUID | None:
    if quote_no:
        qid = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_quote WHERE company_id=:c AND is_deleted=false "
                "AND quote_no=:q ORDER BY created_at DESC LIMIT 1"
            ),
            {"c": str(ctx.org.id), "q": quote_no},
        ).scalar()
        if qid:
            return qid
    return ctx.db.execute(
        text(
            "SELECT id FROM crm.crm_quote WHERE opportunity_id=:o AND is_deleted=false "
            "ORDER BY created_at DESC LIMIT 1"
        ),
        {"o": str(opp_id)},
    ).scalar()


def phase_ovf(ctx) -> None:
    """Import / refresh every Zoho OVF row — never drop; stub opp/quote when links missing."""
    refresh_owner_maps(ctx)
    refresh_lookups(ctx)
    load_id_maps(ctx)
    rows = read_csv(DATA_DIR / "OVF Module_C_001.csv")
    n_new = n_upd = n_stub_opp = n_stub_quote = 0
    for i, r in enumerate(rows, 1):
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        zoho_ovf_no = clip(r.get("OVF Number"), 50)
        code = zoho_ovf_no or slug_code("OVF", zid)
        quote_no = clip(r.get("Quote No"), 255) or None
        created = parse_dt(r.get("Created Time"))
        sell_total = _money_finite(r.get("Unit Product Amount Total"))
        purchase_total = _money_finite(r.get("Unit Purchase Total"))

        acct_z = (r.get("Account.id") or "").strip()
        acct_id = ctx.id_map["company"].get(acct_z)
        opp_z = (r.get("Opportunity.id") or "").strip()
        opp_id = ctx.id_map["opportunity"].get(opp_z) if opp_z else None

        # Prefer quote by human QN/... (after quotes repair uses Quote Auto Number)
        quote_id = None
        if quote_no:
            quote_id = ctx.db.execute(
                text(
                    "SELECT id FROM crm.crm_quote WHERE company_id=:c AND is_deleted=false "
                    "AND quote_no=:q ORDER BY created_at DESC LIMIT 1"
                ),
                {"c": str(ctx.org.id), "q": quote_no},
            ).scalar()
            if quote_id and not opp_id:
                opp_id = ctx.db.execute(
                    text("SELECT opportunity_id FROM crm.crm_quote WHERE id=:id"),
                    {"id": str(quote_id)},
                ).scalar()

        if not opp_id:
            opp_id = ensure_stub_opportunity(
                ctx,
                zoho_ref=f"ovf:{zid}",
                name=f"Stub for {zoho_ovf_no or zid}",
                acct_id=acct_id,
                created=created,
                revenue=sell_total,
            )
            n_stub_opp += 1

        if not acct_id:
            acct_id = ctx.db.execute(
                text(
                    "SELECT company_account_id FROM crm.crm_opportunity "
                    "WHERE id=:o AND is_deleted=false"
                ),
                {"o": str(opp_id)},
            ).scalar()

        if not quote_id:
            quote_id = _resolve_ovf_quote_id(ctx, opp_id=opp_id, quote_no=quote_no)
        if not quote_id:
            quote_id = _ensure_stub_quote(
                ctx,
                opp_id=opp_id,
                acct_id=acct_id,
                zoho_ref=f"ovf:{zid}",
                quote_no=quote_no,
                subject=f"Placeholder for {zoho_ovf_no or zid}",
                grand_total=sell_total,
                created=created,
            )
            n_stub_quote += 1

        margin_amt = _money_finite(
            _first(r.get("Total Margin in Amount."), r.get("Total Margin in Amount"))
        )
        margin_pct = _pct(
            _first(r.get("Total Margin In Percentage."), r.get("Total Margin In Percentage"))
        )
        freight = _money_finite(r.get("Freight Charges"))
        addl = _money_finite(r.get("Additional Charges"))
        finance_raw = _pct(r.get("Finance Cost"))
        finance_pct = finance_raw if abs(finance_raw) < Decimal("1000") else Decimal("0")
        stage = (r.get("Stages") or "").strip()
        approval_raw = (r.get("Approval Status") or "").strip()
        scm_flag = (r.get("Ovf sent to SCM team") or "").strip()
        blueprint = _ovf_blueprint(stage, scm_flag, approval_raw)
        shared = scm_flag.lower() == "yes" or blueprint == "shared_scm" or blueprint == "deal_won"
        deal_won = blueprint == "deal_won"
        delivery_raw = (r.get("Delivery Period") or "").strip()
        delivery_date = parse_dt(delivery_raw)
        expected_delivery = delivery_date.date() if delivery_date else None
        delivery_period = clip(delivery_raw, 100) or None
        pay_days = _parse_payment_days(r.get("Payment Term"))

        extras = {k: str(v)[:2000] for k, v in r.items() if v and str(v).strip()}
        extras["zoho_id"] = zid
        extras["import_source"] = "zoho"
        extras["zoho_ovf_number"] = zoho_ovf_no
        extras["zoho_stage"] = stage
        extras["unit_product_amount_total"] = str(sell_total)
        extras["unit_purchase_total"] = str(purchase_total)
        extras["zoho_finance_cost_raw"] = (r.get("Finance Cost") or "").strip()
        if not opp_z:
            extras["import_note"] = "stub_opportunity_used_missing_Opportunity.id"
        if n_stub_quote and extras.get("import_note"):
            pass

        owner_emp = owner_uuid(ctx, r.get("OVF Module Owner.id"))
        owner_name = None
        if owner_emp:
            owner_name = ctx.db.execute(
                text(
                    "SELECT trim(concat_ws(' ', first_name, last_name)) "
                    "FROM master.master_employee WHERE id=:id"
                ),
                {"id": str(owner_emp)},
            ).scalar()

        fields = dict(
            ovf_no=code[:50],
            quote_id=quote_id,
            opportunity_id=opp_id,
            company_account_id=acct_id,
            po_number=clip(r.get("PO Number"), 100) or None,
            po_date=created.date() if created else None,
            delivery_period=delivery_period,
            expected_delivery_date=expected_delivery,
            customer_name=clip(r.get("Customer Name"), 255) or None,
            quote_name=quote_no,
            account_name=clip(r.get("Customer Name"), 255) or None,
            billing_address=clip(r.get("Billing Address"), 4000) or None,
            billing_state=clip(r.get("Billing State"), 100) or None,
            billing_country=clip(_first(r.get("Country"), r.get("Country.")), 100) or None,
            shipping_address=clip(r.get("Shipping Address"), 4000) or None,
            shipping_state=clip(_first(r.get("Shipping Sate"), r.get("Shipping State")), 100) or None,
            shipping_country=clip(_first(r.get("Country."), r.get("Country")), 100) or None,
            billing_contact_person=clip(r.get("Contact Person"), 255) or None,
            shipping_contact_person=clip(_first(r.get("Contact Person."), r.get("Contact Person")), 255)
            or None,
            owner_name=clip(owner_name, 255) or None,
            technology_segment=clip(r.get("Technology Segment"), 4000) or None,
            sub_technology_segment=clip(
                _first(r.get("Sub Technology Segment"), r.get("Sub Technology Segment.")),
                255,
            )
            or None,
            installation_details=clip(r.get("If Installation and any kind of Service Required G"), 4000)
            or None,
            freight=freight,
            additional_charges=addl,
            total_margin_amount=margin_amt,
            total_margin_pct=margin_pct,
            finance_cost_pct=finance_pct,
            customer_payment_days=pay_days,
            original_vendor_total=purchase_total if purchase_total else None,
            deal_won=deal_won,
            deal_won_amount=sell_total if deal_won and sell_total else (sell_total or None),
            shared_to_scm=shared,
            shared_to_scm_at=created if shared else None,
            locked=(r.get("Locked") or "").strip().lower() == "true",
            approval_status=_ovf_approval(approval_raw),
            blueprint_state=blueprint,
            custom_fields=extras,
            updated_by=ctx.admin.id,
        )

        existing_id = ctx.db.execute(
            text(
                "SELECT id FROM crm.crm_ovf WHERE company_id=:c AND is_deleted=false "
                "AND (custom_fields->>'zoho_id'=:zid OR ovf_no=:code) "
                "ORDER BY CASE WHEN custom_fields->>'zoho_id'=:zid THEN 0 ELSE 1 END "
                "LIMIT 1"
            ),
            {"c": str(ctx.org.id), "zid": zid, "code": code},
        ).scalar()

        obj: CrmOvf | None = None
        if existing_id:
            obj = ctx.db.get(CrmOvf, existing_id)
            if obj is None:
                existing_id = None
            else:
                for k, v in fields.items():
                    setattr(obj, k, v)
                if created:
                    obj.created_at = created
                n_upd += 1
        if not existing_id:
            obj = CrmOvf(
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
            n_new += 1

        # Zoho OVF Module has no usable line CSV — copy quote lines like native create_ovf.
        if obj is not None:
            ctx.db.flush()
            seed_ovf_lines(ctx.db, obj)

        if i % 100 == 0:
            ctx.db.commit()
            print(
                f"  ovf {i}/{len(rows)} new={n_new} upd={n_upd} "
                f"stub_opp={n_stub_opp} stub_quote={n_stub_quote}"
            )
    ctx.db.commit()
    print(
        f"ovf: new={n_new} updated={n_upd} stub_opp={n_stub_opp} stub_quote={n_stub_quote}"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--phase",
        default="all",
        choices=[
            "products",
            "quotes",
            "quote_lines",
            "meetings",
            "tasks",
            "calls",
            "notes_rest",
            "oem",
            "kyc",
            "ovf",
            "all",
        ],
    )
    args = ap.parse_args()
    # Ensure DATA_DIR env used by imported helpers
    os.environ.setdefault("ZOHO_DATA_DIR", str(DATA_DIR))
    db = SessionLocal()
    try:
        ctx = load_ctx(db)
        ctx.id_map.setdefault("product", {})
        print(f"rest import org={ctx.org.company_code} data={DATA_DIR}")
        phases = (
            [
                "quotes",
                "products",
                "quote_lines",
                "meetings",
                "tasks",
                "calls",
                "notes_rest",
                "oem",
                "kyc",
                "ovf",
            ]
            if args.phase == "all"
            else [args.phase]
        )
        for ph in phases:
            print(f"=== {ph} ===")
            if ph == "quotes":
                phase_quotes(ctx)
            elif ph == "products":
                phase_products(ctx)
            elif ph == "quote_lines":
                phase_quote_lines(ctx)
            elif ph == "meetings":
                phase_meetings(ctx)
            elif ph == "tasks":
                phase_tasks(ctx)
            elif ph == "calls":
                phase_calls(ctx)
            elif ph == "notes_rest":
                phase_notes_rest(ctx)
            elif ph == "oem":
                phase_oem(ctx)
            elif ph == "kyc":
                phase_kyc(ctx)
            elif ph == "ovf":
                phase_ovf(ctx)
        print("REST DONE")
    finally:
        db.close()


if __name__ == "__main__":
    main()
