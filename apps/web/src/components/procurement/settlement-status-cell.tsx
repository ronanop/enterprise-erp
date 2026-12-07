import { Badge } from "@/components/ui/badge";
import type { SettlementCell } from "@/services/settlement-status-service";

function formatDay(value: string | null): string {
  const text = (value ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const parsed = new Date(`${text}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

const LABELS = {
  paid: { done: "Paid", partial: "Partially paid", pending: "Pending" },
  received: { done: "Received", partial: "Partially received", pending: "Pending" },
} as const;

/**
 * Procurement's read-only view of Finance activity: Paid / Received, or Pending.
 * Shows status and date only; amounts are never displayed here.
 * `cell` is null while the status is unavailable (not loaded or no access).
 */
export function SettlementStatusCell({
  cell,
  mode,
}: {
  cell: SettlementCell | null;
  mode: "paid" | "received";
}) {
  if (cell == null) {
    return <span className="text-muted-foreground">-</span>;
  }
  const label = LABELS[mode][cell.status];
  const variant = cell.status === "done" ? "success" : cell.status === "partial" ? "warning" : "outline";
  const detail = cell.status === "pending" ? "" : formatDay(cell.lastOn);
  return (
    <div className="flex flex-col items-start gap-0.5">
      <Badge variant={variant} className="font-medium whitespace-nowrap">
        {label}
      </Badge>
      {detail ? (
        <span className="text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">{detail}</span>
      ) : null}
    </div>
  );
}
