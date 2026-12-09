"""End-to-end Zoho CSV → local CRM import auditor (read-only).

Compares Zoho export files against crm.* rows for DEMOCO org:
  counts, zoho_id coverage, pricing, dates, required fields, FK orphans.

Usage (host):
  python apps/api/scripts/zoho_crm_import_audit.py
  python apps/api/scripts/zoho_crm_import_audit.py --json out/crm_audit.json
  python apps/api/scripts/zoho_crm_import_audit.py --module ovf,quote,opportunity

Env:
  ZOHO_DATA_DIR   default C:\\Users\\cache\\Downloads\\zoho\\Data_001(1)\\Data
  DATABASE_URL    default postgresql://erp-postgres:erp-postgres@127.0.0.1:5433/erp
  ORG_COMPANY_ID  optional UUID override (else resolve DEMOCO)
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import psycopg

_DEFAULT_ZOHO = Path(r"C:\Users\cache\Downloads\zoho") / "Data_001(1)" / "Data"
DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_ZOHO)))
DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://erp-postgres:erp-postgres@127.0.0.1:5433/erp",
)
ORG_CODE = os.environ.get("ORG_COMPANY_CODE", "DEMOCO")
MONEY_TOL = Decimal("0.02")
PCT_TOL = Decimal("0.05")
SAMPLE_MISMATCH_LIMIT = 12


@dataclass
class Finding:
    severity: str  # blocker | major | minor | info
    module: str
    code: str
    message: str
    count: int = 0
    samples: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class ModuleReport:
    module: str
    zoho_rows: int = 0
    erp_rows: int = 0
    matched_by_zoho_id: int = 0
    missing_in_erp: int = 0
    extra_in_erp: int = 0
    price_mismatches: int = 0
    date_mismatches: int = 0
    blank_critical: int = 0
    notes: list[str] = field(default_factory=list)


def money(raw: str | None) -> Decimal | None:
    if raw is None or str(raw).strip() == "":
        return None
    try:
        return Decimal(str(raw).replace(",", "").strip())
    except InvalidOperation:
        return None


def pct(raw: str | None) -> Decimal | None:
    v = money(raw)
    if v is None:
        return None
    # Zoho sometimes stores 63.09 as percent already
    return v


def parse_dt(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    s = str(raw).strip().replace("+05:30", "+0530")
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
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


def parse_date(raw: str | None) -> date | None:
    dt = parse_dt(raw)
    return dt.date() if dt else None


def read_csv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def first(*vals: str | None) -> str:
    for v in vals:
        if v is not None and str(v).strip() != "":
            return str(v).strip()
    return ""


def dec_eq(a: Decimal | None, b: Decimal | None, tol: Decimal = MONEY_TOL) -> bool:
    if a is None and b is None:
        return True
    if a is None or b is None:
        # treat None and 0 as equal for optional money
        aa = a if a is not None else Decimal("0")
        bb = b if b is not None else Decimal("0")
        return abs(aa - bb) <= tol
    return abs(a - b) <= tol


def as_dec(v: Any) -> Decimal | None:
    if v is None:
        return None
    try:
        return Decimal(str(v))
    except (InvalidOperation, ValueError):
        return None


def dsn_from_url(url: str) -> str:
    # accept sqlalchemy-style postgresql+psycopg://
    u = url.replace("postgresql+psycopg://", "postgresql://").replace(
        "postgresql+psycopg2://", "postgresql://"
    )
    return u


def connect():
    return psycopg.connect(dsn_from_url(DATABASE_URL))


def resolve_org_id(conn) -> str:
    override = os.environ.get("ORG_COMPANY_ID", "").strip()
    if override:
        return override
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id::text FROM organization.org_company WHERE company_code=%s AND is_deleted=false LIMIT 1",
            (ORG_CODE,),
        )
        row = cur.fetchone()
        if not row:
            raise SystemExit(f"org company {ORG_CODE} not found")
        return row[0]


def fetch_zoho_map(conn, org_id: str, table: str, id_col: str = "id") -> dict[str, dict]:
    """Map zoho_id -> row dict for tables that store custom_fields.zoho_id."""
    sql = f"""
        SELECT {id_col}::text AS id,
               custom_fields->>'zoho_id' AS zoho_id,
               t.*
        FROM crm.{table} t
        WHERE company_id=%s::uuid AND is_deleted=false
          AND custom_fields->>'zoho_id' IS NOT NULL
          AND custom_fields->>'zoho_id' <> ''
    """
    # Avoid duplicate t.* + id; use simpler approach
    sql = f"""
        SELECT id::text AS erp_id,
               custom_fields->>'zoho_id' AS zoho_id,
               to_jsonb(t) AS row
        FROM crm.{table} t
        WHERE company_id=%s::uuid AND is_deleted=false
          AND coalesce(custom_fields->>'zoho_id','') <> ''
    """
    out: dict[str, dict] = {}
    with conn.cursor() as cur:
        cur.execute(sql, (org_id,))
        for erp_id, zoho_id, row in cur.fetchall():
            d = dict(row) if isinstance(row, dict) else json.loads(row)
            d["_erp_id"] = erp_id
            d["_zoho_id"] = zoho_id
            out[zoho_id] = d
    return out


def count_erp(conn, org_id: str, table: str) -> int:
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT count(*) FROM crm.{table} WHERE company_id=%s::uuid AND is_deleted=false",
            (org_id,),
        )
        return int(cur.fetchone()[0])


def add_finding(
    findings: list[Finding],
    severity: str,
    module: str,
    code: str,
    message: str,
    count: int = 0,
    samples: list[dict] | None = None,
) -> None:
    findings.append(
        Finding(
            severity=severity,
            module=module,
            code=code,
            message=message,
            count=count,
            samples=(samples or [])[:SAMPLE_MISMATCH_LIMIT],
        )
    )


def audit_coverage(
    findings: list[Finding],
    report: ModuleReport,
    zoho_ids: set[str],
    erp_map: dict[str, dict],
    module: str,
    expected_gap_note: str | None = None,
) -> None:
    missing = sorted(zoho_ids - set(erp_map.keys()))
    extra = sorted(set(erp_map.keys()) - zoho_ids)
    report.zoho_rows = len(zoho_ids)
    report.matched_by_zoho_id = len(zoho_ids & set(erp_map.keys()))
    report.missing_in_erp = len(missing)
    report.extra_in_erp = len(extra)

    if missing:
        if expected_gap_note:
            sev = "info"  # importer intentionally skips (no parent opp/quote/account)
        elif len(missing) > max(5, int(0.02 * max(len(zoho_ids), 1))):
            sev = "blocker"
        else:
            sev = "major"
        add_finding(
            findings,
            sev,
            module,
            "missing_in_erp",
            f"{len(missing)} Zoho rows have no ERP match by custom_fields.zoho_id"
            + (f" ({expected_gap_note})" if expected_gap_note else ""),
            count=len(missing),
            samples=[{"zoho_id": z} for z in missing[:SAMPLE_MISMATCH_LIMIT]],
        )
    if extra:
        add_finding(
            findings,
            "minor",
            module,
            "extra_in_erp",
            f"{len(extra)} ERP rows have zoho_id not present in current CSV",
            count=len(extra),
            samples=[{"zoho_id": z} for z in extra[:SAMPLE_MISMATCH_LIMIT]],
        )


def audit_companies(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "Company_001.csv")
    erp = fetch_zoho_map(conn, org_id, "crm_company")
    rep = ModuleReport(module="company", erp_rows=count_erp(conn, org_id, "crm_company"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    audit_coverage(findings, rep, zids, erp, "company")

    name_mm = []
    date_mm = []
    blank = []
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        e = erp[zid]
        zname = (r.get("Account Name") or "").strip()
        ename = (e.get("customer_name") or "").strip()
        if zname and ename and zname.casefold() != ename.casefold():
            name_mm.append({"zoho_id": zid, "zoho": zname, "erp": ename})
        zc = parse_dt(r.get("Created Time"))
        ec = e.get("created_at")
        if zc and ec:
            ec_dt = parse_dt(str(ec).replace("T", " ")[:19]) or (
                datetime.fromisoformat(str(ec).replace("Z", "+00:00"))
                if "T" in str(ec)
                else None
            )
            if ec_dt and abs((zc.replace(tzinfo=None) - ec_dt.replace(tzinfo=None)).total_seconds()) > 120:
                date_mm.append(
                    {
                        "zoho_id": zid,
                        "zoho": zc.isoformat(),
                        "erp": str(ec),
                    }
                )
        if not (e.get("billing_street") or "").strip() or (e.get("billing_street") or "") == "N/A":
            if (r.get("Billing Street") or "").strip():
                blank.append({"zoho_id": zid, "field": "billing_street"})

    rep.date_mismatches = len(date_mm)
    rep.blank_critical = len(blank)
    if name_mm:
        add_finding(findings, "major", "company", "name_mismatch", "Account Name ≠ customer_name", len(name_mm), name_mm)
    if date_mm:
        add_finding(findings, "major", "company", "created_at_mismatch", "Created Time drift > 2 min", len(date_mm), date_mm)
    return rep


def audit_contacts(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "Contacts_001.csv")
    erp = fetch_zoho_map(conn, org_id, "crm_contact")
    rep = ModuleReport(module="contact", erp_rows=count_erp(conn, org_id, "crm_contact"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    audit_coverage(findings, rep, zids, erp, "contact")

    orphan_parent = []
    name_mm = []
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) FROM crm.crm_contact c
            WHERE c.company_id=%s::uuid AND c.is_deleted=false
              AND c.company_account_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM crm.crm_company a
                WHERE a.id=c.company_account_id AND a.is_deleted=false
              )
            """,
            (org_id,),
        )
        orphan_fk = int(cur.fetchone()[0])
    if orphan_fk:
        add_finding(
            findings,
            "blocker",
            "contact",
            "orphan_company_fk",
            "Contacts point to missing crm_company",
            orphan_fk,
        )

    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        e = erp[zid]
        zfn = (r.get("First Name") or "").strip()
        efn = (e.get("first_name") or "").strip()
        if zfn and efn and zfn.casefold() != efn.casefold():
            name_mm.append({"zoho_id": zid, "zoho": zfn, "erp": efn})
        parent = (r.get("Account Name.id") or "").strip()
        if parent and not e.get("company_account_id"):
            orphan_parent.append({"zoho_id": zid, "account_zoho_id": parent})

    if name_mm:
        add_finding(findings, "major", "contact", "name_mismatch", "First Name mismatch", len(name_mm), name_mm)
    if orphan_parent:
        add_finding(
            findings,
            "major",
            "contact",
            "missing_parent_link",
            "Zoho Account.id present but company_account_id null",
            len(orphan_parent),
            orphan_parent,
        )
    return rep


