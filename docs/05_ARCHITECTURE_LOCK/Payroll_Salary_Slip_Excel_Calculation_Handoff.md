# Payroll + Salary Slip Calculation Handoff

**Purpose:** Give another AI / engineer full understanding of how salary, PF, TDS/tax, LOP, YTD, and payslip numbers must be calculated.

**Source of truth (audit Excel):**  
`Vyuha_AI_Dec2026_Payroll_Audit_Reconciliation-v2 1.xlsx`

**Sheets in that Excel:**
1. `Simple_Summary` — glance diffs for 4 slips
2. `Slip_by_Slip_Mistakes` — printed vs right numbers + explanations
3. `Month_Wise_FY_Salary` — month-by-month FY formulas (Apr–Mar)
4. `Navin_Tax_Simple_Check` — new-regime tax step-by-step

**Product:** iConnect Plus / Enterprise ERP  
**Stack:** FastAPI (Python) + Next.js (TypeScript)  
**Primary code (Excel-aligned):**
- Backend: `apps/api/src/modules/payroll/domain/excel_statutory_math.py`
- Backend: `apps/api/src/modules/payroll/domain/salary_structure_calculator.py`
- Backend: `apps/api/src/modules/payroll/domain/payroll_salary_calculator.py`
- Backend: `apps/api/src/modules/payroll/service/engines/payroll_run_engine.py`
- Frontend: `apps/web/src/lib/salary-structure-excel.ts`
- Frontend: `apps/web/src/lib/payroll-attendance-cycle.ts`
- Frontend: `apps/web/src/services/payroll-management-service.ts`
- Policy defaults: `apps/api/src/modules/payroll/domain/payroll_policy_spec.py`

---

## 1. Glossary

| Term | Meaning |
|------|---------|
| Monthly fixed salary / Gross X | Full-month employee earnings before LOP (Basic+HRA+Special+…; usually excludes employer PF) |
| Period days (N) | **Calendar days** in the pay period (28/29/30/31), **not** fixed 30 |
| Paid / payable days | `N − LOP` (can be fractional, e.g. 29.5) |
| LOP | Loss of pay / unpaid leave days |
| PF wage (full) | `Basic + Special Allowance` at full month (HRA usually **not** in PF wage) |
| PF wage used (F) | Capped/prorated wage on which 12% is applied |
| EE PF | Employee provident fund deduction from net |
| ER PF | Employer PF + admin (13% of PF wage used) — **employer cost**, not deducted from take-home when formula is employee-PF-only |
| YTD | Year-to-date earnings from FY start (or joining) through current month |
| FY | Financial year Apr → Mar (India) |
| Standard deduction | ₹75,000 under new tax regime (for salaried) |

---

## 2. Salary structure (CTC split)

Excel / code mapping (monthly):

```
H = Monthly CTC (gross CTC input)
I = Basic        = ROUND(H × basic%)           default basic% = 60%
J = HRA          = ROUND(I × hra%_of_basic)    default = 50% of basic
L = Telephone    = fixed allowance (often 0)
M = Employer contribution (structure field; often 1800/3000) — employer cost bucket in CTC sheet
K = Special      = H − I − J − M − L           (must be ≥ 0)
Employee gross   = I + J + K + L               (excludes employer contribution)
Structure CTC    = Employee gross + M
```

**Code:** `compute_ctc_split` / `computeCtcSplit`

Example (₹30,000, employer contrib 0):
- Basic 18,000 · HRA 9,000 · Special 3,000  
- PF wage base = 18,000 + 3,000 = **21,000**

Example (₹1,97,000 Navin-style):
- Basic 1,20,000 · HRA 60,000 · Special 17,000  
- PF wage base = **1,37,000**

---

## 3. Attendance / day basis (critical)

### Correct (Excel audit)

```
period_days N     = calendar days in pay cycle/month
payable_days      = N − LOP_days
attendance_factor = payable_days / N
```

December 2026 example:
- N = **31** (not 30)
- LOP = 1.5 → payable = **29.5**
- Leave cut amount = monthly × 1.5 / 31

