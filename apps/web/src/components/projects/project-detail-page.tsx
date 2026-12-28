"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowLeftRight,
  Cloud,
  FolderKanban,
  Package,
  RefreshCw,
  ShoppingCart,
  XCircle,
} from "lucide-react";

import { FinanceStatusBadge } from "@/components/finance/finance-status-badge";
import {
  IutReceivedBadge,
  draftsFromCloudPoLines,
  isLineReceivedViaIut,
  iutReceivedBadgeTitle,
  remainingQty,
} from "@/components/projects/cloud-po-delivery-lines";
import {
  isMaterialReceivedViaIut,
  linesFromMaterial,
  resolvedMaterialType,
} from "@/components/projects/material-type-qty-lines";
import {
  projectStatusBadgeValue,
  projectTypeLabel,
} from "@/components/projects/projects-domain";
import {
  ProjectsDetailGrid,
  ProjectsDetailItem,
  ProjectsErrorBanner,
  ProjectsListPanel,
  ProjectsListToolbar,
  ProjectsPage,
  ProjectsSection,
  ProjectsPageHeader,
} from "@/components/projects/projects-ui";
import { intakeAdminDetailRows } from "@/components/projects/site-intake-summary";
import {
  SiteInstallationTrackingSummary,
  SiteInstallationWorkflow,
} from "@/components/projects/site-installation-workflow";
import { ProjectExcelExportButton } from "@/components/projects/site-stage-export-button";
import { useProjectsLookups } from "@/components/projects/use-projects-lookups";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { cn } from "@/lib/utils";
import { ApiClientError } from "@/services/api-client";
import {
  formatDate,
  getProject,
  getSiteInstallationByProject,
  listBranchOptions,
  type Project,
  type SiteInstallation,
} from "@/services/projects-portal-service";
import { getPurchaseOrder } from "@/services/procurement-service";

const LOOKUPS = ["employees", "customers"] as const;

