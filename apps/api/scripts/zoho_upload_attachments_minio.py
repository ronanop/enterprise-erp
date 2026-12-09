"""Upload Zoho attachment binaries to local MinIO, then insert crm_attachment rows.

Preferred run (bind Zoho dump + reuse api image):

  docker run --rm --network enterprise-erp_default ^
    -v C:\\Users\\cache\\Downloads\\zoho:/zoho ^
    -v C:\\Users\\cache\\OneDrive\\Documents\\enterprise-erp\\apps\\api\\scripts:/app/scripts ^
    -e DATABASE_URL=postgresql+psycopg://erp-postgres:erp-postgres@postgres:5432/erp ^
    -e ZOHO_ROOT=/zoho -e ZOHO_DATA_DIR=/zoho/Data_001(1)/Data ^
    --env-file <from erp-api env> ^
    enterprise-erp-api:local python -m scripts.zoho_upload_attachments_minio
"""

from __future__ import annotations

import csv
import mimetypes
import os
import sys
from pathlib import Path
from uuid import UUID, uuid4

from sqlalchemy import select, text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from core import object_storage  # noqa: E402
from database.session import SessionLocal  # noqa: E402
from modules.crm.models.attachment import CrmAttachment  # noqa: E402
from scripts.zoho_crm_import_local import (  # noqa: E402
    load_ctx,
    load_id_maps,
    owner_uuid,
    refresh_owner_maps,
    read_csv,
)

ZOHO_ROOT = Path(os.environ.get("ZOHO_ROOT", r"C:\Users\cache\Downloads\zoho"))
DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(ZOHO_ROOT / "Data_001(1)" / "Data")))


def _discover_attach_dirs() -> list[Path]:
    """Support both Attachments_001/Attachments and 'Attachments_001 (1)/Attachments'."""
    found: list[Path] = []
    if not ZOHO_ROOT.exists():
        return found
    for child in sorted(ZOHO_ROOT.iterdir()):
        if not child.is_dir():
            continue
        name = child.name.lower()
        if not name.startswith("attachments"):
            continue
        inner = child / "Attachments"
        if inner.is_dir():
            found.append(inner)
        else:
            found.append(child)
    # legacy explicit fallbacks
    for rel in (
        ("Attachments_001", "Attachments"),
        ("Attachments_002", "Attachments"),
        ("Attachments_003(1)", "Attachments"),
        ("Attachments_001 (1)", "Attachments"),
        ("Attachments_002 (1)", "Attachments"),
        ("Attachments_003 (1)", "Attachments"),
    ):
        p = ZOHO_ROOT.joinpath(*rel)
        if p.is_dir() and p not in found:
            found.append(p)
    return found


ATTACH_DIRS = _discover_attach_dirs()

MODULE_TO_ENTITY = {
    "Potentials": "opportunity",
    "Deals": "opportunity",
    "": "opportunity",  # empty → Opportunities per RELATION_MAP
    "Accounts": "company",
    "Contacts": "contact",
    "Leads": "lead",
    "Quotes": "quote",
    "CustomModule5": "ovf",
    "PurchaseOrders": "opportunity",  # best-effort
    "Events": "opportunity",
    "CustomModule7": "opportunity",
}

FILE_UPLOAD_SPECS = [
    # csv, entity via parent map key, category
    ("BOQ Attachment_Opportunities_C_001.csv", "opportunity", "boq"),
    ("BOQ Attachement_Quotes_C_001.csv", "quote", "boq"),
    ("PO Attachment_Opportunities_C_001.csv", "opportunity", "customer_po"),
    ("Vendor Quote Attach_Quoted Items_C_001.csv", "quote", "vendor_quote"),  # parent=quoted item → bubble to quote
    ("Attach PO_Purchase Order._C_001.csv", "opportunity", "customer_po"),
    ("Add PO_Customer Charges._C_001.csv", "ovf", "customer_po"),
    ("Add Quote_Vendor Charges._C_001.csv", "ovf", "vendor_quote"),
]