### Wrong (old ERP / slips in audit)

- Always use N = 30
- Leave cut = monthly × LOP / 30 (slightly higher cut)

### Earned salary for the month

```
Earned = ROUND(monthly_fixed × payable_days / period_days, 2)
```

Examples:
- 30000 × 29.5 / 31 = **28548.39**
- 197000 × 29.5 / 31 = **187467.74**
- 25000 × 30 / 31 = **24193.55** (1 LOP day)

**Mid-month joining:** only days from DOJ count as paid.  
Example: joined 11 Aug 2026 in 31-day August → paid = 21 days  
`Earned_Aug = ROUND(197000 × 21 / 31, 2) = 133451.61`  
**Never** count full month salary before joining.

**Code:**
- FE attendance: `payroll-attendance-cycle.ts` (calendar day count of cycle)
- BE period: `period_day_denominator = all_calendar_days_in_period`
- Math helper: `earned_salary()` / `earnedSalary()`

---

## 4. Employee PF (core statutory)

### Formula (post–new ceiling months)

```
full_pf_wage = Basic + Special Allowance   # full month amounts
F = MIN(full_pf_wage × payable_days / period_days, ceiling)
EE_PF = ROUND(F × 0.12, 0)
```

**Important:** Ceiling is applied to the **prorated wage**, and the ceiling itself is **not** multiplied by paid/period in normal months:

```
F = MIN(wage × paid/N, ceiling)     ✅
NOT: MIN(wage, ceiling) × paid/N    (different when wage > ceiling and there is LOP)
```

### PF wage ceiling (India / audit Excel)

| Period | Ceiling |
|--------|---------|
| Before 17 Sep 2026 | ₹15,000 |
| On/after 17 Sep 2026 | ₹25,000 |

**September 2026 transition (Excel exact blend for a full calendar Sep):**

```
F_Sep = MIN(wage×16/30, 15000×16/30) + MIN(wage×14/30, 25000×14/30)
```

Interpretation: 1–16 Sep old ceiling, 17–30 Sep new ceiling (16 + 14 = 30 days).

For Anil wage 21000 full Sep:
- = 8000 + 9800 = **17800** → EE PF = ROUND(17800×0.12) = **2136**

**Code:** `pf_wage_limit_used` / `pfWageLimitUsed`, `employee_pf_amount` / `excelEmployeePf`  
Change date constant: `2026-09-17`

### Worked examples (Dec 2026, ceiling 25k)

| Employee | Wage (B+S) | Paid/N | F (PF wage used) | EE PF |
|----------|------------|--------|------------------|-------|
| Anil | 21000 | 29.5/31 | 19983.87 | **2398** |
| Anuja | 21000 | 29.5/31 | 19983.87 | **2398** |
| Kapil | 17500 | 30/31 | 16935.48 | **2032** |
| Navin | 137000 | 29.5/31 | 25000.00 (capped) | **3000** |

### Wrong patterns (do not implement)

- Fixed EE PF ₹1800 for everyone
- Mapping **employer_contribution** field into employee PF
- Never reducing PF for LOP (`pf_on_lop = fixed` when Excel expects wage prorata)
- Using only Basic (excluding Special) unless policy explicitly says so

---

## 5. Employer PF (company cost)

Excel audit:

```
ER_PF = ROUND(F × 0.13, 0)   # 12% employer PF + 1% admin/charges bundle
```

Examples:
- F=19983.87 → ER = **2598**
- F=25000 → ER = **3250**
- F=16935.48 → ER = **2202**

**Net pay rule (default):**  
`Net = Earned − EE_PF − ESI − PT − TDS − other employee deductions`  
**Do not** subtract employer PF from employee take-home when `net_pay_formula = gross_minus_employee_pf_only`.

**Code:** `employer_pf_amount` / `excelEmployerPf` (rate 0.13)

---

## 6. ESI / Professional tax (existing statutory)

Defaults in structure calculator:
- ESI employee 0.75%, employer 3.25%
- ESI typically applies when annualised monthly gross &lt; ₹21,000 ceiling (product-specific)
- Professional tax: jurisdiction/policy driven (engine has threshold helpers)

