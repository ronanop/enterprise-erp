/**
 * Featured leave balance cards should show Casual + Sick for real employees.
 * HRMS/ERP often return Festival / Restricted Holiday ahead of Sick in list order.
 */

const CASUAL_CODES = new Set(["CL", "CASUAL", "CA", "CVL"]);
const SICK_CODES = new Set(["SL", "SICK", "SI", "SKL", "MEDICAL", "ML"]);
const FESTIVAL_CODES = new Set([
  "FL",
  "FH",
  "RH",
  "OH",
  "FESTIVAL",
  "OPTIONAL",
  "RESTRICTED",
]);

function looksLikeUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value.trim(),
  );
}

export function normalizeLeaveCode(code?: string | null): string {
  return (code || "").trim().toUpperCase();
}

export function isCasualLeave(code?: string | null, name?: string | null): boolean {
  const c = normalizeLeaveCode(code);
  if (CASUAL_CODES.has(c)) return true;
  const n = (name || "").toLowerCase();
  return n.includes("casual");
}

export function isSickLeave(code?: string | null, name?: string | null): boolean {
  const c = normalizeLeaveCode(code);
  if (SICK_CODES.has(c)) return true;
  const n = (name || "").toLowerCase();
  return n.includes("sick") || n.includes("medical");
}

export function isFestivalLeave(code?: string | null, name?: string | null): boolean {
  const c = normalizeLeaveCode(code);
  if (FESTIVAL_CODES.has(c)) return true;
  const n = (name || "").toLowerCase();
  return (
    n.includes("festival") ||
    n.includes("restricted") ||
    n.includes("optional holiday") ||
    n.includes("floating")
  );
}

/** Canonical label for known leave families (fixes misnamed SL → Festival rows). */
export function canonicalLeaveName(
  code?: string | null,
  name?: string | null,
): string {
  const raw = (name || "").trim();
  if (isCasualLeave(code, name)) return "Casual Leave";
  if (isSickLeave(code, name)) return "Sick Leave";
  if (isFestivalLeave(code, name)) {
    if (raw && !looksLikeUuid(raw) && !/sick/i.test(raw)) return raw;
    return "Festival Leave";
  }
  if (raw && !looksLikeUuid(raw)) return raw;
  const c = normalizeLeaveCode(code);
  if (c && !looksLikeUuid(c)) return c;
  return "Leave";
}

/** Sort key: Casual (0), Sick (1), other (50), festival/optional (90). */
export function leaveFeatureRank(code?: string | null, name?: string | null): number {
  if (isCasualLeave(code, name)) return 0;
  if (isSickLeave(code, name)) return 1;
  if (isFestivalLeave(code, name)) return 90;
  return 50;
}

export function pickFeaturedLeaveBalances<T>(
  rows: T[],
  getCode: (row: T) => string | null | undefined,
  getName: (row: T) => string | null | undefined,
  limit = 2,
): T[] {
  if (!rows.length) return [];
  const ranked = rows
    .map((row, index) => ({
      row,
      index,
      rank: leaveFeatureRank(getCode(row), getName(row)),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  const picked: T[] = [];
  const used = new Set<number>();

  // Prefer one Casual + one Sick when present.
  for (const want of [0, 1]) {
    const hit = ranked.find((r) => r.rank === want && !used.has(r.index));
    if (hit) {
      picked.push(hit.row);
      used.add(hit.index);
    }
  }
  for (const r of ranked) {
    if (picked.length >= limit) break;
    if (used.has(r.index)) continue;
    // Skip festival/optional until nothing else remains.
    if (r.rank >= 90 && ranked.some((x) => x.rank < 90 && !used.has(x.index))) {
      continue;
    }
    picked.push(r.row);
    used.add(r.index);
  }
  return picked.slice(0, limit);
}

export { looksLikeUuid };
