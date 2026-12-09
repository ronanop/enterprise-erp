# Zoho CRM → iConnect Plus CRM Import Plan

**Status:** export inventoried + **local Zoho HTML viewer ready** → await connect verify → then local ERP import (prod write blocked until approved)  
**Owner:** connect  
**Last updated:** 2026-12-03  

**Zoho export path:** `C:\Users\cache\Downloads\zoho`  
**Relation map + viewer:** `C:\Users\cache\Downloads\zoho\zoho-viewer\`  
- Doc: `RELATION_MAP.md`  
- Build: `python build_data.py`  
- Serve: `python serve.py` → http://127.0.0.1:8765  

**Target for first import:** local Docker Postgres/MinIO (see `PRODUCTION_SETUP.md` + `.env.production.credentials`).  
**Do not** write to prod `172.16.200.159` / MinIO `172.16.200.158` until explicit approval after local Zoho-viewer sign-off.

When resuming: this file + Zoho path above + viewer. Extend field mapping from `RELATION_MAP.md` — do not reinvent inventory.

---

## 1. Goal

Import historical Zoho CRM data into the live iConnect Plus CRM (`crm` schema on prod Postgres), including:

1. Structured CRM modules (Accounts, Contacts, Leads, Deals, …) from Zoho export files  
2. Attachments from a separate Zoho attachments export / folder tree  

No database changes until a dry-run mapping is approved against real files.

---

## 2. Prod CRM inventory (read-only, 2026-11-30)

Schema: `crm`  
Source: prod DB `erp` @ `172.16.200.159` (list tables only; no writes).

### 2.1 All tables (39)

| Table | Role |
|-------|------|
| `crm_company` | Sales account (Zoho Account) |
| `crm_company_gst` | GST rows under company |
| `crm_contact` | Contact under company |
| `crm_lead` | Lead |
| `crm_lead_source` | Lead source lookup |
| `crm_lead_activity` | Lead activity timeline |
| `crm_lead_assignment` | Lead assignment history |
| `crm_opportunity` | Deal / Potential |
| `crm_opportunity_stage` | Opportunity stage history |
| `crm_pipeline` | Pipeline + stages JSON |
| `crm_product` | Product catalog |
| `crm_oem` | OEM master |
| `crm_quote` | Quote header |
| `crm_quote_line` | Quote lines |
| `crm_quote_revision_snapshot` | Quote revision snapshots |
| `crm_ovf` | Order / OVF (post-quote fulfillment) |
| `crm_ovf_line` | OVF lines |
| `crm_ovf_payment` | OVF payments |
| `crm_ovf_expense` | OVF expenses |
| `crm_attachment` | Polymorphic file metadata |
| `crm_call_log` | Calls |
| `crm_meeting` | Meetings / events |
| `crm_task` | Tasks |
| `crm_campaign` | Campaigns |
| `crm_campaign_member` | Campaign members |
| `crm_followup` | Follow-ups |
| `crm_interaction` | Interactions |
| `crm_email_log` | Email log |
| `crm_visit_log` | Visit logs |
| `crm_kyc_record` | KYC forms |
| `crm_customer_expense` | Customer expenses |
| `crm_customer_feedback` | Feedback |
| `crm_customer_satisfaction` | CSAT |
| `crm_approval_task` | Approval tasks |
| `crm_approval_step_owner` | Approval step owners |
| `crm_selling_entity` | Selling entities |
| `crm_state_history` | Generic state history |
| `crm_saved_report` | Saved reports |
| `crm_tenant_settings` | Tenant CRM settings |

Row counts at inventory time were unset (`reltuples = -1`) — treat as empty / never analyzed; run `COUNT(*)` before import.

### 2.2 Common columns on transactional CRM rows

Almost every business table includes:

- UUID `id`
- Tenant scope: `tenant_id`, `company_id`, often `branch_id`
- Audit: `created_at`, `created_by`, `updated_at`, `updated_by`, `version`
- Soft delete: `is_deleted`, `deleted_at`, `deleted_by`
- Often `custom_fields jsonb` for leftover Zoho fields that do not map 1:1

---

## 3. Zoho module → iConnect table map (planned)

| Zoho module (typical export) | Target table(s) | Priority | Notes |
|------------------------------|-----------------|----------|-------|
| Accounts | `crm_company` | P0 | Map Account Name → `customer_name`; Account Number / Zoho Id → `account_number` or `customer_id_ext` / `custom_fields.zoho_id` |
| Contacts | `crm_contact` | P0 | Resolve parent Account → `company_account_id` |
| Leads | `crm_lead` | P0 | Requires `lead_source_id`, `owner_employee_id`, `mobile` (NOT NULL) |
| Deals / Potentials | `crm_opportunity` | P0 | Requires `pipeline_id`; stage/status must match enums |
| Products | `crm_product` | P1 | |
| Quotes (+ line items) | `crm_quote`, `crm_quote_line` | P1 | Needs linked opportunity |
| Calls | `crm_call_log` | P2 | |
| Meetings / Events | `crm_meeting` | P2 | |
| Tasks | `crm_task` | P2 | |
| Campaigns | `crm_campaign`, `crm_campaign_member` | P2 | |
| Notes / Activities | `crm_lead_activity` / `crm_interaction` / `crm_followup` | P2 | Decide after seeing Zoho file shape |
| Attachments | `crm_attachment` + object storage | P0 | Separate folder; see §5 |
| Invoices / Sales Orders (if exported) | usually **not** CRM — check SCM/Finance | — | Do not force into CRM |
| OVF / KYC / OEM | `crm_ovf*`, `crm_kyc_record`, `crm_oem` | P3 | Only if Zoho data actually contains equivalents |

Store original Zoho record id in `custom_fields` (e.g. `{ "zoho_id": "...", "zoho_module": "Leads" }`) for idempotent re-runs and attachment linking.

---

## 4. Core field notes (must satisfy on insert)

### 4.1 `crm_company` (Account)

Important fields: `account_number`, `customer_name`, `industry`, `source`, full billing address (`billing_*` NOT NULL), tenant columns, soft-delete defaults.

Useful Zoho carries: phone, email, website, shipping address, description → matching columns; unknown → `custom_fields`.

### 4.2 `crm_contact`

- `company_account_id` → FK to `crm_company.id` (not org `company_id`)
- `first_name` required

### 4.3 `crm_lead`

Required / constrained:

- `lead_code` (unique per org company)
- `document_date`
- `first_name`, `mobile`
- `lead_source_id` (must exist in `crm_lead_source` — seed or create from Zoho Lead Source)
- `owner_employee_id` (must resolve Zoho owner email/name → `master.master_employee`)
- `status` ∈ `new|assigned|contacted|qualified|unqualified|converted|lost`

### 4.4 `crm_opportunity` (Deal)

Required / constrained:

- `opportunity_code`, `opportunity_name`, `document_date`
- `pipeline_id`
- `current_stage` ∈ `qualification|discovery|proposal|negotiation|won|lost`
- `status` ∈ `open|won|lost|cancelled`
- `expected_revenue`, `probability_percent` (0–100)
- `owner_employee_id`
- Optional `lead_id` / `company_account_id` after Account/Lead import

### 4.5 `crm_attachment`

```
entity_type   varchar  -- e.g. lead | opportunity | company | quote | ovf | contact
entity_id     uuid     -- iConnect row id after parent import
file_name     varchar
file_path     varchar  -- storage key / path after upload (MinIO / CRM upload root)
category      -- boq|sow|oem_quote|customer_po|vendor_quote|vendor_invoice|contract|other|ovf_pdf|po_pdf
source        -- upload|link|google_drive|onedrive|dropbox|box  (Zoho files → upload)
```

Default unmapped Zoho files to `category=other`, `source=upload`.

---

## 5. Attachments plan

Zoho usually exports:

- Module CSVs/XLSX with record ids  
- A separate **Attachments** export (CSV + files, or zip tree keyed by parent id)

Import sequence:

1. Import parents (company → contact → lead → opportunity → quote) and keep `zoho_id → uuid` map  
2. Parse attachment index (Parent Id, Module, File Name, …)  
3. Upload binary to CRM object storage (`OBJECT_STORAGE` / CRM upload root — same path style as live uploads)  
4. Insert `crm_attachment` with resolved `entity_type` / `entity_id`  
5. Log orphans (file with no parent map) to a report — do not invent parents  

---

## 6. Suggested import order

1. Lookups: `crm_lead_source`, `crm_pipeline` (ensure default pipeline), `crm_product`, `crm_oem`  
2. Owner resolution table: Zoho user → `master_employee.id` / `sec_user` (manual review list)  
3. `crm_company`  
4. `crm_contact`  
5. `crm_lead`  
6. `crm_opportunity` (+ optional `crm_opportunity_stage` history)  
7. `crm_quote` / `crm_quote_line`  
8. Activities: calls, meetings, tasks, notes  
9. Attachments  
10. Optional: campaigns, KYC, OVF (only if present in export)

Always: dry-run → sample tenant → full prod, with soft-delete never used for “skip”.

---

## 7. Non-goals / do not break

- Do **not** physically DELETE business rows (soft-delete only if needed)  
- Do **not** cross-module FKs outside allowed CRM patterns  
- Do **not** invent UI redesign as part of import  
- Do **not** overwrite live rows without an idempotency key (`custom_fields.zoho_id`)  
- CRM UI (LAN, preferred): `https://erp.iconnectplus.in` (Let's Encrypt); sslip fallback: `https://erp-prod.172.16.200.157.sslip.io`