type IutHistoryRow = {
  direction: "Sent" | "Received";
  item: string;
  quantity: number;
  site: string;
  date: string;
  step: "SCM" | "Survey";
};

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<Project | null>(null);
  const [site, setSite] = useState<SiteInstallation | null>(null);
  const [branchLabel, setBranchLabel] = useState<string | null>(null);
  const [companyPoNumber, setCompanyPoNumber] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { loadLookups, labels } = useProjectsLookups(LOOKUPS);
  const { projectModuleAdmin } = useAuthUser();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [row, siteRow, branches, _lookups] = await Promise.all([
        getProject(projectId),
        getSiteInstallationByProject(projectId).catch(() => null),
        listBranchOptions().catch(() => []),
        loadLookups(),
      ]);
      setProject(row);
      setSite(siteRow);
      setBranchLabel(branches.find((b) => b.id === row.branch_id)?.label ?? null);
      if (row.proc_order_id) {
        try {
          const order = await getPurchaseOrder(row.proc_order_id);
          setCompanyPoNumber(order.company_po_number || order.document_number || null);
        } catch {
          setCompanyPoNumber(null);
        }
      } else {
        setCompanyPoNumber(null);
      }
    } catch (err) {
      setProject(null);
      setError(err instanceof ApiClientError ? err.message : "Failed to load project");
    } finally {
      setLoading(false);
    }
  }, [projectId, loadLookups]);

  useEffect(() => {
    void load();
  }, [load]);

  const cloudPoLines = useMemo(() => {
    if (!site) return [];
    return [...draftsFromCloudPoLines(site)].sort((a, b) => {
      const po = (a.customer_po_number || "").localeCompare(b.customer_po_number || "");
      if (po !== 0) return po;
      return (a.line_type || "").localeCompare(b.line_type || "");
    });
  }, [site]);

  const iutHistory = useMemo<IutHistoryRow[]>(() => {
    if (!site || !project) return [];
    const rows: IutHistoryRow[] = [];
    const cloud = (site.cloud_name || "").trim();
    for (const line of draftsFromCloudPoLines(site)) {
      const item = line.line_type || "PO line";
      for (const wave of line.iut_waves) {
        const moved = Number(wave.transferred_quantity) || 0;
        if (moved > 0) {
          rows.push({
            direction: "Sent",
            item,
            quantity: moved,
            site: wave.dest_site_name || "—",
            date: wave.transfer_date,
            step: "SCM",
          });
        }
      }
      if (isLineReceivedViaIut(line, project.project_name, cloud)) {
        rows.push({
          direction: "Received",
          item,
          quantity: Number(line.quantity) || 0,
          site: line.iut_received_from_site || line.project_name || "—",
          date: line.delivery_date,
          step: "SCM",
        });
      }
    }
    const materials: Array<[string, SiteInstallation["cable_lines"]]> = [
      ["Cable", site.cable_lines],
      ["Industrial Socket", site.industrial_socket_lines],
      ["Lugs", site.lug_lines],
    ];
    for (const [category, raw] of materials) {
      if (!Array.isArray(raw) || raw.length === 0) continue;
      for (const line of linesFromMaterial(raw)) {
        const item = `${category} · ${resolvedMaterialType(line)}`;
        for (const wave of line.iut_waves) {
          const moved = Number(wave.transferred_quantity) || 0;
          if (moved > 0) {
            rows.push({
              direction: "Sent",
              item,
              quantity: moved,
              site: wave.dest_site_name || "—",
              date: wave.transfer_date,
              step: "Survey",
            });
          }
        }
        if (isMaterialReceivedViaIut(line)) {
          rows.push({
            direction: "Received",
            item,
            quantity: Number(line.quantity) || 0,
            site: line.iut_received_from_site || "—",
            date: line.date,
            step: "Survey",
          });
        }
      }
    }
    return rows.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  }, [site, project]);

  if (loading && !project) {
    return (
      <div className="space-y-3">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-40 animate-pulse rounded-xl bg-muted/60" />
      </div>
    );
  }

  if (!project) {
    return (
      <ProjectsPage className="space-y-3">
        <Link
          href="/projects/projects"
          className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary"
        >
          <ArrowLeft className="size-3.5" /> Projects
        </Link>
        <ProjectsErrorBanner>{error ?? "Project not found."}</ProjectsErrorBanner>
      </ProjectsPage>
    );
  }

  const intakeDetailRows = intakeAdminDetailRows({
    project,
    site,
    branchLabel,
    customerName: labels.customerName,
    employeeName: labels.employeeName,
    companyPoNumber,
  });
  const statusBadge = projectStatusBadgeValue(project.status);
  const canCancel =
    projectModuleAdmin &&
    site !== null &&
    site.status === "active" &&
    site.workflow_stage !== "completed" &&
    !["completed", "closed", "cancelled"].includes(project.status);

  const cloudName = (site?.cloud_name || "").trim();
  const showCloudPoTable = Boolean(cloudName) || cloudPoLines.length > 0;
  const isFromIut = (row: (typeof cloudPoLines)[number]) =>
    isLineReceivedViaIut(row, project.project_name, cloudName);

  return (
    <ProjectsPage>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/projects/projects"
          className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary transition-opacity duration-200 hover:opacity-80"
        >
          <ArrowLeft className="size-3.5" /> Projects
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <ProjectExcelExportButton projectId={project.id} />
          {canCancel ? (
            <Button asChild variant="destructive" size="sm" className="cursor-pointer">
              <Link href={`/projects/projects/${project.id}/iut?mode=cancel`}>
                <XCircle className="size-3.5" />
                Cancel
              </Link>
            </Button>
          ) : null}
        </div>
      </div>

      <ProjectsPageHeader
        title={`${project.project_name} · ${project.program_code || project.project_code}`}
        description={`${projectTypeLabel(project.project_type)} · ${formatDate(
          project.planned_start_date,
        )} → ${formatDate(project.planned_end_date)}`}
        actions={<FinanceStatusBadge status={statusBadge} />}
      />

      {error ? <ProjectsErrorBanner>{error}</ProjectsErrorBanner> : null}

      <SiteInstallationWorkflow projectId={project.id} />

      {showCloudPoTable ? (
        <>
          <ProjectsListPanel>
            <ProjectsListToolbar
              title={cloudName || project.project_name}
              subtitle={`All POs for this cloud · ${cloudPoLines.length} line${cloudPoLines.length === 1 ? "" : "s"}`}
              icon={cloudName ? Cloud : ShoppingCart}
              count={cloudPoLines.length}
            />
            <div className="erp-scroll overflow-x-auto">
              {cloudPoLines.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                  No PO lines stored for this cloud yet.
                </p>
              ) : (
                <table className="w-full min-w-[880px] text-left text-[13px]">
                  <thead className="border-b border-border/70 bg-muted/80 text-[11px] text-muted-foreground">
                    <tr>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Project</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Circle</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Site</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Type</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Qty</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">PO</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">PO Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cloudPoLines.map((row, index) => {
                      const qty = Number(row.quantity) || 0;
                      return (
                        <tr
                          key={`${row.customer_po_number || "po"}-${row.line_type || ""}-${index}`}
                          className="border-b border-border/40"
                        >
                          <td className="max-w-[180px] truncate px-3 py-2 font-medium">
                            {row.project_name || "—"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2">{row.circle_name || "—"}</td>
                          <td className="max-w-[160px] truncate px-3 py-2">
                            <span className="inline-flex items-center gap-1.5">
                              <span className="truncate">{row.site_name || "—"}</span>
                              {isFromIut(row) ? (
                                <IutReceivedBadge title={iutReceivedBadgeTitle(row)} />
                              ) : null}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2">{row.line_type || "—"}</td>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                            {qty > 0 ? qty : "—"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums">
                            {row.customer_po_number || "—"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                            {formatDate(row.document_date || null)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </ProjectsListPanel>

          <ProjectsListPanel>
            <ProjectsListToolbar
              title="Delivery & installation progress"
              subtitle="SCM delivered · Onsite received · Installed · Remaining to install"
              icon={Package}
              count={cloudPoLines.filter((r) => Number(r.quantity) > 0).length}
            />
            <div className="erp-scroll overflow-x-auto">
              {cloudPoLines.filter((r) => Number(r.quantity) > 0).length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                  No type / quantity lines to track yet.
                </p>
              ) : (
                <table className="w-full min-w-[720px] text-left text-[13px]">
                  <thead className="border-b border-border/70 bg-muted/80 text-[11px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Type</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Qty</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">SCM delivered</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Onsite delivered</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Installed</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">Remaining</th>
                      <th className="whitespace-nowrap px-3 py-2 font-semibold">PO</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cloudPoLines
                      .filter((row) => Number(row.quantity) > 0)
                      .map((row, index) => {
                        const qty = Number(row.quantity) || 0;
                        const scm = Number(row.delivered_quantity) || 0;
                        const onsite = Number(row.onsite_delivered_quantity) || 0;
                        const installed = Number(row.installed_quantity) || 0;
                        const remaining = remainingQty(qty, installed);
                        const fromIut = isFromIut(row);
                        return (
                          <tr
                            key={`progress-${row.customer_po_number || "po"}-${row.line_type || ""}-${index}`}
                            className="border-b border-border/40"
                          >
                            <td className="whitespace-nowrap px-3 py-2 font-medium">
                              <span className="inline-flex items-center gap-1.5">
                                {row.line_type || "—"}
                                {fromIut ? (
                                  <IutReceivedBadge title={iutReceivedBadgeTitle(row)} />
                                ) : null}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{qty}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{scm}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{onsite}</td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">{installed}</td>
                            <td
                              className={cn(
                                "whitespace-nowrap px-3 py-2 tabular-nums",
                                remaining > 0
                                  ? "font-medium text-amber-700"
                                  : "text-emerald-700",
                              )}
                            >
                              {remaining}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums text-muted-foreground">
                              {row.customer_po_number || "—"}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              )}
            </div>
          </ProjectsListPanel>
        </>
      ) : (
        <ProjectsSection
          title="Project Details"
          subtitle="Intake fields captured when this site request was created"
          icon={FolderKanban}
        >
          {intakeDetailRows.length > 0 ? (
            <ProjectsDetailGrid>
              {intakeDetailRows.map((row) => (
                <ProjectsDetailItem key={row.label} label={row.label}>
                  {row.value}
                </ProjectsDetailItem>
              ))}
            </ProjectsDetailGrid>
          ) : (
            <p className="text-sm text-muted-foreground">No intake details recorded.</p>
          )}
        </ProjectsSection>
      )}

      {iutHistory.length > 0 ? (
        <ProjectsListPanel>
          <ProjectsListToolbar
            title="IUT transfer history"
            subtitle="Quantity sent from and received into this project via IUT"
            icon={ArrowLeftRight}
            count={iutHistory.length}
          />
          <div className="erp-scroll overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-[13px]">
              <thead className="border-b border-border/70 bg-muted/80 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2 font-semibold">Direction</th>
                  <th className="whitespace-nowrap px-3 py-2 font-semibold">Item</th>
                  <th className="whitespace-nowrap px-3 py-2 font-semibold">Qty</th>
                  <th className="whitespace-nowrap px-3 py-2 font-semibold">To / from site</th>
                  <th className="whitespace-nowrap px-3 py-2 font-semibold">Date</th>
                  <th className="whitespace-nowrap px-3 py-2 font-semibold">Lands in</th>
                </tr>
              </thead>
              <tbody>
                {iutHistory.map((row, index) => (
                  <tr
                    key={`iut-history-${row.direction}-${row.item}-${index}`}
                    className="border-b border-border/40"
                  >
                    <td
                      className={cn(
                        "whitespace-nowrap px-3 py-2 font-medium",
                        row.direction === "Sent" ? "text-amber-700" : "text-emerald-700",
                      )}
                    >
                      {row.direction}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{row.item}</td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.quantity}</td>
                    <td className="max-w-[200px] truncate px-3 py-2">{row.site}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {formatDate(row.date || null)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {row.step}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ProjectsListPanel>
      ) : null}

      <SiteInstallationTrackingSummary projectId={project.id} />

    </ProjectsPage>
  );
}