ESI is separate from PF. High CTC employees (e.g. Kapil ₹25k+ / Navin) usually ESI = 0.

---

## 7. Income tax / TDS (new regime — Navin sheet)

### Annual taxable income

```
Annual_salary = sum of month earneds from max(FY_start, joining_month) → FY_end
                (use join-day prorata in joining month; use LOP prorata in each month)
Taxable       = ROUND(Annual_salary − 75000, -1)   # standard deduction ₹75k; nearest ₹10
```

### New regime slabs used in Navin_Tax_Simple_Check

On **taxable** income `T`:

| Slab | Rate | Excel formula idea |
|------|------|--------------------|
| 0 – 4,00,000 | 0% | 0 |
| 4,00,001 – 8,00,000 | 5% | `MAX(0, MIN(T,800000)−400000)×0.05` |
| 8,00,001 – 12,00,000 | 10% | `MAX(0, MIN(T,1200000)−800000)×0.1` |
| Above 12,00,000 | 15% | `(T−1200000)×0.15` (sheet simplified) |

Then:
```
Cess = 4% × (sum of slab taxes)
Yearly_tax = ROUND(slab_taxes + cess, -1)   # nearest ₹10
```

### Monthly TDS

```
Remaining_tax = Yearly_tax − tax_already_deducted_YTD
Monthly_TDS   = Remaining_tax / remaining_months_including_current
```

Audit expectations:
- Start TDS from **joining month**, not dump all tax into last 4 months
- Round yearly tax to nearest ₹10
- Split remaining across Jan–Mar carefully (₹1 rounding across months OK)

**Also present in code:** a fuller new-regime helper `tds_for_the_year` / `tdsForTheYear` (75k SD, rebate-style logic, surcharge bands, 4% cess) used by structure payable preview — keep consistent with ROUND nearest ₹10.

**Projection / payslip FY summary:**  
`payslip_projection_calculator.py` + FE payslip projection utils — YTD from processed slips; annual projection from joining month → FY end.

---

## 8. Net / take-home (month)

```
Gross_earned     = ROUND(monthly × paid/N, 2)   # or sum of prorated components
Employee_deductions = EE_PF + ESI_EE + PT + TDS + loans/advances/...
Net              = Gross_earned − Employee_deductions
```

Excel Dec take-home checks:
```
Net = D_earned − D_EE_PF − D_TDS
```

---

## 9. YTD and full-year on payslip (audit mistakes to avoid)

### Correct YTD
Sum of **each month’s earned** from:
- FY start (1 Apr) **or** joining date (whichever later)
- through current month (with that month’s LOP/join prorata)

### Wrong (flagged on all 4 slips)
- YTD box shows **only current month**
- Leave cut subtracted **twice** in YTD box
- Mid-joiner counted as full first month in annual projection → inflated tax

### Full year salary
YTD earned + projected remaining months (full months unless known LOP)

---

## 10. End-to-end worked example (Anil Kumar — Dec 2026)

- Monthly fixed = 30,000 (B 18k + H 9k + S 3k)
- Dec N = 31, LOP = 1.5, paid = 29.5
- Earned = 28548.39
- PF wage used = MIN(21000×29.5/31, 25000) = 19983.87
- EE PF = 2398
- ER PF = 2598 (not in net)
- TDS = 0 (under tax-free band for year)
- Net = 28548.39 − 2398 − 0 = **26150.39** (Excel sheet may round display; audit “right” net uses these building blocks)

Compare wrong slip: N=30, earned 28500, EE PF 1800, net 26700.

---

## 11. End-to-end worked example (Navin — tax)

1. Aug (join 11th): 197000 × 21/31 = 133451.61  
2. Sep–Nov: 3 × 197000 = 591000  
3. Dec: 197000 × 29.5/31 = 187467.74  
4. Jan–Mar projection: 3 × 197000 = 591000  
5. Annual ≈ Month_Wise full year total (sheet `E38`)  
6. Taxable = ROUND(annual − 75000, -1)  
7. Apply slabs + 4% cess → yearly tax ≈ **97960** (sheet)  
8. If Dec already cut 26955, remaining ÷ 3 ≈ **23668 / 23668 / 23669**