def find_file(name: str) -> Path | None:
    for d in ATTACH_DIRS:
        p = d / name
        if p.is_file():
            return p
    return None


def already_attached(db, company_id: UUID, zoho_file_id: str) -> bool:
    return bool(
        db.execute(
            text(
                "SELECT 1 FROM crm.crm_attachment WHERE company_id=:c AND is_deleted=false "
                "AND file_path LIKE :pat LIMIT 1"
            ),
            {"c": str(company_id), "pat": f"%/{zoho_file_id}"},
        ).scalar()
    )


def resolve_parent(ctx, module: str, parent_z: str) -> tuple[str, UUID] | None:
    et = MODULE_TO_ENTITY.get(module, "opportunity")
    maps = {
        "opportunity": ctx.id_map.get("opportunity", {}),
        "company": ctx.id_map.get("company", {}),
        "contact": ctx.id_map.get("contact", {}),
        "lead": ctx.id_map.get("lead", {}),
        "quote": ctx.id_map.get("quote", {}),
        "ovf": {},
    }
    # load ovf map lazily
    if et == "ovf" and not maps["ovf"]:
        for zid, iid in ctx.db.execute(
            text(
                "SELECT custom_fields->>'zoho_id', id FROM crm.crm_ovf "
                "WHERE company_id=:c AND is_deleted=false AND custom_fields ? 'zoho_id'"
            ),
            {"c": str(ctx.org.id)},
        ):
            if zid:
                maps["ovf"][str(zid)] = iid
        ctx.id_map["ovf"] = maps["ovf"]

    eid = maps.get(et, {}).get(parent_z)
    if eid:
        return et, eid
    # fallback: try opportunity for empty/unknown
    eid = ctx.id_map.get("opportunity", {}).get(parent_z)
    if eid:
        return "opportunity", eid
    eid = ctx.id_map.get("company", {}).get(parent_z)
    if eid:
        return "company", eid
    return None


def quoted_item_to_quote(ctx, quoted_item_z: str) -> UUID | None:
    """Quoted item Parent.id is quote zoho id — look up from CSV cache if needed."""
    # Parent of quoted item is quote; file-upload Parent.id points to quoted item record.
    # Load quoted items map once.
    if "quoted_item_quote" not in ctx.id_map:
        m = {}
        for r in read_csv(DATA_DIR / "Quoted Items_001.csv"):
            zid = (r.get("Record Id") or "").strip()
            parent = (r.get("Parent.id") or "").strip()
            q = ctx.id_map.get("quote", {}).get(parent)
            if zid and q:
                m[zid] = q
        ctx.id_map["quoted_item_quote"] = m
    return ctx.id_map["quoted_item_quote"].get(quoted_item_z)


def safe_object_name(name: str) -> str:
    """MinIO keys reject '..' segments; keep a stable, reversible-ish object name."""
    cleaned = name.replace("\\", "/").replace("..", "__").strip().strip("/")
    return cleaned or "unnamed"


def upload_one(ctx, *, filename: str, display_name: str, entity_type: str, entity_id: UUID, category: str, owner_z: str | None) -> bool:
    if already_attached(ctx.db, ctx.org.id, filename):
        return False
    path = find_file(filename)
    if not path:
        return False
    data = path.read_bytes()
    ctype = mimetypes.guess_type(display_name or filename)[0] or "application/octet-stream"
    key = object_storage.module_key("crm", "attachments", "zoho", safe_object_name(filename))
    uri = object_storage.put_bytes(key, data, content_type=ctype)
    row = CrmAttachment(
        id=uuid4(),
        tenant_id=ctx.tenant.id,
        company_id=ctx.org.id,
        branch_id=ctx.branch.id,
        entity_type=entity_type,
        entity_id=entity_id,
        file_name=(display_name or filename)[:255],
        file_path=uri,
        content_type=ctype,
        size=len(data),
        uploaded_by=ctx.admin.id,
        category=category,
        source="upload",
        created_by=ctx.admin.id,
        updated_by=ctx.admin.id,
    )
    ctx.db.add(row)
    return True


