"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Building2,
  Factory,
  FileText,
  Hash,
  Loader2,
  Package,
  Receipt,
  Search,
  Target,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";

import { CRM_ADMIN_ONLY_HREFS, CRM_NAV } from "@/components/crm/crm-workspace-nav";
import { Input } from "@/components/ui/input";
import { useAuthUser } from "@/hooks/use-auth-user";
import { canManageModuleUsers } from "@/lib/module-access";
import { cn } from "@/lib/utils";
import {
  searchCrmGlobal,
  type CrmGlobalSearchHit,
  type CrmGlobalSearchResult,
} from "@/services/sales-crm-service";

type CrmSearchKind =
  | "pane"
  | "company"
  | "code"
  | "lead"
  | "opportunity"
  | "quote"
  | "ovf"
  | "contact"
  | "product"
  | "oem";

type CrmSearchHit = {
  id: string;
  kind: CrmSearchKind;
  title: string;
  subtitle: string;
  href: string;
};

const KIND_META: Record<CrmSearchKind, { label: string; icon: LucideIcon }> = {
  pane: { label: "Workspace", icon: Search },
  company: { label: "Companies", icon: Building2 },
  code: { label: "Codes", icon: Hash },
  lead: { label: "Leads", icon: UserPlus },
  opportunity: { label: "Opportunities", icon: Target },
  quote: { label: "Quotes", icon: FileText },
  ovf: { label: "OVF", icon: Receipt },
  contact: { label: "Contacts", icon: Users },
  product: { label: "Products", icon: Package },
  oem: { label: "OEM", icon: Factory },
};

const KIND_ORDER: CrmSearchKind[] = [
  "pane",
  "company",
  "code",
  "lead",
  "opportunity",
  "quote",
  "ovf",
  "contact",
  "product",
  "oem",
];

const PER_KIND = 4;
const MAX_TOTAL = 20;

function matchesPane(q: string, ...parts: Array<string | null | undefined>): boolean {
  const hay = parts
    .filter((p): p is string => Boolean(p && String(p).trim()))
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function mapApiHit(hit: CrmGlobalSearchHit): CrmSearchHit | null {
  const kind = hit.kind as CrmSearchKind;
  if (!KIND_META[kind]) return null;
  return {
    id: hit.id,
    kind,
    title: hit.title,
    subtitle: hit.subtitle,
    href: hit.href,
  };
}

function flattenApiResult(data: CrmGlobalSearchResult): CrmSearchHit[] {
  const buckets: CrmGlobalSearchHit[][] = [
    data.companies,
    data.codes,
    data.leads,
    data.opportunities,
    data.quotes,
    data.ovfs,
    data.contacts,
    data.products,
    data.oems,
  ];
  const out: CrmSearchHit[] = [];
  const perKind = new Map<CrmSearchKind, number>();
  for (const list of buckets) {
    for (const raw of list) {
      const hit = mapApiHit(raw);
      if (!hit) continue;
      const used = perKind.get(hit.kind) ?? 0;
      if (used >= PER_KIND) continue;
      perKind.set(hit.kind, used + 1);
      out.push(hit);
      if (out.length >= MAX_TOTAL) return out;
    }
  }
  return out;
}

function buildPaneHits(rawQuery: string, includeAdminPanes: boolean): CrmSearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 2) return [];
  const out: CrmSearchHit[] = [];
  for (const pane of CRM_NAV) {
    if (!includeAdminPanes && CRM_ADMIN_ONLY_HREFS.has(pane.href)) continue;
    if (!matchesPane(q, pane.title, pane.href)) continue;
    out.push({
      id: `pane-${pane.href}`,
      kind: "pane",
      title: pane.title,
      subtitle: "CRM workspace",
      href: pane.href,
    });
    if (out.length >= PER_KIND) break;
  }
  return out;
}