Wrong slip counted full Aug 197000 → ~₹63.5k fake income → ~₹9859 extra tax.

---

## 12. Policy defaults (Excel-aligned code defaults)

```
salary_proration_mode     = per_day_x_over_n
period_day_denominator    = all_calendar_days_in_period
pf_mode                   = statutory_percent
pf_employee_percent       = 0.12
pf_employer_percent       = 0.13
pf_wage_ceiling           = 25000
pf_on_lop                 = percentage_of_pf_wage
net_pay_formula           = gross_minus_employee_pf_only
```

**Caveat:** If a company already has an **active DB payroll policy** row with old values (`fixed_30`, `fixed_split`, EE 1800), the API merges DB over code defaults. Frontend run/payslip paths force Excel EE PF from Basic+Special. For API-calculated runs to match Excel, update that company’s policy (or rely on FE recalculation on load).

---

## 13. Architecture flow (backend)

```
Router → Service → Repository → DB

Payroll calculate:
  PayrollRunService.calculate
    → PayrollPeriodDayService (N, paid, LOP from attendance/leave/sandwich)
    → PayrollRunEngine.compute_salary_breakdown
         → split earnings
         → compute_pf (excel_statutory_math when statutory)
         → compute_net_and_deductions
    → persist pay_payroll_run_line (gross, deductions, net, day_summary_json)
```

Payslip projection / FY tax summary: `payslip_projection_calculator.py` (joining-aware FY window).

---

## 14. What must stay consistent across FE and BE

1. Same `N` (calendar period days)  
2. Same `payable = N − LOP`  
3. Same PF wage = Basic + Special  
4. Same `F = MIN(wage×paid/N, ceiling)` + Sep-17 blend  
5. Same EE 12% / ER 13%  
6. Same join-day prorata  
7. Same ₹75k SD + nearest-₹10 tax rounding for yearly tax displays  
8. YTD = sum of months, not current month only  

---

## 15. Tests to trust

Backend: `apps/api/src/tests/unit/payroll/test_excel_statutory_math.py`  
- Anil 29.5/31 → EE 2398 / ER 2598  
- Navin cap → 3000 / 3250  
- Kapil 30/31 → 2032 / 2202  
- Pre-Sep ceiling 15k  
- Sep blend 17800  

Frontend: `apps/web/src/lib/salary-structure-excel.test.ts` (same numbers)

---

## 16. Out of scope / still product decisions

- Digitech **21st–20th** cutover cycles vs pure calendar month (Excel audit used calendar Dec). Use **calendar days of whatever cycle window** as N.
- Old tax regime vs new regime toggle on payslip UI
- Whether ER 13% is shown on slip as informational line
- Updating existing DB policy rows automatically (not done; avoid silent prod writes)
- PDF typography / blank PAN-UAN-bank (data + template, not formula)

---

## 17. One-line formula sheet (copy pack)

```
N            = calendar_days(period_start, period_end)
paid         = N - LOP
Earned       = ROUND(monthly * paid / N, 2)
wage         = Basic + Special
ceiling      = 15000 if day < 2026-09-17 else 25000
               (if period spans 17-Sep-2026: blend 15k/25k by segment days)
F            = MIN(wage * paid / N, ceiling)          # normal months
EE_PF        = ROUND(F * 0.12, 0)
ER_PF        = ROUND(F * 0.13, 0)
Net          = Earned - EE_PF - ESI - PT - TDS - other_EE
Taxable_FY   = ROUND(sum_earneds_FY - 75000, -1)
Yearly_tax   = ROUND(new_regime_slabs(Taxable_FY) * 1.04_cess_as_per_sheet, -1)
Monthly_TDS  = (Yearly_tax - already_cut) / remaining_months
```

---

*End of handoff. Prefer this document + the four Excel sheets over older “fixed ₹1800 PF / fixed 30 days” behaviour.*
