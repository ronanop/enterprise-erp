/**
 * Org-chart hierarchy helpers.
 *
 * Primary link = reporting_manager_id.
 * Company tree = everything reachable from the CEO/root, with designation
 * fallback used to attach disconnected people/branches under that root.
 */

export type OrgPersonLike = {
  id: string;
  designation?: string | null;
  job_title?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  display_name?: string | null;
  employee_code?: string | null;
  reporting_manager_id?: string | null;
  reports_count?: number | null;
  is_hiring_manager?: boolean;
  is_manager?: boolean;
};

export type OrgLinkKind = "reporting" | "designation";

export type OrgChildLink = {
  id: string;
  kind: OrgLinkKind;
};

export function normalizeDesignationTitle(title: string): string {
  return String(title ?? "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Lower number = higher in the org. */
export function designationRank(title: string | null | undefined): number {
  const t = normalizeDesignationTitle(title ?? "");
  if (!t) return 80;

  // Exact top roles only — "EA to CEO" must not count as CEO.
  if (
    t === "ceo" ||
    t === "chief executive officer" ||
    t === "cmd" ||
    t === "chairman and managing director" ||
    t === "managing director" ||
    t === "md" ||
    t === "chairman" ||
    t === "chairperson" ||
    t === "founder" ||
    t === "co-founder" ||
    t === "cofounder" ||
    /^(co[-\s]?founder)$/.test(t)
  ) {
    return 0;
  }

  if (
    /\b(coo|cfo|cto|cmo|chro|cio|cpo|ciso)\b/.test(t) ||
    /^chief\b/.test(t) ||
    (t.includes("president") && !t.includes("vice") && !/\bea\b/.test(t) && !t.includes("assistant"))
  ) {
    return 10;
  }

  if (/\b(evp|svp)\b/.test(t) || t.includes("executive vice")) return 20;
  if (/\bvp\b/.test(t) || t.includes("vice president")) return 30;
  if (t.includes("director") || /\bavp\b/.test(t)) return 40;
  if (/\bhead\b/.test(t) || t.includes("practice lead")) return 50;
  if (t.includes("senior manager") || t.includes("sr manager") || t.includes("sr. manager")) {
    return 55;
  }
  if (t.includes("manager") || t.includes("team lead") || /\blead\b/.test(t)) return 60;
  return 80;
}

export function isTopDesignation(title: string | null | undefined): boolean {
  return designationRank(title) <= 10;
}

export function personDisplayName(row: OrgPersonLike): string {
  const full = [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
  return full || String(row.display_name ?? "").trim() || String(row.employee_code ?? "").trim() || "Employee";
}

function titleOf(row: OrgPersonLike): string {
  return String(row.designation ?? row.job_title ?? "");
}

function pushChild(map: Map<string, OrgChildLink[]>, parentId: string, child: OrgChildLink) {
  const list = map.get(parentId) ?? [];
  if (list.some((row) => row.id === child.id)) return;
  list.push(child);
  map.set(parentId, list);
}

function sortChildren(
  links: OrgChildLink[],
  byId: Map<string, OrgPersonLike>,
): OrgChildLink[] {
  return [...links].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "reporting" ? -1 : 1;
    const ra = designationRank(titleOf(byId.get(a.id) ?? { id: a.id }));
    const rb = designationRank(titleOf(byId.get(b.id) ?? { id: b.id }));
    if (ra !== rb) return ra - rb;
    return personDisplayName(byId.get(a.id) ?? { id: a.id }).localeCompare(
      personDisplayName(byId.get(b.id) ?? { id: b.id }),
    );
  });
}

function reachableFrom(
  rootId: string,
  childrenByParent: Map<string, OrgChildLink[]>,
): Set<string> {
  const seen = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift()!;
    for (const child of childrenByParent.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      queue.push(child.id);
    }
  }
  return seen;
}

/**
 * Prefer the person with the largest reporting tree, then CEO/CMD/Founder,
 * then highest designation among people with no manager.
 */
