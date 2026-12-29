"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ClipboardCheck } from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CrmSerialTd,
  CrmSerialTh,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { CrmListToolbar } from "@/components/crm/sales/crm-list-toolbar";
import { CrmSortableTh, sortRows, useTableSort } from "@/components/crm/sales/crm-table-sort";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { SalesStageBadge } from "@/components/crm/sales/sales-stage-badge";
import { resolveSalesStageLabel } from "@/lib/crm/sales-blueprint-stages";
import { ApiClientError } from "@/services/api-client";
import { useCrmReturnNav } from "@/hooks/use-crm-return-nav";
import { formatCrmCode } from "@/lib/crm/format-crm-code";
import { formatInr, listOvfs, type Ovf } from "@/services/sales-crm-service";

type SortKey =
  | "ovf_no"
  | "customer_name"
  | "blueprint_state"
  | "po_number"
  | "total_margin_pct"
  | "deal_won"
  | "created_at";

/** Date + local time for company OVF directory. */
function formatCreatedAt(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 19).replace("T", " ");
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

export function OvfListPage({
  companyAccountId,
  opportunityId,
  embedded,
}: {
  companyAccountId?: string;
  opportunityId?: string;
  embedded?: boolean;
} = {}) {
  const { recordHref } = useCrmReturnNav();
  const [rows, setRows] = useState<Ovf[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const { sortBy, sortDir, onSort } = useTableSort<SortKey>("created_at", "desc");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listOvfs({
        company_account_id: companyAccountId,
        opportunity_id: opportunityId,
      });
      setRows(data);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load OVFs");
    } finally {
      setLoading(false);
    }
  }, [companyAccountId, opportunityId]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.ovf_no.toLowerCase().includes(q) ||
        (r.customer_name ?? "").toLowerCase().includes(q) ||
        (r.quote_name ?? "").toLowerCase().includes(q) ||
        (r.po_number ?? "").toLowerCase().includes(q),
    );
  }, [rows, query]);

  const sorted = useMemo(
    () =>
      sortRows(filtered, sortBy, sortDir, {
        ovf_no: (r) => r.ovf_no,
        customer_name: (r) => r.customer_name,
        blueprint_state: (r) => r.blueprint_state,
        po_number: (r) => r.po_number,
        total_margin_pct: (r) => r.total_margin_pct,
        deal_won: (r) => (r.deal_won ? (r.deal_won_amount ?? 1) : 0),
        created_at: (r) => r.created_at,
      }),
    [filtered, sortBy, sortDir],
  );

  return (
    <CrmPage>
      {!embedded ? <PageHeader title="OVF" /> : null}

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <CrmListPanel>
        <CrmListToolbar
          title={companyAccountId ? "Company OVFs" : "OVFs"}
          icon={ClipboardCheck}
          count={sorted.length}
          search={{
            value: query,
            onChange: setQuery,
            placeholder: "Search OVF no, customer, PO…",
          }}
        />

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <CrmSerialTh />
                <CrmSortableTh
                  label="OVF No."
                  sortKey="ovf_no"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
                <CrmSortableTh
                  label="Customer"
                  sortKey="customer_name"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
                <CrmSortableTh
                  label="State"
                  sortKey="blueprint_state"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
                <CrmSortableTh
                  label="PO Number"
                  sortKey="po_number"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
                <CrmSortableTh
                  label="Margin"
                  sortKey="total_margin_pct"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
                <CrmSortableTh
                  label="Deal Won"
                  sortKey="deal_won"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
                <CrmSortableTh
                  label="Created"
                  sortKey="created_at"
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    Loading OVFs…
                  </td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                    No OVFs yet for this company.
                  </td>
                </tr>
              ) : (
                sorted.map((row, index) => (
                  <tr
                    key={row.id}
                    className="border-b border-border/50 last:border-0 hover:bg-accent/30"
                  >
                    <CrmSerialTd index={index} />
                    <td className="px-4 py-2.5 font-medium text-foreground">
                      <Link
                        href={recordHref(`/crm/ovf/${row.id}`, companyAccountId)}
                        className="cursor-pointer transition-colors duration-200 hover:underline"
                      >
                        {formatCrmCode(row.ovf_no)}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {row.customer_name?.trim() || row.account_name?.trim() || "-"}
                    </td>
                    <td className="px-4 py-2.5">
                      <SalesStageBadge
                        label={resolveSalesStageLabel({
                          entityType: "ovf",
                          blueprintState: row.blueprint_state,
                          ovf: row,
                        })}
                        state={row.blueprint_state}
                        entityType="ovf"
                      />
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">{row.po_number ?? "-"}</td>
                    <td className="px-4 py-2.5 text-muted-foreground">{row.total_margin_pct}%</td>
                    <td className="px-4 py-2.5">
                      {row.deal_won ? (
                        <Badge variant="success">{formatInr(row.deal_won_amount ?? 0)}</Badge>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-muted-foreground">
                      {formatCreatedAt(row.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CrmListPanel>
    </CrmPage>
  );
}