def audit_leads(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "Leads_001.csv")
    erp = fetch_zoho_map(conn, org_id, "crm_lead")
    rep = ModuleReport(module="lead", erp_rows=count_erp(conn, org_id, "crm_lead"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    audit_coverage(findings, rep, zids, erp, "lead")

    date_mm = []
    blank_mobile = 0
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        e = erp[zid]
        if not (e.get("mobile") or "").strip():
            blank_mobile += 1
        zc = parse_date(r.get("Created Time") or r.get("Created Time"))
        ed = e.get("document_date")
        if zc and ed and str(ed)[:10] != zc.isoformat():
            # document_date uses Created Time in importer
            zd = parse_date(r.get("Created Time"))
            if zd and str(ed)[:10] != zd.isoformat():
                date_mm.append({"zoho_id": zid, "zoho": zd.isoformat(), "erp": str(ed)})

    rep.date_mismatches = len(date_mm)
    rep.blank_critical = blank_mobile
    if blank_mobile:
        add_finding(findings, "blocker", "lead", "blank_mobile", "Leads with blank mobile", blank_mobile)
    if date_mm:
        add_finding(findings, "major", "lead", "document_date_mismatch", "document_date ≠ Zoho Created Time date", len(date_mm), date_mm)
    return rep


def audit_opportunities(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "Opportunities_001.csv")
    erp = fetch_zoho_map(conn, org_id, "crm_opportunity")
    rep = ModuleReport(module="opportunity", erp_rows=count_erp(conn, org_id, "crm_opportunity"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    audit_coverage(findings, rep, zids, erp, "opportunity")

    price_mm = []
    date_mm = []
    name_mm = []
    zero_when_zoho = []
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        e = erp[zid]
        z_amt = money(first(r.get("Expected Revenue"), r.get("Amount")))
        e_amt = as_dec(e.get("expected_revenue"))
        if z_amt is not None and not dec_eq(z_amt, e_amt):
            price_mm.append(
                {
                    "zoho_id": zid,
                    "name": r.get("Deal Name"),
                    "zoho": str(z_amt),
                    "erp": str(e_amt),
                }
            )
            if (e_amt is None or e_amt == 0) and z_amt != 0:
                zero_when_zoho.append({"zoho_id": zid, "zoho": str(z_amt)})
        zname = (r.get("Deal Name") or "").strip()
        ename = (e.get("opportunity_name") or "").strip()
        if zname and ename and zname.casefold() != ename.casefold():
            name_mm.append({"zoho_id": zid, "zoho": zname, "erp": ename})
        zclose = parse_date(r.get("Closing Date"))
        eclose = e.get("expected_close_date")
        if zclose and eclose and str(eclose)[:10] != zclose.isoformat():
            date_mm.append({"zoho_id": zid, "zoho": zclose.isoformat(), "erp": str(eclose)})
        zc = parse_dt(r.get("Created Time"))
        ec = e.get("created_at")
        if zc and ec:
            try:
                ec_dt = datetime.fromisoformat(str(ec).replace("Z", "+00:00"))
                if abs((zc.astimezone(timezone.utc) - ec_dt.astimezone(timezone.utc)).total_seconds()) > 120:
                    date_mm.append(
                        {
                            "zoho_id": zid,
                            "field": "created_at",
                            "zoho": zc.isoformat(),
                            "erp": str(ec),
                        }
                    )
            except ValueError:
                pass

    rep.price_mismatches = len(price_mm)
    rep.date_mismatches = len(date_mm)
    if zero_when_zoho:
        add_finding(
            findings,
            "blocker",
            "opportunity",
            "revenue_zeroed",
            "Zoho amount/revenue non-zero but ERP expected_revenue is 0/null",
            len(zero_when_zoho),
            zero_when_zoho,
        )
    if price_mm:
        add_finding(
            findings,
            "blocker" if len(price_mm) > 20 else "major",
            "opportunity",
            "revenue_mismatch",
            "expected_revenue ≠ Zoho Expected Revenue/Amount",
            len(price_mm),
            price_mm,
        )
    if name_mm:
        add_finding(findings, "major", "opportunity", "name_mismatch", "Deal Name ≠ opportunity_name", len(name_mm), name_mm)
    if date_mm:
        add_finding(findings, "major", "opportunity", "date_mismatch", "Closing/Created date drift", len(date_mm), date_mm)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) FROM crm.crm_opportunity o
            WHERE o.company_id=%s::uuid AND o.is_deleted=false
              AND o.company_account_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM crm.crm_company a
                WHERE a.id=o.company_account_id AND a.is_deleted=false
              )
            """,
            (org_id,),
        )
        orphans = int(cur.fetchone()[0])
    if orphans:
        add_finding(findings, "blocker", "opportunity", "orphan_company_fk", "Opps with missing company account", orphans)
    return rep


def audit_quotes(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "Quotes_001.csv")
    erp = fetch_zoho_map(conn, org_id, "crm_quote")
    rep = ModuleReport(module="quote", erp_rows=count_erp(conn, org_id, "crm_quote"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    # Orphans without opportunity are expected skip in importer
    orphan_no_deal = 0
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        if zid in erp:
            continue
        if not (r.get("Deal Name.id") or "").strip():
            orphan_no_deal += 1
    audit_coverage(
        findings,
        rep,
        zids,
        erp,
        "quote",
        expected_gap_note="importer skips quotes without linked opportunity",
    )
    if orphan_no_deal:
        rep.notes.append(f"{orphan_no_deal} Zoho quotes have no Deal Name.id")

    price_mm = []
    zero_when = []
    date_mm = []
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        e = erp[zid]
        z_tot = money(r.get("Grand Total"))
        e_tot = as_dec(e.get("grand_total"))
        if z_tot is not None and not dec_eq(z_tot, e_tot):
            price_mm.append(
                {
                    "zoho_id": zid,
                    "quote": r.get("Quote Number"),
                    "zoho": str(z_tot),
                    "erp": str(e_tot),
                }
            )
            if (e_tot is None or e_tot == 0) and z_tot != 0:
                zero_when.append({"zoho_id": zid, "zoho": str(z_tot), "quote": r.get("Quote Number")})
        zvu = parse_date(r.get("Valid Until"))
        evu = e.get("valid_until")
        if zvu and evu and str(evu)[:10] != zvu.isoformat():
            date_mm.append({"zoho_id": zid, "zoho": zvu.isoformat(), "erp": str(evu)})

    qno_mm: list[dict[str, Any]] = []
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        zq = (r.get("Quote Number") or "").strip()
        eq = (erp[zid].get("quote_no") or "").strip()
        if zq and eq and zq != eq:
            qno_mm.append({"zoho_id": zid, "zoho": zq, "erp": eq})

    rep.price_mismatches = len(price_mm)
    rep.date_mismatches = len(date_mm)
    if zero_when:
        add_finding(
            findings,
            "blocker",
            "quote",
            "grand_total_zeroed",
            "Zoho Grand Total > 0 but ERP grand_total is 0/null",
            len(zero_when),
            zero_when,
        )
    if price_mm:
        add_finding(
            findings,
            "blocker" if len(price_mm) > 20 else "major",
            "quote",
            "grand_total_mismatch",
            "grand_total ≠ Zoho Grand Total",
            len(price_mm),
            price_mm,
        )
    if date_mm:
        add_finding(findings, "major", "quote", "valid_until_mismatch", "valid_until ≠ Zoho Valid Until", len(date_mm), date_mm)
    if qno_mm:
        add_finding(findings, "major", "quote", "quote_no_mismatch", "quote_no ≠ Zoho Quote Number", len(qno_mm), qno_mm)
    return rep


def audit_quote_lines(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    """Quote lines have no custom_fields.zoho_id — match via Parent.id → quote, then line_no/qty/sell."""
    rows = read_csv(DATA_DIR / "Quoted Items_001.csv")
    quotes = fetch_zoho_map(conn, org_id, "crm_quote")
    rep = ModuleReport(module="quote_line", zoho_rows=len(rows))

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) FROM crm.crm_quote_line ql
            WHERE ql.company_id=%s::uuid AND ql.is_deleted=false
            """,
            (org_id,),
        )
        rep.erp_rows = int(cur.fetchone()[0])
        cur.execute(
            """
            SELECT ql.quote_id::text, ql.line_no, ql.qty, ql.unit_sell, ql.unit_cost, ql.line_total,
                   ql.product_name, ql.item_code
            FROM crm.crm_quote_line ql
            WHERE ql.company_id=%s::uuid AND ql.is_deleted=false
            ORDER BY ql.quote_id, ql.line_no
            """,
            (org_id,),
        )
        erp_by_quote: dict[str, list[dict]] = defaultdict(list)
        for qid, line_no, qty, unit_sell, unit_cost, line_total, pname, icode in cur.fetchall():
            erp_by_quote[qid].append(
                {
                    "line_no": int(line_no),
                    "qty": as_dec(qty),
                    "unit": as_dec(unit_sell),
                    "cost": as_dec(unit_cost),
                    "total": as_dec(line_total),
                    "name": pname,
                    "item_code": icode,
                }
            )

    # Aggregate Zoho lines by parent quote zoho id
    zoho_by_parent: dict[str, list[dict]] = defaultdict(list)
    orphan_parent = 0
    for r in rows:
        parent = (r.get("Parent.id") or "").strip()
        if not parent:
            orphan_parent += 1
            continue
        zoho_by_parent[parent].append(r)

    matched_quotes = 0
    missing_parent_quote = 0
    price_mm: list[dict] = []
    zero_when: list[dict] = []
    quotes_with_lines_zoho = 0
    quotes_with_lines_erp = 0

    for parent_z, zlines in zoho_by_parent.items():
        q = quotes.get(parent_z)
        if not q:
            missing_parent_quote += len(zlines)
            continue
        qid = q["_erp_id"]
        elines = erp_by_quote.get(qid, [])
        quotes_with_lines_zoho += 1
        if elines:
            quotes_with_lines_erp += 1
            matched_quotes += 1
        else:
            continue

        # Compare by line_no when possible; else by (qty, unit_sell, total) multiset
        unused = list(elines)
        for zr in zlines:
            z_qty = money(zr.get("Quantity")) or Decimal("1")
            # Mirror importer: List Price, else Total/Amount ÷ qty.
            # Zoho "Selling Price" in this export is often the LINE TOTAL, not unit.
            z_total = money(first(zr.get("Total"), zr.get("Amount")))
            z_unit = money(first(zr.get("List Price"), zr.get("Unit Price.")))
            if (z_unit is None or z_unit == 0) and z_qty and z_total is not None:
                z_unit = (z_total / z_qty) if z_qty else z_total
            z_cost = money(first(zr.get("Cost Price."), zr.get("Cost Price")))
            try:
                z_no = int(float(zr.get("S.NO") or 0)) if str(zr.get("S.NO") or "").strip() else None
            except ValueError:
                z_no = None

            match = None
            if z_no:
                for i, el in enumerate(unused):
                    if el["line_no"] == z_no:
                        match = unused.pop(i)
                        break
            if match is None:
                for i, el in enumerate(unused):
                    if z_qty is not None and dec_eq(z_qty, el["qty"]) and (
                        z_unit is None or dec_eq(z_unit, el["unit"])
                    ):
                        match = unused.pop(i)
                        break
            if match is None:
                # no line match — if quote has fewer lines, count as missing pricing row
                if z_total and z_total != 0:
                    price_mm.append(
                        {
                            "quote_zoho_id": parent_z,
                            "line": zr.get("S.NO"),
                            "issue": "no_matching_erp_line",
                            "zoho_total": str(z_total),
                        }
                    )
                continue

            if z_unit is not None and not dec_eq(z_unit, match["unit"]):
                price_mm.append(
                    {
                        "quote_zoho_id": parent_z,
                        "line": zr.get("S.NO"),
                        "field": "unit_sell",
                        "zoho": str(z_unit),
                        "erp": str(match["unit"]),
                    }
                )
            if z_qty is not None and not dec_eq(z_qty, match["qty"]):
                price_mm.append(
                    {
                        "quote_zoho_id": parent_z,
                        "line": zr.get("S.NO"),
                        "field": "qty",
                        "zoho": str(z_qty),
                        "erp": str(match["qty"]),
                    }
                )
            if z_total is not None and not dec_eq(z_total, match["total"]):
                price_mm.append(
                    {
                        "quote_zoho_id": parent_z,
                        "line": zr.get("S.NO"),
                        "field": "line_total",
                        "zoho": str(z_total),
                        "erp": str(match["total"]),
                    }
                )
                if (match["total"] is None or match["total"] == 0) and z_total != 0:
                    zero_when.append(
                        {
                            "quote_zoho_id": parent_z,
                            "line": zr.get("S.NO"),
                            "zoho": str(z_total),
                        }
                    )
            if z_cost is not None and not dec_eq(z_cost, match["cost"]):
                price_mm.append(
                    {
                        "quote_zoho_id": parent_z,
                        "line": zr.get("S.NO"),
                        "field": "unit_cost",
                        "zoho": str(z_cost),
                        "erp": str(match["cost"]),
                    }
                )

    # Quotes that have Zoho lines but zero ERP lines
    empty_erp = 0
    for parent_z, zlines in zoho_by_parent.items():
        q = quotes.get(parent_z)
        if not q:
            continue
        if not erp_by_quote.get(q["_erp_id"]):
            empty_erp += 1

    rep.matched_by_zoho_id = matched_quotes
    rep.missing_in_erp = missing_parent_quote
    rep.price_mismatches = len(price_mm)
    if orphan_parent:
        rep.notes.append(f"{orphan_parent} Quoted Items rows missing Parent.id")
    if missing_parent_quote:
        add_finding(
            findings,
            "info",
            "quote_line",
            "parent_quote_missing",
            "Quoted Items whose Parent.id quote is not in ERP (follows skipped orphan quotes)",
            missing_parent_quote,
        )
    if empty_erp:
        add_finding(
            findings,
            "blocker",
            "quote_line",
            "quote_has_zoho_lines_erp_empty",
            "ERP quotes with Zoho Quoted Items but no crm_quote_line rows",
            empty_erp,
        )
    gap = abs(rep.zoho_rows - rep.erp_rows)
    if gap > 50:
        add_finding(
            findings,
            "info",
            "quote_line",
            "count_gap",
            f"Zoho Quoted Items {rep.zoho_rows} vs ERP lines {rep.erp_rows} (orphan parent quotes)",
            gap,
        )
    if zero_when:
        add_finding(
            findings,
            "blocker",
            "quote_line",
            "line_total_zeroed",
            "Zoho line total > 0 but ERP line_total 0",
            len(zero_when),
            zero_when,
        )
    if price_mm:
        add_finding(
            findings,
            "blocker" if len(price_mm) > 50 else "major",
            "quote_line",
            "price_qty_mismatch",
            "unit_sell / qty / cost / line_total mismatch vs Zoho Quoted Items",
            len(price_mm),
            price_mm,
        )
    return rep


def audit_ovf(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "OVF Module_C_001.csv")
    erp = fetch_zoho_map(conn, org_id, "crm_ovf")
    rep = ModuleReport(module="ovf", erp_rows=count_erp(conn, org_id, "crm_ovf"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    audit_coverage(
        findings,
        rep,
        zids,
        erp,
        "ovf",
        expected_gap_note="OVF requires linked opportunity + quote; orphans expected",
    )

    price_mm = []
    zero_when = []
    date_mm = []
    no_mm = []
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid or zid not in erp:
            continue
        e = erp[zid]
        z_margin = money(first(r.get("Total Margin in Amount."), r.get("Total Margin in Amount")))
        e_margin = as_dec(e.get("total_margin_amount"))
        z_pct = pct(first(r.get("Total Margin In Percentage."), r.get("Total Margin In Percentage")))
        e_pct = as_dec(e.get("total_margin_pct"))
        z_freight = money(r.get("Freight Charges"))
        e_freight = as_dec(e.get("freight"))
        z_addl = money(r.get("Additional Charges"))
        e_addl = as_dec(e.get("additional_charges"))
        z_sell = money(r.get("Unit Product Amount Total"))
        e_sell = as_dec(e.get("deal_won_amount"))
        # deal_won_amount only filled when deal_won; also in custom_fields
        cf = e.get("custom_fields") or {}
        if isinstance(cf, str):
            try:
                cf = json.loads(cf)
            except json.JSONDecodeError:
                cf = {}
        cf_sell = money(cf.get("unit_product_amount_total"))

        for field_name, zv, ev, tol in (
            ("total_margin_amount", z_margin, e_margin, MONEY_TOL),
            ("total_margin_pct", z_pct, e_pct, PCT_TOL),
            ("freight", z_freight, e_freight, MONEY_TOL),
            ("additional_charges", z_addl, e_addl, MONEY_TOL),
        ):
            if zv is not None and not dec_eq(zv, ev, tol):
                price_mm.append(
                    {
                        "zoho_id": zid,
                        "ovf": r.get("OVF Number"),
                        "field": field_name,
                        "zoho": str(zv),
                        "erp": str(ev),
                    }
                )
                if field_name == "total_margin_amount" and (ev is None or ev == 0) and zv != 0:
                    zero_when.append({"zoho_id": zid, "ovf": r.get("OVF Number"), "zoho": str(zv)})

        if z_sell is not None and cf_sell is not None and not dec_eq(z_sell, cf_sell):
            price_mm.append(
                {
                    "zoho_id": zid,
                    "field": "unit_product_amount_total",
                    "zoho": str(z_sell),
                    "erp_cf": str(cf_sell),
                }
            )
        _ = e_sell  # reserved for deal_won_amount spot-checks when blueprint=deal_won

        zno = (r.get("OVF Number") or "").strip()
        eno = (e.get("ovf_no") or "").strip()
        if zno and eno and zno != eno:
            no_mm.append({"zoho_id": zid, "zoho": zno, "erp": eno})

        zc = parse_dt(r.get("Created Time"))
        ec = e.get("created_at")
        if zc and ec:
            try:
                ec_dt = datetime.fromisoformat(str(ec).replace("Z", "+00:00"))
                if abs((zc.astimezone(timezone.utc) - ec_dt.astimezone(timezone.utc)).total_seconds()) > 120:
                    date_mm.append(
                        {
                            "zoho_id": zid,
                            "ovf": zno,
                            "zoho": zc.isoformat(),
                            "erp": str(ec),
                        }
                    )
            except ValueError:
                pass
        # po_date is derived from Created Time in importer
        epo = e.get("po_date")
        if zc and epo and str(epo)[:10] != zc.date().isoformat():
            date_mm.append(
                {
                    "zoho_id": zid,
                    "field": "po_date",
                    "zoho_created_date": zc.date().isoformat(),
                    "erp": str(epo),
                }
            )

    rep.price_mismatches = len(price_mm)
    rep.date_mismatches = len(date_mm)
    if zero_when:
        add_finding(
            findings,
            "blocker",
            "ovf",
            "margin_zeroed",
            "Zoho Total Margin Amount > 0 but ERP total_margin_amount is 0/null",
            len(zero_when),
            zero_when,
        )
    if price_mm:
        add_finding(
            findings,
            "blocker" if any(s["field"] == "total_margin_amount" for s in price_mm if "field" in s) else "major",
            "ovf",
            "pricing_mismatch",
            "OVF margin/freight/charges mismatch vs Zoho",
            len(price_mm),
            price_mm,
        )
    if date_mm:
        add_finding(findings, "major", "ovf", "date_mismatch", "OVF created_at/po_date drift vs Zoho", len(date_mm), date_mm)
    if no_mm:
        add_finding(findings, "major", "ovf", "ovf_no_mismatch", "ovf_no ≠ Zoho OVF Number", len(no_mm), no_mm)

    # Still-zero population check among imported
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) FILTER (
                     WHERE coalesce(total_margin_amount,0)=0
                       AND coalesce(nullif(custom_fields->>'Total Margin in Amount.',''),'0')
                           !~ '^(0|0\\.0+|)$'
                   ) AS suspicious_zero,
                   count(*) FILTER (WHERE po_date IS NULL) AS null_po_date,
                   count(*) FILTER (WHERE coalesce(ovf_no,'') NOT LIKE 'OVF/' || '%%') AS bad_ovf_no
            FROM crm.crm_ovf
            WHERE company_id=%(org)s::uuid AND is_deleted=false
              AND coalesce(custom_fields->>'zoho_id','') <> ''
            """,
            {"org": org_id},
        )
        suspicious, null_po, bad_no = cur.fetchone()
    if suspicious:
        add_finding(
            findings,
            "blocker",
            "ovf",
            "margin_still_zero_with_zoho_value",
            "Imported OVF still zero margin while Zoho custom_fields show non-zero",
            int(suspicious),
        )
    if null_po:
        add_finding(findings, "major", "ovf", "null_po_date", "Imported OVF with null po_date", int(null_po))
    if bad_no:
        add_finding(findings, "minor", "ovf", "non_standard_ovf_no", "ovf_no not like OVF/%", int(bad_no))
    return rep


def audit_products(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    """Products use product_code = ZOHO-<slug from Record Id>; no custom_fields."""
    rows = read_csv(DATA_DIR / "Products_001.csv")
    rep = ModuleReport(module="product", zoho_rows=len(rows), erp_rows=count_erp(conn, org_id, "crm_product"))
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT product_code, unit_price, product_name
            FROM crm.crm_product
            WHERE company_id=%s::uuid AND is_deleted=false AND product_code LIKE 'ZOHO-%%'
            """,
            (org_id,),
        )
        by_code = {code: (as_dec(price), name) for code, price, name in cur.fetchall()}
    rep.matched_by_zoho_id = len(by_code)
    if abs(rep.zoho_rows - len(by_code)) > 50:
        add_finding(
            findings,
            "major",
            "product",
            "count_gap",
            f"Zoho products {rep.zoho_rows} vs ERP ZOHO-* codes {len(by_code)}",
            abs(rep.zoho_rows - len(by_code)),
        )

    # product_code = slug_code("ZOHO", zid) → ZOHO- + last 12 alnum of Record Id
    price_mm = []
    missing = 0
    checked = 0
    for r in rows:
        zid = (r.get("Record Id") or "").strip()
        if not zid:
            continue
        tail = re.sub(r"[^A-Za-z0-9]", "", zid)[-12:] or "X"
        code = f"ZOHO-{tail}"[:50]
        hit = by_code.get(code)
        if hit is None:
            missing += 1
            continue
        checked += 1
        if checked > 800:
            break
        z_price = money(first(r.get("Unit Price"), r.get("List Price")))
        e_price = hit[0]
        if z_price is not None and e_price is not None and not dec_eq(z_price, e_price):
            price_mm.append(
                {
                    "zoho_id": zid,
                    "product": r.get("Product Name"),
                    "zoho": str(z_price),
                    "erp": str(e_price),
                }
            )

    rep.price_mismatches = len(price_mm)
    rep.missing_in_erp = missing
    if price_mm:
        add_finding(
            findings,
            "blocker" if len(price_mm) > 20 else "major",
            "product",
            "unit_price_mismatch",
            "Product unit_price mismatch vs Zoho (sampled)",
            len(price_mm),
            price_mm,
        )
    rep.notes.append("Matched via product_code ZOHO-* (no custom_fields on crm_product)")
    return rep


def audit_count_module(
    conn,
    org_id: str,
    findings: list[Finding],
    *,
    module: str,
    csv_name: str,
    table: str,
    name_field: str | None = None,
    erp_name_col: str | None = None,
) -> ModuleReport:
    """For tables without custom_fields.zoho_id — count (+ optional name set) compare."""
    rows = read_csv(DATA_DIR / csv_name)
    zids = [(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()]
    rep = ModuleReport(
        module=module,
        zoho_rows=len(zids),
        erp_rows=count_erp(conn, org_id, table),
    )
    gap = abs(rep.zoho_rows - rep.erp_rows)
    # OEM dedupes by name — compare unique names
    if name_field and erp_name_col:
        znames = {
            (r.get(name_field) or "").strip().casefold()
            for r in rows
            if (r.get(name_field) or "").strip()
        }
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT lower(trim({erp_name_col})) FROM crm.{table} "
                f"WHERE company_id=%s::uuid AND is_deleted=false",
                (org_id,),
            )
            enames = {r[0] for r in cur.fetchall() if r[0]}
        missing_names = sorted(znames - enames)
        rep.matched_by_zoho_id = len(znames & enames)
        rep.missing_in_erp = len(missing_names)
        if missing_names:
            add_finding(
                findings,
                "major" if len(missing_names) > 10 else "minor",
                module,
                "name_missing",
                f"{len(missing_names)} Zoho names not in ERP (dedupe may explain)",
                len(missing_names),
                [{"name": n} for n in missing_names[:SAMPLE_MISMATCH_LIMIT]],
            )
        return rep

    rep.matched_by_zoho_id = min(rep.zoho_rows, rep.erp_rows)
    if gap > max(3, int(0.05 * max(rep.zoho_rows, 1))):
        add_finding(
            findings,
            "major",
            module,
            "count_gap",
            f"Zoho {rep.zoho_rows} vs ERP {rep.erp_rows}",
            gap,
        )
    else:
        add_finding(
            findings,
            "info",
            module,
            "count_ok",
            f"Counts aligned Zoho={rep.zoho_rows} ERP={rep.erp_rows}",
            0,
        )
    return rep


def audit_kyc(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "KYC_C_001.csv")
    rep = ModuleReport(module="kyc", erp_rows=count_erp(conn, org_id, "crm_kyc_record"))
    zids = {(r.get("Record Id") or "").strip() for r in rows if (r.get("Record Id") or "").strip()}
    rep.zoho_rows = len(zids)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT form_data->>'zoho_id', form_data
            FROM crm.crm_kyc_record
            WHERE company_id=%s::uuid AND is_deleted=false
              AND coalesce(form_data->>'zoho_id','') <> ''
            """,
            (org_id,),
        )
        erp = {z: (fd if isinstance(fd, dict) else json.loads(fd)) for z, fd in cur.fetchall() if z}
    audit_coverage(findings, rep, zids, erp, "kyc", expected_gap_note="KYC without Company Name.id skipped")
    return rep


def audit_attachments(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rows = read_csv(DATA_DIR / "Attachments_001.csv")
    rep = ModuleReport(module="attachment", zoho_rows=len(rows), erp_rows=count_erp(conn, org_id, "crm_attachment"))
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT count(*) FILTER (WHERE coalesce(file_path,'') = ''),
                   count(*) FILTER (WHERE source = 'upload'),
                   count(*) FILTER (WHERE file_path ILIKE '%%zoho%%' OR file_name ILIKE '%%zoho%%')
            FROM crm.crm_attachment
            WHERE company_id=%s::uuid AND is_deleted=false
            """,
            (org_id,),
        )
        missing_path, uploaded, zohoish = cur.fetchone()
    rep.matched_by_zoho_id = int(zohoish or 0)
    if missing_path:
        add_finding(
            findings,
            "major",
            "attachment",
            "missing_file_path",
            "Attachments with empty file_path",
            int(missing_path),
        )
    if rep.erp_rows < rep.zoho_rows * 0.5:
        add_finding(
            findings,
            "major",
            "attachment",
            "low_coverage",
            f"ERP attachments {rep.erp_rows} << Zoho CSV {rep.zoho_rows}",
            rep.zoho_rows - rep.erp_rows,
        )
    else:
        add_finding(
            findings,
            "info",
            "attachment",
            "coverage_note",
            f"ERP={rep.erp_rows} Zoho CSV={rep.zoho_rows} upload_source={uploaded} (multi-folder may exceed CSV)",
            0,
        )
    return rep


