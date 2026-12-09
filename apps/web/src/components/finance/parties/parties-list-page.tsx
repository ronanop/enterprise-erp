"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Banknote, HandCoins, Receipt, RefreshCw, Scale, Users } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  formatInrCompact,
  formatMoney,
  formatObligationDate,
} from "@/components/finance/obligations/obligations-format";
import { SettledProgress } from "@/components/finance/obligations/settled-progress";
import { DataTable, type DataTableColumn } from "@/components/shared/data-table";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiCard, KpiStrip } from "@/components/shared/kpi-card";
import { WorkspacePage } from "@/components/shared/workspace-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import { listParties, type PartyKind, type PartySummary } from "@/services/obligations-service";

type Tab = "customers" | "vendors";

const TAB_KIND: Record<Tab, PartyKind> = { customers: "customer", vendors: "vendor" };

const COPY: Record<
  PartyKind,
  {
    title: string;
    noun: string;
    settled: string;
    settledShort: string;
    outstanding: string;
    search: string;
    emptyTitle: string;
    emptyHint: string;
    basePath: string;
  }
> = {
  customer: {
    title: "Customers",
    noun: "customers",
    settled: "Received to date",
    settledShort: "Received",
    outstanding: "Still to receive",
    search: "Search customers, sales employee, entity...",
    emptyTitle: "No customers yet",
    emptyHint: "A customer appears here once one of their deliveries is marked Delivered.",
    basePath: "/finance/customers",
  },
  vendor: {
    title: "Vendors",
    noun: "vendors",
    settled: "Paid to date",
    settledShort: "Paid",
    outstanding: "Still to pay",
    search: "Search vendors, sales employee, entity...",
    emptyTitle: "No vendors yet",
    emptyHint: "A vendor appears here once a GRN is recorded against one of their purchase orders.",
    basePath: "/finance/vendors",
  },
};

function sum(rows: readonly PartySummary[], pick: (row: PartySummary) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0);
}

