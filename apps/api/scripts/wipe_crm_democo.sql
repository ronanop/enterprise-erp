-- Wipe DEMOCO CRM transactional data for full Zoho re-import.
-- Keeps: org/auth/master employees, crm_pipeline, crm_lead_source, crm_tenant_settings.

BEGIN;

DO $$
DECLARE
  org uuid := 'd8cb39fc-d732-4b48-aa33-929185e63cb0';
BEGIN
  -- OVF tree
  DELETE FROM crm.crm_ovf_payment p USING crm.crm_ovf o WHERE p.ovf_id = o.id AND o.company_id = org;
  DELETE FROM crm.crm_ovf_expense e USING crm.crm_ovf o WHERE e.ovf_id = o.id AND o.company_id = org;
  DELETE FROM crm.crm_ovf_line l USING crm.crm_ovf o WHERE l.ovf_id = o.id AND o.company_id = org;
  DELETE FROM crm.crm_ovf WHERE company_id = org;

  -- Quotes
  DELETE FROM crm.crm_quote_line ql USING crm.crm_quote q WHERE ql.quote_id = q.id AND q.company_id = org;
  DELETE FROM crm.crm_quote_revision_snapshot s USING crm.crm_quote q WHERE s.quote_id = q.id AND q.company_id = org;
  DELETE FROM crm.crm_quote WHERE company_id = org;

  -- Anything that can FK to opportunity / company before those parents go
  DELETE FROM crm.crm_interaction WHERE company_id = org;
  DELETE FROM crm.crm_followup WHERE company_id = org;
  DELETE FROM crm.crm_meeting WHERE company_id = org;
  DELETE FROM crm.crm_task WHERE company_id = org;
  DELETE FROM crm.crm_call_log WHERE company_id = org;
  DELETE FROM crm.crm_email_log WHERE company_id = org;
  DELETE FROM crm.crm_visit_log WHERE company_id = org;
  DELETE FROM crm.crm_attachment WHERE company_id = org;
  DELETE FROM crm.crm_kyc_record WHERE company_id = org;
  DELETE FROM crm.crm_opportunity_stage s USING crm.crm_opportunity o WHERE s.opportunity_id = o.id AND o.company_id = org;
  DELETE FROM crm.crm_opportunity WHERE company_id = org;

  -- Leads
  DELETE FROM crm.crm_lead_activity WHERE company_id = org;
  DELETE FROM crm.crm_lead_assignment WHERE company_id = org;
  DELETE FROM crm.crm_lead WHERE company_id = org;

  -- Contacts / accounts
  DELETE FROM crm.crm_contact WHERE company_id = org;
  DELETE FROM crm.crm_company_gst g USING crm.crm_company c WHERE g.company_account_id = c.id AND c.company_id = org;
  DELETE FROM crm.crm_company WHERE company_id = org;

  -- Catalog / masters under CRM
  DELETE FROM crm.crm_oem WHERE company_id = org;
  DELETE FROM crm.crm_product WHERE company_id = org;
  DELETE FROM crm.crm_campaign_member m USING crm.crm_campaign c WHERE m.campaign_id = c.id AND c.company_id = org;
  DELETE FROM crm.crm_campaign WHERE company_id = org;
  DELETE FROM crm.crm_customer_expense WHERE company_id = org;
  DELETE FROM crm.crm_customer_feedback WHERE company_id = org;
  DELETE FROM crm.crm_customer_satisfaction WHERE company_id = org;
  DELETE FROM crm.crm_approval_task WHERE company_id = org;
  DELETE FROM crm.crm_state_history WHERE company_id = org;
  DELETE FROM crm.crm_saved_report WHERE company_id = org;
  DELETE FROM crm.crm_selling_entity WHERE company_id = org;
END $$;

COMMIT;

SELECT 'ovf' t, count(*) FROM crm.crm_ovf WHERE company_id='d8cb39fc-d732-4b48-aa33-929185e63cb0'
UNION ALL SELECT 'quote', count(*) FROM crm.crm_quote WHERE company_id='d8cb39fc-d732-4b48-aa33-929185e63cb0'
UNION ALL SELECT 'company', count(*) FROM crm.crm_company WHERE company_id='d8cb39fc-d732-4b48-aa33-929185e63cb0'
UNION ALL SELECT 'opp', count(*) FROM crm.crm_opportunity WHERE company_id='d8cb39fc-d732-4b48-aa33-929185e63cb0'
UNION ALL SELECT 'product', count(*) FROM crm.crm_product WHERE company_id='d8cb39fc-d732-4b48-aa33-929185e63cb0'
UNION ALL SELECT 'contact', count(*) FROM crm.crm_contact WHERE company_id='d8cb39fc-d732-4b48-aa33-929185e63cb0';
