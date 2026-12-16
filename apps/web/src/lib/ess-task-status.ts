import type { VariantProps } from "class-variance-authority";

import type { badgeVariants } from "@/components/ui/badge";

type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;

export function essTaskStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "assigned":
      return "Awaiting accept";
    case "accepted":
      return "Accepted — start work";
    case "started":
    case "in_progress":
      return "In progress";
    case "pending_verification":
      return "Proof in review";
    case "redo_requested":
      return "Proof rejected";
    case "completed":
      return "Completed";
    case "declined":
      return "Rejected";
    case "transferred":
      return "Transferred";
    case "open":
      return "Open";
    case "cancelled":
      return "Cancelled";
    default:
      return status || "Unknown";
  }
}

export function essTaskStatusBadgeVariant(
  status: string | null | undefined,
): BadgeVariant {
  switch (status) {
    case "completed":
      return "success";
    case "pending_verification":
      return "warning";
    case "redo_requested":
    case "declined":
    case "transferred":
    case "cancelled":
      return "destructive";
    case "started":
    case "in_progress":
    case "accepted":
      return "default";
    default:
      return "secondary";
  }
}

/** Elapsed work timer from started_at. */
export function formatEssTaskElapsed(startedAt: string | null | undefined): string {
  if (!startedAt) return "—";
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return "—";
  const sec = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatEssTaskDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