export function CrmGlobalSearch({ className }: { className?: string }) {
  const router = useRouter();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const { user, adminModuleKeys } = useAuthUser();
  const includeAdminPanes = canManageModuleUsers("crm", adminModuleKeys, user?.userType);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hits, setHits] = useState<CrmSearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const panes = buildPaneHits(q, includeAdminPanes);
          const data = await searchCrmGlobal(q, { limitPerKind: PER_KIND });
          if (cancelled) return;
          const apiHits = flattenApiResult(data);
          setHits([...panes, ...apiHits].slice(0, MAX_TOTAL));
          setActiveIndex(0);
          setOpen(true);
        } catch {
          if (cancelled) return;
          setHits(buildPaneHits(q, includeAdminPanes));
          setActiveIndex(0);
          setOpen(true);
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, includeAdminPanes]);

  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  const grouped = useMemo(() => {
    const map = new Map<CrmSearchKind, CrmSearchHit[]>();
    for (const hit of hits) {
      const list = map.get(hit.kind) ?? [];
      list.push(hit);
      map.set(hit.kind, list);
    }
    return KIND_ORDER.filter((kind) => (map.get(kind)?.length ?? 0) > 0).map((kind) => ({
      kind,
      hits: map.get(kind)!,
    }));
  }, [hits]);

  const flatHits = useMemo(() => grouped.flatMap((g) => g.hits), [grouped]);

  function goTo(hit: CrmSearchHit) {
    setOpen(false);
    setQuery("");
    setHits([]);
    router.push(hit.href);
  }

  function goToGlobalResults() {
    const q = query.trim();
    if (q.length < 2) return;
    setOpen(false);
    setHits([]);
    router.push(`/crm/search?q=${encodeURIComponent(q)}`);
  }

  const showPanel = open && query.trim().length >= 2;
  const resultsHref =
    query.trim().length >= 2 ? `/crm/search?q=${encodeURIComponent(query.trim())}` : "/crm/search";

  return (
    <div ref={rootRef} className={cn("relative min-w-0 flex-1", className)}>
      <div className="relative mx-auto w-full max-w-xl">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              // Enter always opens the categorized global results page.
              goToGlobalResults();
              return;
            }
            if (!showPanel || flatHits.length === 0) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((i) => (i + 1) % flatHits.length);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((i) => (i - 1 + flatHits.length) % flatHits.length);
            }
          }}
          placeholder="Search CRM… (Enter for all results)"
          aria-label="Search CRM"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={showPanel}
          className="h-8.5 rounded-full border border-border/70 bg-muted/40 pl-8 pr-9 text-xs transition-all duration-150 hover:bg-muted/60 focus-visible:bg-background focus-visible:border-primary/50 focus-visible:ring-3 focus-visible:ring-primary/15 shadow-[0_1px_2px_0_rgba(0,0,0,0.02)] backdrop-blur-xs"
        />
        {loading ? (
          <Loader2
            className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground"
            aria-hidden
          />
        ) : null}
      </div>

      {showPanel ? (
        <div
          id={listId}
          role="listbox"
          className="absolute top-[calc(100%+6px)] left-1/2 z-50 w-[min(100vw-2rem,36rem)] -translate-x-1/2 overflow-hidden rounded-2xl border border-border/70 bg-card/95 shadow-2xl backdrop-blur-2xl animate-in fade-in-0 zoom-in-95 duration-150"
        >
          {flatHits.length === 0 && !loading ? (
            <div className="px-3 py-4 text-center">
              <p className="text-xs text-muted-foreground">
                No quick matches for “{query.trim()}”.
              </p>
              <button
                type="button"
                onClick={goToGlobalResults}
                className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-primary transition-colors duration-150 hover:bg-primary/10"
              >
                Search all CRM
                <ArrowRight className="size-3.5" aria-hidden />
              </button>
            </div>
          ) : (
            <div className="erp-scroll max-h-[min(70vh,28rem)] overflow-y-auto p-1.5">
              {grouped.map((group) => {
                const meta = KIND_META[group.kind];
                const Icon = meta.icon;
                return (
                  <div
                    key={group.kind}
                    className="mb-1 border-b border-border/40 pb-1 last:mb-0 last:border-0 last:pb-0"
                  >
                    <p className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                      <Icon className="size-3" aria-hidden />
                      {meta.label}
                    </p>
                    <ul className="space-y-0.5">
                      {group.hits.map((hit) => {
                        const flatIndex = flatHits.findIndex(
                          (h) => h.id === hit.id && h.kind === hit.kind,
                        );
                        const active = flatIndex === activeIndex;
                        return (
                          <li key={`${hit.kind}-${hit.id}`} role="option" aria-selected={active}>
                            <Link
                              href={hit.href}
                              className={cn(
                                "flex cursor-pointer flex-col gap-0.5 rounded-xl px-3 py-2 transition-all duration-150 active:scale-[0.99]",
                                active
                                  ? "bg-primary/10 text-primary"
                                  : "text-foreground hover:bg-muted/50",
                              )}
                              onMouseEnter={() => setActiveIndex(flatIndex)}
                              onClick={(e) => {
                                e.preventDefault();
                                goTo(hit);
                              }}
                            >
                              <span className="truncate text-sm font-medium">{hit.title}</span>
                              <span className="truncate text-[11px] text-muted-foreground">
                                {hit.subtitle}
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
              <div className="sticky bottom-0 border-t border-border/50 bg-card/95 p-1.5 backdrop-blur-sm">
                <Link
                  href={resultsHref}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium text-primary transition-colors duration-150 hover:bg-primary/10"
                  onClick={(e) => {
                    e.preventDefault();
                    goToGlobalResults();
                  }}
                >
                  <span>View all results for “{query.trim()}”</span>
                  <ArrowRight className="size-3.5 shrink-0" aria-hidden />
                </Link>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
