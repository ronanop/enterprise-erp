import { Badge } from "@/components/ui/badge";
import type {
  ObligationKind,
  ObligationRow,
  ObligationStatus,
  SettlementStatus,
} from "@/services/obligations-service";

export function formatObligationDate(value: string | null | undefined): string {
  const text = (value ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "-";
  const parsed = new Date(`${text}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "-";
  return parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatMoney(value: number | null | undefined, currency = "INR"): string {
  if (value == null) return "-";
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

export function formatInrCompact(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

export function termsLabel(row: Pick<ObligationRow, "terms_days" | "terms_label">): string {
  if (row.terms_days == null) return row.terms_label?.trim() || "Not set";
  if (row.terms_days === 0) return "Immediate";
  return `${row.terms_days} days`;
}

/** Human wording for the distance to the due date. */
export function dueCaption(daysToDue: number | null): string {
  if (daysToDue == null) return "No payment terms";
  if (daysToDue < 0) {
    const days = Math.abs(daysToDue);
    return `${days} ${days === 1 ? "day" : "days"} overdue`;
  }
  if (daysToDue === 0) return "Due today";
  return `Due in ${daysToDue} ${daysToDue === 1 ? "day" : "days"}`;
}

const STATUS_VARIANT: Record<ObligationStatus, "destructive" | "warning" | "success" | "outline"> = {
  overdue: "destructive",
  due_soon: "warning",
  upcoming: "success",
  no_terms: "outline",
  settled: "success",
};

const STATUS_DOT: Record<ObligationStatus, string> = {
  overdue: "bg-destructive",
  due_soon: "bg-amber-500",
  upcoming: "bg-emerald-500",
  no_terms: "bg-muted-foreground/60",
  settled: "bg-emerald-500",
};

export const OBLIGATION_STATUS_LABEL: Record<ObligationStatus, string> = {
  overdue: "Overdue",
  due_soon: "Due soon",
  upcoming: "Upcoming",
  no_terms: "No terms",
  settled: "Settled",
};

export function ObligationStatusBadge({ row }: { row: ObligationRow }) {
  if (row.status === "settled") {
    return (
      <Badge variant="success" className="gap-1.5 font-medium whitespace-nowrap">
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
        {row.kind === "payable" ? "Paid" : "Received"}
      </Badge>
    );
  }
  const badge = (
    <Badge variant={STATUS_VARIANT[row.status]} className="gap-1.5 font-medium whitespace-nowrap">
      <span
        className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[row.status]}`}
        aria-hidden
      />
      {dueCaption(row.days_to_due)}
    </Badge>
  );
  if (row.settlement_status === "partial") {
    // Part of the money has come in / gone out: say so, and keep the due caption underneath.
    return (
      <div className="flex flex-col items-start gap-0.5">
        <Badge variant="warning" className="gap-1.5 font-medium whitespace-nowrap">
          <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden />
          {row.kind === "payable" ? "Partially paid" : "Partially received"}
        </Badge>
        <span className="text-[11px] whitespace-nowrap text-muted-foreground">
          {dueCaption(row.days_to_due)}
        </span>
      </div>
    );
  }
  return badge;
}

/** Amount in the document currency (base-currency value underneath when different). */
export function AmountCell({ row }: { row: ObligationRow }) {
  if (row.amount == null) {
    return (
      <span className="text-muted-foreground" title="Customer value is not available for this record">
        -
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      {formatMoney(row.amount, row.currency_code)}
      {row.currency_code !== "INR" && row.amount_base != null ? (
        <span className="block text-[11px] text-muted-foreground">
          {formatMoney(row.amount_base, "INR")}
        </span>
      ) : null}
    </span>
  );
}


export function formatInrFull(value: number | null | undefined): string {
  return formatMoney(value ?? 0, "INR");
}

/** Wording for how much of a document has been settled: Paid / Partially paid / Pending. */
export function settlementLabel(kind: ObligationKind, status: SettlementStatus): string {
  if (status === "settled") return kind === "payable" ? "Paid" : "Received";
  if (status === "partial") return kind === "payable" ? "Partially paid" : "Partially received";
  return "Pending";
}

const SETTLEMENT_VARIANT: Record<SettlementStatus, "success" | "warning" | "outline"> = {
  settled: "success",
  partial: "warning",
  pending: "outline",
};

export function SettlementBadge({
  kind,
  status,
}: {
  kind: ObligationKind;
  status: SettlementStatus;
}) {
  return (
    <Badge variant={SETTLEMENT_VARIANT[status]} className="font-medium whitespace-nowrap">
      {settlementLabel(kind, status)}
    </Badge>
  );
}

/** Settled / outstanding amounts stacked, for a document row. */
export function SettledCell({ row }: { row: ObligationRow }) {
  if (row.settlement_count === 0) {
    return <span className="text-muted-foreground">-</span>;
  }
  return (
    <span className="tabular-nums">
      {formatMoney(row.settled_amount, row.currency_code)}
      <span className="block text-[11px] text-muted-foreground">
        {formatObligationDate(row.last_settled_on)}
      </span>
    </span>
  );
}

export function OutstandingCell({ row }: { row: ObligationRow }) {
  if (row.outstanding_amount == null) {
    return <span className="text-muted-foreground">-</span>;
  }
  return (
    <span className={row.outstanding_amount > 0 ? "font-medium tabular-nums" : "text-muted-foreground tabular-nums"}>
      {formatMoney(row.outstanding_amount, row.currency_code)}
    </span>
  );
}