---

## 8. What to hand the next agent

1. This file: `ZOHO_CRM_IMPORT_PLAN.md`  
2. Extracted Zoho folder path(s), e.g.  
   - `...\ZohoExport\Modules\` (CSVs/XLSX)  
   - `...\ZohoExport\Attachments\` (files + index)  
3. Tenant / org company context for import (`tenant_id`, `company_id`, default `branch_id`)  
4. Owner mapping preference (match by email vs employee code)

Next agent steps:

1. List files + read headers (no DB write)  
2. Produce field-level mapping table Zoho column → CRM column  
3. Flag required-field gaps and enum mismatches  
4. Propose importer script / one-shot job under `apps/api/scripts/`  
5. Dry-run counts, then import only after explicit approval  

---

## 9. Reference code locations

- ORM models: `apps/api/src/modules/crm/models/`  
- Attachment model/categories: `apps/api/src/modules/crm/models/attachment.py`  
- Attachment service: `apps/api/src/modules/crm/service/attachment_service.py`  
- Sales CRM UI/API client: `apps/web/src/services/sales-crm-service.ts`  

---

## 10. Pending from user

- [ ] Extract Zoho module files and give path  
- [ ] Extract Zoho attachments and give path  
- [ ] Confirm target tenant / selling company for import  
- [ ] Confirm owner mapping source (email list / HRMS employees already in ERP)
