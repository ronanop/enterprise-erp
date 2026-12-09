# India Payroll & Payslip Statutory Implementation Guide (FY 2026-27)

> **Scope:** Complete legal formulas, corrected business logic, mandatory payslip particulars, verified **FastAPI (Python)** + **Next.js (TypeScript)** code, DB policy migration, and unit tests aligned with **Indian statutory law as of FY 2026-27** and your Excel audit (`Vyuha_AI_Dec2026_Payroll_Audit_Reconciliation-v2 1.xlsx`).

---

## 1. Complete Statutory Laws & Master Formula Sheet (FY 2026-27)

### A. Code on Social Security, 2020 — Section 2(88) "Wages" & 50% Rule
Applies uniformly to **EPF**, **ESI**, and **Gratuity**:
- **Included (Base Wages):** `Basic + Dearness Allowance (DA) + Retaining Allowance + Universal Fixed Non-excluded Allowances (e.g., Special Allowance)`
- **Capped Exclusions — Clauses (a)–(i) (Subject to 50% Rule):** `HRA + Conveyance + Telephone/Reimbursements + Statutory Bonus + Overtime + Commission + Employer PF/Pension (where part of CTC)`
- **Uncapped Exclusions — Clauses (j)–(k) (Never Added Back):** `Gratuity + Retrenchment Compensation + Ex-gratia`
- **50% Add-back Rule:**
  ```text
  total_remuneration = base_wages + capped_exclusions
  addback            = MAX(0, capped_exclusions - 0.50 * total_remuneration)
  code_wages         = base_wages + addback
  ```
- *Your default CTC split (`Basic 60%`, `HRA 30%`, `Special 10%`) has `code_wages = 70% >= 50%` (`addback = 0`), so it is compliant by default. The formula protects custom salary structures.*

### B. Attendance & Calendar-Day Proration
```text
N                 = (period_end - period_start).days + 1   # 28/29/30/31 (or cycle window days)
active_days       = (MIN(period_end, DOL) - MAX(period_start, DOJ)).days + 1
payable_days      = MAX(0, active_days - LOP_days)
gross_earned      = ROUND_HALF_UP(monthly_fixed * payable_days / N, 2)
```
> [!TIP]
> To prevent a ₹0.01–₹0.02 mismatch between `gross_earned` and the sum of prorated components (`Basic + HRA + Special + Telephone`), absorb any rounding residual into `Special Allowance`.

### C. EPF / EPS / EDLI (Chapter III, Code on Social Security, 2020 & S.O. 5109(E))
- **Statutory Wage Ceiling:**
  - Before `2026-09-17`: **₹15,000/month**
  - On/after `2026-09-17`: **₹25,000/month** (Notification **S.O. 5109(E)**)
- **Applicability & Wage Bases (Separate ECR Columns: `EPF Wage`, `EPS Wage`, `EDLI Wage`):**
  - **Opt-out (`is_pf_applicable = False`):** New joiners with starting wages > ₹25,000 who were never previously EPF members may opt out.
  - **Capped (`pf_restricted_to_ceiling = True`, default):** `epf_wage = eps_wage = edli_wage = MIN(code_wages * payable_days / N, ceiling)`
  - **Uncapped / Actual Wages (`pf_restricted_to_ceiling = False`):** `epf_wage = code_wages * payable_days / N`, while **`eps_wage` and `edli_wage` remain capped at the statutory ceiling** (`₹25,000`).
  - **International Worker (`is_international_worker = True`, non-SSA):** No ceiling applies to `epf_wage` (full actual wages).
  - **Transition month spanning `2026-09-17`** (e.g. Sep 2026: 16 days pre + 14 days post):
    ```text
    F = MIN(code_wages * paid_pre / N,  15000 * cal_pre / N)
      + MIN(code_wages * paid_post / N, 25000 * cal_post / N)
    ```
- **Contributions (rounded to nearest rupee, `ROUND_HALF_UP`):**
  - **Employee EPF (12%):** `EE_PF = ROUND(epf_wage * 0.12, 0)` *(deducted from employee net pay)*
  - **Voluntary PF (VPF):** `VPF = ROUND(epf_wage * vpf_percent, 0)` *(optional employee-only deduction; no employer match)*
  - **Employer EPS (8.33%):** `ER_EPS = ROUND(eps_wage * 0.0833, 0)` if EPS-eligible (max ₹2,083 at ₹25k ceiling; ineligible if age ≥ 58 or non-EPS above-ceiling joiner), else `0`
  - **Employer EPF (Balance):** `ER_EPF = EE_PF - ER_EPS` *(3.67% when capped; higher when uncapped)*
  - **Employer EDLI (0.5%):** `ER_EDLI = ROUND(edli_wage * 0.005, 0)` (max ₹125)
  - **Employer Admin (0.5%):** `ER_ADMIN = ROUND(epf_wage * 0.005, 0)` *(establishment minimum ₹500/month, or ₹75 for nil return, enforced at ECR filing level)*
  - **Total Employer Cost:** `ER_EPS + ER_EPF + ER_EDLI + ER_ADMIN` *(ECR exact)* or `ROUND(epf_wage * 0.13, 0)` *(Excel summary — may differ by ₹1; never deducted from employee take-home)*.

### D. ESI (Chapter IV, Code on Social Security, 2020 & S.O. 6338(E) / S.O. 6339(E))
- **Eligibility Ceiling (`S.O. 6339(E)`, eff. 21 Nov 2026):** `full_month_code_wages <= ₹21,000/month` (`<= ₹25,000/month` for Persons with Disabilities). **Overtime is excluded** when testing eligibility.
- **Contribution Period Lock-in (MANDATORY):**
  - Two fixed 6-month periods: **Apr–Sep** (`APR_SEP`) and **Oct–Mar** (`OCT_MAR`).
  - If covered at the start of a contribution period, ESI **continues on actual earned wages** until the end of that period even if a raise pushes wages above ₹21,000.
- **Contribution Wage Base & Overtime Rule:**
  - Once covered, **overtime wages ARE included** in the contribution base: `esi_contribution_wage = earned_code_wages + overtime_wages`.
- **Rates, Low-Wage Exemption (`S.O. 6338(E)`) & Rounding (`CEIL`):**
  - **Average Daily Wage:** `esi_contribution_wage / 26` for monthly-rated employees (ESIC Rule 52), or `esi_contribution_wage / payable_days` for daily-rated employees.
  - **Employee ESI (0.75%):** `0` if average daily wage `<= ₹176`, else `CEIL(esi_contribution_wage * 0.0075)`
  - **Employer ESI (3.25%):** `CEIL(esi_contribution_wage * 0.0325)` *(employer ALWAYS pays 3.25% even when employee is exempt; never deducted from employee net pay)*

### E. Income Tax & Monthly TDS (Income-tax Act, 2025 — Section 392 & Section 397(2), FY 2026-27)
1. **Annual Projected Salary:**
   - Sum of actual earned salary from `MAX(FY_start, DOJ)` through current month + projected remaining months in FY + declared **previous employer salary** (Form 12B) + **taxable perquisites** (including aggregate Employer EPF + NPS + Superannuation exceeding **₹7,50,000/year** plus annual accretion).