export function pickDefaultOrgRoot(
  rows: OrgPersonLike[],
  childrenByParent: Map<string, OrgChildLink[]>,
): string | null {
  if (!rows.length) return null;
  const byId = new Map(rows.map((row) => [row.id, row]));

  const scored = rows.map((row) => {
    const rank = designationRank(titleOf(row));
    const links = childrenByParent.get(row.id) ?? [];
    const reportingKids = links.filter((c) => c.kind === "reporting").length;
    const kids = links.length;
    const reports = Math.max(reportingKids, Number(row.reports_count ?? 0));
    const team = countDescendants(row.id, childrenByParent);
    const isRoot = !row.reporting_manager_id || !byId.has(String(row.reporting_manager_id));
    let score = 0;
    // Prefer real reporting span over title-only roots with a flat designation dump.
    score += reportingKids * 200;
    score += team * 20;
    if (rank === 0) score += 10_000;
    else if (rank <= 10) score += 5_000;
    if (isRoot) score += 2_000;
    score += Math.max(0, 100 - rank) * 10;
    score += reports * 5;
    score += kids;
    return { id: row.id, score, name: personDisplayName(row) };
  });

  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored[0]?.id ?? rows[0]?.id ?? null;
}

function bestDesignationParent(
  person: OrgPersonLike,
  candidates: OrgPersonLike[],
  childrenByParent: Map<string, OrgChildLink[]>,
  preferredRootId: string | null,
): OrgPersonLike | null {
  const personRank = designationRank(titleOf(person));
  let best: OrgPersonLike | null = null;
  let bestRank = -1;

  for (const candidate of candidates) {
    if (candidate.id === person.id) continue;
    const candidateRank = designationRank(titleOf(candidate));
    if (candidateRank >= personRank) continue;
    const closer = candidateRank > bestRank;
    const sameBand = candidateRank === bestRank;
    const preferRoot = sameBand && preferredRootId && candidate.id === preferredRootId;
    const preferReports =
      sameBand &&
      (childrenByParent.get(candidate.id)?.length ?? 0) >
        (childrenByParent.get(best?.id ?? "")?.length ?? 0);
    if (!best || closer || preferRoot || preferReports) {
      best = candidate;
      bestRank = candidateRank;
    }
  }

  if (!best && preferredRootId) {
    const root = candidates.find((row) => row.id === preferredRootId);
    if (root && designationRank(titleOf(root)) < personRank) return root;
  }
  return best;
}

/** True when this person should be considered a leadership node for designation fallback. */
export function isLeadershipNode(row: OrgPersonLike, childrenByParent?: Map<string, OrgChildLink[]>): boolean {
  if (designationRank(titleOf(row)) <= 60) return true;
  if (row.is_hiring_manager || row.is_manager) return true;
  if (Number(row.reports_count ?? 0) > 0) return true;
  if (childrenByParent && (childrenByParent.get(row.id)?.length ?? 0) > 0) return true;
  return false;
}

/**
 * Reporting-manager edges only (no designation inventing).
 * People without a manager in scope are forest roots.
 */
export function buildReportingChildrenByParent(rows: OrgPersonLike[]): Map<string, OrgChildLink[]> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const map = new Map<string, OrgChildLink[]>();

  for (const row of rows) {
    const mgr = row.reporting_manager_id ? String(row.reporting_manager_id) : "";
    if (!mgr || !byId.has(mgr) || mgr === row.id) continue;
    pushChild(map, mgr, { id: row.id, kind: "reporting" });
  }

  for (const [parentId, kids] of map) {
    map.set(parentId, sortChildren(kids, byId));
  }
  return map;
}

/** Forest roots for a reporting-only map: no in-scope manager. */
export function reportingForestRoots(
  rows: OrgPersonLike[],
  childrenByParent: Map<string, OrgChildLink[]>,
): OrgPersonLike[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return rows
    .filter((row) => {
      const mgr = row.reporting_manager_id ? String(row.reporting_manager_id) : "";
      return !mgr || !byId.has(mgr) || mgr === row.id;
    })
    .sort((a, b) => {
      const ca = childrenByParent.get(a.id)?.length ?? 0;
      const cb = childrenByParent.get(b.id)?.length ?? 0;
      if (cb !== ca) return cb - ca;
      const ra = designationRank(titleOf(a));
      const rb = designationRank(titleOf(b));
      if (ra !== rb) return ra - rb;
      return personDisplayName(a).localeCompare(personDisplayName(b));
    });
}

/**
 * Build parent → children for the whole company.
 * 1) reporting_manager_id edges (primary — always)
 * 2) optionally attach disconnected *leaders/branches* under the company root via designation
 *    (never dump every IC as a flat "By designation" row under the CEO)
 */
