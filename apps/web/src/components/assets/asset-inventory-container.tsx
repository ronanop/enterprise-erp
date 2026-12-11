"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { AssetInventoryWorkspace } from "@/components/assets/asset-inventory-workspace";
import {
  mapInventoryRowToDrawerData,
} from "@/components/assets/inventory/interaction/inventory-drawer.mapper";
import type { InventoryMenuActionId } from "@/components/assets/inventory/interaction/inventory-interaction.types";
import type { InventoryQuickLinkId } from "@/components/assets/inventory/interaction/inventory-interaction.types";
import type { AssetDetailDrawerData } from "@/components/assets/inventory/interaction/inventory-interaction.types";
import { dispatchInventoryQuickLink } from "@/components/assets/navigation/asset-navigation";
import { isEmployeeAllocation } from "@/components/assets/navigation/dc-challan-navigation";
import {
  buildInventoryActionPermissions,
  buildInventoryQuickLinkPermissions,
} from "@/components/assets/navigation/inventory-permissions";
import { useAssetNavigation } from "@/components/assets/navigation/use-asset-navigation";
import { consumeInventoryStale } from "@/components/assets/inventory/inventory-refresh";
import {
  clearInventoryUiSnapshot,
  peekInventoryUiSnapshot,
  saveInventoryUiSnapshot,
  type InventoryUiSnapshot,
} from "@/components/assets/inventory/inventory-ui-state";
import {
  handleInventoryMenuWorkflow,
} from "@/components/assets/inventory/inventory-workflow";
import { ItMaintenanceStartDialog } from "@/components/assets/it-maintenance-start-dialog";
import { ItAssetDisposeDialog } from "@/components/assets/it-asset-dispose-dialog";
import { DeleteAssetConfirmDialog } from "@/components/assets/delete-asset-confirm-dialog";
import { ReinstateConfirmDialog } from "@/components/assets/reinstate-confirm-dialog";
import {
  exportInventoryRegister,
  fetchAllAssignmentPages,
  InventoryExportError,
  type InventoryExportFormat,
} from "@/components/assets/inventory/export";
import { useUserPermissions } from "@/hooks/use-user-permissions";
import type { InventoryRowViewModel } from "@/components/assets/inventory.mapper";
import {
  branchLookupFromOrgOptions,
  buildInventoryListQuery,
  groupAssignmentsByAssetId,
  indexActiveAssignments,
  mapAssetsToInventoryRows,
  resolveAccessorySerialDisplay,
  type InventoryAccessoryLine,
  type InventoryLookupContext,
} from "@/components/assets/inventory.mapper";
import type { InventorySearchSuggestion } from "@/components/assets/inventory/inventory-search-typeahead";
import type { InventoryPresetId } from "@/components/assets/inventory.types";
import { PRESET_OPERATIONAL_STATUS } from "@/components/assets/inventory.types";
import {
  BRANCH_ALL_VALUE,
  EMPTY_INVENTORY_FILTERS,
  type InventoryFilterValues,
} from "@/components/assets/shared";
import {
  listBranchOptions,
  listDepartmentOptions,
  listEmployeeDirectory,
  employeeDirectoryById,
  employeeLabelsFromDirectory,
  type EmployeeDirectoryEntry,
} from "@/lib/org-options";
import { listSiteLocations } from "@/services/asset-site-location-service";
import type { EmployeeLookup } from "@/components/assets/inventory/register-parity";
import {
  assetCategoryService,
  assetLocationService,
  assetOperationsService,
  assetRegisterService,
  componentService,
  componentTypeLabel,
  filterActiveCategories,
  type AssetPaginatedListResult,
} from "@/services/assets-service";
import { listItAssetTypes } from "@/services/asset-type-service";
import { ApiClientError } from "@/services/api-client";

const PAGE_SIZE = 25;
/** Asset module PaginationParams caps page_size at 200. */
const COMPONENT_SEARCH_PAGE_SIZE = 200;

