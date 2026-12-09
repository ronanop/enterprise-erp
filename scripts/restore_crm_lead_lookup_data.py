"""Restore CRM lead lookup data (entities + distributors) — data only.

Idempotent. Safe for prod after Zoho import wiped / never seeded lookups.

- Selling entities → Entity Name dropdown
- Master vendors → Procurement vendor master (optional; CRM users may lack vendor:read)
- CRM settings catalogs.distributor_names → Lead distributor dropdown for all CRM users
"""

from __future__ import annotations

import json
import os
import re
from uuid import UUID, uuid4

from sqlalchemy import create_engine, text

# Prefer explicit DATABASE_URL; fall back to prod credentials env if set.
DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql+psycopg://erp-postgres:ErpProdDb2026!@172.16.200.159:5432/erp",
)

NIL = UUID("00000000-0000-0000-0000-000000000000")

SELLING_ENTITIES = (
    (
        "ENT-000001",
        "CACHE DIGITECH PVT LTD (Delhi)",
        "07AAACC4248H1ZU",
        "L-31, Kailash Colony, New Delhi, South Delhi, Delhi 110048",
    ),
    (
        "ENT-000002",
        "CACHE DIGITECH PVT LTD (Mumbai)",
        "27AAACC4248H1ZS",
        (
            "404, C-Wing, Eastern Court Junction, Tejpal & Parleshwar Road, "
            "Vile Parle East, Mumbai Suburban, Maharashtra 400057"
        ),
    ),
    (
        "ENT-000003",
        "CACHE TECHNOLOGIES",
        "07AAWPG7418G2ZC",
        "G/F, L-31, Kailash Colony, New Delhi, South Delhi, Delhi 110048",
    ),
    (
        "ENT-000004",
        "CALIPERS CONSULTING PRIVATE LIMITED",
        "07AAJCC7530P1Z5",
        "L-31, Kailash Colony, New Delhi, South Delhi, Delhi 110048",
    ),
    (
        "ENT-000005",
        "VYUHA AI LABS PRIVATE LIMITED",
        "07AAMCV4044L1ZW",
        (
            "L-32 F/F, Kailash Colony, Near Summer Field School, Kailash Colony, "
            "New Delhi, South Delhi 110048 (CIN U73200DL2026PTC468069)"
        ),
    ),
)

# Pre-vendor-master distributor presets (from lead-distributor-options before 01cab2c0).
DISTRIBUTOR_VENDORS = (
    "IN STOCK",
    "Redington",
    "Ingram Micro",
    "TD SYNNEX",
    "Tech Data",
    "Rashi Peripherals (RP Tech)",
    "Savex Technologies",
    "Supertron Electronics",
    "Iris Global Services",
    "Compuage Infocom",
    "e-Mall",
    "Exclusive Networks",
    "Westcon-Comstor",
    "Arrow Electronics",
    "Avnet",
    "Synnex",
    "ScanSource",
    "VAD Technologies",
    "CMS IT Services",
    "Beetel Teletech",
    "Creative Newtech",
    "Iris Global",
    "Astrum",
    "Nuvias",
    "Crayon",
    "Pax8",
    "ALSO",
    "Exertis",
    "D&H Distributing",
    "SYNNEX",
)


def vendor_code(name: str, index: int) -> str:
    slug = re.sub(r"[^A-Z0-9]+", "", name.upper())[:12] or "DIST"
    return f"DIST-{slug}-{index:03d}"[:50]