def audit_integrity(conn, org_id: str, findings: list[Finding]) -> ModuleReport:
    rep = ModuleReport(module="integrity")
    checks = [
        (
            "quote_orphan_opp",
            """
            SELECT count(*) FROM crm.crm_quote q
            WHERE q.company_id=%s::uuid AND q.is_deleted=false
              AND q.opportunity_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM crm.crm_opportunity o WHERE o.id=q.opportunity_id AND o.is_deleted=false)
            """,
            "blocker",
            "Quotes referencing missing opportunity",
        ),
        (
            "ovf_orphan_quote",
            """
            SELECT count(*) FROM crm.crm_ovf o
            WHERE o.company_id=%s::uuid AND o.is_deleted=false
              AND o.quote_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM crm.crm_quote q WHERE q.id=o.quote_id AND q.is_deleted=false)
            """,
            "blocker",
            "OVFs referencing missing quote",
        ),
        (
            "quote_line_orphan",
            """
            SELECT count(*) FROM crm.crm_quote_line ql
            JOIN crm.crm_quote q ON q.id=ql.quote_id
            WHERE q.company_id=%s::uuid AND ql.is_deleted=false
              AND q.is_deleted=true
            """,
            "major",
            "Quote lines under soft-deleted quotes",
        ),
        (
            "opp_zero_revenue_nonempty_amount_cf",
            """
            SELECT count(*) FROM crm.crm_opportunity o
            WHERE o.company_id=%s::uuid AND o.is_deleted=false
              AND coalesce(o.expected_revenue,0)=0
              AND (
                nullif(o.custom_fields->>'Amount','') ~ '^[1-9]'
                OR nullif(o.custom_fields->>'Expected Revenue','') ~ '^[1-9]'
              )
            """,
            "blocker",
            "Opportunities with zero revenue but Zoho Amount/Expected Revenue in custom_fields",
        ),
        (
            "quote_zero_total_nonempty_cf",
            """
            SELECT count(*) FROM crm.crm_quote q
            WHERE q.company_id=%s::uuid AND q.is_deleted=false
              AND coalesce(q.grand_total,0)=0
              AND nullif(q.custom_fields->>'Grand Total','') ~ '^[1-9]'
            """,
            "blocker",
            "Quotes with zero grand_total but Zoho Grand Total in custom_fields",
        ),
    ]
    with conn.cursor() as cur:
        for code, sql, sev, msg in checks:
            cur.execute(sql, (org_id,))
            n = int(cur.fetchone()[0])
            if n:
                add_finding(findings, sev, "integrity", code, msg, n)
    return rep


