"""OVF + Quotes focused Zoho→CRM auditor (read-only).

Usage:
  python apps/api/scripts/zoho_ovf_quotes_audit.py
  python apps/api/scripts/zoho_ovf_quotes_audit.py --account-id f79babfa-e912-4253-a411-9a5a6e915dca
  python apps/api/scripts/zoho_ovf_quotes_audit.py --zoho-account zcrm_840394000002934235
  python apps/api/scripts/zoho_ovf_quotes_audit.py --json var/ovf_quotes_audit.json
"""

from __future__ import annotations

import argparse
import csv
import json
import os
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import psycopg

_DEFAULT_ZOHO = Path(r"C:\Users\cache\Downloads\zoho") / "Data_001(1)" / "Data"
DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_ZOHO)))
DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://erp-postgres:erp-postgres@127.0.0.1:5433/erp",
).replace("postgresql+psycopg://", "postgresql://")
ORG_CODE = os.environ.get("ORG_COMPANY_CODE", "DEMOCO")
MONEY_TOL = Decimal("0.02")


def money(raw: str | None) -> Decimal | None:
    if raw is None or str(raw).strip() == "":
        return None
    try:
        return Decimal(str(raw).replace(",", "").replace("%", "").strip())
    except InvalidOperation:
        return None


def pct(raw: str | None) -> Decimal | None:
    return money(raw)


