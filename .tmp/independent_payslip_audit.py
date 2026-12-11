"""Independent Dec 2026 statutory audit for Nisha + Swati (read-only math)."""
from __future__ import annotations

import json
from dataclasses import dataclass, asdict
from decimal import Decimal, ROUND_HALF_UP


def D(x) -> Decimal:
    return Decimal(str(x))


def r0(x: Decimal) -> int:
    return int(x.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def r2(x: Decimal) -> Decimal:
    return x.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def new_regime_tax(taxable: Decimal) -> int:
    """FY 2026-27 new regime + 4% cess. Rebate sec 156 if taxable <= 12L."""
    bands = [
        (D(400000), D("0")),
        (D(400000), D("0.05")),
        (D(400000), D("0.10")),
        (D(400000), D("0.15")),
        (D(400000), D("0.20")),
        (D(400000), D("0.25")),
        (None, D("0.30")),
    ]
    rem = max(D(0), taxable)
    tax = D(0)
    for width, rate in bands:
        if rem <= 0:
            break
        chunk = rem if width is None else min(rem, width)
        tax += chunk * rate
        rem -= chunk
    if taxable <= D(1200000):
        tax = D(0)  # rebate up to 60k covers slab tax at 12L
    # marginal relief omitted unless just above 12L
    cess = tax * D("0.04")
    return r0(tax + cess)


def pf_components(full_basic: Decimal, full_special: Decimal, paid: Decimal, period: Decimal):
    full_wage = full_basic + full_special
    ceiling = D(25000)
    # After Sep 2026: wage for PF = min(full_wage, ceiling); if earned code wages still > ceiling, EE stays 12% of ceiling
    earned_bs = (full_basic + full_special) * paid / period
    # Statutory common approach used by slip: if earned BS > ceiling, contribute on ceiling
    pf_wage = min(ceiling, full_wage)
    # When LOP but earned BS still above ceiling, EE PF remains round(ceiling*12%)
    if earned_bs + D("0.01") >= ceiling:
        ee = r0(ceiling * D("0.12"))
        eps = r0(ceiling * D("0.0833"))
        epf = ee - eps
        edli = r0(ceiling * D("0.005"))
        admin = r0(ceiling * D("0.005"))
    else:
        # prorate ceiling by paid/period
        w = ceiling * paid / period
        ee = r0(w * D("0.12"))
        eps = r0(w * D("0.0833"))
        epf = ee - eps
        edli = r0(w * D("0.005"))
        admin = r0(w * D("0.005"))
    return {
        "pf_wage_basis": float(min(ceiling, earned_bs) if earned_bs < ceiling else ceiling),
        "ee": ee,
        "eps": eps,
        "epf": epf,
        "edli": edli,
        "admin": admin,
        "er_12": ee,
    }


@dataclass
class Finding:
    employee: str
    calc: str
    system: str
    expected: str
    diff: str
    reason: str
    severity: str


def audit_nisha() -> list[Finding]:
    name = "Nisha Lingappa Chowta"
    # Structure (DB)
    b, h, s = D(138000), D(69000), D(20000)
    er_struct = D(3000)
    full_emp = b + h + s  # 227000
    full_ctc = full_emp + er_struct  # 230000
    period, paid, lop = D(30), D("15.5"), D("14.5")
    factor = paid / period

    # System values from PSL-000112
    sys = {
        "basic": 71300,
        "hra": 35650,
        "special": 10333,
        "gross": 117283,
        "ee_pf": 3000,
        "edli": 125,
        "admin": 125,
        "total_ded": 3000,
        "net": 114283,
        "ctc_m": 120283,
        "eps": 2083,
        "epf": 917,
        "er_total": 3000,
        "er_contrib": 3000,
        "ytd_earn": 117283,
        "ytd_ded": 3000,
        "ytd_net": 114283,
        "ytd_tds": 88863,
        "proj_earn": 2614272,
        "taxable": 2539272,
        "annual_tax": 355450,
        "pt": None,
        "basic_y": 1656000,
        "hra_y": 828000,
        "special_y": 239988,
        "gross_y": 2723988,
        "total_ded_y": 69672,
    }

    exp_basic = r0(b * factor)
    exp_hra = r0(h * factor)
    exp_sp = r0(s * factor)
    exp_gross = exp_basic + exp_hra + exp_sp
    pf = pf_components(b, s, paid, period)
    exp_net = exp_gross - pf["ee"]  # no TDS in system net
    exp_ctc_m = exp_gross + pf["er_12"]

    findings: list[Finding] = []

    def add(calc, system, expected, reason, sev, diff=None):
        if diff is None:
            try:
                diff = str(int(system) - int(expected)) if str(system).replace("-", "").isdigit() and str(expected).replace("-", "").isdigit() else f"{system} vs {expected}"
            except Exception:
                diff = f"{system} vs {expected}"
        findings.append(
            Finding(name, calc, str(system), str(expected), str(diff), reason, sev)
        )

    # Earnings
    for label, sv, ev in [
        ("Basic (LOP-prorated)", sys["basic"], exp_basic),
        ("HRA (LOP-prorated)", sys["hra"], exp_hra),
        ("Special Allowance (LOP-prorated)", sys["special"], exp_sp),
        ("Total Earnings (A)", sys["gross"], exp_gross),
    ]:
        ok = sv == ev
        if not ok:
            add(label, sv, ev, "Component ≠ structure × pay_days/period_days", "Critical")
        else:
            add(label, sv, ev, "Matches structure × 15.5/30", "OK" if False else "Low")  # filter OK later

    # Filter: only keep non-OK and intentional issues
    findings = [f for f in findings if f.severity != "Low" or "Matches" not in f.reason]

    # Re-add only mismatches and real issues
    findings.clear()

    def chk(calc, system, expected, reason_bad, sev, reason_ok="OK"):
        if str(system) != str(expected):
            try:
                d = int(system) - int(expected)
            except Exception:
                d = f"{system} vs {expected}"
            findings.append(Finding(name, calc, str(system), str(expected), str(d), reason_bad, sev))

    chk("Basic", sys["basic"], exp_basic, "Proration mismatch vs structure", "Critical")
    chk("HRA", sys["hra"], exp_hra, "Proration mismatch vs structure", "Critical")
    chk("Special Allowance", sys["special"], exp_sp, "Proration mismatch vs structure", "Critical")
    chk("Total Earnings (A)", sys["gross"], exp_gross, "Sum mismatch", "Critical")
    chk("Employee PF", sys["ee_pf"], pf["ee"], "PF ceiling/proration rule mismatch", "High")
    chk("EPS Employer (8.33%)", sys["eps"], pf["eps"], "EPS mismatch", "Medium")
    chk("EPF Employer (3.67%)", sys["epf"], pf["epf"], "EPF mismatch", "Medium")
    chk("EDLI (0.5%) display", sys["edli"], pf["edli"], "EDLI mismatch", "Low")
    chk("PF Admin (0.5%) display", sys["admin"], pf["admin"], "Admin mismatch", "Low")
    chk("Total Deductions (B)", sys["total_ded"], pf["ee"], "Should equal employee deductions only (EE PF); EDLI/Admin excluded from total is correct IF net ignores them", "Low")
    chk("Net Payable (gross - EE PF only)", sys["net"], exp_net, "Net math vs earnings-EE PF", "Critical")
    chk("Monthly CTC (earned + ER 12%)", sys["ctc_m"], exp_ctc_m, "CTC month mismatch", "Medium")

    # Yearly full-month
    chk("Basic Yearly (full-month ×12)", sys["basic_y"], int(b * 12), "Yearly should be full-month basic×12", "Low")
    chk("Special Yearly (full-month ×12)", sys["special_y"], int(s * 12), "Special yearly drifted by rounding of LOP inverse", "Low")

    # Employer not deducted
    if sys["net"] == sys["gross"] - sys["ee_pf"] and sys["total_ded"] == sys["ee_pf"]:
        findings.append(
            Finding(
                name,
                "Employer EDLI/Admin not taken from salary",
                f"Net={sys['net']}; TotalDed={sys['total_ded']}",
                "Net = Gross − EE PF only",
                "0",
                "Correct: EDLI/Admin shown but not in Total Deduction / Net",
                "Info",
            )
        )

    # PT Maharashtra woman > 25k earned
    chk(
        "Professional Tax (Maharashtra, woman, Dec)",
        "— / nil",
        "200",
        "MH PT: women earning > ₹25,000/month owe ₹200 (₹300 in Feb). Location on slip is Maharashtra.",
        "High",
    )

    # YTD
    # FY 26-27 Apr–Dec = 9 months; only Dec present
    chk(
        "YTD Total Earnings (Apr–Dec)",
        sys["ytd_earn"],
        "Sum of posted Apr–Dec slips (not Dec only)",
        f"System={sys['ytd_earn']} equals Dec only; prior FY months missing from YTD pool",
        "Critical",
    )
    chk(
        "YTD TDS vs month deductions",
        f"YTD TDS={sys['ytd_tds']}; month TDS line=absent; Net excludes TDS",
        "If TDS 88863 applies for Dec it must appear in Deductions (B) and reduce Net",
        "TDS appears in YTD/Tax Summary but is not deducted in this month's Net Payable",
        "Critical",
    )

    # Tax check
    std = D(75000)
    taxable = D(sys["proj_earn"]) - std
    exp_tax = new_regime_tax(taxable)
    chk("Taxable Income", sys["taxable"], int(taxable), "taxable ≠ projected gross − 75,000", "High")
    # allow ±5 on tax
    if abs(sys["annual_tax"] - exp_tax) > 5:
        chk("Estimated Annual Tax (+4% cess)", sys["annual_tax"], exp_tax, "Slab/cess mismatch", "High")

    # Projection inventing months
    findings.append(
        Finding(
            name,
            "Annual Projection Earnings",
            str(sys["proj_earn"]),
            "YTD actuals + full-month × remaining only (do not invent unpaid Apr–Nov at full CTC unless slips exist)",
            str(sys["proj_earn"] - (sys["gross"] + int(full_emp) * 3)),
            "Projection ≈ Dec earned + 11 × full-month 227000 → fabricates 8 missing months as paid",
            "High",
        )
    )

    return findings


def audit_swati() -> list[Finding]:
    name = "Swati Katyal Dimri"
    # DB structure
    b, h, s = D(120000), D(60000), D(18200)
    full_emp = b + h + s  # 198200
    period, paid, lop = D(30), D("23.5"), D("6.5")
    factor = paid / period
    exp_basic = r0(b * factor)  # 94000
    exp_hra = r0(h * factor)
    exp_sp = r0(s * factor)
    exp_gross = exp_basic + exp_hra + exp_sp

    sys = {
        "basic": 94000,
        "hra": 47000,
        "special": 14257,
        "gross": 155257,
        "ee_pf": 3000,
        "total_ded": 3000,
        "net": 152257,
        "ctc_m": 158257,
        "eps": 2083,
        "epf": 917,
        "edli": 125,
        "admin": 125,
        "er": 3000,
        "ytd_earn": 155257,
        "ytd_ded": 3000,
        "ytd_net": 152257,
        "ytd_tds": 26038,
        "proj_earn": 1542657,
        "taxable": 1467657,
        "annual_tax": 104150,
        "basic_y": 1440000,
        "gross_y": 2378400,
        "total_ded_y": 45960,
        "db_er_struct": 1800,
    }
    pf = pf_components(b, s, paid, period)
    findings: list[Finding] = []

    def chk(calc, system, expected, reason_bad, sev):
        if str(system) != str(expected):
            try:
                d = int(float(str(system).replace(",", ""))) - int(float(str(expected).replace(",", "")))
            except Exception:
                d = f"{system} vs {expected}"
            findings.append(Finding(name, calc, str(system), str(expected), str(d), reason_bad, sev))

    chk("Basic", sys["basic"], exp_basic, "≠ structure×23.5/30", "Critical")
    chk("HRA", sys["hra"], exp_hra, "≠ structure×23.5/30", "Critical")
    chk("Special Allowance", sys["special"], exp_sp, "≠ structure×23.5/30", "Critical")
    chk("Total Earnings (A)", sys["gross"], exp_gross, "Sum mismatch", "Critical")
    chk("Employee PF", sys["ee_pf"], pf["ee"], "PF rule mismatch", "High")
    chk("EPS", sys["eps"], pf["eps"], "EPS mismatch", "Medium")
    chk("Net Payable", sys["net"], exp_gross - pf["ee"], "Net ≠ gross−EE PF", "Critical")
    chk("Monthly CTC", sys["ctc_m"], exp_gross + pf["er_12"], "CTC mismatch", "Medium")
    chk("Basic Yearly", sys["basic_y"], int(b * 12), "Yearly full-month basic×12", "Low")
    chk("Gross Yearly", sys["gross_y"], int(full_emp * 12), "Yearly full employee gross×12", "Low")

    # Structure employer 1800 vs slip 3000
    findings.append(
        Finding(
            name,
            "Employer PF vs assigned structure employer_contribution",
            f"Slip ER={sys['er']}",
            f"DB structure employer_contribution={sys['db_er_struct']} (stale 15k-era); statutory Dec-2026 ER 12% of ₹25k ceiling={pf['er_12']}",
            str(sys["er"] - sys["db_er_struct"]),
            "Structure master still stores ₹1,800 while slip correctly uses ₹25k ceiling → ₹3,000. Master out of sync.",
            "Medium",
        )
    )

    # PT Delhi
    findings.append(
        Finding(
            name,
            "Professional Tax (Delhi)",
            "— / nil",
            "nil",
            "0",
            "Delhi does not levy professional tax — blank is correct",
            "Info",
        )
    )

    # YTD / TDS
    findings.append(
        Finding(
            name,
            "YTD Total Earnings (Aug–Dec)",
            str(sys["ytd_earn"]),
            "Sum of Aug–Dec posted slips",
            "Dec-only",
            "Joined 10 Aug 2026 but YTD equals December only — prior months missing/not aggregated",
            "Critical",
        )
    )
    findings.append(
        Finding(
            name,
            "TDS in Net Payable",
            f"YTD TDS={sys['ytd_tds']}; Deductions(B) has no Income Tax line; Net={sys['net']}",
            "Dec TDS (if due) must be in Deductions(B) and reduce Net",
            str(sys["ytd_tds"]),
            "Tax summary computes TDS but payroll net ignores it — employee under-deducted vs tax engine",
            "Critical",
        )
    )

    taxable = D(sys["proj_earn"]) - D(75000)
    exp_tax = new_regime_tax(taxable)
    if abs(sys["annual_tax"] - exp_tax) > 10:
        findings.append(
            Finding(
                name,
                "Estimated Annual Tax",
                str(sys["annual_tax"]),
                str(exp_tax),
                str(sys["annual_tax"] - exp_tax),
                "New-regime slab + 4% cess variance",
                "Medium",
            )
        )
    else:
        findings.append(
            Finding(
                name,
                "Estimated Annual Tax (slab+cess)",
                str(sys["annual_tax"]),
                str(exp_tax),
                str(sys["annual_tax"] - exp_tax),
                "Within rounding of independent new-regime + 4% cess",
                "Info",
            )
        )

    findings.append(
        Finding(
            name,
            "Annual Projection Earnings",
            str(sys["proj_earn"]),
            f"Dec earned + full-month×3 remaining = {exp_gross + int(full_emp)*3} if no missing; system includes ~4 missing months at full rate",
            str(sys["proj_earn"] - (exp_gross + int(full_emp) * 3)),
            "Projection fills Aug–Nov gaps at full CTC — inflates annual gross/TDS when slips absent",
            "High",
        )
    )

    # Employer not from salary
    findings.append(
        Finding(
            name,
            "Employer contributions vs employee deductions",
            f"TotalDed={sys['total_ded']}; Net=Gross-3000",
            "EDLI/Admin not in employee total",
            "0",
            "Correct behaviour for employer charges",
            "Info",
        )
    )

    # Deduction yearly inconsistency
    findings.append(
        Finding(
            name,
            "Total Deductions Yearly column",
            str(sys["total_ded_y"]),
            "3000×12=36000 (employee recurring only)",
            str(sys["total_ded_y"] - 36000),
            "Yearly total deductions ≠ 12× monthly employee total — column math inconsistent",
            "Medium",
        )
    )

    return findings


def main() -> None:
    all_f = audit_nisha() + audit_swati()
    # drop Info from "errors" list but keep in full
    errors = [f for f in all_f if f.severity in {"Critical", "High", "Medium", "Low"}]
    out = {
        "assumptions": {
            "pf_ceiling": 25000,
            "pf_ceiling_effective": "2026-09-17 S.O. 5109(E)",
            "new_regime_std_deduction": 75000,
            "cess": "4%",
            "rebate": "Sec 156 up to 60k when taxable income <= 12L",
            "nisha_structure": "DB SS-CDPL5298 basic 138000 hra 69000 special 20000 er 3000",
            "swati_structure": "DB SS-CDPL5379 basic 120000 hra 60000 special 18200 er 1800 (stale)",
            "sources": ["PSL-000112.pdf", "PSL-000107.pdf", "payroll.pay_salary_structure"],
            "fleet_note": "payroll.pay_payslip count=0 in DB; fleet limited to available PDFs + pattern check",
        },
        "findings": [asdict(f) for f in all_f],
        "errors_only": [asdict(f) for f in errors],
        "nisha_expected_snapshot": {
            "factor": "15.5/30",
            "gross": 117283,
            "ee_pf": 3000,
            "net_without_tds_pt": 114283,
            "pt_mh": 200,
            "net_with_pt_no_tds": 114083,
        },
        "swati_expected_snapshot": {
            "factor": "23.5/30",
            "gross": 155257,
            "ee_pf": 3000,
            "net_without_tds": 152257,
            "pt_delhi": 0,
        },
    }
    path = __file__.replace("independent_payslip_audit.py", "independent_payslip_audit_out.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)
    print(json.dumps(out, indent=2)[:12000])


if __name__ == "__main__":
    main()