AUDITORS = {
    "company": audit_companies,
    "contact": audit_contacts,
    "lead": audit_leads,
    "opportunity": audit_opportunities,
    "quote": audit_quotes,
    "quote_line": audit_quote_lines,
    "ovf": audit_ovf,
    "product": audit_products,
    "oem": lambda c, o, f: audit_count_module(
        c, o, f, module="oem", csv_name="OEM_C_001.csv", table="crm_oem", name_field="OEM Name", erp_name_col="oem_name"
    ),
    "kyc": audit_kyc,
    "meeting": lambda c, o, f: audit_count_module(
        c, o, f, module="meeting", csv_name="Meetings_001.csv", table="crm_meeting"
    ),
    "task": lambda c, o, f: audit_count_module(c, o, f, module="task", csv_name="Tasks_001.csv", table="crm_task"),
    "call": lambda c, o, f: audit_count_module(c, o, f, module="call", csv_name="Calls_001.csv", table="crm_call_log"),
    "attachment": audit_attachments,
    "integrity": audit_integrity,
}


def print_report(reports: list[ModuleReport], findings: list[Finding]) -> int:
    print("\n=== CRM Zoho Import Audit ===")
    print(f"data_dir: {DATA_DIR}")
    print(f"{'module':<14} {'zoho':>7} {'erp':>7} {'matched':>8} {'missing':>8} {'price_mm':>8} {'date_mm':>7}")
    for r in reports:
        print(
            f"{r.module:<14} {r.zoho_rows:>7} {r.erp_rows:>7} {r.matched_by_zoho_id:>8} "
            f"{r.missing_in_erp:>8} {r.price_mismatches:>8} {r.date_mismatches:>7}"
        )
        for n in r.notes:
            print(f"  note: {n}")

    blockers = [f for f in findings if f.severity == "blocker"]
    majors = [f for f in findings if f.severity == "major"]
    minors = [f for f in findings if f.severity == "minor"]
    infos = [f for f in findings if f.severity == "info"]

    def dump(title: str, items: list[Finding]) -> None:
        if not items:
            return
        print(f"\n-- {title} ({len(items)}) --")
        for f in items:
            print(f"[{f.module}/{f.code}] n={f.count} {f.message}")
            for s in f.samples[:5]:
                print(f"    sample: {s}")

    dump("BLOCKERS", blockers)
    dump("MAJOR", majors)
    dump("MINOR", minors)
    dump("INFO", infos)

    print(
        f"\nSummary: blockers={len(blockers)} major={len(majors)} minor={len(minors)} info={len(infos)}"
    )
    if blockers:
        print("RESULT: FAIL")
        return 2
    if majors:
        print("RESULT: WARN")
        return 1
    print("RESULT: PASS")
    return 0