def main() -> None:
    eng = create_engine(DATABASE_URL, connect_args={"connect_timeout": 15})
    with eng.begin() as c:
        companies = c.execute(
            text(
                """
                SELECT c.id, c.tenant_id, c.company_code, c.company_name,
                       b.id AS branch_id
                FROM organization.org_company c
                JOIN organization.org_branch b
                  ON b.company_id = c.id
                 AND coalesce(b.is_deleted, false) = false
                WHERE coalesce(c.is_deleted, false) = false
                ORDER BY c.company_code, b.branch_code
                """
            )
        ).mappings().all()

        # One HQ branch per company (first branch).
        by_company: dict[UUID, dict] = {}
        for row in companies:
            by_company.setdefault(row["id"], dict(row))

        print(f"companies={len(by_company)}")
        ent_added = 0
        vend_added = 0

        for company in by_company.values():
            cid = company["id"]
            tid = company["tenant_id"]
            bid = company["branch_id"]
            print(f"  {company['company_code']} branch={bid}")

            for code, name, gst, address in SELLING_ENTITIES:
                row = c.execute(
                    text(
                        """
                        INSERT INTO crm.crm_selling_entity (
                            id, entity_code, entity_name, entity_email, entity_contact,
                            entity_gst, entity_address, status,
                            tenant_id, company_id,
                            created_at, created_by, updated_at, updated_by, version, is_deleted
                        )
                        SELECT
                            CAST(:id AS uuid),
                            CAST(:code AS varchar(50)),
                            CAST(:name AS varchar(255)),
                            CAST(:email AS varchar(255)),
                            CAST(:contact AS varchar(50)),
                            CAST(:gst AS varchar(30)),
                            CAST(:address AS text),
                            'active',
                            CAST(:tid AS uuid),
                            CAST(:cid AS uuid),
                            now(), CAST(:nil AS uuid), now(), CAST(:nil AS uuid), 1, false
                        WHERE NOT EXISTS (
                            SELECT 1 FROM crm.crm_selling_entity e
                            WHERE e.company_id = CAST(:cid AS uuid)
                              AND (
                                lower(e.entity_name) = lower(CAST(:name AS varchar(255)))
                                OR e.entity_code = CAST(:code AS varchar(50))
                              )
                              AND coalesce(e.is_deleted, false) IS FALSE
                        )
                        RETURNING id
                        """
                    ),
                    {
                        "id": uuid4(),
                        "code": code,
                        "name": name,
                        "email": "info@cachedigitech.com",
                        "contact": "18003094333",
                        "gst": gst,
                        "address": address,
                        "tid": tid,
                        "cid": cid,
                        "nil": NIL,
                    },
                ).fetchone()
                if row:
                    ent_added += 1

            for i, name in enumerate(DISTRIBUTOR_VENDORS, start=1):
                code = vendor_code(name, i)
                row = c.execute(
                    text(
                        """
                        INSERT INTO master.master_vendor (
                            id, vendor_code, vendor_name, vendor_type,
                            tax_number, email, mobile, payment_terms,
                            bank_details_encrypted, address_json, status,
                            tenant_id, company_id, branch_id,
                            created_at, created_by, updated_at, updated_by, version, is_deleted
                        )
                        SELECT
                            CAST(:id AS uuid),
                            CAST(:code AS varchar(50)),
                            CAST(:name AS varchar(255)),
                            'domestic',
                            NULL, NULL, NULL, NULL, NULL, NULL,
                            'active',
                            CAST(:tid AS uuid),
                            CAST(:cid AS uuid),
                            CAST(:bid AS uuid),
                            now(), CAST(:nil AS uuid), now(), CAST(:nil AS uuid), 1, false
                        WHERE NOT EXISTS (
                            SELECT 1 FROM master.master_vendor v
                            WHERE v.company_id = CAST(:cid AS uuid)
                              AND (
                                lower(v.vendor_name) = lower(CAST(:name AS varchar(255)))
                                OR v.vendor_code = CAST(:code AS varchar(50))
                              )
                              AND coalesce(v.is_deleted, false) IS FALSE
                        )
                        RETURNING id
                        """
                    ),
                    {
                        "id": uuid4(),
                        "code": code,
                        "name": name,
                        "tid": tid,
                        "cid": cid,
                        "bid": bid,
                        "nil": NIL,
                    },
                ).fetchone()
                if row:
                    vend_added += 1

        print(f"done ent_added={ent_added} vend_added={vend_added}")

        for company in by_company.values():
            ec = c.execute(
                text(
                    """
                    SELECT count(*) FROM crm.crm_selling_entity
                    WHERE company_id=:c AND coalesce(is_deleted,false)=false
                    """
                ),
                {"c": company["id"]},
            ).scalar()
            vc = c.execute(
                text(
                    """
                    SELECT count(*) FROM master.master_vendor
                    WHERE company_id=:c AND coalesce(is_deleted,false)=false
                      AND status='active'
                    """
                ),
                {"c": company["id"]},
            ).scalar()
            print(f"  {company['company_code']}: entities={ec} vendors={vc}")

        # CRM settings catalog so distributor dropdown works without vendor:read.
        tenant_ids = {row["tenant_id"] for row in by_company.values()}
        dist_catalog = {
            "label": "Distributor names",
            "allow_custom_values": True,
            "options": [
                {
                    "value": name,
                    "label": name,
                    "enabled": True,
                    "order": idx,
                    "source": "stock",
                }
                for idx, name in enumerate(DISTRIBUTOR_VENDORS)
            ],
        }
        for tid in tenant_ids:
            existing = c.execute(
                text(
                    """
                    SELECT id, config
                    FROM crm.crm_tenant_settings
                    WHERE tenant_id=:t AND coalesce(is_deleted,false)=false
                    LIMIT 1
                    """
                ),
                {"t": tid},
            ).mappings().first()
            if existing:
                cfg = dict(existing["config"] or {})
                catalogs = dict(cfg.get("catalogs") or {})
                catalogs["distributor_names"] = dist_catalog
                cfg["catalogs"] = catalogs
                c.execute(
                    text(
                        """
                        UPDATE crm.crm_tenant_settings
                        SET config = CAST(:cfg AS jsonb),
                            updated_at = now(),
                            updated_by = CAST(:nil AS uuid),
                            version = coalesce(version,1) + 1
                        WHERE id = CAST(:id AS uuid)
                        """
                    ),
                    {"cfg": json.dumps(cfg), "nil": NIL, "id": existing["id"]},
                )
                print(f"  tenant {tid}: updated distributor_names catalog")
            else:
                c.execute(
                    text(
                        """
                        INSERT INTO crm.crm_tenant_settings (
                            id, config_version, config,
                            tenant_id, created_at, created_by, updated_at, updated_by,
                            version, is_deleted
                        ) VALUES (
                            CAST(:id AS uuid), 1, CAST(:cfg AS jsonb),
                            CAST(:t AS uuid), now(), CAST(:nil AS uuid), now(), CAST(:nil AS uuid),
                            1, false
                        )
                        """
                    ),
                    {
                        "id": uuid4(),
                        "cfg": json.dumps({"catalogs": {"distributor_names": dist_catalog}}),
                        "t": tid,
                        "nil": NIL,
                    },
                )
                print(f"  tenant {tid}: inserted distributor_names catalog")


if __name__ == "__main__":
    main()