def parse_dt(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    s = str(raw).strip().replace("+05:30", "+0530")
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d",
    ):
        try:
            dt = datetime.strptime(s, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt
        except ValueError:
            continue
    return None


def first(*vals: str | None) -> str:
    for v in vals:
        if v is not None and str(v).strip() != "":
            return str(v).strip()
    return ""


def dec_eq(a: Decimal | None, b: Decimal | None, tol: Decimal = MONEY_TOL) -> bool:
    aa = a if a is not None else Decimal("0")
    bb = b if b is not None else Decimal("0")
    return abs(aa - bb) <= tol


def as_dec(v: Any) -> Decimal | None:
    if v is None:
        return None
    try:
        return Decimal(str(v))
    except (InvalidOperation, ValueError):
        return None


def read_csv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        raise SystemExit(f"missing CSV: {path}")
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


# Zoho OVF field → ERP column (or custom_fields / derived / unmapped)
OVF_FIELD_MAP: list[dict[str, str]] = [
    {"zoho": "Record Id", "erp": "custom_fields.zoho_id", "status": "mapped"},
    {"zoho": "OVF Number", "erp": "ovf_no", "status": "mapped"},
    {"zoho": "Created Time", "erp": "created_at (+ po_date derived)", "status": "mapped_derived"},
    {"zoho": "PO Number", "erp": "po_number", "status": "mapped"},
    {"zoho": "(no PO Date in Zoho)", "erp": "po_date", "status": "derived_from_created_time"},
    {"zoho": "Customer Name", "erp": "customer_name / account_name", "status": "mapped"},
    {"zoho": "Account.id", "erp": "company_account_id", "status": "mapped"},
    {"zoho": "Opportunity.id", "erp": "opportunity_id (stub if missing)", "status": "mapped_or_stub"},
    {"zoho": "Quote No", "erp": "quote_name (+ resolve quote_no)", "status": "mapped"},
    {"zoho": "(quote via opp / stub)", "erp": "quote_id", "status": "mapped_or_stub"},
    {"zoho": "Total Margin in Amount.", "erp": "total_margin_amount", "status": "mapped"},
    {"zoho": "Total Margin In Percentage.", "erp": "total_margin_pct", "status": "mapped"},
    {"zoho": "Freight Charges", "erp": "freight", "status": "mapped"},
    {"zoho": "Additional Charges", "erp": "additional_charges", "status": "mapped"},
    {"zoho": "Finance Cost", "erp": "finance_cost_pct", "status": "mapped_clamped"},
    {"zoho": "Unit Product Amount Total", "erp": "deal_won_amount / custom_fields", "status": "partial"},
    {"zoho": "Unit Purchase Total", "erp": "original_vendor_total / custom_fields", "status": "mapped"},
    {"zoho": "Billing Address", "erp": "billing_address", "status": "mapped"},
    {"zoho": "Billing State", "erp": "billing_state", "status": "mapped"},
    {"zoho": "Country / Country.", "erp": "billing_country / shipping_country", "status": "mapped"},
    {"zoho": "Shipping Address", "erp": "shipping_address", "status": "mapped"},
    {"zoho": "Shipping Sate (typo)", "erp": "shipping_state", "status": "mapped"},
    {"zoho": "Contact Person / Contact Person.", "erp": "billing/shipping_contact_person", "status": "mapped"},
    {"zoho": "Technology Segment", "erp": "technology_segment", "status": "mapped"},
    {"zoho": "Sub Technology Segment / .", "erp": "sub_technology_segment", "status": "mapped"},
    {"zoho": "If Installation...", "erp": "installation_details", "status": "mapped"},
    {"zoho": "Delivery Period", "erp": "delivery_period + expected_delivery_date", "status": "mapped_partial"},
    {"zoho": "Stages / Ovf sent to SCM / Approval Status", "erp": "blueprint_state / shared_to_scm / approval_status", "status": "mapped_enum"},
    {"zoho": "OVF Module Owner.id", "erp": "owner_name (via employee)", "status": "mapped_if_user_exists"},
    {"zoho": "Payment Term", "erp": "customer_payment_days (+ custom_fields)", "status": "mapped_partial"},
    {"zoho": "Remark For Payments", "erp": "custom_fields only", "status": "not_column"},
    {"zoho": "Delivery Follow Up", "erp": "custom_fields only", "status": "not_column"},
    {"zoho": "Other Technology / Sub Technology Segment", "erp": "custom_fields only", "status": "not_column"},
    {"zoho": "OVF Version / OVF Rec id", "erp": "custom_fields only", "status": "not_column"},
    {"zoho": "Email / Secondary Email", "erp": "custom_fields only", "status": "not_column"},
    {"zoho": "Locked", "erp": "locked", "status": "mapped"},
]

QUOTE_FIELD_MAP: list[dict[str, str]] = [
    {"zoho": "Record Id", "erp": "custom_fields.zoho_id", "status": "mapped"},
    {"zoho": "Quote Auto Number", "erp": "quote_no", "status": "mapped"},
    {"zoho": "Quote Number", "erp": "custom_fields.zoho_quote_number_raw", "status": "mapped"},
    {"zoho": "Subject", "erp": "subject", "status": "mapped"},
    {"zoho": "Grand Total", "erp": "grand_total", "status": "mapped"},
    {"zoho": "Valid Until", "erp": "valid_until", "status": "mapped"},
    {"zoho": "Quote Stage", "erp": "quote_stage (enum mapped)", "status": "mapped"},
    {"zoho": "Deal Name.id", "erp": "opportunity_id (stub opp if missing)", "status": "mapped_or_stub"},
    {"zoho": "Account Name.id", "erp": "company_account_id", "status": "mapped"},
    {"zoho": "Contact Name.id", "erp": "contact_id", "status": "mapped"},
    {"zoho": "Created Time", "erp": "created_at", "status": "mapped"},
    {"zoho": "Billing/Shipping address fields", "erp": "billing_* / shipping_*", "status": "mapped"},
    {"zoho": "Freight Charges", "erp": "freight", "status": "mapped"},
    {"zoho": "Description / Terms and Conditions", "erp": "description / terms", "status": "mapped"},
]


def resolve_org(conn) -> tuple[str, str]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id::text, company_code FROM organization.org_company "
            "WHERE company_code=%s AND is_deleted=false LIMIT 1",
            (ORG_CODE,),
        )
        row = cur.fetchone()
        if not row:
            raise SystemExit(f"org {ORG_CODE} not found")
        return row[0], row[1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--account-id", default="", help="ERP crm_company.id UUID")
    ap.add_argument("--zoho-account", default="", help="Zoho Account Record Id")
    ap.add_argument("--json", dest="json_out", default="")
    args = ap.parse_args()

    ovf_rows = read_csv(DATA_DIR / "OVF Module_C_001.csv")
    quote_rows = read_csv(DATA_DIR / "Quotes_001.csv")

    with psycopg.connect(DATABASE_URL) as conn:
        org_id, org_code = resolve_org(conn)
        with conn.cursor() as cur:
            zoho_account = args.zoho_account.strip()
            account_id = args.account_id.strip()
            account_name = None
            if account_id:
                cur.execute(
                    "SELECT customer_name, custom_fields->>'zoho_id' FROM crm.crm_company "
                    "WHERE id=%s::uuid AND is_deleted=false",
                    (account_id,),
                )
                row = cur.fetchone()
                if not row:
                    raise SystemExit(f"crm_company {account_id} not found")
                account_name, zoho_account = row[0], zoho_account or (row[1] or "")
            elif zoho_account:
                cur.execute(
                    "SELECT id::text, customer_name FROM crm.crm_company "
                    "WHERE company_id=%s::uuid AND is_deleted=false "
                    "AND custom_fields->>'zoho_id'=%s LIMIT 1",
                    (org_id, zoho_account),
                )
                row = cur.fetchone()
                if row:
                    account_id, account_name = row[0], row[1]

            cur.execute(
                "SELECT custom_fields->>'zoho_id', id::text FROM crm.crm_opportunity "
                "WHERE company_id=%s::uuid AND is_deleted=false "
                "AND coalesce(custom_fields->>'zoho_id','')<>''",
                (org_id,),
            )
            opp_map = {z: i for z, i in cur.fetchall()}

            cur.execute(
                "SELECT opportunity_id::text, count(*) FROM crm.crm_quote "
                "WHERE company_id=%s::uuid AND is_deleted=false GROUP BY 1",
                (org_id,),
            )
            quotes_by_opp = {o: c for o, c in cur.fetchall()}

            cur.execute(
                """
                SELECT custom_fields->>'zoho_id', to_jsonb(o)
                FROM crm.crm_ovf o
                WHERE company_id=%s::uuid AND is_deleted=false
                  AND coalesce(custom_fields->>'zoho_id','')<>''
                """,
                (org_id,),
            )
            erp_ovf = {}
            for z, row in cur.fetchall():
                erp_ovf[z] = dict(row) if isinstance(row, dict) else json.loads(row)

            cur.execute(
                """
                SELECT custom_fields->>'zoho_id', to_jsonb(q)
                FROM crm.crm_quote q
                WHERE company_id=%s::uuid AND is_deleted=false
                  AND coalesce(custom_fields->>'zoho_id','')<>''
                """,
                (org_id,),
            )
            erp_quotes = {}
            for z, row in cur.fetchall():
                erp_quotes[z] = dict(row) if isinstance(row, dict) else json.loads(row)

    zq_by_deal: dict[str, list] = defaultdict(list)
    for q in quote_rows:
        d = (q.get("Deal Name.id") or "").strip()
        if d:
            zq_by_deal[d].append(q)

    # --- OVF orphan classification (global) ---
    reasons = defaultdict(int)
    orphan_samples: dict[str, list] = defaultdict(list)
    for r in ovf_rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        if zid in erp_ovf:
            reasons["imported"] += 1
            continue
        opp = (r.get("Opportunity.id") or "").strip()
        if not opp:
            reasons["no_opportunity_id"] += 1
            if len(orphan_samples["no_opportunity_id"]) < 10:
                orphan_samples["no_opportunity_id"].append(
                    {
                        "ovf": r.get("OVF Number"),
                        "created": r.get("Created Time"),
                        "customer": r.get("Customer Name"),
                        "quote_no": r.get("Quote No"),
                    }
                )
            continue
        if opp not in opp_map:
            reasons["opportunity_missing_in_erp"] += 1
            if len(orphan_samples["opportunity_missing_in_erp"]) < 10:
                orphan_samples["opportunity_missing_in_erp"].append(
                    {"ovf": r.get("OVF Number"), "opp": opp, "created": r.get("Created Time")}
                )
            continue
        if quotes_by_opp.get(opp_map[opp], 0) == 0:
            reasons["no_quote_on_opportunity"] += 1
            if len(orphan_samples["no_quote_on_opportunity"]) < 15:
                orphan_samples["no_quote_on_opportunity"].append(
                    {
                        "ovf": r.get("OVF Number"),
                        "created": (r.get("Created Time") or "")[:19],
                        "customer": r.get("Customer Name"),
                        "account": r.get("Account.id"),
                        "opp": opp,
                        "zoho_quotes_for_opp": len(zq_by_deal.get(opp, [])),
                        "quote_no_on_ovf": r.get("Quote No"),
                        "po": r.get("PO Number"),
                        "margin": first(
                            r.get("Total Margin in Amount."), r.get("Total Margin in Amount")
                        ),
                    }
                )
            continue
        reasons["unexpected_skip"] += 1

    # --- Pricing check on imported OVFs ---
    price_mm = []
    date_mm = []
    for r in ovf_rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp_ovf:
            continue
        e = erp_ovf[zid]
        checks = [
            (
                "total_margin_amount",
                money(first(r.get("Total Margin in Amount."), r.get("Total Margin in Amount"))),
                as_dec(e.get("total_margin_amount")),
            ),
            (
                "total_margin_pct",
                pct(first(r.get("Total Margin In Percentage."), r.get("Total Margin In Percentage"))),
                as_dec(e.get("total_margin_pct")),
            ),
            ("freight", money(r.get("Freight Charges")), as_dec(e.get("freight"))),
            (
                "additional_charges",
                money(r.get("Additional Charges")),
                as_dec(e.get("additional_charges")),
            ),
        ]
        for field, zv, ev in checks:
            if zv is not None and not dec_eq(zv, ev):
                # Importer clamps non-finite / absurd Zoho % dumps to 0 — not a data loss.
                if field == "total_margin_pct" and abs(zv) > Decimal("1000000"):
                    continue
                price_mm.append(
                    {
                        "ovf": r.get("OVF Number"),
                        "field": field,
                        "zoho": str(zv),
                        "erp": str(ev),
                    }
                )
        zc = parse_dt(r.get("Created Time"))
        ec = e.get("created_at")
        if zc and ec:
            try:
                ec_dt = datetime.fromisoformat(str(ec).replace("Z", "+00:00"))
                if abs((zc.astimezone(timezone.utc) - ec_dt.astimezone(timezone.utc)).total_seconds()) > 120:
                    date_mm.append(
                        {
                            "ovf": r.get("OVF Number"),
                            "zoho": zc.isoformat(),
                            "erp": str(ec),
                        }
                    )
            except ValueError:
                pass
        zno = (r.get("OVF Number") or "").strip()
        eno = (e.get("ovf_no") or "").strip()
        if zno and eno and zno != eno:
            price_mm.append({"ovf": zno, "field": "ovf_no", "zoho": zno, "erp": eno})

    # --- Quotes coverage ---
    q_reasons = defaultdict(int)
    q_orphan_samples = []
    for q in quote_rows:
        zid = (q.get("Record Id") or "").strip()
        if not zid:
            continue
        if zid in erp_quotes:
            q_reasons["imported"] += 1
            continue
        deal = (q.get("Deal Name.id") or "").strip()
        if not deal:
            q_reasons["no_deal_id"] += 1
            if len(q_orphan_samples) < 10:
                q_orphan_samples.append(
                    {"quote_zid": zid, "quote_number": q.get("Quote Number"), "reason": "no_deal_id"}
                )
            continue
        if deal not in opp_map:
            q_reasons["deal_missing_in_erp"] += 1
            continue
        q_reasons["unexpected_skip"] += 1

    q_price_mm = []
    for q in quote_rows:
        zid = (q.get("Record Id") or "").strip()
        if not zid or zid not in erp_quotes:
            continue
        e = erp_quotes[zid]
        zt = money(q.get("Grand Total"))
        et = as_dec(e.get("grand_total"))
        if zt is not None and not dec_eq(zt, et):
            q_price_mm.append(
                {
                    "zoho_id": zid,
                    "quote_no": e.get("quote_no"),
                    "zoho": str(zt),
                    "erp": str(et),
                }
            )

    # --- Account-scoped report ---
    account_report = None
    if zoho_account or account_id:
        scoped = [
            r
            for r in ovf_rows
            if (zoho_account and (r.get("Account.id") or "").strip() == zoho_account)
            or (
                account_name
                and (r.get("Customer Name") or "").strip().casefold() == account_name.casefold()
            )
        ]
        # prefer Account.id filter when available
        if zoho_account:
            scoped = [r for r in ovf_rows if (r.get("Account.id") or "").strip() == zoho_account]

        lines = []
        for r in sorted(scoped, key=lambda x: x.get("Created Time") or ""):
            zid = (r.get("Record Id") or "").strip()
            opp = (r.get("Opportunity.id") or "").strip()
            if zid in erp_ovf:
                status = "IN_ERP"
                reason = ""
                e = erp_ovf[zid]
                erp_margin = e.get("total_margin_amount")
            else:
                status = "MISSING"
                erp_margin = None
                if not opp:
                    reason = "no Opportunity.id on Zoho OVF"
                elif opp not in opp_map:
                    reason = "Opportunity.id not found in ERP"
                elif quotes_by_opp.get(opp_map[opp], 0) == 0:
                    reason = (
                        "opportunity exists in ERP but has zero quotes; "
                        f"Zoho quotes for opp={len(zq_by_deal.get(opp, []))}; "
                        "crm_ovf.quote_id is NOT NULL so importer skipped"
                    )
                else:
                    reason = "unexpected (has opp+quote but not imported)"
            lines.append(
                {
                    "ovf_number": r.get("OVF Number"),
                    "zoho_id": zid,
                    "created_time": r.get("Created Time"),
                    "po_number": r.get("PO Number"),
                    "quote_no": r.get("Quote No"),
                    "stages": r.get("Stages"),
                    "margin_zoho": first(
                        r.get("Total Margin in Amount."), r.get("Total Margin in Amount")
                    ),
                    "margin_erp": str(erp_margin) if erp_margin is not None else None,
                    "status": status,
                    "reason": reason,
                    "opportunity_id": opp or None,
                }
            )

        # quotes for account
        aq = [
            q
            for q in quote_rows
            if zoho_account and (q.get("Account Name.id") or "").strip() == zoho_account
        ]
        qlines = []
        for q in aq:
            zid = (q.get("Record Id") or "").strip()
            qlines.append(
                {
                    "zoho_id": zid,
                    "quote_number_export": q.get("Quote Number"),
                    "subject": q.get("Subject"),
                    "grand_total": q.get("Grand Total"),
                    "deal_id": q.get("Deal Name.id"),
                    "created": q.get("Created Time"),
                    "status": "IN_ERP" if zid in erp_quotes else "MISSING",
                }
            )
        account_report = {
            "erp_account_id": account_id,
            "zoho_account_id": zoho_account,
            "customer_name": account_name,
            "ovf_zoho_count": len(scoped),
            "ovf_in_erp": sum(1 for x in lines if x["status"] == "IN_ERP"),
            "ovf_missing": sum(1 for x in lines if x["status"] == "MISSING"),
            "ovfs": lines,
            "quotes_zoho_count": len(aq),
            "quotes_in_erp": sum(1 for x in qlines if x["status"] == "IN_ERP"),
            "quotes": qlines,
        }

    payload = {
        "org": org_code,
        "data_dir": str(DATA_DIR),
        "ovf_global": {
            "zoho_rows": len(ovf_rows),
            "erp_rows": len(erp_ovf),
            "reasons": dict(reasons),
            "orphan_samples": dict(orphan_samples),
            "price_mismatches": price_mm[:30],
            "price_mismatch_count": len(price_mm),
            "date_mismatches": date_mm[:20],
            "date_mismatch_count": len(date_mm),
        },
        "quotes_global": {
            "zoho_rows": len(quote_rows),
            "erp_rows": len(erp_quotes),
            "reasons": dict(q_reasons),
            "orphan_samples": q_orphan_samples,
            "price_mismatch_count": len(q_price_mm),
            "price_mismatches": q_price_mm[:20],
            "note": (
                "Zoho Quotes_001.csv 'Quote Number' column is a numeric id, not QN/... display. "
                "OVF 'Quote No' holds QN/... and is stored on ovf.quote_name only."
            ),
        },
        "field_maps": {"ovf": OVF_FIELD_MAP, "quote": QUOTE_FIELD_MAP},
        "schema_constraints": {
            "crm_ovf.quote_id": "NOT NULL — OVF cannot import without a quote on the opportunity",
            "crm_ovf.opportunity_id": "NOT NULL",
            "po_date": "Zoho has no PO Date; importer sets po_date = Created Time date",
        },
        "account": account_report,
    }

    if args.json_out:
        out = Path(args.json_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
        print(f"wrote {out}")

    print("=== OVF + Quotes Audit ===")
    print(f"org={org_code} data={DATA_DIR}")
    print("OVF global reasons:", dict(reasons))
    print(
        f"OVF price_mm={len(price_mm)} date_mm={len(date_mm)} | "
        f"Quotes reasons={dict(q_reasons)} price_mm={len(q_price_mm)}"
    )
    if account_report:
        print(
            f"\nAccount {account_report['customer_name']} "
            f"({account_report['erp_account_id']}) zoho={account_report['zoho_account_id']}"
        )
        print(
            f"OVF zoho={account_report['ovf_zoho_count']} "
            f"in_erp={account_report['ovf_in_erp']} missing={account_report['ovf_missing']}"
        )
        for row in account_report["ovfs"]:
            print(
                f"  {row['status']:8} {row['ovf_number']:16} {str(row['created_time'])[:19]} "
                f"PO={row['po_number'] or '-'} margin={row['margin_zoho'] or '-'} "
                f"{row['reason']}"
            )
        print(
            f"Quotes zoho={account_report['quotes_zoho_count']} "
            f"in_erp={account_report['quotes_in_erp']}"
        )

    print("\n--- Field map issues (OVF) ---")
    for m in OVF_FIELD_MAP:
        if m["status"] not in ("mapped", "mapped_enum", "mapped_if_user_exists"):
            print(f"  [{m['status']}] {m['zoho']} → {m['erp']}")

    print("\n--- Field map issues (Quote) ---")
    for m in QUOTE_FIELD_MAP:
        if m["status"] not in ("mapped",):
            print(f"  [{m['status']}] {m['zoho']} → {m['erp']}")

    blockers = len(price_mm) + len(q_price_mm)
    if blockers:
        print("RESULT: FAIL")
        raise SystemExit(2)
    print("RESULT: PASS (imported rows); see MISSING orphans above")
    raise SystemExit(0)


if __name__ == "__main__":
    main()
