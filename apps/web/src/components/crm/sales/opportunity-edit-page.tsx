"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCrmReturnNav } from "@/hooks/use-crm-return-nav";
import { ArrowLeft, Target } from "lucide-react";

import { CrmErrorBanner, CrmPage, CrmSection } from "@/components/crm/crm-ui";
import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCrmCode } from "@/lib/crm/format-crm-code";
import { ApiClientError } from "@/services/api-client";
import {
  getOpportunity,
  listCrmMemberOptions,
  updateOpportunity,
  type Opportunity,
  type Option,
} from "@/services/sales-crm-service";

const STAGE_OPTIONS = [
  "qualification",
  "needs_analysis",
  "value_proposition",
  "proposal",
  "negotiation",
  "won",
  "lost",
  "closed_won",
  "closed_lost",
] as const;

type FormState = {
  opportunity_name: string;
  current_stage: string;
  expected_revenue: string;
  probability_percent: string;
  expected_close_date: string;
  owner_employee_id: string;
};

function toDateInput(value: string | null | undefined): string {
  if (!value) return "";
  const day = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

export function OpportunityEditPage({ opportunityId }: { opportunityId: string }) {
  const router = useRouter();
  const { preserveHref } = useCrmReturnNav();
  const detailHref = preserveHref(`/crm/opportunities/${opportunityId}`);
  const [opp, setOpp] = useState<Opportunity | null>(null);
  const [members, setMembers] = useState<Option[]>([]);
  const [form, setForm] = useState<FormState>({
    opportunity_name: "",
    current_stage: "qualification",
    expected_revenue: "0",
    probability_percent: "0",
    expected_close_date: "",
    owner_employee_id: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [row, memberOptions] = await Promise.all([
        getOpportunity(opportunityId),
        listCrmMemberOptions().catch(() => [] as Option[]),
      ]);
      setOpp(row);
      setMembers(memberOptions);
      setForm({
        opportunity_name: row.opportunity_name || "",
        current_stage: row.current_stage || "qualification",
        expected_revenue: String(Number(row.expected_revenue ?? 0)),
        probability_percent: String(Number(row.probability_percent ?? 0)),
        expected_close_date: toDateInput(row.expected_close_date),
        owner_employee_id: row.owner_employee_id || "",
      });
    } catch (err) {
      setOpp(null);
      setError(err instanceof ApiClientError ? err.message : "Failed to load opportunity");
    } finally {
      setLoading(false);
    }
  }, [opportunityId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSave() {
    if (!opp) return;
    const name = form.opportunity_name.trim();
    if (!name) {
      setError("Opportunity name is required");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateOpportunity(opp.id, {
        version: opp.version,
        opportunity_name: name,
        current_stage: form.current_stage || undefined,
        expected_revenue: Number(form.expected_revenue || 0),
        probability_percent: Number(form.probability_percent || 0),
        expected_close_date: form.expected_close_date || null,
      });
      router.push(preserveHref(`/crm/opportunities/${opp.id}`));
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? `${err.message}${err.errors.length ? `: ${err.errors.join(", ")}` : ""}`
          : "Failed to save opportunity",
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-64 animate-pulse rounded-xl bg-muted/60" />
      </div>
    );
  }

  if (!opp) {
    return (
      <CrmPage>
        <CrmErrorBanner>{error || "Opportunity not found"}</CrmErrorBanner>
        <Link
          href="/crm/opportunities"
          className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary"
        >
          <ArrowLeft className="size-3.5" /> Opportunities
        </Link>
      </CrmPage>
    );
  }

  const ownerLabel =
    members.find((m) => m.id === form.owner_employee_id)?.label ||
    form.owner_employee_id ||
    "—";

  return (
    <CrmPage>
      <div>
        <Link
          href={detailHref}
          className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary transition-opacity duration-200 hover:opacity-80"
        >
          <ArrowLeft className="size-3.5" /> Back to opportunity
        </Link>
      </div>

      <PageHeader
        title={`Edit opportunity · ${formatCrmCode(opp.opportunity_code)}`}
        description="Update deal details. Changes apply for everyone who can view this opportunity."
        icon={Target}
      />

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <CrmSection title="Opportunity details" icon={Target}>
        <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
          <FinanceField label="Opportunity name *" className="md:col-span-2">
            <Input
              value={form.opportunity_name}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, opportunity_name: event.target.value }))
              }
              disabled={saving}
            />
          </FinanceField>
          <FinanceField label="Stage">
            <FinanceSelect
              value={form.current_stage}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, current_stage: event.target.value }))
              }
              disabled={saving}
            >
              {STAGE_OPTIONS.map((stage) => (
                <option key={stage} value={stage}>
                  {stage.replaceAll("_", " ")}
                </option>
              ))}
              {form.current_stage &&
              !STAGE_OPTIONS.includes(form.current_stage as (typeof STAGE_OPTIONS)[number]) ? (
                <option value={form.current_stage}>{form.current_stage}</option>
              ) : null}
            </FinanceSelect>
          </FinanceField>
          <FinanceField label="Opportunity owner">
            <Input value={ownerLabel} disabled aria-readonly="true" />
          </FinanceField>
          <FinanceField label="Expected revenue (INR)">
            <Input
              type="number"
              inputMode="decimal"
              value={form.expected_revenue}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, expected_revenue: event.target.value }))
              }
              disabled={saving}
            />
          </FinanceField>
          <FinanceField label="Probability (%)">
            <Input
              type="number"
              inputMode="decimal"
              value={form.probability_percent}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, probability_percent: event.target.value }))
              }
              disabled={saving}
            />
          </FinanceField>
          <FinanceField label="Expected close date">
            <Input
              type="date"
              value={form.expected_close_date}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, expected_close_date: event.target.value }))
              }
              disabled={saving}
            />
          </FinanceField>
        </div>
      </CrmSection>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          className="cursor-pointer"
          disabled={saving}
          onClick={() => router.push(detailHref)}
        >
          Cancel
        </Button>
        <Button
          type="button"
          className="cursor-pointer"
          disabled={saving}
          onClick={() => void onSave()}
        >
          {saving ? "Saving…" : "Save opportunity"}
        </Button>
      </div>
    </CrmPage>
  );
}