def main() -> None:
    ap = argparse.ArgumentParser(description="Zoho→CRM import end-to-end auditor")
    ap.add_argument(
        "--module",
        default="all",
        help="Comma list or all: " + ",".join(AUDITORS.keys()),
    )
    ap.add_argument("--json", dest="json_out", default="", help="Write full JSON report path")
    args = ap.parse_args()

    if not DATA_DIR.exists():
        raise SystemExit(f"ZOHO_DATA_DIR missing: {DATA_DIR}")

    modules = list(AUDITORS.keys()) if args.module == "all" else [m.strip() for m in args.module.split(",") if m.strip()]
    unknown = [m for m in modules if m not in AUDITORS]
    if unknown:
        raise SystemExit(f"unknown modules: {unknown}")

    findings: list[Finding] = []
    reports: list[ModuleReport] = []
    with connect() as conn:
        org_id = resolve_org_id(conn)
        print(f"org={ORG_CODE} id={org_id}")
        for m in modules:
            print(f"auditing {m}...")
            reports.append(AUDITORS[m](conn, org_id, findings))

    payload = {
        "org_code": ORG_CODE,
        "data_dir": str(DATA_DIR),
        "reports": [asdict(r) for r in reports],
        "findings": [asdict(f) for f in findings],
    }
    if args.json_out:
        out = Path(args.json_out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
        print(f"wrote {out}")

    code = print_report(reports, findings)
    raise SystemExit(code)


if __name__ == "__main__":
    main()