2. **Taxable Income (`T`):**
   - `T = ROUND_HALF_UP(MAX(0, Annual_Salary - Standard_Deduction - Eligible_Deductions), -1)` *(nearest ₹10)*
   - Standard Deduction: **₹75,000** (New Regime, default) | **₹50,000** (Old Regime).
   - New Regime allows **Employer NPS u/s 80CCD(2)** (up to 14% of Basic+DA for private sector). Old Regime allows HRA, PT, 80C, 80D, etc.
   - **Non-Resident Rule (Old Regime):** Higher basic exemption limits for Senior Citizens (₹3L for age 60–79) and Super Senior Citizens (₹5L for age 80+) apply **only to Resident individuals**. Non-residents always get **₹2,50,000**.
3. **New Tax Regime Slabs (FY 2025-26 & FY 2026-27):**

| Taxable Income Slab (`T`) | Rate |
|---|---|
| ₹0 – ₹4,00,000 | 0% |
| ₹4,00,001 – ₹8,00,000 | 5% |
| ₹8,00,001 – ₹12,00,000 | 10% |
| ₹12,00,001 – ₹16,00,000 | 15% |
| ₹16,00,001 – ₹20,00,000 | 20% |
| ₹20,00,001 – ₹24,00,000 | 25% |
| Above ₹24,00,000 | 30% |

4. **Rebate & Marginal Relief (Resident Individuals Only — Sec 156 of IT Act, 2025 / old Sec 87A):**
   - **New Regime:** If `T <= ₹12,00,000`, rebate = `MIN(slab_tax, ₹60,000)` → **₹0 tax** (up to ₹12.75L gross salary).
   - **Marginal Relief (`T > ₹12,00,000`):** Tax before cess cannot exceed `T - ₹12,00,000` (applies up to ~₹12,70,588).
   - **Old Regime:** If `T <= ₹5,00,000`, rebate = `MIN(slab_tax, ₹12,500)`.
5. **Surcharge (with Surcharge Marginal Relief) + 4% Cess:**
   - New Regime surcharge: `10%` (>₹50L), `15%` (>₹1Cr), `25%` (>₹2Cr, capped at 25%).
   - Old Regime surcharge: `10%` (>₹50L), `15%` (>₹1Cr), `25%` (>₹2Cr), `37%` (>₹5Cr).
   - `Yearly_Tax = ROUND_HALF_UP((Tax_After_Rebate + Surcharge) * 1.04, -1)` *(nearest ₹10)*.
6. **Monthly TDS (Sec 392) & Non-PAN 20% Rule (Sec 397(2) / old Sec 206AA):**
   - Normal: `Monthly_TDS = ROUND_HALF_UP(MAX(0, Yearly_Tax - TDS_Already_Deducted_YTD) / Remaining_Months_Including_Current, 0)`
   - **Missing / Inoperative PAN:** TDS must be at least **`ROUND_HALF_UP(current_month_taxable_gross * 0.20, 0)`** (`MAX(normal_monthly_tds, 20%_flat)`).
   - Final month (March) deducts the exact remaining balance so `SUM(Monthly_TDS) == Yearly_Tax`.
   - **Updated Statutory Forms (IT Act, 2025):** Quarterly salary TDS return = **Form 138** (replacing Form 24Q); Annual TDS Certificate = **Form 130** (replacing Form 16).

### F. Professional Tax (PT) & Labour Welfare Fund (LWF)
- **PT:** State-specific slab (deducted from employee net pay; tax-deductible **only under Old Regime**).
  - Example (Maharashtra): ₹200/month (Apr–Jan, Mar) and **₹300 in February** (total ₹2,500/year; exempt for women ≤ ₹25,000/month and men ≤ ₹7,500/month, ₹175 for men ₹7,501–₹10,000).
- **LWF:** State-specific semi-annual/annual employee + employer contribution (e.g., June & December in Maharashtra, Karnataka, Haryana, Gujarat, Tamil Nadu).

### G. Net Take-Home Pay
```text
Net_Pay = Gross_Earned + Overtime_Wages - (EE_PF + VPF + EE_ESI + PT + LWF + Monthly_TDS + Loans_Advances_Other_EE)
```

---

## 2. Mandatory Particulars Required on an Indian Salary Slip (Code on Wages, 2019 — Form V)

> [!IMPORTANT]
> Under **Section 50 of the Code on Wages, 2019** and **Form V (Central Rules)**, the wage slip must be issued **on or before the date of payment of wages** (physically or electronically).

| Section | Required Particulars |
|---|---|
| **1. Employer Header** | Legal Company Name, Registered Address, Pay Period (`Month YYYY` / Cycle Dates), **Date of Issue of Wage Slip**, Pay Date, Payslip Number, **PF Establishment Code**, **ESIC Employer Code**, **TAN**, PT Reg. No., CIN |
| **2. Employee & Statutory IDs** | Employee Code, Full Name, **Father’s / Mother’s / Spouse’s Name** *(Form V mandatory)*, Designation, Department, Work Location/State (for PT/LWF), Date of Joining (DOJ), **PAN**, **EPF UAN**, **ESIC IP Number** (if applicable), Bank Name, Masked Account No., IFSC, Tax Regime Selected (`New` / `Old`) |
| **3. Attendance Summary** | Calendar Days in Period (`N`), Paid/Payable Days / Units of Work Done, LOP Days, Paid Leave Days, Arrear Days (if any) |
| **4. Earnings (Fixed vs Earned)** | Component-wise **Monthly Fixed (Rate)** (Basic, DA, Allowances) AND **Current Month Earned**: Basic, HRA, Special Allowance, Telephone/Other Allowances, **Overtime Wages** *(Form V mandatory separate line)*, Arrears/Bonus, **Total Gross Earned** |
| **5. Employee Deductions** | Employee EPF (12%), **Voluntary PF (VPF)** (if opted), Employee ESI (0.75% if applicable), Professional Tax (PT), **Labour Welfare Fund (LWF)** (if applicable), Income Tax (TDS), Loans / Salary Advances / Fines / Other Recoveries, **Total Deductions** |
| **6. Net Pay & Sign-off Block** | **Net Wages Paid (Take-Home)** in figures and **in words**, Payment Mode (Bank Transfer / NEFT), **Employer / Pay-in-Charge Signature** *(or electronic disclaimer: "Computer-generated payslip; physical signature not required")* |
| **7. Employer Contributions (Informational — NOT in Net)** | Employer EPF (3.67%+), Employer EPS (8.33%), Employer EDLI & Admin (1%), Employer ESI (3.25% if applicable), Employer LWF (if applicable), Employer NPS (if applicable), Total Monthly CTC |
| **8. YTD & FY Tax Projection** | **YTD Gross Earned** (from `MAX(1 Apr, DOJ)` through current month — never current month only, never double-subtracting LOP), YTD EE PF, YTD PT, YTD TDS Deducted, Projected Annual Taxable Income, Projected Yearly Tax, Remaining Tax Payable |

---

## 3. Corrected Backend Code (Python / FastAPI)

Drop this into `apps/api/src/modules/payroll/domain/excel_statutory_math.py`:

