"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatInrFull } from "@/components/finance/obligations/obligations-format";
import type { MonthlyFlow } from "@/services/obligations-service";

export const RECEIVED_COLOR = "#0D9488";
export const PAID_COLOR = "#0369A1";
export const PENDING_COLOR = "#CBD5E1";

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });

function axisMoney(value: number): string {
  return value === 0 ? "0" : compact.format(value);
}

function monthLabel(month: string): string {
  const [year, mm] = month.split("-");
  const date = new Date(Number(year), Number(mm) - 1, 1);
  if (Number.isNaN(date.getTime())) return month;
  return date.toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
}

const tooltipStyle = {
  borderRadius: 8,
  border: "1px solid var(--border)",
  fontSize: 12,
  boxShadow: "0 4px 14px rgba(15, 23, 42, 0.08)",
} as const;

/** Money received from customers vs paid to vendors, per month. */
export function CashFlowChart({ data }: { data: readonly MonthlyFlow[] }) {
  const rows = data.map((item) => ({
    month: monthLabel(item.month),
    Received: item.received,
    Paid: item.paid,
  }));
  return (
    <div className="h-[260px] w-full" role="img" aria-label="Money received and paid per month">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} barGap={4}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
          <XAxis dataKey="month" tickLine={false} axisLine={false} fontSize={12} />
          <YAxis tickLine={false} axisLine={false} fontSize={12} width={48} tickFormatter={axisMoney} />
          <Tooltip
            cursor={{ fill: "rgba(100,116,139,0.08)" }}
            contentStyle={tooltipStyle}
            formatter={(value) => formatInrFull(Number(value))}
          />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="Received" fill={RECEIVED_COLOR} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
          <Bar dataKey="Paid" fill={PAID_COLOR} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Two-slice ring: the part already settled vs what is still pending.
 * The centre shows the settled percentage so the chart reads at a glance.
 */
export function SettledDonut({
  settled,
  pending,
  settledLabel,
  settledColor,
  pendingLabel,
}: {
  settled: number;
  pending: number;
  settledLabel: string;
  settledColor: string;
  pendingLabel: string;
}) {
  const total = settled + pending;
  // Floor while anything is still pending so a tiny remainder never reads as 100%.
  const pct =
    total <= 0
      ? 0
      : pending > 0.005
        ? Math.min(99, Math.floor((settled / total) * 100))
        : 100;
  const slices =
    total > 0
      ? [
          { name: settledLabel, value: settled, color: settledColor },
          { name: pendingLabel, value: pending, color: PENDING_COLOR },
        ]
      : [{ name: "No data", value: 1, color: "#E2E8F0" }];
  return (
    <div className="flex min-w-0 flex-col items-center gap-3">
      <div
        className="relative size-[150px] shrink-0"
        role="img"
        aria-label={`${settledLabel} ${pct}% of ${formatInrFull(total)}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="value"
              innerRadius={50}
              outerRadius={72}
              startAngle={90}
              endAngle={-270}
              stroke="none"
              isAnimationActive={false}
            >
              {slices.map((slice) => (
                <Cell key={slice.name} fill={slice.color} />
              ))}
            </Pie>
            {total > 0 ? (
              <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatInrFull(Number(value))} />
            ) : null}
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-semibold tabular-nums tracking-tight">{pct}%</span>
          <span className="text-[11px] text-muted-foreground">{settledLabel.toLowerCase()}</span>
        </div>
      </div>
      <ul className="w-full min-w-0 space-y-2 text-sm">
        <li className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: settledColor }} aria-hidden />
            <span className="truncate">{settledLabel}</span>
          </span>
          <span className="shrink-0 font-semibold tabular-nums">{formatInrFull(settled)}</span>
        </li>
        <li className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: PENDING_COLOR }} aria-hidden />
            <span className="truncate">{pendingLabel}</span>
          </span>
          <span className="shrink-0 font-semibold tabular-nums">{formatInrFull(pending)}</span>
        </li>
      </ul>
    </div>
  );
}