function buildColumns(kind: PartyKind): DataTableColumn<PartySummary>[] {
  const copy = COPY[kind];
  const tone = kind === "customer" ? "received" : "paid";
  return [
    {
      key: "name",
      header: kind === "customer" ? "Customer" : "Vendor",
      cell: (row) => (
        <Link
          href={`${copy.basePath}/${encodeURIComponent(row.key)}`}
          onClick={(event) => event.stopPropagation()}
          className="cursor-pointer font-medium text-primary underline-offset-2 transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {row.name}
        </Link>
      ),
      sortValue: (row) => row.name.toLowerCase(),
      searchValue: (row) => row.name,
    },
    {
      key: "documents",
      header: kind === "customer" ? "Deliveries" : "GRNs",
      align: "right",
      cell: (row) => (
        <span className="tabular-nums">
          {row.document_count}
          <span className="block text-[11px] text-muted-foreground">{row.open_count} open</span>
        </span>
      ),
      sortValue: (row) => row.document_count,
    },
    {
      key: "total",
      header: kind === "customer" ? "Billed" : "Purchased",
      align: "right",
      cell: (row) => <span className="tabular-nums">{formatMoney(row.total_amount)}</span>,
      sortValue: (row) => row.total_amount,
    },
    {
      key: "settled",
      header: copy.settledShort,
      align: "right",
      cell: (row) => (
        <span className="tabular-nums">
          {formatMoney(row.settled_amount)}
          {row.last_settled_on ? (
            <span className="block text-[11px] text-muted-foreground">
              {formatObligationDate(row.last_settled_on)}
            </span>
          ) : null}
        </span>
      ),
      sortValue: (row) => row.settled_amount,
    },
    {
      key: "tds",
      header: "TDS",
      align: "right",
      cell: (row) => (
        <span
          className={cn(
            "tabular-nums",
            (row.tds_amount ?? 0) > 0 ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {formatMoney(row.tds_amount ?? 0)}
        </span>
      ),
      sortValue: (row) => row.tds_amount ?? 0,
    },
    {
      key: "outstanding",
      header: "Pending",
      align: "right",
      cell: (row) => (
        <span className={cn("tabular-nums", row.outstanding_amount > 0 && "font-medium")}>
          {formatMoney(row.outstanding_amount)}
          {row.unvalued_count > 0 ? (
            <span
              className="block text-[11px] text-muted-foreground"
              title="Documents without a value are not counted"
            >
              +{row.unvalued_count} unvalued
            </span>
          ) : null}
        </span>
      ),
      sortValue: (row) => row.outstanding_amount,
    },
    {
      key: "progress",
      header: "Settled",
      className: "min-w-32",
      cell: (row) => (
        <SettledProgress settled={row.settled_amount} total={row.total_amount} tone={tone} />
      ),
      sortValue: (row) => (row.total_amount > 0 ? row.settled_amount / row.total_amount : 0),
    },
    {
      key: "sales_employee",
      header: "Sales employee",
      cell: (row) => row.sales_employee_name || "-",
      searchValue: (row) => row.sales_employee_name ?? "",
      sortValue: (row) => row.sales_employee_name,
    },
    {
      key: "company_entity",
      header: "Company entity",
      cell: (row) => row.company_entity || row.entity_code || "-",
      searchValue: (row) => row.company_entity ?? row.entity_code ?? "",
      sortValue: (row) => row.company_entity || row.entity_code,
    },
    {
      key: "overdue",
      header: "Overdue",
      align: "right",
      cell: (row) =>
        row.overdue_count > 0 ? (
          <Badge variant="destructive" className="font-medium whitespace-nowrap">
            {row.overdue_count} · {formatInrCompact(row.overdue_amount)}
          </Badge>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
      sortValue: (row) => row.overdue_amount,
    },
    {
      key: "next_due",
      header: "Next due",
      cell: (row) => formatObligationDate(row.next_due_date),
      sortValue: (row) => row.next_due_date,
    },
  ];
}

export function PartiesListPage() {
  const router = useRouter();
  const params = useSearchParams();
  const tab: Tab = params.get("tab") === "vendors" ? "vendors" : "customers";
  const kind = TAB_KIND[tab];
  const copy = COPY[kind];

  const [customers, setCustomers] = useState<PartySummary[]>([]);
  const [vendors, setVendors] = useState<PartySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<{ customer?: string; vendor?: string }>({});

  const load = useCallback(async () => {
    setLoading(true);
    // Independent loads so a user with only AR or only AP access still sees their side.
    const [cust, vend] = await Promise.allSettled([listParties("customer"), listParties("vendor")]);
    const next: { customer?: string; vendor?: string } = {};
    if (cust.status === "fulfilled") setCustomers(cust.value);
    else {
      setCustomers([]);
      next.customer = formatApiError(cust.reason, "Could not load customers");
    }
    if (vend.status === "fulfilled") setVendors(vend.value);
    else {
      setVendors([]);
      next.vendor = formatApiError(vend.reason, "Could not load vendors");
    }
    setErrors(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = kind === "customer" ? customers : vendors;
  const error = errors[kind] ?? null;
  const columns = useMemo(() => buildColumns(kind), [kind]);

  function selectTab(next: Tab) {
    router.replace(next === "vendors" ? "/finance/list?tab=vendors" : "/finance/list", { scroll: false });
  }

  return (
    <WorkspacePage>
      <PageHeader
        title="List"
        description="Everyone we bill and everyone we buy from, with how much has been received or paid so far."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer gap-1.5 transition-colors duration-150"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={loading ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"} aria-hidden />
            Refresh
          </Button>
        }
      />

      <div role="tablist" aria-label="Customers and vendors" className="flex gap-1 border-b border-border/70">
        {(["customers", "vendors"] as const).map((value) => {
          const active = tab === value;
          const count = value === "customers" ? customers.length : vendors.length;
          const Icon = value === "customers" ? HandCoins : Receipt;
          return (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={active}
              className={cn(
                "-mb-px inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
              onClick={() => selectTab(value)}
            >
              <Icon className="size-4" aria-hidden />
              {COPY[TAB_KIND[value]].title}
              <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">
                {loading ? "-" : count}
              </span>
            </button>
          );
        })}
      </div>

      <KpiStrip>
        <KpiCard
          label={copy.title}
          value={String(rows.length)}
          hint={`${rows.filter((row) => row.open_count > 0).length} with open balances`}
          icon={Users}
          loading={loading}
        />
        <KpiCard
          label={kind === "customer" ? "Total billed" : "Total purchased"}
          value={formatInrCompact(sum(rows, (row) => row.total_amount))}
          hint={`${sum(rows, (row) => row.document_count)} ${kind === "customer" ? "deliveries" : "GRNs"}`}
          icon={Scale}
          loading={loading}
        />
        <KpiCard
          label={copy.settled}
          value={formatInrCompact(sum(rows, (row) => row.settled_amount))}
          icon={Banknote}
          tone="success"
          loading={loading}
        />
        <KpiCard
          label={copy.outstanding}
          value={formatInrCompact(sum(rows, (row) => row.outstanding_amount))}
          hint={`${formatInrCompact(sum(rows, (row) => row.overdue_amount))} overdue`}
          icon={kind === "customer" ? HandCoins : Receipt}
          tone={sum(rows, (row) => row.overdue_amount) > 0 ? "warning" : "default"}
          loading={loading}
        />
      </KpiStrip>

      <DataTable
        aria-label={copy.title}
        columns={columns}
        rows={rows}
        getRowId={(row) => `${row.kind}:${row.key}`}
        title={copy.title}
        searchPlaceholder={copy.search}
        defaultSort={{ key: "outstanding", dir: "desc" }}
        pageSize={25}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        minWidth={1280}
        onRowClick={(row) => router.push(`${copy.basePath}/${encodeURIComponent(row.key)}`)}
        empty={<EmptyState title={copy.emptyTitle} description={copy.emptyHint} compact />}
      />
    </WorkspacePage>
  );
}
