"use client";

import { SalesStageBadge } from "@/components/crm/sales/sales-stage-badge";
import { formatReportCellTitle, formatReportCellValue, isReportStageColumn } from "@/lib/crm/report-amount";
import { resolveSalesStageLabel } from "@/lib/crm/sales-blueprint-stages";

function friendlyStageLabel(
  columnKey: string,
  value: unknown,
  moduleKey?: string,
): string {
  if (value == null) return "-";
  const raw = String(value).trim();
  if (!raw) return "-";

  const key = columnKey.toLowerCase();
  const module = (moduleKey || "").toLowerCase();

  if (key.includes("quote_stage") || module === "quotes") {
    if (key.includes("quote_stage") || key.includes("stage")) {
      return resolveSalesStageLabel({ entityType: "quote", blueprintState: raw });
    }
  }
  if (module === "ovf" || key.includes("ovf")) {
    if (key.includes("blueprint_state") || key.includes("stage")) {
      return resolveSalesStageLabel({ entityType: "ovf", blueprintState: raw });
    }
  }
  if (key.includes("current_stage")) {
    // Reports enrich current_stage from Timeline titles (already human-readable).
    if (/\s/.test(raw) || !/^[a-z0-9_]+$/i.test(raw)) return raw;
    return resolveSalesStageLabel({ entityType: "opportunity", blueprintState: raw });
  }
  if (key.includes("blueprint_state")) {
    return resolveSalesStageLabel({ entityType: "opportunity", blueprintState: raw });
  }
  if (raw.includes("_")) {
    return raw.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return raw;
}

/** Report table cell: orange/green stage badge when the column is a stage field. */
export function ReportStageAwareCell({
  columnKey,
  value,
  moduleKey,
}: {
  columnKey: string;
  value: unknown;
  moduleKey?: string;
}) {
  if (!isReportStageColumn(columnKey)) {
    return (
      <span title={formatReportCellTitle(columnKey, value)}>
        {formatReportCellValue(columnKey, value)}
      </span>
    );
  }

  const label = friendlyStageLabel(columnKey, value, moduleKey);
  if (label === "-") return <span>-</span>;

  return (
    <SalesStageBadge
      label={label}
      state={typeof value === "string" ? value : undefined}
      className="normal-case"
    />
  );
}