```python
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from typing import Literal, Optional

# ---------------------------------------------------------------------------
# Statutory Constants (India — FY 2026-27)
# ---------------------------------------------------------------------------
PF_CEILING_OLD = Decimal("15000")
PF_CEILING_NEW = Decimal("25000")
PF_CEILING_CHANGE_DATE = date(2026, 9, 17)  # MoLE Notification S.O. 5109(E)

PF_EE_RATE = Decimal("0.12")
PF_EPS_RATE = Decimal("0.0833")
PF_EDLI_RATE = Decimal("0.005")
PF_ADMIN_RATE = Decimal("0.005")
PF_ER_TOTAL_RATE = Decimal("0.13")  # 12% + 0.5% EDLI + 0.5% Admin

ESI_CEILING_GENERAL = Decimal("21000")  # MoLE Notification S.O. 6339(E)
ESI_CEILING_PWD = Decimal("25000")
ESI_DAILY_WAGE_EXEMPTION = Decimal("176")  # MoLE Notification S.O. 6338(E)
ESI_MONTHLY_RATED_DIVISOR = Decimal("26")  # ESIC Rule 52 standard monthly divisor
ESI_EE_RATE = Decimal("0.0075")
ESI_ER_RATE = Decimal("0.0325")

STD_DEDUCTION_NEW = Decimal("75000")
STD_DEDUCTION_OLD = Decimal("50000")
CESS_RATE = Decimal("0.04")
NO_PAN_TDS_MIN_RATE = Decimal("0.20")  # Income-tax Act, 2025 Sec 397(2) (old 206AA)
EMPLOYER_RETIRAL_TAX_FREE_CAP = Decimal("750000")  # RPF + NPS + Superannuation annual cap


# ---------------------------------------------------------------------------
# Rounding Helpers (100% Parity with Excel & TypeScript)
# ---------------------------------------------------------------------------
def d(val: Decimal | int | float | str) -> Decimal:
    return val if isinstance(val, Decimal) else Decimal(str(val))


def round_half_up(val: Decimal, places: int = 0) -> Decimal:
    """Matches Excel ROUND(val, places) — half away from zero (avoids Python banker's rounding)."""
    if places >= 0:
        q = Decimal("1").scaleb(-places)
        return val.quantize(q, rounding=ROUND_HALF_UP)
    factor = Decimal(10) ** (-places)
    return (val / factor).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * factor


def round_up_rupee(val: Decimal) -> Decimal:
    """Matches ESIC Regulations — always round UP to the next higher rupee."""
    return val.quantize(Decimal("1"), rounding=ROUND_CEILING)


# ---------------------------------------------------------------------------
# 1. Salary Structure (CTC Split) + Code on Social Security Sec 2(88) 50% Rule
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class CtcSplit:
    monthly_ctc: Decimal
    basic: Decimal
    hra: Decimal
    special: Decimal
    telephone: Decimal
    employer_contrib: Decimal
    employee_gross: Decimal
    code_wages_full: Decimal
    excluded_addback: Decimal


def compute_code_wages_sec2_88(
    basic: Decimal,
    da: Decimal = Decimal("0"),
    retaining: Decimal = Decimal("0"),
    special: Decimal = Decimal("0"),
    excluded_allowances: Decimal = Decimal("0"),
    uncapped_exclusions: Decimal = Decimal("0"),
) -> tuple[Decimal, Decimal]:
    """
    Code on Social Security, 2020 — Sec 2(88):
    - excluded_allowances: clauses (a)-(i) subject to 50% cap (HRA, conveyance, bonus, overtime, etc.)
    - uncapped_exclusions: clauses (j)-(k) never added back (gratuity, retrenchment, ex-gratia)
    """
    _ = uncapped_exclusions  # Intentionally excluded from 50% add-back calculation
    base_wages = basic + da + retaining + special
    total_remuneration = base_wages + excluded_allowances
    addback = max(Decimal("0"), excluded_allowances - total_remuneration * Decimal("0.50"))
    return base_wages + addback, addback


def compute_ctc_split(
    monthly_ctc: Decimal | float | int,
    basic_pct: Decimal | float = Decimal("0.60"),
    hra_pct_of_basic: Decimal | float = Decimal("0.50"),
    telephone: Decimal | float = Decimal("0"),
    employer_contrib: Decimal | float = Decimal("0"),
) -> CtcSplit:
    h = d(monthly_ctc)
    basic = round_half_up(h * d(basic_pct), 0)
    hra = round_half_up(basic * d(hra_pct_of_basic), 0)
    tel = round_half_up(d(telephone), 0)
    er_c = round_half_up(d(employer_contrib), 0)
    special = h - basic - hra - er_c - tel
    if special < 0:
        raise ValueError(f"Negative Special Allowance ({special}): adjust structure percentages.")

    emp_gross = basic + hra + special + tel
    code_wages, addback = compute_code_wages_sec2_88(
        basic=basic, special=special, excluded_allowances=hra + tel
    )
    return CtcSplit(
        monthly_ctc=h,
        basic=basic,
        hra=hra,
        special=special,
        telephone=tel,
        employer_contrib=er_c,
        employee_gross=emp_gross,
        code_wages_full=code_wages,
        excluded_addback=addback,
    )


# ---------------------------------------------------------------------------
# 2. Attendance / Calendar-Day Proration
# ---------------------------------------------------------------------------
def calendar_days_in_period(period_start: date, period_end: date) -> int:
    if period_end < period_start:
        raise ValueError("period_end must be >= period_start")
    return (period_end - period_start).days + 1


def payable_days_in_period(
    period_start: date,
    period_end: date,
    lop_days: Decimal | float = Decimal("0"),
    doj: Optional[date] = None,
    dol: Optional[date] = None,
) -> tuple[int, Decimal]:
    n = calendar_days_in_period(period_start, period_end)
    eff_start = max(period_start, doj) if doj else period_start
    eff_end = min(period_end, dol) if dol else period_end
    if eff_end < eff_start:
        return n, Decimal("0")
    active_days = Decimal((eff_end - eff_start).days + 1)
    paid = max(Decimal("0"), active_days - d(lop_days))
    return n, paid


def earned_salary(monthly_fixed: Decimal | float, paid_days: Decimal | float, period_days: int) -> Decimal:
    return round_half_up(d(monthly_fixed) * d(paid_days) / Decimal(period_days), 2)


# ---------------------------------------------------------------------------
# 3. EPF / EPS / EDLI Calculation (S.O. 5109(E) — 17 Sep 2026)
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class PfBreakdown:
    pf_wage_used: Decimal       # Backward-compatible alias for epf_wage
    epf_wage: Decimal           # ECR Column: EPF Wages
    eps_wage: Decimal           # ECR Column: EPS Wages (capped at statutory ceiling)
    edli_wage: Decimal          # ECR Column: EDLI Wages (capped at statutory ceiling)
    ee_pf: Decimal
    vpf: Decimal
    er_eps: Decimal
    er_epf: Decimal
    er_edli: Decimal
    er_admin: Decimal
    er_total_ecr: Decimal
    er_total_excel_13pct: Decimal


def pf_wage_limit_used(
    full_pf_wage: Decimal | float,
    period_start: date,
    period_end: date,
    paid_days: Decimal | float,
    pre_change_paid_days: Optional[Decimal | float] = None,
    post_change_paid_days: Optional[Decimal | float] = None,
) -> Decimal:
    wage = d(full_pf_wage)
    n = Decimal(calendar_days_in_period(period_start, period_end))
    paid = d(paid_days)

    if period_end < PF_CEILING_CHANGE_DATE:
        return min(wage * paid / n, PF_CEILING_OLD)
    if period_start >= PF_CEILING_CHANGE_DATE:
        return min(wage * paid / n, PF_CEILING_NEW)

    pre_cal_days = Decimal((PF_CEILING_CHANGE_DATE - period_start).days)
    post_cal_days = n - pre_cal_days

    if pre_change_paid_days is not None and post_change_paid_days is not None:
        p1, p2 = d(pre_change_paid_days), d(post_change_paid_days)
    else:
        p1 = paid * pre_cal_days / n
        p2 = paid * post_cal_days / n

    f_pre = min(wage * p1 / n, PF_CEILING_OLD * pre_cal_days / n)
    f_post = min(wage * p2 / n, PF_CEILING_NEW * post_cal_days / n)
    return f_pre + f_post


def calculate_pf(
    full_pf_wage: Decimal | float,
    period_start: date,
    period_end: date,
    paid_days: Decimal | float,
    is_eps_eligible: bool = True,
    pre_change_paid_days: Optional[Decimal | float] = None,
    post_change_paid_days: Optional[Decimal | float] = None,
    is_pf_applicable: bool = True,
    pf_restricted_to_ceiling: bool = True,
    is_international_worker: bool = False,
    vpf_percent: Decimal | float = Decimal("0"),
) -> PfBreakdown:
    if not is_pf_applicable or d(paid_days) <= 0:
        z = Decimal("0")
        return PfBreakdown(z, z, z, z, z, z, z, z, z, z, z, z)

    n = Decimal(calendar_days_in_period(period_start, period_end))
    actual_earned_wage = d(full_pf_wage) * d(paid_days) / n
    capped_wage = pf_wage_limit_used(
        full_pf_wage,
        period_start,
        period_end,
        paid_days,
        pre_change_paid_days=pre_change_paid_days,
        post_change_paid_days=post_change_paid_days,
    )

    epf_w = actual_earned_wage if (is_international_worker or not pf_restricted_to_ceiling) else capped_wage
    eps_w = (actual_earned_wage if is_international_worker else capped_wage) if is_eps_eligible else Decimal("0")
    edli_w = capped_wage

    ee_pf = round_half_up(epf_w * PF_EE_RATE, 0)
    vpf = round_half_up(epf_w * d(vpf_percent), 0) if d(vpf_percent) > 0 else Decimal("0")
    er_eps = round_half_up(eps_w * PF_EPS_RATE, 0) if is_eps_eligible else Decimal("0")
    er_epf = ee_pf - er_eps
    er_edli = round_half_up(edli_w * PF_EDLI_RATE, 0)
    er_admin = round_half_up(epf_w * PF_ADMIN_RATE, 0)

    return PfBreakdown(
        pf_wage_used=round_half_up(epf_w, 2),
        epf_wage=round_half_up(epf_w, 2),
        eps_wage=round_half_up(eps_w, 2),
        edli_wage=round_half_up(edli_w, 2),
        ee_pf=ee_pf,
        vpf=vpf,
        er_eps=er_eps,
        er_epf=er_epf,
        er_edli=er_edli,
        er_admin=er_admin,
        er_total_ecr=er_eps + er_epf + er_edli + er_admin,
        er_total_excel_13pct=round_half_up(epf_w * PF_ER_TOTAL_RATE, 0),
    )


# ---------------------------------------------------------------------------
# 4. ESI Calculation (Code on Social Security, 2020 — S.O. 6338(E) & 6339(E))
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class EsiBreakdown:
    is_applicable: bool
    esi_wage_earned: Decimal
    ee_esi: Decimal
    er_esi: Decimal


def calculate_esi(
    full_month_code_wages: Decimal | float,
    earned_code_wages: Decimal | float,
    paid_days: Decimal | float,
    is_covered_at_period_start: bool = False,
    is_pwd: bool = False,
    overtime_wages: Decimal | float = Decimal("0"),
    is_monthly_rated: bool = True,
) -> EsiBreakdown:
    """
    - Eligibility ceiling (₹21,000 / ₹25,000 PwD) excludes overtime.
    - Contribution wage base INCLUDES overtime once covered.
    - Low-wage exemption (<= ₹176/day, S.O. 6338(E)) divides monthly-rated wages by 26 (Rule 52).
    """
    ceiling = ESI_CEILING_PWD if is_pwd else ESI_CEILING_GENERAL
    full_w = d(full_month_code_wages)
    contrib_w = d(earned_code_wages) + d(overtime_wages)
    paid = d(paid_days)

    applicable = is_covered_at_period_start or (full_w <= ceiling)
    if not applicable or contrib_w <= 0 or paid <= 0:
        return EsiBreakdown(False, Decimal("0"), Decimal("0"), Decimal("0"))

    divisor = ESI_MONTHLY_RATED_DIVISOR if is_monthly_rated else paid
    avg_daily_wage = contrib_w / divisor
    ee_esi = Decimal("0") if avg_daily_wage <= ESI_DAILY_WAGE_EXEMPTION else round_up_rupee(contrib_w * ESI_EE_RATE)
    er_esi = round_up_rupee(contrib_w * ESI_ER_RATE)
    return EsiBreakdown(True, round_half_up(contrib_w, 2), ee_esi, er_esi)


# ---------------------------------------------------------------------------
# 5. Income Tax & Monthly TDS (Income-tax Act, 2025 — Sec 392 & 397(2))
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class AnnualTaxBreakdown:
    regime: Literal["new", "old"]
    annual_gross: Decimal
    taxable_perquisites: Decimal
    standard_deduction: Decimal
    other_deductions: Decimal
    taxable_income: Decimal
    slab_tax: Decimal
    rebate: Decimal
    marginal_relief_rebate: Decimal
    surcharge: Decimal
    cess: Decimal
    yearly_tax: Decimal


def _new_regime_slab_tax(t: Decimal) -> Decimal:
    slabs = [
        (Decimal("400000"), Decimal("0.00")),
        (Decimal("800000"), Decimal("0.05")),
        (Decimal("1200000"), Decimal("0.10")),
        (Decimal("1600000"), Decimal("0.15")),
        (Decimal("2000000"), Decimal("0.20")),
        (Decimal("2400000"), Decimal("0.25")),
    ]
    tax = Decimal("0")
    prev = Decimal("0")
    for upper, rate in slabs:
        if t <= prev:
            break
        tax += (min(t, upper) - prev) * rate
        prev = upper
    if t > Decimal("2400000"):
        tax += (t - Decimal("2400000")) * Decimal("0.30")
    return tax


def _old_regime_slab_tax(t: Decimal, age: int = 30, is_resident: bool = True) -> Decimal:
    # Senior / Super-Senior basic exemption applies ONLY to Resident individuals
    if is_resident and age >= 80:
        basic_exempt = Decimal("500000")
    elif is_resident and age >= 60:
        basic_exempt = Decimal("300000")
    else:
        basic_exempt = Decimal("250000")

    tax = Decimal("0")
    if t > basic_exempt:
        tax += max(Decimal("0"), min(t, Decimal("500000")) - basic_exempt) * Decimal("0.05")
    if t > Decimal("500000"):
        tax += max(Decimal("0"), min(t, Decimal("1000000")) - Decimal("500000")) * Decimal("0.20")
    if t > Decimal("1000000"):
        tax += (t - Decimal("1000000")) * Decimal("0.30")
    return tax


def _surcharge_with_marginal_relief(
    t: Decimal, base_tax: Decimal, regime: Literal["new", "old"], age: int = 30, is_resident: bool = True
) -> Decimal:
    thresholds = [
        (Decimal("5000000"), Decimal("0.10")),
        (Decimal("10000000"), Decimal("0.15")),
        (Decimal("20000000"), Decimal("0.25")),
    ]
    if regime == "old":
        thresholds.append((Decimal("50000000"), Decimal("0.37")))

    rate = Decimal("0")
    prev_th = Decimal("0")
    prev_rate = Decimal("0")
    for th, r in thresholds:
        if t > th:
            prev_th, prev_rate, rate = th, rate, r
        else:
            break

    if rate == 0:
        return Decimal("0")

    surcharge = base_tax * rate
    tax_fn = _new_regime_slab_tax if regime == "new" else (lambda x: _old_regime_slab_tax(x, age, is_resident))
    max_allowed = tax_fn(prev_th) * (Decimal("1") + prev_rate) + (t - prev_th)
    if base_tax + surcharge > max_allowed:
        surcharge = max(Decimal("0"), max_allowed - base_tax)
    return surcharge


def calculate_annual_income_tax(
    annual_gross_salary: Decimal | float,
    regime: Literal["new", "old"] = "new",
    other_deductions: Decimal | float = Decimal("0"),
    is_resident: bool = True,
    age: int = 30,
    taxable_perquisites: Decimal | float = Decimal("0"),
    employer_retiral_total_annual: Decimal | float = Decimal("0"),
) -> AnnualTaxBreakdown:
    gross = d(annual_gross_salary)
    retiral_excess = max(Decimal("0"), d(employer_retiral_total_annual) - EMPLOYER_RETIRAL_TAX_FREE_CAP)
    total_perqs = d(taxable_perquisites) + retiral_excess
    sd = STD_DEDUCTION_NEW if regime == "new" else STD_DEDUCTION_OLD
    other_d = d(other_deductions)
    taxable = round_half_up(max(Decimal("0"), gross + total_perqs - sd - other_d), -1)

    slab_tax = _new_regime_slab_tax(taxable) if regime == "new" else _old_regime_slab_tax(taxable, age, is_resident)
    rebate = Decimal("0")
    marginal_relief = Decimal("0")

    if is_resident:
        if regime == "new":
            if taxable <= Decimal("1200000"):
                rebate = min(slab_tax, Decimal("60000"))
            else:
                excess = taxable - Decimal("1200000")
                if slab_tax > excess:
                    marginal_relief = slab_tax - excess
        else:
            if taxable <= Decimal("500000"):
                rebate = min(slab_tax, Decimal("12500"))

    tax_after_rebate = max(Decimal("0"), slab_tax - rebate - marginal_relief)
    surcharge = _surcharge_with_marginal_relief(taxable, tax_after_rebate, regime, age, is_resident)
    cess = (tax_after_rebate + surcharge) * CESS_RATE
    yearly_tax = round_half_up(tax_after_rebate + surcharge + cess, -1)

    return AnnualTaxBreakdown(
        regime=regime,
        annual_gross=round_half_up(gross, 2),
        taxable_perquisites=round_half_up(total_perqs, 2),
        standard_deduction=sd,
        other_deductions=other_d,
        taxable_income=taxable,
        slab_tax=round_half_up(slab_tax, 2),
        rebate=round_half_up(rebate, 2),
        marginal_relief_rebate=round_half_up(marginal_relief, 2),
        surcharge=round_half_up(surcharge, 2),
        cess=round_half_up(cess, 2),
        yearly_tax=yearly_tax,
    )


def calculate_monthly_tds(
    yearly_tax: Decimal | float,
    tax_already_deducted_ytd: Decimal | float,
    remaining_months_including_current: int,
    has_valid_pan: bool = True,
    current_month_taxable_gross: Decimal | float = Decimal("0"),
) -> Decimal:
    if remaining_months_including_current <= 0:
        raise ValueError("remaining_months_including_current must be >= 1")
    remaining = max(Decimal("0"), d(yearly_tax) - d(tax_already_deducted_ytd))
    normal_tds = (
        round_half_up(remaining, 0)
        if remaining_months_including_current == 1
        else round_half_up(remaining / Decimal(remaining_months_including_current), 0)
    )
    if not has_valid_pan:
        # Sec 397(2) of Income-tax Act, 2025 (old Sec 206AA): higher of slab rate or 20%
        min_20pct = round_half_up(d(current_month_taxable_gross) * NO_PAN_TDS_MIN_RATE, 0)
        return max(normal_tds, min_20pct)
    return normal_tds


# ---------------------------------------------------------------------------
# 6. Professional Tax — Reference Implementation (Maharashtra)
# ---------------------------------------------------------------------------
def calculate_professional_tax_mh(
    monthly_gross: Decimal | float,
    month_number: int,
    gender: Literal["M", "F", "O"] = "M",
) -> Decimal:
    g = d(monthly_gross)
    if gender == "F" and g <= Decimal("25000"):
        return Decimal("0")
    if g <= Decimal("7500"):
        return Decimal("0")
    if gender != "F" and g <= Decimal("10000"):
        return Decimal("175")
    return Decimal("300") if month_number == 2 else Decimal("200")
```

