Comp Off migration files (from Timelabs CO Summary exports)
================================================================================
Balance year: 2026 (FY Mar-Feb)
Source: CO_Summary_*.csv only (NOT the Not Availed files)
Filter: Status=Approved only
  remaining = SUM(Bal Leave)
  used      = SUM(Availed Leave)
Excluded from remaining: Pending, Submitted, Rejected
Applied Leave already reduces Bal Leave in Summary — those days are not double-counted.

IMPORT THIS (Leave Balance bulk import UI, or POST /hr/leave-balances/bulk-import):
  CO_Balance_IMPORT_READY_All_Entities.csv
  Columns: employee_code,leave_type_code,remaining,used,balance_year

Per entity:
  CO_Balance_IMPORT_READY_Digitech.csv
  CO_Balance_IMPORT_READY_Technologies.csv

Review / audit (do not import day ledger as balances):
  CO_Balance_IMPORT_with_names_All_Entities.csv
  CO_Balance_AUDIT_Employee_Summary.csv
  CO_Balance_AUDIT_Approved_Day_Ledger.csv

Totals (Approved only):
  Digitech:      10 employees | remaining 24.00 | used 20.00
  Technologies:  69 employees | remaining 749.00 | used 262.00
  ALL:           79 employees | remaining 773.00 | used 282.00

Before import:
  1) Ensure leave type CO exists on BOTH companies.
  2) Employee codes must match master employee codes (CDPL* / CT*).
  3) Import once — re-import UPSERTs (overwrites) open CO balance for that year.
  4) After go-live, new iConnect Comp Off ADDS on top of this balance.
