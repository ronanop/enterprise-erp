"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatApiError } from "@/services/api-client";
import { useRouter } from "next/navigation";
import { Loader2, Pencil } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SetupField, SetupInput } from "@/components/hr/setup/setup-drawer";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { cn } from "@/lib/utils";
import {
  EXCEL_DEFAULTS,
  computeCtcSplit,
  computePayablePreview,
  amountsFromSplit,
  suggestEmployerContributionFromCtc,
} from "@/lib/salary-structure-excel";
import { formatInr } from "@/services/payroll-service";
import {
  getCachedPayrollPfPolicy,
  loadResolvedPayrollPfPolicy,
  type PayrollPfPolicy,
} from "@/lib/payroll-pf-policy";
import {
  createStructure,
  getSalaryStructure,
  updateStructure,
} from "@/services/payroll-management-service";
import type { SalaryStructure } from "@/types/payroll-management";

const LIST_HREF = "/hr/payroll?section=salary-structure";

function pctToFraction(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n / 100;
}

function fractionToPct(value: number | undefined, fallback: number): string {
  const n = value ?? fallback;
  const pct = n * 100;
  return Number.isInteger(pct) ? String(pct) : String(Number(pct.toFixed(4)));
}

export function SalaryStructureFormPage({
  structureId,
  readOnly = false,
}: {
  structureId?: string;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const isNew = !structureId;
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState<"draft" | "active" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<SalaryStructure | null>(null);

  const [name, setName] = useState(isNew ? "India Standard" : "");
  const [code, setCode] = useState("");
  const [grossCtc, setGrossCtc] = useState(isNew ? "18000" : "");
  const [basicPct, setBasicPct] = useState("60");
  const [hraPct, setHraPct] = useState("50");
  const [telephone, setTelephone] = useState("0");
  const [employer, setEmployer] = useState("0");
  /** When true, employer CTC bucket = statutory PF 13% (auto). */
  const [autoEmployerPf, setAutoEmployerPf] = useState(isNew);
  const [edli, setEdli] = useState("0");
  const [esiPct, setEsiPct] = useState("0.75");
  const [esiCeiling, setEsiCeiling] = useState("21000");
  const [totalDays, setTotalDays] = useState("30");
  const [payableDays, setPayableDays] = useState("30");
  const [pfPolicy, setPfPolicy] = useState<PayrollPfPolicy>(() => getCachedPayrollPfPolicy());

  const applyRow = useCallback((row: SalaryStructure) => {
    setExisting(row);
    setName(row.name);
    setCode(row.code ?? "");
    const gross = row.grossCtc && row.grossCtc > 0 ? row.grossCtc : row.ctcAmount || 0;
    setGrossCtc(String(gross));
    setBasicPct(fractionToPct(row.basicPercent, EXCEL_DEFAULTS.basicPercent));
    setHraPct(fractionToPct(row.hraPercentOfBasic, EXCEL_DEFAULTS.hraPercentOfBasic));
    setTelephone(String(row.telephoneAllowance ?? 0));
    setEmployer(String(row.employerContribution ?? 0));
    // Existing templates keep stored employer amount unless user turns auto on.
    setAutoEmployerPf(false);
    setEdli(String(row.edliAdminAmount ?? EXCEL_DEFAULTS.edliAdminAmount));
    setEsiPct(fractionToPct(row.esiPercent, EXCEL_DEFAULTS.esiPercent));
    setEsiCeiling(String(row.esiMonthlyCeiling ?? EXCEL_DEFAULTS.esiMonthlyCeiling));
    setError(null);
  }, []);

  useEffect(() => {
    if (!structureId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setExisting(null);
    setName("");
    setCode("");
    setGrossCtc("");
    void getSalaryStructure(structureId)
      .then((row) => {
        if (cancelled) return;
        if (!row) {
          setError("Salary structure not found.");
          return;
        }
        applyRow(row);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(formatApiError(err, "Couldn't load this salary structure. Refresh the page."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [structureId, applyRow]);

  useEffect(() => {
    void loadResolvedPayrollPfPolicy().then(setPfPolicy);
  }, []);

  const suggestedEmployer = useMemo(
    () =>
      suggestEmployerContributionFromCtc({
        grossCtc: Number(grossCtc) || 0,
        basicPercent: pctToFraction(basicPct),
        hraPercentOfBasic: pctToFraction(hraPct),
        telephoneAllowance: Number(telephone) || 0,
      }),
    [grossCtc, basicPct, hraPct, telephone],
  );

  useEffect(() => {
    if (!autoEmployerPf) return;
    setEmployer(String(suggestedEmployer));
  }, [autoEmployerPf, suggestedEmployer]);

  const split = useMemo(
    () =>
      computeCtcSplit({
        grossCtc: Number(grossCtc) || 0,
        basicPercent: pctToFraction(basicPct),
        hraPercentOfBasic: pctToFraction(hraPct),
        telephoneAllowance: Number(telephone) || 0,
        employerContribution: autoEmployerPf
          ? suggestedEmployer
          : Number(employer) || 0,
      }),
    [grossCtc, basicPct, hraPct, telephone, employer, autoEmployerPf, suggestedEmployer],
  );

  const preview = useMemo(() => {
    const days = Number(totalDays) || 30;
    const payable = Number(payableDays) || 0;
    return computePayablePreview(split, {
      pfPercent: EXCEL_DEFAULTS.pfPercent,
      pfWageCeiling:
        Number(pfPolicy.pf_wage_ceiling) > 0
          ? pfPolicy.pf_wage_ceiling
          : EXCEL_DEFAULTS.pfWageCeiling,
      edliAdminAmount: Number(edli) || 0,
      esiPercent: pctToFraction(esiPct),
      esiEmployerPercent: EXCEL_DEFAULTS.esiEmployerPercent,
      esiMonthlyCeiling: Number(esiCeiling) || EXCEL_DEFAULTS.esiMonthlyCeiling,
      totalDays: days,
      payableDays: payable,
      advanceArrear: 0,
    });
  }, [split, pfPolicy.pf_wage_ceiling, edli, esiPct, esiCeiling, totalDays, payableDays]);

  function toInput(status: "draft" | "active"): Omit<SalaryStructure, "id" | "createdAt"> {
    return {
      ...amountsFromSplit(split),
      name: name.trim(),
      code: code.trim() || existing?.code,
      status,
      effectiveFrom: existing?.effectiveFrom,
      basicPercent: pctToFraction(basicPct),
      hraPercentOfBasic: pctToFraction(hraPct),
      pfPercent: EXCEL_DEFAULTS.pfPercent,
      pfWageCeiling: pfPolicy.pf_wage_ceiling || EXCEL_DEFAULTS.pfWageCeiling,
      pfFixedCeiling: EXCEL_DEFAULTS.pfFixedCeiling,
      edliAdminAmount: Number(edli) || EXCEL_DEFAULTS.edliAdminAmount,
      esiPercent: pctToFraction(esiPct),
      esiMonthlyCeiling: Number(esiCeiling) || EXCEL_DEFAULTS.esiMonthlyCeiling,
    };
  }

  async function save(status: "draft" | "active") {
    if (!name.trim() || split.monthlyCtc <= 0) {
      toast("Enter a name and Gross CTC greater than 0", "error");
      return;
    }
    setSaving(status);
    setError(null);
    try {
      const input = toInput(status);
      if (structureId) {
        await updateStructure(structureId, input);
        toast(status === "active" ? "Structure saved and activated" : "Draft saved");
      } else {
        await createStructure(input);
        toast(status === "active" ? "Structure created" : "Draft created");
      }
      router.push(LIST_HREF);
      router.refresh();
    } catch (err) {
      const message = formatApiError(err, "Couldn't save. Try again.");
      setError(message);
      toast(message, "error");
    } finally {
      setSaving(null);
    }
  }

  const specialNegative = split.specialAllowance < 0;
  const busy = saving !== null;

  if (loading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Loading salary structure…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SetupToastHost />
      <PageHeader
        title={isNew ? "Create salary structure" : readOnly ? "View salary structure" : "Edit salary structure"}
        description={
          readOnly
            ? "Read-only CTC template. Use Edit to change Gross CTC and formulas."
            : "Enter Monthly / Gross CTC only — Basic, HRA, Special, Employee PF and Employer PF (12%, Excel MIN 3000) auto-calculate. EDLI/Admin show on slip as info only (not in CTC / not in net)."
        }
        backHref={LIST_HREF}
        backLabel="Salary structure"
      />

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (readOnly) return;
          void save("active");
        }}
      >
        <fieldset disabled={readOnly} className="space-y-4 border-0 p-0">
        <section className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-foreground">Template</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SetupField label="Structure name" required>
              <SetupInput
                id="structure-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </SetupField>
            <SetupField label="Code" hint="Optional. Auto-generated if blank.">
              <SetupInput
                id="structure-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="SS-STD"
              />
            </SetupField>
            <SetupField label="Gross CTC (monthly)" required hint="Excel G — Monthly CTC = Gross CTC">
              <SetupInput
                id="gross-ctc"
                type="number"
                min={0}
                step={100}
                value={grossCtc}
                onChange={(e) => setGrossCtc(e.target.value)}
                className="font-semibold tabular-nums"
                required
              />
            </SetupField>
          </div>
        </section>

        <section className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
          <h2 className="mb-1 text-sm font-semibold text-foreground">CTC formulas</h2>
          <p className="mb-3 text-xs text-muted-foreground">
            Edit the rates below. Computed amounts update immediately and are saved with the
            template.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SetupField label="Basic % of Monthly CTC" hint="Excel I = H × this %">
              <SetupInput
                type="number"
                min={0}
                max={100}
                step={0.01}
                value={basicPct}
                onChange={(e) => setBasicPct(e.target.value)}
                className="tabular-nums"
              />
            </SetupField>
            <SetupField label="HRA % of Basic" hint="Excel J = I × this %">
              <SetupInput
                type="number"
                min={0}
                max={100}
                step={0.01}
                value={hraPct}
                onChange={(e) => setHraPct(e.target.value)}
                className="tabular-nums"
              />
            </SetupField>
            <SetupField label="Telephone allowance" hint="Excel L — input">
              <SetupInput
                type="number"
                min={0}
                step={1}
                value={telephone}
                onChange={(e) => setTelephone(e.target.value)}
                className="tabular-nums"
              />
            </SetupField>
            <SetupField
              label="Employer PF in CTC (12%)"
              hint={
                autoEmployerPf
                  ? `Auto EPS+EPF (Excel MIN 3000) → ${formatInr(suggestedEmployer)}`
                  : "Manual CTC bucket (not employee PF)"
              }
            >
              <div className="space-y-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    className="size-3.5 cursor-pointer accent-foreground"
                    checked={autoEmployerPf}
                    onChange={(e) => setAutoEmployerPf(e.target.checked)}
                  />
                  Auto from statutory PF (EPS+EPF = 12%; EDLI/Admin not in CTC)
                </label>
                <SetupInput
                  type="number"
                  min={0}
                  step={1}
                  value={autoEmployerPf ? String(suggestedEmployer) : employer}
                  onChange={(e) => {
                    setAutoEmployerPf(false);
                    setEmployer(e.target.value);
                  }}
                  readOnly={autoEmployerPf}
                  className="tabular-nums"
                />
              </div>
            </SetupField>
            <SetupField
              label="EDLI/Admin override"
              hint="Leave 0 to use statutory 0.5%+0.5%. Manual amount only if needed."
            >
              <SetupInput
                type="number"
                min={0}
                step={1}
                value={edli}
                onChange={(e) => setEdli(e.target.value)}
                className="tabular-nums"
              />
            </SetupField>
            <SetupField label="ESI %" hint="Excel AA — 0.75% when annualised < ceiling">
              <SetupInput
                type="number"
                min={0}
                max={100}
                step={0.01}
                value={esiPct}
                onChange={(e) => setEsiPct(e.target.value)}
                className="tabular-nums"
              />
            </SetupField>
            <SetupField label="ESI monthly ceiling" hint="Excel AA — ₹21,000">
              <SetupInput
                type="number"
                min={0}
                step={1}
                value={esiCeiling}
                onChange={(e) => setEsiCeiling(e.target.value)}
                className="tabular-nums"
              />
            </SetupField>
          </div>
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
            <h2 className="mb-3 text-sm font-semibold text-foreground">Computed CTC split</h2>
            <div
              className={cn(
                "mb-3 rounded-lg border px-3 py-2 text-xs transition-colors duration-200",
                specialNegative
                  ? "border-destructive/40 bg-destructive/5 text-destructive"
                  : "border-emerald-200 bg-emerald-50 text-emerald-900",
              )}
            >
              {specialNegative
                ? "Special allowance is negative. Reduce telephone or employer contribution, or increase Gross CTC."
                : `CTC ${formatInr(split.ctc)} matches Monthly CTC. Special allowance is the residual.`}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <ComputedRow label="Monthly CTC" hint="H = G" value={split.monthlyCtc} />
              <ComputedRow label="Basic" hint={`I = H × ${basicPct}%`} value={split.basic} />
              <ComputedRow label="HRA" hint={`J = I × ${hraPct}%`} value={split.hra} />
              <ComputedRow
                label="Special allowance"
                hint="K = H − I − J − M − L"
                value={split.specialAllowance}
                warn={specialNegative}
              />
              <ComputedRow label="Telephone" hint="L" value={split.telephoneAllowance} />
              <ComputedRow label="Employer contribution" hint="M" value={split.employerContribution} />
              <ComputedRow label="CTC" hint="N = SUM(I:M)" value={split.ctc} emphasize />
            </dl>
          </section>

          <section className="rounded-xl border border-border/80 bg-card p-4 shadow-sm">
            <h2 className="mb-1 text-sm font-semibold text-foreground">Sample month preview</h2>
            <p className="mb-3 text-xs text-muted-foreground">
              Same pack as payroll / payslip: Sec 2(88) code wages, EE PF 12%, ER PF in CTC = 12%
              (EPS + EPF). EDLI + Admin shown as info only — not in CTC employer / not in Net.
            </p>
            <div className="mb-3 grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="total-days">Salary basis (days)</Label>
                <SetupInput
                  id="total-days"
                  type="number"
                  value="30"
                  readOnly
                  className="tabular-nums"
                />
              </div>
              <div>
                <Label htmlFor="payable-days">Payable days (period − LOP)</Label>
                <SetupInput
                  id="payable-days"
                  type="number"
                  min={0}
                  max={31}
                  value={payableDays}
                  onChange={(e) => setPayableDays(e.target.value)}
                  className="tabular-nums"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <dl className="space-y-2 text-sm">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Earnings
                </p>
                <ComputedRow label="Payable basic" hint="R" value={preview.payableBasic} />
                <ComputedRow label="Payable HRA" hint="S" value={preview.payableHra} />
                <ComputedRow label="Payable special" hint="T" value={preview.payableSpecial} />
                <ComputedRow label="Gross" hint="W" value={preview.gross} emphasize />
                <ComputedRow label="Code wages" hint="Sec 2(88)" value={preview.codeWages} />
              </dl>
              <dl className="space-y-2 text-sm">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Deductions &amp; employer
                </p>
                <ComputedRow label="PF wage (X)" hint="R+T" value={preview.pfWage} />
                <ComputedRow label="PF wage used" hint="capped" value={preview.pfWageUsed} />
                <ComputedRow label="Employee PF" hint="12%" value={preview.pf} />
                <ComputedRow label="EPS Employer" hint="8.33%" value={preview.employerEps} />
                <ComputedRow label="EPF Employer" hint="3.67%" value={preview.employerEpf} />
                <ComputedRow label="EDLI" hint="0.5%" value={preview.employerEdli} />
                <ComputedRow label="PF Admin" hint="0.5%" value={preview.employerAdmin} />
                <ComputedRow label="PF Employer Total" hint="12% CTC" value={preview.employerPf} />
                <ComputedRow label="Employee ESI" hint="0.75%" value={preview.esi} />
                <ComputedRow label="Employer ESI" hint="3.25%" value={preview.employerEsi} />
                <ComputedRow label="TDS (year)" hint="AE=N×12" value={preview.tdsYear} />
                <ComputedRow label="TDS (month)" hint="AH" value={preview.tdsMonth} />
                <ComputedRow label="Total deduction" hint="EE only" value={preview.totalDed} />
                <ComputedRow label="Net payable" hint="W−ded" value={preview.net} emphasize />
                <ComputedRow label="Employer cost" hint="PF13%+ESI" value={preview.employerCost} />
              </dl>
            </div>
          </section>
        </div>
        </fieldset>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <div className="flex flex-wrap justify-end gap-2">
          {readOnly ? (
            <>
              <Button
                type="button"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => router.push(LIST_HREF)}
              >
                Back
              </Button>
              {structureId ? (
                <Button
                  type="button"
                  className="cursor-pointer transition-colors duration-200"
                  onClick={() => router.push(`/hr/payroll/salary-structures/${structureId}`)}
                >
                  <Pencil className="size-3.5" />
                  Edit
                </Button>
              ) : null}
            </>
          ) : (
            <>
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy}
            onClick={() => router.push(LIST_HREF)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy || !name.trim()}
            onClick={() => void save("draft")}
          >
            {saving === "draft" ? "Saving…" : "Save as draft"}
          </Button>
          <Button
            type="submit"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy || !name.trim() || split.monthlyCtc <= 0}
          >
            {saving === "active" ? "Saving…" : isNew ? "Create & activate" : "Save & activate"}
          </Button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

function ComputedRow({
  label,
  hint,
  value,
  emphasize,
  warn,
}: {
  label: string;
  hint: string;
  value: number;
  emphasize?: boolean;
  warn?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border/40 py-1">
      <dt className="text-xs text-muted-foreground">
        {label}
        <span className="ml-1 font-normal opacity-70">{hint}</span>
      </dt>
      <dd
        className={cn(
          "tabular-nums",
          emphasize && "font-semibold text-foreground",
          warn && "font-medium text-destructive",
        )}
      >
        {formatInr(value)}
      </dd>
    </div>
  );
}
