"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  loadEssAdminDeviceTokens,
  type EssAdminDeviceToken,
} from "@/services/employee-app-admin-service";

export function EmployeeAppTokensPage() {
  const [rows, setRows] = useState<EssAdminDeviceToken[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await loadEssAdminDeviceTokens({ page: 1, page_size: 100 });
      setRows(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(formatApiError(err, "Failed to load device tokens"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Device tokens"
        description={`Registered push tokens (${total}). Read-only overview for diagnostics.`}
        actions={
          <Button
            type="button"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            asChild
          >
            <Link href="/employee-app/notifications">Send test notification</Link>
          </Button>
        }
      />

      {error ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-md border border-border bg-card">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">User</th>
              <th className="px-3 py-2 font-medium">Platform</th>
              <th className="px-3 py-2 font-medium">Active</th>
              <th className="px-3 py-2 font-medium">Token suffix</th>
              <th className="px-3 py-2 font-medium">Updated</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-muted-foreground">
                  Loading…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-muted-foreground">
                  No device tokens registered.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="border-t border-border">
                  <td className="px-3 py-2">{row.user_email ?? "—"}</td>
                  <td className="px-3 py-2">{row.platform}</td>
                  <td className="px-3 py-2">{row.is_active ? "Yes" : "No"}</td>
                  <td className="px-3 py-2 font-mono text-xs">…{row.token_suffix}</td>
                  <td className="px-3 py-2 text-xs tabular-nums">
                    {row.updated_at?.slice(0, 19) ?? "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
