import { cn } from "@/lib/utils";

/** Share of a total that has been paid / received, as a labelled progress bar. */
export function SettledProgress({
  settled,
  total,
  tone = "received",
  className,
  showLabel = true,
}: {
  settled: number;
  total: number;
  tone?: "received" | "paid";
  className?: string;
  showLabel?: boolean;
}) {
  const percent = total > 0 ? Math.min(100, Math.max(0, (settled / total) * 100)) : 0;
  const rounded = Math.round(percent);
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={rounded}
        className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none",
            tone === "received" ? "bg-teal-600" : "bg-sky-700",
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      {showLabel ? (
        <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
          {rounded}%
        </span>
      ) : null}
    </div>
  );
}