export function buildOrgChildrenByParent(
  rows: OrgPersonLike[],
  options?: { designationFallback?: boolean },
): Map<string, OrgChildLink[]> {
  const designationFallback = options?.designationFallback !== false;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const map = buildReportingChildrenByParent(rows);

  if (!designationFallback) {
    return map;
  }

  const rootId = pickDefaultOrgRoot(rows, map);
  if (!rootId) {
    return map;
  }

  // Keep attaching unreachable *leaders* until the leadership tree is connected (or stable).
  for (let pass = 0; pass < rows.length; pass += 1) {
    const reachable = reachableFrom(rootId, map);

    const componentRoots = rows.filter((row) => {
      if (reachable.has(row.id)) return false;
      // Only lift leadership / branch roots — leave unassigned ICs as forest roots.
      if (!isLeadershipNode(row, map)) return false;
      const mgr = row.reporting_manager_id ? String(row.reporting_manager_id) : "";
      if (!mgr || !byId.has(mgr)) return true;
      if (reachable.has(mgr)) return true;
      const mgrRow = byId.get(mgr);
      if (!mgrRow) return true;
      const mgrMgr = mgrRow.reporting_manager_id ? String(mgrRow.reporting_manager_id) : "";
      return !mgrMgr || !byId.has(mgrMgr) || reachable.has(mgrMgr);
    });

    componentRoots.sort(
      (a, b) =>
        designationRank(titleOf(a)) - designationRank(titleOf(b)) ||
        personDisplayName(a).localeCompare(personDisplayName(b)),
    );

    let attached = 0;
    const reachablePeople = rows.filter((row) => reachable.has(row.id));

    for (const person of componentRoots) {
      if (reachableFrom(rootId, map).has(person.id)) continue;

      const mgr = person.reporting_manager_id ? String(person.reporting_manager_id) : "";
      if (mgr && byId.has(mgr) && !reachable.has(mgr)) {
        const mgrIsComponentRoot = componentRoots.some((row) => row.id === mgr);
        if (mgrIsComponentRoot) continue;
      }

      const parent = bestDesignationParent(person, reachablePeople, map, rootId);
      if (!parent) continue;

      const alreadyUnderMgr =
        mgr &&
        byId.has(mgr) &&
        (map.get(mgr) ?? []).some((child) => child.id === person.id && child.kind === "reporting");
      if (alreadyUnderMgr && reachable.has(mgr)) continue;

      pushChild(map, parent.id, { id: person.id, kind: "designation" });
      attached += 1;
    }

    if (attached === 0) {
      // Last resort for remaining *leaders* only — never flatten the whole IC population under root.
      const stillOut = rows.filter(
        (row) =>
          row.id !== rootId &&
          !reachableFrom(rootId, map).has(row.id) &&
          isLeadershipNode(row, map),
      );
      for (const person of stillOut) {
        pushChild(map, rootId, { id: person.id, kind: "designation" });
      }
      break;
    }
  }

  for (const [parentId, kids] of map) {
    map.set(parentId, sortChildren(kids, byId));
  }
  return map;
}

export function orgLeaders(
  rows: OrgPersonLike[],
  childrenByParent: Map<string, OrgChildLink[]>,
): OrgPersonLike[] {
  const referenced = new Set<string>();
  for (const row of rows) {
    if (row.reporting_manager_id) referenced.add(String(row.reporting_manager_id));
  }

  return rows
    .filter((row) => {
      if ((childrenByParent.get(row.id)?.length ?? 0) > 0) return true;
      if (Number(row.reports_count ?? 0) > 0) return true;
      if (referenced.has(row.id)) return true;
      if (designationRank(titleOf(row)) <= 50) return true;
      if (row.is_hiring_manager || row.is_manager) return true;
      const mgr = row.reporting_manager_id ? String(row.reporting_manager_id) : "";
      return !mgr;
    })
    .sort((a, b) => {
      const ra = designationRank(titleOf(a));
      const rb = designationRank(titleOf(b));
      if (ra !== rb) return ra - rb;
      const ca = childrenByParent.get(a.id)?.length ?? 0;
      const cb = childrenByParent.get(b.id)?.length ?? 0;
      if (cb !== ca) return cb - ca;
      return personDisplayName(a).localeCompare(personDisplayName(b));
    });
}

/** Count people under a parent at any depth. */
export function countDescendants(
  parentId: string,
  childrenByParent: Map<string, OrgChildLink[]>,
): number {
  return Math.max(0, reachableFrom(parentId, childrenByParent).size - 1);
}