---

## 4. Corrected Frontend Code (TypeScript / Next.js)

Drop this into `apps/web/src/lib/salary-structure-excel.ts` (verified bit-for-bit against the Python backend):

```ts
export const PF_CEILING_OLD = 15000;
export const PF_CEILING_NEW = 25000;
export const PF_CEILING_CHANGE_ISO = "2026-09-17";

export const ESI_CEILING_GENERAL = 21000;
export const ESI_CEILING_PWD = 25000;
export const ESI_DAILY_WAGE_EXEMPTION = 176;
export const ESI_MONTHLY_RATED_DIVISOR = 26;
export const NO_PAN_TDS_MIN_RATE = 0.2;
export const EMPLOYER_RETIRAL_TAX_FREE_CAP = 750000;

/** Matches Excel ROUND(val, places) — half away from zero */
export function roundHalfUp(val: number, places = 0): number {
  const factor = Math.pow(10, places);
  const scaled = val * factor;
  const eps = Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4;
  return (val >= 0 ? Math.floor(scaled + 0.5 + eps) : Math.ceil(scaled - 0.5 - eps)) / factor;
}

/** Matches ESIC Regulations — round UP to next higher rupee */
export function roundUpRupee(val: number): number {
  const eps = Number.EPSILON * Math.max(1, Math.abs(val)) * 4;
  return Math.ceil(val - eps);
}

export function calendarDaysInPeriod(startIso: string, endIso: string): number {
  const s = Date.parse(startIso + "T00:00:00Z");
  const e = Date.parse(endIso + "T00:00:00Z");
  if (e < s) throw new Error("period_end must be >= period_start");
  return Math.round((e - s) / 86400000) + 1;
}

export function computeCodeWagesSec288(
  basic: number,
  da = 0,
  retaining = 0,
  special = 0,
  excludedAllowances = 0,
) {
  const baseWages = basic + da + retaining + special;
  const totalRemuneration = baseWages + excludedAllowances;
  const addback = Math.max(0, excludedAllowances - totalRemuneration * 0.5);
  return { codeWages: baseWages + addback, addback };
}

export function computeCtcSplit(
  monthlyCtc: number,
  basicPct = 0.6,
  hraPctOfBasic = 0.5,
  telephone = 0,
  employerContrib = 0,
) {
  const basic = roundHalfUp(monthlyCtc * basicPct, 0);
  const hra = roundHalfUp(basic * hraPctOfBasic, 0);
  const tel = roundHalfUp(telephone, 0);
  const erC = roundHalfUp(employerContrib, 0);
  const special = monthlyCtc - basic - hra - erC - tel;
  if (special < 0) throw new Error(`Negative Special Allowance (${special})`);
  const employeeGross = basic + hra + special + tel;
  const { codeWages, addback } = computeCodeWagesSec288(basic, 0, 0, special, hra + tel);
  return {
    monthlyCtc,
    basic,
    hra,
    special,
    telephone: tel,
    employerContrib: erC,
    employeeGross,
    codeWagesFull: codeWages,
    excludedAddback: addback,
  };
}

export function earnedSalary(monthlyFixed: number, paidDays: number, periodDays: number): number {
  return roundHalfUp((monthlyFixed * paidDays) / periodDays, 2);
}

export function pfWageLimitUsed(
  fullPfWage: number,
  periodStartIso: string,
  periodEndIso: string,
  paidDays: number,
  preChangePaidDays?: number,
  postChangePaidDays?: number,
): number {
  const n = calendarDaysInPeriod(periodStartIso, periodEndIso);
  if (periodEndIso < PF_CEILING_CHANGE_ISO) return Math.min((fullPfWage * paidDays) / n, PF_CEILING_OLD);
  if (periodStartIso >= PF_CEILING_CHANGE_ISO) return Math.min((fullPfWage * paidDays) / n, PF_CEILING_NEW);

  const preCal = Math.round(
    (Date.parse(PF_CEILING_CHANGE_ISO + "T00:00:00Z") - Date.parse(periodStartIso + "T00:00:00Z")) / 86400000,
  );
  const postCal = n - preCal;
  const p1 = preChangePaidDays ?? (paidDays * preCal) / n;
  const p2 = postChangePaidDays ?? (paidDays * postCal) / n;
  return (
    Math.min((fullPfWage * p1) / n, (PF_CEILING_OLD * preCal) / n) +
    Math.min((fullPfWage * p2) / n, (PF_CEILING_NEW * postCal) / n)
  );
}

export function calculatePf(
  fullPfWage: number,
  periodStartIso: string,
  periodEndIso: string,
  paidDays: number,
  isEpsEligible = true,
  preChangePaidDays?: number,
  postChangePaidDays?: number,
  opts?: {
    isPfApplicable?: boolean;
    pfRestrictedToCeiling?: boolean;
    isInternationalWorker?: boolean;
    vpfPercent?: number;
  },
) {
  const isPfApplicable = opts?.isPfApplicable ?? true;
  const pfRestrictedToCeiling = opts?.pfRestrictedToCeiling ?? true;
  const isInternationalWorker = opts?.isInternationalWorker ?? false;
  const vpfPercent = opts?.vpfPercent ?? 0;

  if (!isPfApplicable || paidDays <= 0) {
    return {
      pfWageUsed: 0, epfWage: 0, epsWage: 0, edliWage: 0,
      eePf: 0, vpf: 0, erEps: 0, erEpf: 0, erEdli: 0, erAdmin: 0,
      erTotalEcr: 0, erTotalExcel13Pct: 0,
    };
  }

  const n = calendarDaysInPeriod(periodStartIso, periodEndIso);
  const actualEarnedWage = (fullPfWage * paidDays) / n;
  const cappedWage = pfWageLimitUsed(fullPfWage, periodStartIso, periodEndIso, paidDays, preChangePaidDays, postChangePaidDays);

  const epfW = isInternationalWorker || !pfRestrictedToCeiling ? actualEarnedWage : cappedWage;
  const epsW = isEpsEligible ? (isInternationalWorker ? actualEarnedWage : cappedWage) : 0;
  const edliW = cappedWage;

  const eePf = roundHalfUp(epfW * 0.12, 0);
  const vpf = vpfPercent > 0 ? roundHalfUp(epfW * vpfPercent, 0) : 0;
  const erEps = isEpsEligible ? roundHalfUp(epsW * 0.0833, 0) : 0;
  const erEpf = eePf - erEps;
  const erEdli = roundHalfUp(edliW * 0.005, 0);
  const erAdmin = roundHalfUp(epfW * 0.005, 0);
  return {
    pfWageUsed: roundHalfUp(epfW, 2),
    epfWage: roundHalfUp(epfW, 2),
    epsWage: roundHalfUp(epsW, 2),
    edliWage: roundHalfUp(edliW, 2),
    eePf,
    vpf,
    erEps,
    erEpf,
    erEdli,
    erAdmin,
    erTotalEcr: erEps + erEpf + erEdli + erAdmin,
    erTotalExcel13Pct: roundHalfUp(epfW * 0.13, 0),
  };
}

export function calculateEsi(
  fullMonthCodeWages: number,
  earnedCodeWages: number,
  paidDays: number,
  isCoveredAtPeriodStart = false,
  isPwd = false,
  overtimeWages = 0,
  isMonthlyRated = true,
) {
  const ceiling = isPwd ? ESI_CEILING_PWD : ESI_CEILING_GENERAL;
  const applicable = isCoveredAtPeriodStart || fullMonthCodeWages <= ceiling;
  const contribWage = earnedCodeWages + overtimeWages;
  if (!applicable || contribWage <= 0 || paidDays <= 0) {
    return { isApplicable: false, esiWageEarned: 0, eeEsi: 0, erEsi: 0 };
  }
  const divisor = isMonthlyRated ? ESI_MONTHLY_RATED_DIVISOR : paidDays;
  const avgDaily = contribWage / divisor;
  const eeEsi = avgDaily <= ESI_DAILY_WAGE_EXEMPTION ? 0 : roundUpRupee(contribWage * 0.0075);
  const erEsi = roundUpRupee(contribWage * 0.0325);
  return { isApplicable: true, esiWageEarned: roundHalfUp(contribWage, 2), eeEsi, erEsi };
}

function newRegimeSlabTax(t: number): number {
  const slabs: [number, number][] = [
    [400000, 0.0],
    [800000, 0.05],
    [1200000, 0.1],
    [1600000, 0.15],
    [2000000, 0.2],
    [2400000, 0.25],
  ];
  let tax = 0;
  let prev = 0;
  for (const [upper, rate] of slabs) {
    if (t <= prev) break;
    tax += (Math.min(t, upper) - prev) * rate;
    prev = upper;
  }
  if (t > 2400000) tax += (t - 2400000) * 0.3;
  return tax;
}

function oldRegimeSlabTax(t: number, age = 30, isResident = true): number {
  const basicExempt = isResident && age >= 80 ? 500000 : isResident && age >= 60 ? 300000 : 250000;
  let tax = 0;
  if (t > basicExempt) tax += Math.max(0, Math.min(t, 500000) - basicExempt) * 0.05;
  if (t > 500000) tax += Math.max(0, Math.min(t, 1000000) - 500000) * 0.2;
  if (t > 1000000) tax += (t - 1000000) * 0.3;
  return tax;
}

export function calculateAnnualIncomeTax(
  annualGrossSalary: number,
  regime: "new" | "old" = "new",
  otherDeductions = 0,
  isResident = true,
  age = 30,
  taxablePerquisites = 0,
  employerRetiralTotalAnnual = 0,
) {
  const retiralExcess = Math.max(0, employerRetiralTotalAnnual - EMPLOYER_RETIRAL_TAX_FREE_CAP);
  const totalPerqs = taxablePerquisites + retiralExcess;
  const sd = regime === "new" ? 75000 : 50000;
  const taxable = roundHalfUp(Math.max(0, annualGrossSalary + totalPerqs - sd - otherDeductions), -1);
  const slabTax = regime === "new" ? newRegimeSlabTax(taxable) : oldRegimeSlabTax(taxable, age, isResident);
  let rebate = 0;
  let marginalRelief = 0;

  if (isResident) {
    if (regime === "new") {
      if (taxable <= 1200000) {
        rebate = Math.min(slabTax, 60000);
      } else {
        const excess = taxable - 1200000;
        if (slabTax > excess) marginalRelief = slabTax - excess;
      }
    } else if (taxable <= 500000) {
      rebate = Math.min(slabTax, 12500);
    }
  }

  const taxAfterRebate = Math.max(0, slabTax - rebate - marginalRelief);
  const thresholds: [number, number][] = [
    [5000000, 0.1],
    [10000000, 0.15],
    [20000000, 0.25],
    ...(regime === "old" ? ([[50000000, 0.37]] as [number, number][]) : []),
  ];
  let rate = 0, prevTh = 0, prevRate = 0;
  for (const [th, r] of thresholds) {
    if (taxable > th) { prevTh = th; prevRate = rate; rate = r; } else break;
  }
  let surcharge = 0;
  if (rate > 0) {
    surcharge = taxAfterRebate * rate;
    const prevTax = regime === "new" ? newRegimeSlabTax(prevTh) : oldRegimeSlabTax(prevTh, age, isResident);
    const maxAllowed = prevTax * (1 + prevRate) + (taxable - prevTh);
    if (taxAfterRebate + surcharge > maxAllowed) surcharge = Math.max(0, maxAllowed - taxAfterRebate);
  }
  const cess = (taxAfterRebate + surcharge) * 0.04;
  const yearlyTax = roundHalfUp(taxAfterRebate + surcharge + cess, -1);
  return {
    regime,
    taxablePerquisites: roundHalfUp(totalPerqs, 2),
    taxableIncome: taxable,
    slabTax,
    rebate,
    marginalRelief,
    surcharge,
    cess: roundHalfUp(cess, 2),
    yearlyTax,
  };
}

export function calculateMonthlyTds(
  yearlyTax: number,
  taxAlreadyDeductedYtd: number,
  remainingMonthsIncludingCurrent: number,
  hasValidPan = true,
  currentMonthTaxableGross = 0,
): number {
  if (remainingMonthsIncludingCurrent <= 0) throw new Error("remainingMonthsIncludingCurrent must be >= 1");
  const remaining = Math.max(0, yearlyTax - taxAlreadyDeductedYtd);
  const normalTds =
    remainingMonthsIncludingCurrent === 1
      ? roundHalfUp(remaining, 0)
      : roundHalfUp(remaining / remainingMonthsIncludingCurrent, 0);
  if (!hasValidPan) {
    return Math.max(normalTds, roundHalfUp(currentMonthTaxableGross * NO_PAN_TDS_MIN_RATE, 0));
  }
  return normalTds;
}

export function calculateProfessionalTaxMh(monthlyGross: number, monthNumber: number, gender: "M" | "F" | "O" = "M"): number {
  if (gender === "F" && monthlyGross <= 25000) return 0;
  if (monthlyGross <= 7500) return 0;
  if (gender !== "F" && monthlyGross <= 10000) return 175;
  return monthNumber === 2 ? 300 : 200;
}
```

