/**
 * Resolve display Entity from Emp ID prefix using Legal Entity setup
 * (`employee_code_prefix`), mirroring backend `_match_company_by_emp_code_prefix`.
 *
 * When a new legal entity is created with prefix e.g. VPL → that label is used.
 * Hardcoded VPL→Digitech is intentionally removed.
 */

export type EntityPrefixSource = {
  label: string;
  /** Emp ID prefix from Legal Entity (preferred). */
  empPrefix?: string | null;
  /** Fallback when emp prefix empty — company_code. */
  code?: string | null;
};

/** Legacy defaults only for historical Cache codes when setup map has no entry. */
const LEGACY_PREFIX_LABELS: { prefix: string; label: string }[] = [
  { prefix: "CDPL", label: "Cache Digitech" },
  { prefix: "CT", label: "Cache Technologies" },
];

let cachedPrefixMap: Map<string, string> = new Map();

export function normalizeEmpPrefix(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function setEmployeeCodePrefixMap(map: Map<string, string> | Record<string, string>): void {
  cachedPrefixMap =
    map instanceof Map ? new Map(map) : new Map(Object.entries(map).map(([k, v]) => [normalizeEmpPrefix(k), v]));
}

export function getEmployeeCodePrefixMap(): Map<string, string> {
  return cachedPrefixMap;
}

export function buildPrefixLabelMap(entities: EntityPrefixSource[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of entities) {
    const label = String(e.label ?? "").trim();
    if (!label) continue;
    const prefix = normalizeEmpPrefix(e.empPrefix) || normalizeEmpPrefix(e.code);
    if (!prefix) continue;
    // Prefer first / longer explicit prefixes; later shorter ones don't overwrite longer keys.
    if (!map.has(prefix)) map.set(prefix, label);
  }
  return map;
}

/**
 * Longest prefix match. Next char after prefix must be a digit (or code == prefix)
 * so ``CT`` does not steal ``CDPL…``.
 */
export function matchPrefixLabel(
  employeeCode: string | null | undefined,
  prefixMap?: Map<string, string> | null,
): string {
  const code = normalizeEmpPrefix(employeeCode);
  if (!code) return "";

  const map = prefixMap && prefixMap.size > 0 ? prefixMap : cachedPrefixMap;
  const scored: { len: number; label: string }[] = [];

  const consider = (prefix: string, label: string) => {
    const p = normalizeEmpPrefix(prefix);
    const lab = String(label ?? "").trim();
    if (!p || !lab) return;
    if (code === p) {
      scored.push({ len: p.length, label: lab });
      return;
    }
    if (!code.startsWith(p) || code.length <= p.length) return;
    if (!/^\d/.test(code.slice(p.length))) return;
    scored.push({ len: p.length, label: lab });
  };

  for (const [prefix, label] of map.entries()) consider(prefix, label);

  if (scored.length) {
    scored.sort((a, b) => b.len - a.len);
    return scored[0].label;
  }

  // Legacy Cache-only fallbacks when setup map empty / missing these prefixes.
  for (const { prefix, label } of LEGACY_PREFIX_LABELS) {
    consider(prefix, label);
  }
  if (scored.length) {
    scored.sort((a, b) => b.len - a.len);
    return scored[0].label;
  }
  return "";
}

/** Sync helper used by table cells — uses cache filled at directory load. */
export function entityFromEmployeeCode(employeeCode?: string | null): string {
  return matchPrefixLabel(employeeCode, cachedPrefixMap);
}