async function fetchCurrentAssetLocationLabels(): Promise<Record<string, string>> {
  const labels: Record<string, string> = {};
  let page = 1;
  let total = 0;
  const pageSize = 200;
  do {
    const res = await assetLocationService.search({
      page,
      page_size: pageSize,
      is_current: true,
      status: "active",
    });
    total = res.total;
    for (const loc of res.items) {
      if (loc.asset_id && loc.location_label) {
        labels[String(loc.asset_id)] = loc.location_label;
      }
    }
    if (res.items.length === 0) break;
    page += 1;
  } while ((page - 1) * pageSize < total);
  return labels;
}

const DEFAULT_UI_SNAPSHOT: InventoryUiSnapshot = {
  preset: "all",
  headerLocationId: BRANCH_ALL_VALUE,
  draftFilters: EMPTY_INVENTORY_FILTERS,
  appliedFilters: EMPTY_INVENTORY_FILTERS,
  quickSearch: "",
  page: 1,
};

function readInventoryUiOnMount(): InventoryUiSnapshot {
  if (typeof window === "undefined") return DEFAULT_UI_SNAPSHOT;
  return peekInventoryUiSnapshot() ?? DEFAULT_UI_SNAPSHOT;
}

export async function fetchInventoryPage(input: {
  preset: InventoryPresetId;
  filters: InventoryFilterValues;
  headerLocationId: string;
  page: number;
  deps?: {
    listAssets?: typeof assetOperationsService.listAssets;
    listAssignments?: typeof assetOperationsService.listAssignments;
  };
}) {
  const listAssets = input.deps?.listAssets ?? assetOperationsService.listAssets.bind(assetOperationsService);
  const listAssignments =
    input.deps?.listAssignments ?? assetOperationsService.listAssignments.bind(assetOperationsService);

  const query = buildInventoryListQuery({
    preset: input.preset,
    filters: input.filters,
    headerLocationId: input.headerLocationId,
    page: input.page,
    pageSize: PAGE_SIZE,
  });

  // Assignments API caps page_size at 200 — paginate instead of requesting 500 (422).
  const [assetList, assignmentItems] = await Promise.all([
    listAssets(query),
    fetchAllAssignmentPages(listAssignments, undefined),
  ]);

  const assignmentList: AssetPaginatedListResult = {
    items: assignmentItems,
    total: assignmentItems.length,
    page: 1,
    page_size: assignmentItems.length,
  };

  const assetIds = (assetList.items ?? [])
    .map((a) => String(a.id ?? ""))
    .filter(Boolean);
  const accessoriesByAssetId = new Map<string, InventoryAccessoryLine[]>();
  if (assetIds.length) {
    try {
      // Must stay ≤ API max (200). Oversize page_size → 422 and empty Charger column.
      let page = 1;
      let total = Infinity;
      while (true) {
        const components = await componentService.search({
          asset_ids: assetIds,
          status: "active",
          page,
          page_size: COMPONENT_SEARCH_PAGE_SIZE,
        });
        total = components.total;
        for (const row of components.items) {
          const assetId = String(row.asset_id);
          const list = accessoriesByAssetId.get(assetId) ?? [];
          list.push({
            typeLabel: row.linked_asset_code
              ? `${componentTypeLabel(row.component_type)} · ${row.linked_asset_code}`
              : componentTypeLabel(row.component_type),
            // Prefer real charger code; skip auto CHARGER-NNNN when Excel serial differs.
            serialDisplay: resolveAccessorySerialDisplay(
              row.component_code,
              row.serial_number,
            ),
            componentName:
              row.linked_asset_name?.trim() ||
              row.linked_asset_code?.trim() ||
              row.component_name?.trim() ||
              undefined,
            status: row.linked_asset_operational_status || row.status,
          });
          accessoriesByAssetId.set(assetId, list);
        }
        const loaded = page * COMPONENT_SEARCH_PAGE_SIZE;
        if (
          components.items.length === 0 ||
          components.items.length < COMPONENT_SEARCH_PAGE_SIZE ||
          loaded >= total
        ) {
          break;
        }
        page += 1;
        if (page > 50) break;
      }
    } catch {
      // Accessories are optional enrichment — inventory still loads.
    }
  }

  return { assetList, assignmentList, accessoriesByAssetId };
}

export type AssetInventoryContainerProps = {
  pageTitle?: string;
  pageDescription?: string;
};