---

## 5. Full System Setup & DB Migration Checklist

### A. Policy Spec Defaults (`payroll_policy_spec.py`)
```python
DEFAULT_PAYROLL_POLICY = {
    "salary_proration_mode": "per_day_x_over_n",
    "period_day_denominator": "all_calendar_days_in_period",
    "pf_mode": "statutory_percent",
    "pf_employee_percent": 0.12,
    "pf_employer_percent": 0.13,          # 8.33% EPS + 3.67% EPF + 0.5% EDLI + 0.5% Admin
    "pf_wage_ceiling": 25000,             # 15000 prior to 2026-09-17
    "pf_ceiling_change_date": "2026-09-17",
    "pf_on_lop": "percentage_of_pf_wage",
    "enforce_code_50pct_wage_rule": True,
    "esi_ceiling_general": 21000,
    "esi_ceiling_pwd": 25000,
    "esi_employee_percent": 0.0075,
    "esi_employer_percent": 0.0325,
    "esi_enforce_contribution_period_lock": True,
    "esi_monthly_rated_divisor": 26,
    "net_pay_formula": "gross_minus_all_ee_deductions",
    "default_tax_regime": "new",
    "standard_deduction_new": 75000,
    "standard_deduction_old": 50000,
    "no_pan_tds_min_rate": 0.20,
}
```

