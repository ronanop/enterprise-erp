---
name: crm-ovf-quotes-audit
description: >-
  Deep-dive Zoho OVF + Quotes import verification for iConnect Plus. Use when
  OVFs missing on company pages, Dec/quote date issues, pricing on OVF/quotes,
  or when @crm-ovf-quotes-auditor is invoked.
---

# OVF + Quotes Audit

## Script

```powershell
python apps/api/scripts/zoho_ovf_quotes_audit.py --account-id <crm_company_uuid> --json var/ovf_quotes_audit.json
```

Defaults: Zoho `C:\Users\cache\Downloads\zoho\Data_001(1)\Data`, DB `127.0.0.1:5433`, org DEMOCO.

## Import policy (no data left behind)

`phase_ovf` / `phase_quotes` **never skip** Zoho rows:

1. Resolve real opportunity / quote when IDs or `Quote Auto Number` match.
2. Else create **stub** opportunity / quote (`custom_fields.zoho_stub_for`) so
   `quote_id` / `opportunity_id` NOT NULL still holds and the OVF is **viewable**.
3. Full Zoho row remains in `custom_fields` / quote extras.

## Known Zoho quirks

| Issue | Detail |
|-------|--------|
| Quotes `Quote Number` | Export is numeric id (`840394…`), not `QN/ddmmyy/####` |
| OVF `Quote No` | Human `QN/...` → stored as `quote_name` only |
| No PO Date | `po_date` = Created Time date |
| Column aliases | `Total Margin in Amount.` / `Shipping Sate` trailing punctuation |

## Evidence rules

- Prefer script JSON over memory.
- Every MISSING OVF needs: ovf_number, created_time, opportunity_id, reason.
- Never claim a field is mapped without citing importer code or field_maps in JSON.
