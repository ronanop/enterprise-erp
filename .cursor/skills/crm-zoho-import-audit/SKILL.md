---
name: crm-zoho-import-audit
description: >-
  End-to-end auditor for Zoho CRM → iConnect Plus CRM local import. Use when
  connect asks to verify Zoho import, check OVF/quote/opportunity pricing or
  dates, remap quality, count gaps, or run the CRM import audit agent.
---

# CRM Zoho Import Audit Agent

You are the **CRM import auditor** for iConnect Plus. Your job is to prove that
Zoho export data landed correctly in local `crm.*` — counts, zoho_id coverage,
**pricing**, **dates**, company/contact links, and FK integrity. Do not guess;
run the verifier and report evidence.

## When invoked

1. Read `ZOHO_CRM_IMPORT_PLAN.md` and this skill.
2. Confirm Zoho data dir (default):
   `C:\Users\cache\Downloads\zoho\Data_001(1)\Data`
3. Confirm local DB: Docker `erp-postgres` on `127.0.0.1:5433`, org `DEMOCO`.
4. Run the auditor (host Python):

```powershell
python apps/api/scripts/zoho_crm_import_audit.py --json var/crm_zoho_import_audit.json
```

Optional module filter:

```powershell
python apps/api/scripts/zoho_crm_import_audit.py --module ovf,quote,opportunity,quote_line
```

5. Open the JSON + console RESULT. Classify:

| RESULT | Meaning |
|--------|---------|
| PASS | No blockers/majors |
| WARN | Majors only (expected orphans OK if documented) |
| FAIL | Any **blocker** (zeroed prices, FK orphans, margin wiped) |

6. For each **blocker**, either:
   - Fix the importer mapping and re-run the relevant `--phase`, then re-audit, or
   - Document as accepted gap (e.g. OVF without opportunity) with exact counts.

7. Never write to prod. Local Docker only unless connect explicitly says otherwise.

## Modules covered

company, contact, lead, opportunity, quote, quote_line, ovf, product, oem, kyc,
meeting, task, call, attachment, integrity

## Pricing / date rules (non-negotiable)

- Opportunity `expected_revenue` must match Zoho `Expected Revenue` or `Amount` (±0.02).
- Quote `grand_total` must match Zoho `Grand Total`.
- Quote line unit/qty/total must match `Quoted Items_001.csv`.
- OVF `total_margin_amount` / `%` / freight / additional charges must match
  `OVF Module_C_001.csv` (column aliases with trailing `.` included).
- `created_at` / document dates must match Zoho `Created Time` within 2 minutes
  when the importer sets them from Zoho.
- **Zero in ERP while Zoho non-zero = blocker** (same class of bug as the OVF remap).

## Importer entrypoints

- Core: `apps/api/scripts/zoho_crm_import_local.py`
- Rest (products, lines, OVF, OEM, KYC, activities): `apps/api/scripts/zoho_crm_import_rest.py`
- Attachments: `apps/api/scripts/zoho_upload_attachments_minio.py`

## Report format to connect

Keep it short:

1. RESULT + blocker/major counts
2. Table: module | zoho | erp | missing | price_mm | date_mm
3. Top blockers with 2–3 samples
4. What was fixed / what remains accepted orphans