### B. Fix Stale Company DB Policy Rows (Single Source of Truth)
Instead of overriding stale DB values on the frontend, migrate active company policies explicitly (adjust table/column names to your schema):
```sql
UPDATE pay_payroll_policy
SET
  period_day_denominator = 'all_calendar_days_in_period',
  salary_proration_mode  = 'per_day_x_over_n',
  pf_mode                = 'statutory_percent',
  pf_employee_percent    = 0.12,
  pf_employer_percent    = 0.13,
  pf_wage_ceiling        = 25000,
  pf_on_lop              = 'percentage_of_pf_wage',
  net_pay_formula        = 'gross_minus_all_ee_deductions',
  updated_at             = NOW()
WHERE is_active = TRUE;
```

### C. Required Employee Master Fields (DB Schema Check)
Ensure your employee payroll profile table stores:
- **Personal & Form V Wage Slip:** `father_mother_spouse_name`, `date_of_birth` (age for Old Regime senior slabs & EPS age-58 cutoff), `gender` (for state PT exemptions), `doj`, `dol`
- **Statutory & Banking IDs:** `pan`, `pan_status` (`'valid_operative'` | `'inoperative'` | `'missing'` — triggers 20% TDS u/s 397(2)), `uan`, `esic_ip_number`, `bank_account_no`, `ifsc_code`, `work_state` (for PT & LWF)
- **EPF / EPS / VPF Flags:** `is_pf_applicable`, `pf_restricted_to_ceiling` (actuals vs ₹25k cap), `is_eps_eligible`, `is_international_worker`, `vpf_percent`
- **ESI Flags:** `is_pwd` (enables ₹25,000 ESI ceiling), `esi_covered_period_start` (boolean/date), `esi_contribution_period` (`'APR_SEP'` | `'OCT_MAR'`), `is_monthly_rated` (for ÷26 daily wage rule)
- **Tax & LWF:** `is_resident`, `tax_regime` (`'new'` | `'old'`), `prev_employer_taxable_income`, `prev_employer_tds_deducted`, `taxable_perquisites_annual`, `employer_nps_annual`, `lwf_applicable`