def phase_module_attachments(ctx) -> None:
    rows = read_csv(DATA_DIR / "Attachments_001.csv")
    ok = skip = miss = orphan = 0
    for i, r in enumerate(rows, 1):
        fname = (r.get("Record Id") or "").strip()
        parent = (r.get("Parent.id") or "").strip()
        module = (r.get("Parent Id.Module") or "").strip()
        if not fname or not parent:
            skip += 1
            continue
        resolved = resolve_parent(ctx, module, parent)
        if not resolved:
            orphan += 1
            continue
        et, eid = resolved
        cat = "other"
        if upload_one(
            ctx,
            filename=fname,
            display_name=r.get("File Name") or fname,
            entity_type=et,
            entity_id=eid,
            category=cat,
            owner_z=r.get("Attachment Owner.id"),
        ):
            ok += 1
        else:
            if not find_file(fname):
                miss += 1
            else:
                skip += 1
        if i % 200 == 0:
            ctx.db.commit()
            print(f"  module_attachments {i}/{len(rows)} ok={ok} miss={miss} orphan={orphan}")
    ctx.db.commit()
    print(f"module_attachments: uploaded={ok} skipped={skip} missing_file={miss} orphan={orphan}")


def phase_file_uploads(ctx) -> None:
    ok = skip = miss = orphan = 0
    for csv_name, default_et, category in FILE_UPLOAD_SPECS:
        path = DATA_DIR / csv_name
        if not path.exists():
            print(f"  skip missing {csv_name}")
            continue
        rows = read_csv(path)
        print(f"  file-upload {csv_name} n={len(rows)}")
        for i, r in enumerate(rows, 1):
            fname = (r.get("Id") or "").strip()
            parent = (r.get("Parent.id") or "").strip()
            if not fname:
                skip += 1
                continue
            et, eid = default_et, None
            if default_et == "quote" and "Quoted Items" in csv_name:
                eid = quoted_item_to_quote(ctx, parent) if parent else None
                et = "quote"
            elif default_et == "opportunity":
                eid = ctx.id_map.get("opportunity", {}).get(parent)
            elif default_et == "quote":
                eid = ctx.id_map.get("quote", {}).get(parent)
            elif default_et == "ovf":
                # parent is charge row — attach to related ovf if possible, else skip orphan
                eid = None
                if "ovf" not in ctx.id_map:
                    resolve_parent(ctx, "CustomModule5", "")  # warm ovf map
                # Without charge→ovf map, park on company via skip
            if not eid and parent:
                # try generic resolve
                for mod, key in (
                    ("Potentials", "opportunity"),
                    ("Quotes", "quote"),
                    ("Accounts", "company"),
                ):
                    got = resolve_parent(ctx, mod, parent)
                    if got:
                        et, eid = got
                        break
            if not eid:
                orphan += 1
                continue
            if upload_one(
                ctx,
                filename=fname,
                display_name=r.get("File Name") or fname,
                entity_type=et,
                entity_id=eid,
                category=category,
                owner_z=r.get("Owner.id"),
            ):
                ok += 1
            else:
                if not find_file(fname):
                    miss += 1
                else:
                    skip += 1
            if i % 200 == 0:
                ctx.db.commit()
                print(f"    progress {i}/{len(rows)} ok={ok}")
        ctx.db.commit()
    print(f"file_uploads: uploaded={ok} skipped={skip} missing_file={miss} orphan={orphan}")


def main() -> None:
    if not object_storage.is_enabled():
        raise SystemExit("MinIO object storage not enabled in this environment")
    ok, msg = object_storage.head_ok()
    print("minio:", ok, msg)
    if not ok:
        raise SystemExit(f"MinIO unreachable: {msg}")
    db = SessionLocal()
    try:
        ctx = load_ctx(db)
        refresh_owner_maps(ctx)
        load_id_maps(ctx)
        print("dirs:", [str(d) for d in ATTACH_DIRS if d.is_dir()])
        phase_module_attachments(ctx)
        phase_file_uploads(ctx)
        print("ATTACHMENTS DONE")
    finally:
        db.close()


if __name__ == "__main__":
    main()
