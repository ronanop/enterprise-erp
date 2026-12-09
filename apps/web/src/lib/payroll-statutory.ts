/** India payroll statutory math (FY 2026-27) — mirrored from backend excel_statutory_math. */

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