---

## 6. Pytest Verification Suite (`test_excel_statutory_math.py`)

```python
from datetime import date
from decimal import Decimal
from apps.api.src.modules.payroll.domain.excel_statutory_math import (
    calculate_annual_income_tax,
    calculate_esi,
    calculate_monthly_tds,
    calculate_pf,
    calculate_professional_tax_mh,
    compute_code_wages_sec2_88,
    compute_ctc_split,
    earned_salary,
)


def test_anil_dec_2026():
    split = compute_ctc_split(30000)
    assert (split.basic, split.hra, split.special, split.code_wages_full) == (18000, 9000, 3000, 21000)
    earned = earned_salary(30000, Decimal("29.5"), 31)
    pf = calculate_pf(split.code_wages_full, date(2026, 12, 1), date(2026, 12, 31), Decimal("29.5"))
    assert earned == Decimal("28548.39")
    assert (pf.pf_wage_used, pf.ee_pf, pf.er_total_excel_13pct) == (Decimal("19983.87"), 2398, 2598)
    assert earned - pf.ee_pf == Decimal("26150.39")


def test_anil_sep_2026_transition():
    pf = calculate_pf(21000, date(2026, 9, 1), date(2026, 9, 30), 30)
    assert (pf.pf_wage_used, pf.ee_pf) == (Decimal("17800.00"), 2136)


def test_kapil_dec_2026():
    assert earned_salary(25000, 30, 31) == Decimal("24193.55")
    pf = calculate_pf(17500, date(2026, 12, 1), date(2026, 12, 31), 30)
    assert (pf.pf_wage_used, pf.ee_pf, pf.er_total_excel_13pct) == (Decimal("16935.48"), 2032, 2202)


def test_navin_pf_and_tax():
    pf = calculate_pf(137000, date(2026, 12, 1), date(2026, 12, 31), Decimal("29.5"))
    assert (pf.pf_wage_used, pf.ee_pf, pf.er_eps, pf.er_epf, pf.er_edli, pf.er_admin) == (
        Decimal("25000.00"), 3000, 2083, 917, 125, 125
    )
    annual = (
        earned_salary(197000, 21, 31)
        + Decimal("197000") * 3
        + earned_salary(197000, Decimal("29.5"), 31)
        + Decimal("197000") * 3
    )
    tax = calculate_annual_income_tax(annual, regime="new")
    assert (tax.taxable_income, tax.yearly_tax) == (Decimal("1427920"), Decimal("97960"))
    assert calculate_monthly_tds(tax.yearly_tax, 26955, 3) == Decimal("23668")


def test_income_tax_rebate_marginal_relief_and_upper_slabs():
    assert calculate_annual_income_tax(1275000, regime="new").yearly_tax == 0
    assert calculate_annual_income_tax(1295000, regime="new").yearly_tax == Decimal("20800")
    assert calculate_annual_income_tax(2575000, regime="new").yearly_tax == Decimal("343200")


def test_esi_lockin_and_ceil_rounding():
    esi = calculate_esi(23000, 23000, 30, is_covered_at_period_start=True)
    assert (esi.is_applicable, esi.ee_esi, esi.er_esi) == (True, 173, 748)


def test_code_50_percent_wage_rule():
    wages, addback = compute_code_wages_sec2_88(
        basic=Decimal("30000"),
        special=Decimal("10000"),
        excluded_allowances=Decimal("60000"),
        uncapped_exclusions=Decimal("15000"),  # Gratuity/ex-gratia never added back
    )
    assert (wages, addback) == (50000, 10000)


def test_pf_uncapped_vpf_and_eps_split():
    # Uncapped EPF on ₹50,000 actual wage: EPS & EDLI remain capped at ₹25,000
    pf = calculate_pf(
        50000, date(2026, 12, 1), date(2026, 12, 31), 31,
        pf_restricted_to_ceiling=False, vpf_percent=Decimal("0.05"),
    )
    assert (pf.epf_wage, pf.eps_wage, pf.edli_wage) == (Decimal("50000.00"), Decimal("25000.00"), Decimal("25000.00"))
    assert (pf.ee_pf, pf.vpf, pf.er_eps, pf.er_epf, pf.er_edli) == (6000, 2500, 2083, 3917, 125)


def test_esi_overtime_and_rule52_26day_exemption():
    # Eligible (20,000 <= 21,000 ignoring overtime), contribution includes 4,000 overtime -> 24,000
    esi = calculate_esi(20000, 20000, 30, overtime_wages=4000)
    assert (esi.is_applicable, esi.esi_wage_earned, esi.ee_esi, esi.er_esi) == (True, Decimal("24000.00"), 180, 780)
    # Monthly-rated ₹4,800: 4800 / 26 = ₹184.62 > ₹176 -> NOT exempt (old /30 bug would wrongly exempt)
    esi_low = calculate_esi(4800, 4800, 30, is_monthly_rated=True)
    assert (esi_low.ee_esi, esi_low.er_esi) == (36, 156)


def test_non_resident_old_regime_and_no_pan_tds():
    # Non-resident aged 65 gets ₹2.5L basic exemption (not ₹3L) and no rebate
    nr_tax = calculate_annual_income_tax(550000, regime="old", is_resident=False, age=65)
    assert (nr_tax.taxable_income, nr_tax.slab_tax, nr_tax.rebate, nr_tax.yearly_tax) == (
        Decimal("500000"), Decimal("12500.00"), Decimal("0.00"), Decimal("13000")
    )
    # Missing/inoperative PAN -> 20% minimum TDS u/s 397(2)
    assert calculate_monthly_tds(0, 0, 12, has_valid_pan=False, current_month_taxable_gross=100000) == Decimal("20000")


def test_employer_retiral_7_5_lakh_perquisite_cap_and_mh_pt():
    # Employer retiral ₹8,50,000 -> ₹1,00,000 excess added as taxable perquisite
    tax = calculate_annual_income_tax(2000000, regime="new", employer_retiral_total_annual=850000)
    assert (tax.taxable_perquisites, tax.taxable_income) == (Decimal("100000.00"), Decimal("2025000"))
    # Maharashtra PT: women <= 25,000 exempt, Feb = 300
    assert calculate_professional_tax_mh(25000, 12, gender="F") == Decimal("0")
    assert calculate_professional_tax_mh(30000, 2, gender="F") == Decimal("300")
```
