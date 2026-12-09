"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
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

import { CrmErrorBanner, CrmPage, CrmSection } from "@/components/crm/crm-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  searchCrmGlobal,
  type CrmGlobalSearchHit,
  type CrmGlobalSearchResult,
} from "@/services/sales-crm-service";

type SearchSectionId =
  | "companies"
  | "codes"
  | "leads"
  | "opportunities"
  | "quotes"
  | "ovfs"
  | "contacts"
  | "products"
  | "oems";

const SECTIONS: Array<{
  id: SearchSectionId;
  title: string;
  icon: LucideIcon;
}> = [
  { id: "companies", title: "Companies", icon: Building2 },
  { id: "codes", title: "Account / Vendor Codes", icon: Hash },
  { id: "leads", title: "Leads", icon: UserPlus },
  { id: "opportunities", title: "Opportunities", icon: Target },
  { id: "quotes", title: "Quotes", icon: FileText },
  { id: "ovfs", title: "OVF", icon: Receipt },
  { id: "contacts", title: "Contacts", icon: Users },
  { id: "products", title: "Products", icon: Package },
  { id: "oems", title: "OEM", icon: Factory },
];

function emptyResult(query: string): CrmGlobalSearchResult {
  return {
    query,
    companies: [],
    codes: [],
    leads: [],
    opportunities: [],
    quotes: [],
    ovfs: [],
    contacts: [],
    products: [],
    oems: [],
    totals: {},
  };
}

function metaStr(meta: Record<string, unknown> | undefined, key: string): string | null {
  const raw = meta?.[key];
  if (raw == null) return null;
  const s = String(raw).trim().replace(/^,+|,+$/g, "").trim();
  if (!s || s.toUpperCase() === "N/A") return null;
  return s;
}

function DetailChips({ hit }: { hit: CrmGlobalSearchHit }) {
  const meta = hit.meta ?? {};
  const chips: Array<{ label: string; value: string }> = [];

  if (hit.kind === "company" || hit.kind === "code") {
    const owner = metaStr(meta, "account_owner");
    const account = metaStr(meta, "account_number");
    const industry = metaStr(meta, "industry");
    const city = metaStr(meta, "billing_city");
    const state = metaStr(meta, "billing_state");
    const phone = metaStr(meta, "phone");
    const email = metaStr(meta, "customer_email");
    const status = metaStr(meta, "status");
    const source = metaStr(meta, "source");
    const location = [city, state].filter(Boolean).join(", ");

    if (owner) chips.push({ label: "Owner", value: owner });
    if (account) chips.push({ label: "Account #", value: account });
    if (industry && industry.toLowerCase() !== "other") {
      chips.push({ label: "Industry", value: industry });
    }
    if (location) chips.push({ label: "Location", value: location });
    if (phone) chips.push({ label: "Phone", value: phone });
    if (email) chips.push({ label: "Email", value: email });
    if (status) chips.push({ label: "Status", value: status });
    if (source) chips.push({ label: "Source", value: source });
  }

  if (chips.length === 0) return null;

  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
      {chips.map((chip) => (
        <span key={`${chip.label}-${chip.value}`} className="text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground/70">{chip.label}:</span> {chip.value}
        </span>
      ))}
    </div>
  );
}

function ResultRow({ hit }: { hit: CrmGlobalSearchHit }) {
  const showChips = hit.kind === "company" || hit.kind === "code";
  return (
    <Link
      href={hit.href}
      className="group flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-transparent px-3 py-2.5 transition-colors duration-150 hover:border-border/70 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground group-hover:text-primary">
          {hit.title}
        </p>
        {!showChips ? (
          <p className="truncate text-xs text-muted-foreground">{hit.subtitle}</p>
        ) : (
          <DetailChips hit={hit} />
        )}
      </div>
      <span className="mt-0.5 shrink-0 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
        {hit.kind}
      </span>
    </Link>
  );
}

export function CrmGlobalSearchPage({ initialQuery }: { initialQuery: string }) {
  const router = useRouter();
  const [draft, setDraft] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [result, setResult] = useState<CrmGlobalSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    setDraft(initialQuery);
    setQuery(initialQuery.trim());
  }, [initialQuery]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResult(emptyResult(q));
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const data = await searchCrmGlobal(q, { limitPerKind: 50 });
        if (cancelled) return;
        setResult(data);
      } catch (err) {
        if (cancelled) return;
        setResult(null);
        setError(err instanceof Error ? err.message : "Search failed");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [query]);

  const totalHits = useMemo(() => {
    if (!result) return 0;
    return SECTIONS.reduce((sum, s) => sum + (result[s.id]?.length ?? 0), 0);
  }, [result]);

  function submitSearch(raw: string) {
    const next = raw.trim();
    startTransition(() => {
      setQuery(next);
      const href =
        next.length > 0
          ? `/crm/search?q=${encodeURIComponent(next)}`
          : "/crm/search";
      router.replace(href);
    });
  }

  return (
    <CrmPage>
      <PageHeader
        title="CRM Search"
        description={
          query.length >= 2
            ? `Results for “${query}”`
            : "Search companies, leads, opportunities, codes, and more"
        }
      />

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          submitSearch(draft);
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Search Vodafone, account code, lead name…"
            aria-label="CRM global search"
            className="h-10 rounded-xl border-border/70 bg-card pl-9 pr-10 text-sm"
          />
          {loading || pending ? (
            <Loader2
              className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground"
              aria-hidden
            />
          ) : null}
        </div>
        <button
          type="submit"
          className="inline-flex h-10 cursor-pointer items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity duration-200 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Search
        </button>
      </form>

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      {query.trim().length > 0 && query.trim().length < 2 ? (
        <p className="text-sm text-muted-foreground">Type at least 2 characters.</p>
      ) : null}

      {!error && query.trim().length >= 2 && !loading && totalHits === 0 ? (
        <div className="rounded-xl border border-dashed border-border/80 bg-card px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">No matches for “{query}”</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Try another spelling, account number, or company fragment.
          </p>
        </div>
      ) : null}

      {!error && totalHits > 0 ? (
        <p className="text-xs text-muted-foreground tabular-nums">
          {totalHits} result{totalHits === 1 ? "" : "s"} across{" "}
          {SECTIONS.filter((s) => (result?.[s.id]?.length ?? 0) > 0).length} categories
        </p>
      ) : null}

      <div className="space-y-4">
        {SECTIONS.map((section) => {
          const rows = result?.[section.id] ?? [];
          if (rows.length === 0) return null;
          const Icon = section.icon;
          return (
            <CrmSection
              key={section.id}
              title={`${section.title} (${rows.length})`}
              icon={Icon}
            >
              <ul className="divide-y divide-border/50">
                {rows.map((hit) => (
                  <li key={`${hit.kind}-${hit.id}`}>
                    <ResultRow hit={hit} />
                  </li>
                ))}
              </ul>
            </CrmSection>
          );
        })}
      </div>

      {loading && totalHits === 0 ? (
        <div
          className={cn(
            "flex items-center justify-center gap-2 rounded-xl border border-border/60 bg-card px-4 py-10 text-sm text-muted-foreground",
          )}
        >
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Searching CRM…
        </div>
      ) : null}
    </CrmPage>
  );
}