export function AssetInventoryContainer({
  pageTitle,
  pageDescription,
}: AssetInventoryContainerProps) {
  const navigation = useAssetNavigation();
  const router = useRouter();
  const { can } = useUserPermissions();
  const actionPermissions = useMemo(() => buildInventoryActionPermissions(can), [can]);
  const quickLinkPermissions = useMemo(() => buildInventoryQuickLinkPermissions(can), [can]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRow, setDrawerRow] = useState<InventoryRowViewModel | null>(null);
  const [drawerData, setDrawerData] = useState<AssetDetailDrawerData | null>(null);

  const initialUiRef = useRef(readInventoryUiOnMount());
  const initialUi = initialUiRef.current;
  const [preset, setPreset] = useState<InventoryPresetId>(initialUi.preset);
  const [headerLocationId, setHeaderLocationId] = useState(initialUi.headerLocationId);
  const [draftFilters, setDraftFilters] = useState<InventoryFilterValues>(initialUi.draftFilters);
  const [appliedFilters, setAppliedFilters] = useState<InventoryFilterValues>(initialUi.appliedFilters);
  const [quickSearch, setQuickSearch] = useState(initialUi.quickSearch);
  const [page, setPage] = useState(initialUi.page);
  const [rows, setRows] = useState<ReturnType<typeof mapAssetsToInventoryRows>>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [startDisposalRow, setStartDisposalRow] = useState<InventoryRowViewModel | null>(null);
  const [startDisposalError, setStartDisposalError] = useState<string | null>(null);
  const [maintenanceRow, setMaintenanceRow] = useState<InventoryRowViewModel | null>(null);
  const [maintenanceSubmitting, setMaintenanceSubmitting] = useState(false);
  const [maintenanceError, setMaintenanceError] = useState<string | null>(null);
  const [deleteRow, setDeleteRow] = useState<InventoryRowViewModel | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [branches, setBranches] = useState<Array<{ id: string; label: string }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: string; label: string }>>([]);
  const [siteLocations, setSiteLocations] = useState<Array<{ id: string; label: string }>>([]);
  const [categories, setCategories] = useState<Array<{ id: string; category_name: string }>>([]);
  const [assetTypeOptions, setAssetTypeOptions] = useState<
    Array<{ value: string; label: string }>
  >([{ value: "", label: "All types" }]);
  const [employeeLabels, setEmployeeLabels] = useState<Record<string, string>>({});
  const [employeeLookup, setEmployeeLookup] = useState<EmployeeLookup>({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [branchOpts, deptOpts, siteLocOpts, empDir, catRes, types] = await Promise.all([
        listBranchOptions().catch(() => []),
        listDepartmentOptions().catch(() => []),
        listSiteLocations().catch(() => []),
        listEmployeeDirectory().catch(() => [] as EmployeeDirectoryEntry[]),
        assetCategoryService
          .search({ page: 1, page_size: 200, status: "active" })
          .catch(() => ({ items: [] })),
        listItAssetTypes({ active: true }).catch(() => []),
      ]);
      if (cancelled) return;
      setBranches(branchOpts);
      setDepartments(deptOpts);
      setSiteLocations(
        siteLocOpts.map((loc) => ({ id: loc.id, label: loc.name })),
      );
      setEmployeeLabels(employeeLabelsFromDirectory(empDir));
      const byId = employeeDirectoryById(empDir);
      const lookup: EmployeeLookup = {};
      for (const [id, e] of Object.entries(byId)) {
        lookup[id] = {
          label: e.label,
          displayName: e.displayName,
          employeeCode: e.employeeCode,
          mobile: e.mobile,
        };
      }
      setEmployeeLookup(lookup);
      setCategories(filterActiveCategories(catRes.items));
      setAssetTypeOptions([
        { value: "", label: "All types" },
        ...types.map((t) => ({ value: t.id, label: t.name })),
      ]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const branchLabels = useMemo(() => branchLookupFromOrgOptions(branches), [branches]);
  const departmentLabels = useMemo(
    () => Object.fromEntries(departments.map((d) => [d.id, d.label])),
    [departments],
  );
  const categoryLabels = useMemo(
    () => Object.fromEntries(categories.map((c) => [c.id, c.category_name])),
    [categories],
  );
  const locationOptions = useMemo(
    () => siteLocations.map((l) => ({ value: l.id, label: l.label })),
    [siteLocations],
  );
  const headerLocationOptions = useMemo(
    () => siteLocations.map((l) => ({ id: l.id, label: l.label })),
    [siteLocations],
  );

  const lookupRef = useRef<InventoryLookupContext | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMessage(null);
    try {
      const { assetList, assignmentList, accessoriesByAssetId } = await fetchInventoryPage({
        preset,
        filters: appliedFilters,
        headerLocationId,
        page,
      });

      let locationLabels: Record<string, string> = {};
      try {
        locationLabels = await fetchCurrentAssetLocationLabels();
      } catch {
        locationLabels = {};
      }
      if (seq !== loadSeqRef.current) return;
      const assignmentsByAssetId = indexActiveAssignments(assignmentList.items);
      const assignmentHistoryByAssetId = groupAssignmentsByAssetId(assignmentList.items);
      const mapped = mapAssetsToInventoryRows(assetList.items, {
        branchLabels,
        departmentLabels,
        categoryLabels,
        locationLabels,
        assignmentsByAssetId,
        assignmentHistoryByAssetId,
        accessoriesByAssetId,
        employeeLabels,
        employeeLookup,
      });
      lookupRef.current = {
        branchLabels,
        departmentLabels,
        categoryLabels,
        locationLabels,
        assignmentsByAssetId,
        assignmentHistoryByAssetId,
        accessoriesByAssetId,
        employeeLabels,
        employeeLookup,
      };

      setRows(mapped);
      setTotal(assetList.total);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setErrorMessage(err instanceof ApiClientError ? err.message : "Failed to load inventory");
      setRows([]);
      setTotal(0);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    appliedFilters,
    branchLabels,
    categoryLabels,
    departmentLabels,
    employeeLabels,
    employeeLookup,
    headerLocationId,
    page,
    preset,
  ]);

  useEffect(() => {
    void load();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [load, reloadToken]);

  /** After Issue/Return/Import, remount reloads list so new rows appear. */
  useEffect(() => {
    clearInventoryUiSnapshot();
    const stale = consumeInventoryStale();
    if (!stale) return;
    setDrawerOpen(false);
    setDrawerRow(null);
    setDrawerData(null);
    setReloadToken((t) => t + 1);
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setDrawerRow(null);
    setDrawerData(null);
  }, []);

  const snapshotUiForWorkflow = useCallback(() => {
    saveInventoryUiSnapshot({
      preset,
      headerLocationId,
      draftFilters,
      appliedFilters,
      quickSearch,
      page,
    });
  }, [appliedFilters, draftFilters, headerLocationId, page, preset, quickSearch]);

  const onPresetChange = useCallback((next: InventoryPresetId) => {
    setPreset(next);
    setPage(1);
    const op = PRESET_OPERATIONAL_STATUS[next] ?? "";
    setDraftFilters((f) => ({ ...f, operationalStatus: op }));
    setAppliedFilters((f) => ({ ...f, operationalStatus: op }));
  }, []);

  const onApplyFilters = useCallback(() => {
    setAppliedFilters({ ...draftFilters, search: quickSearch.trim() || draftFilters.search });
    setPage(1);
  }, [draftFilters, quickSearch]);

  const onResetFilters = useCallback(() => {
    const op = PRESET_OPERATIONAL_STATUS[preset] ?? "";
    const next = { ...EMPTY_INVENTORY_FILTERS, operationalStatus: op };
    setDraftFilters(next);
    setAppliedFilters(next);
    setQuickSearch("");
    setPage(1);
  }, [preset]);

  const onQuickSearchSubmit = useCallback(() => {
    const next = { ...appliedFilters, search: quickSearch.trim() };
    setDraftFilters((f) => ({ ...f, search: next.search }));
    setAppliedFilters(next);
    setPage(1);
  }, [appliedFilters, quickSearch]);

  const onDismissFilter = useCallback((key: keyof InventoryFilterValues) => {
    const emptyValue = EMPTY_INVENTORY_FILTERS[key];
    setAppliedFilters((prev) => ({ ...prev, [key]: emptyValue }));
    setDraftFilters((prev) => ({ ...prev, [key]: emptyValue }));
    if (key === "search") setQuickSearch("");
    setPage(1);
  }, []);

  const onViewRow = useCallback((row: InventoryRowViewModel) => {
    setDrawerRow(row);
    setDrawerData(mapInventoryRowToDrawerData(row));
    setDrawerOpen(true);
  }, []);

  const onSelectSearchSuggestion = useCallback(
    (suggestion: InventorySearchSuggestion) => {
      const existing = rows.find((row) => row.id === suggestion.id);
      if (existing) {
        onViewRow(existing);
        return;
      }
      const ctx = lookupRef.current ?? {
        branchLabels,
        departmentLabels,
        categoryLabels,
        locationLabels: {},
        assignmentsByAssetId: new Map(),
        employeeLabels,
        employeeLookup,
      };
      const mapped = mapAssetsToInventoryRows([suggestion.raw], ctx);
      if (mapped[0]) onViewRow(mapped[0]);
    },
    [branchLabels, categoryLabels, departmentLabels, employeeLabels, employeeLookup, onViewRow, rows],
  );

  const onMenuAction = useCallback(
    (action: InventoryMenuActionId, row: InventoryRowViewModel) => {
      if (action === "delete") {
        closeDrawer();
        setDeleteError(null);
        setDeleteRow(row);
        return;
      }
      if (action === "startDisposal") {
        closeDrawer();
        setStartDisposalError(null);
        setStartDisposalRow(row);
        return;
      }
      if (action === "reinstate") {
        return;
      }
      if (action === "maintenance") {
        closeDrawer();
        setMaintenanceError(null);
        setMaintenanceRow(row);
        return;
      }
      if (action === "assign" || action === "return") {
        snapshotUiForWorkflow();
      }
      handleInventoryMenuWorkflow({
        action,
        assetId: row.id,
        navigation,
        closeDrawer,
      });
    },
    [closeDrawer, navigation, router, snapshotUiForWorkflow],
  );

  const confirmDelete = useCallback(async () => {
    if (!deleteRow) return;
    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      await assetRegisterService.softDelete(deleteRow.id);
      setDeleteRow(null);
      setExportSuccess(`Asset ${deleteRow.assetTag || deleteRow.laptopName} deleted.`);
      setReloadToken((t) => t + 1);
      if (drawerRow?.id === deleteRow.id) {
        closeDrawer();
      }
    } catch (err) {
      setDeleteError(
        err instanceof ApiClientError ? err.message : "Could not delete asset",
      );
    } finally {
      setDeleteSubmitting(false);
    }
  }, [closeDrawer, deleteRow, drawerRow]);

  const onDrawerQuickLink = useCallback(
    (link: InventoryQuickLinkId, row: InventoryRowViewModel) => {
      dispatchInventoryQuickLink(navigation, link, row.id);
    },
    [navigation],
  );

  const runExport = useCallback(
    async (format: InventoryExportFormat) => {
      setExporting(true);
      setExportError(null);
      setExportSuccess(null);
      try {
        let locationLabels: Record<string, string> = {};
        try {
          locationLabels = await fetchCurrentAssetLocationLabels();
        } catch {
          locationLabels = {};
        }
        const result = await exportInventoryRegister({
          format,
          preset,
          filters: appliedFilters,
          headerLocationId,
          lookup: {
            branchLabels,
            departmentLabels,
            categoryLabels,
            locationLabels,
            employeeLabels,
            employeeLookup,
          },
        });
        setExportSuccess(
          `Exported ${result.rowCount} row${result.rowCount === 1 ? "" : "s"} (${result.filename})`,
        );
      } catch (err) {
        const message =
          err instanceof InventoryExportError
            ? err.message
            : err instanceof ApiClientError
              ? err.message
              : "Export failed";
        setExportError(message);
      } finally {
        setExporting(false);
      }
    },
    [
      appliedFilters,
      branchLabels,
      categoryLabels,
      departmentLabels,
      employeeLabels,
      employeeLookup,
      headerLocationId,
      preset,
    ],
  );

  return (
    <>
      <AssetInventoryWorkspace
        pageTitle={pageTitle}
        pageDescription={pageDescription}
        preset={preset}
        onPresetChange={onPresetChange}
        headerLocationId={headerLocationId}
        onHeaderLocationChange={(id) => {
          setHeaderLocationId(id);
          setPage(1);
        }}
        siteLocations={headerLocationOptions}
        branches={branches}
        quickSearch={quickSearch}
        onQuickSearchChange={setQuickSearch}
        onQuickSearchSubmit={onQuickSearchSubmit}
        draftFilters={draftFilters}
        appliedFilters={appliedFilters}
        onDraftFiltersChange={(patch) => setDraftFilters((f) => ({ ...f, ...patch }))}
        onApplyFilters={onApplyFilters}
        onResetFilters={onResetFilters}
        onDismissFilter={onDismissFilter}
        onSelectSearchSuggestion={onSelectSearchSuggestion}
        categories={categories.map((c) => ({ value: c.id, label: c.category_name }))}
        departments={departments.map((d) => ({ value: d.id, label: d.label }))}
        locations={locationOptions}
        assetTypes={assetTypeOptions}
        rows={rows}
        total={total}
        page={page}
        pageSize={PAGE_SIZE}
        onPageChange={setPage}
        loading={loading}
        errorMessage={errorMessage}
        onRetry={() => setReloadToken((t) => t + 1)}
        actionPermissions={actionPermissions}
        onMenuAction={onMenuAction}
        drawerOpen={drawerOpen}
        onDrawerOpenChange={setDrawerOpen}
        drawerData={drawerData}
        drawerRow={drawerRow}
        drawerQuickLinkEnabled={quickLinkPermissions}
        onDrawerQuickLink={onDrawerQuickLink}
        onCreateDcChallan={(row) =>
          navigation.openDcChallan(
            row.id,
            isEmployeeAllocation(row.assignmentAllocationType)
              ? (row.activeAssignmentId ?? undefined)
              : undefined,
          )
        }
        exportBusy={exporting}
        exportError={exportError}
        exportSuccess={exportSuccess}
        onExportExcel={() => void runExport("xlsx")}
        onExportCsv={() => void runExport("csv")}
      />
      <ItAssetDisposeDialog
        open={startDisposalRow != null}
        asset={
          startDisposalRow
            ? {
                id: startDisposalRow.id,
                assetCode: startDisposalRow.assetTag,
                assetName: startDisposalRow.laptopName,
                branchId: startDisposalRow.branchId,
              }
            : null
        }
        onCancel={() => {
          setStartDisposalRow(null);
          setStartDisposalError(null);
        }}
        onDisposed={() => {
          setStartDisposalRow(null);
          setStartDisposalError(null);
          setExportSuccess("Asset disposed successfully.");
          setReloadToken((t) => t + 1);
          navigation.openDisposal();
        }}
      />
      <ItMaintenanceStartDialog
        open={maintenanceRow != null}
        asset={
          maintenanceRow
            ? {
                id: maintenanceRow.id,
                assetCode: maintenanceRow.assetTag,
                assetName: maintenanceRow.laptopName,
              }
            : null
        }
        submitting={maintenanceSubmitting}
        onCancel={() => {
          if (maintenanceSubmitting) return;
          setMaintenanceRow(null);
          setMaintenanceError(null);
        }}
        onStarted={(result) => {
          setMaintenanceSubmitting(false);
          setMaintenanceRow(null);
          setMaintenanceError(null);
          setReloadToken((t) => t + 1);
          if (result.status === "approval_pending") {
            const message =
              result.message ??
              "Submitted for approval. Another user must approve before maintenance can start.";
            setMaintenanceError(message);
            setExportError(message);
            return;
          }
          setExportSuccess(
            result.maintenance.asset_code
              ? `${result.maintenance.asset_code} is now in maintenance.`
              : "Asset is now in maintenance.",
          );
          router.push(
            `/assets/asset-maintenances?maintenanceId=${encodeURIComponent(result.maintenance.id)}`,
          );
        }}
      />
      <DeleteAssetConfirmDialog
        open={deleteRow != null}
        asset={
          deleteRow
            ? {
                id: deleteRow.id,
                assetCode: deleteRow.assetTag,
                assetName: deleteRow.laptopName,
              }
            : null
        }
        submitting={deleteSubmitting}
        error={deleteError}
        onCancel={() => {
          if (deleteSubmitting) return;
          setDeleteRow(null);
          setDeleteError(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </>
  );
}
