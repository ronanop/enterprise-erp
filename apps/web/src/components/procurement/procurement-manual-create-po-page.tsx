"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Copy, Eye, Paperclip, Plus, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { DocumentPreviewContent } from "@/components/hr/shared/document-preview-content";
import { FinanceField, FinanceSelect, FinanceTextarea } from "@/components/finance/journals/finance-form-field";
import { PageHeader } from "@/components/layout/page-header";
import {
  buildVendorAddressEntriesFromForm,
  emptyVendorFormDraft,
  INDIAN_STATES,
  validateVendorFormDraft,
  VendorFormFields,
  type VendorFormDraft,
} from "@/components/procurement/vendor-form-fields";
import { procurementUi } from "@/components/procurement/procurement-ui";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { assertSafeUploadFile } from "@/lib/safe-attachment";
import { cn } from "@/lib/utils";
import { ApiClientError, formatApiError } from "@/services/api-client";
import {
  createPoFromInventory,
  createVendorOption,
  getPurchaseOrder,
  listProcurementInventory,
  listScmPoAttachments,
  listVendorOptions,
  peekNextCompanyPoNumber,
  requestScmFinalizeApproval,
  resolveVendorOrgScope,
  uploadScmPoAttachment,
  type ProcurementInventoryRow,
  type ScmCommercialAttachment,
  type VendorOption,
} from "@/services/procurement-service";
import { fileToBase64 } from "@/services/sales-crm-service";
import { normalizeIndianState } from "@/utils/indian-states";
import {
  COMPANY_PO_LOCATIONS,
  companyPoLocationByEntityCode,
  defaultShippingIdForLocation,
  formatCompanyBillingAddress,
  formatCompanyShippingAddress,
  shippingOptionsForLocation,
  stripGstPanFromAddress,
} from "@/utils/company-po-locations";
import { buildScmPoPrintPdfAttachment } from "@/utils/scm-po-pdf-attach";
import {
  buildProcurementInventoryStockSummary,
  isGrnNonBilledStockRow,
} from "@/utils/procurement-inventory-report";
import {
  buildPoTaxesFromBuckets,
  downloadPurchaseOrderPdf,
  purchaseOrderPdfInputFromOrder,
} from "@/utils/purchase-order-pdf";
import {
  clearManualCreatePoScratch,
  clearManualCreatePoScratchFlow,
  manualCreatePoScratchKey,
  readManualCreatePoScratch,
  writeManualCreatePoScratch,
  type ManualCreatePoScratch,
} from "@/utils/manual-create-po-scratch";
import {
  findVendorAddressEntryByState,
  vendorAddressForState,
  vendorHasSupplyState,
  vendorLabelWithStates,
  vendorMissingSupplyStateMessage,
  vendorPickerDetail,
  vendorSupplyStates,
} from "@/utils/vendor-oem-match";

const TAX_OPTIONS = ["0", "5", "12", "18", "28"] as const;
const CUSTOM_SHIPPING_ID_PREFIX = "custom-po-";

type PoLineDraft = {
  id: string;
  productName: string;
  description: string;
  hsnSac: string;
  quantity: number;
  unitCost: string;
  taxPercentage: string;
  fromStock?: boolean;
};

function stockRowKey(row: ProcurementInventoryRow, index: number): string {
  return `${row.grn_number}-${row.company_po_number}-${row.line_number}-${row.unit_index}-${index}`;
}

function productLabel(row: ProcurementInventoryRow): string {
  return (row.product_name || "").trim() || "Unnamed product";
}

function poGrnLabel(value: string | null | undefined): string {
  const text = (value || "").trim();
  return text || "-";
}

function keysForPoGrnGroup(
  rows: ProcurementInventoryRow[],
  group: { productName: string; companyPoNumber: string; grnNumber: string },
): string[] {
  const keys: string[] = [];
  rows.forEach((row, index) => {
    if (productLabel(row) !== group.productName) return;
    if (poGrnLabel(row.company_po_number) !== group.companyPoNumber) return;
    if (poGrnLabel(row.grn_number) !== group.grnNumber) return;
    keys.push(stockRowKey(row, index));
  });
  return keys;
}

function groupSelectionState(
  keys: string[],
  selectedKeys: Set<string>,
): "none" | "partial" | "all" {
  if (keys.length === 0) return "none";
  let count = 0;
  for (const key of keys) {
    if (selectedKeys.has(key)) count += 1;
  }
  if (count === 0) return "none";
  if (count === keys.length) return "all";
  return "partial";
}

type PoShippingOption = {
  id: string;
  address: string;
};

type CustomShippingDraft = {
  companyName: string;
  street: string;
  city: string;
  state: string;
  pincode: string;
};

function emptyCustomShippingDraft(
  partial?: Partial<CustomShippingDraft>,
): CustomShippingDraft {
  return {
    companyName: partial?.companyName || "",
    street: partial?.street || "",
    city: partial?.city || "",
    state: partial?.state || "",
    pincode: partial?.pincode || "",
  };
}

function formatCustomShippingAddress(draft: CustomShippingDraft): string {
  return [
    draft.companyName.trim(),
    draft.street.trim(),
    [draft.city.trim(), draft.state.trim()].filter(Boolean).join(", "),
    draft.pincode.trim(),
  ]
    .filter(Boolean)
    .join("\n");
}

function newCustomShippingId(): string {
  return `${CUSTOM_SHIPPING_ID_PREFIX}${Date.now().toString(36)}`;
}

function parseStoredPoLine(rawName: string, storedDescription?: string | null): {
  productName: string;
  description: string;
  hsnSac: string;
} {
  let rest = (rawName || "").trim();
  let hsnSac = "";
  const hsnMatch = rest.match(/\s*\|\s*HSN\s+(.+)$/i);
  if (hsnMatch) {
    hsnSac = hsnMatch[1].trim();
    rest = rest.slice(0, hsnMatch.index).trim();
  }
  const stored = (storedDescription || "").trim();
  const dashIdx = rest.indexOf(" - ");
  if (dashIdx >= 0) {
    return {
      productName: rest.slice(0, dashIdx).trim(),
      description: stored || rest.slice(dashIdx + 3).trim(),
      hsnSac,
    };
  }
  return { productName: rest, description: stored, hsnSac };
}

function newLine(): PoLineDraft {
  return {
    id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    productName: "",
    description: "",
    hsnSac: "",
    quantity: 0,
    unitCost: "",
    taxPercentage: "18",
  };
}

function toNumber(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseMoneyDraft(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return "";
  if (!/^\d*\.?\d*$/.test(value)) return null;
  return value;
}

function moneyValue(value: string | number): number {
  return Math.max(0, toNumber(String(value)));
}

export function ProcurementManualCreatePoPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromInventory = searchParams.get("from") === "inventory";
  const orderIdParam = (searchParams.get("orderId") || "").trim();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [stockRows, setStockRows] = useState<ProcurementInventoryRow[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [poLines, setPoLines] = useState<PoLineDraft[]>(() => [newLine()]);

  const [vendorId, setVendorId] = useState("");
  const [vendorSupplyState, setVendorSupplyState] = useState("");
  const [entityCode, setEntityCode] = useState("CDT");
  const initialCompanyLocation = companyPoLocationByEntityCode("CDT");
  const [billingAddress, setBillingAddress] = useState(() =>
    formatCompanyBillingAddress(initialCompanyLocation),
  );
  const [shippingAddressId, setShippingAddressId] = useState(() =>
    defaultShippingIdForLocation(initialCompanyLocation),
  );
  const [shippingAddress, setShippingAddress] = useState(() =>
    formatCompanyShippingAddress(
      initialCompanyLocation.addressHeader,
      defaultShippingIdForLocation(initialCompanyLocation),
    ),
  );
  const [shippingMenuOpen, setShippingMenuOpen] = useState(false);
  const shippingMenuRef = useRef<HTMLDivElement>(null);
  const [poShippingExtras, setPoShippingExtras] = useState<PoShippingOption[]>([]);
  const [customShippingOpen, setCustomShippingOpen] = useState(false);
  const [customShippingError, setCustomShippingError] = useState<string | null>(null);
  const [customShippingDraft, setCustomShippingDraft] = useState<CustomShippingDraft>(
    () => emptyCustomShippingDraft(),
  );
  const [documentDate, setDocumentDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [paymentTerms, setPaymentTerms] = useState("Net 30 days");
  const [customerName, setCustomerName] = useState("");
  const [vendorEdd, setVendorEdd] = useState("");
  const [nextPo, setNextPo] = useState("");
  const [peekBusy, setPeekBusy] = useState(false);
  const [peekError, setPeekError] = useState<string | null>(null);

  const [freightAmount, setFreightAmount] = useState("0");
  const [freightTaxable, setFreightTaxable] = useState(false);

  const [vendorDialogOpen, setVendorDialogOpen] = useState(false);
  const [vendorDialogBusy, setVendorDialogBusy] = useState(false);
  const [vendorDialogError, setVendorDialogError] = useState<string | null>(null);
  const [vendorDraft, setVendorDraft] = useState<VendorFormDraft>(() => emptyVendorFormDraft());
  const [orgScope, setOrgScope] = useState<{ company_id: string; branch_id: string } | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfPreviewDataUrl, setPdfPreviewDataUrl] = useState<string | null>(null);
  const [draftDialogOpen, setDraftDialogOpen] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [savedAttachments, setSavedAttachments] = useState<ScmCommercialAttachment[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<File[]>([]);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const skipScratchSaveRef = useRef(false);
  const hydratedScratchRef = useRef(false);
  const scratchKey = manualCreatePoScratchKey({
    fromInventory,
    orderId: orderIdParam,
  });

  function applyManualCreatePoScratch(scratch: ManualCreatePoScratch) {
    setVendorId(scratch.vendorId);
    setVendorSupplyState(scratch.vendorSupplyState);
    setEntityCode(scratch.entityCode);
    setBillingAddress(scratch.billingAddress);
    setShippingAddressId(scratch.shippingAddressId);
    setShippingAddress(scratch.shippingAddress);
    setPoShippingExtras(scratch.poShippingExtras);
    setCustomShippingDraft(emptyCustomShippingDraft(scratch.customShippingDraft));
    setDocumentDate(scratch.documentDate);
    setPaymentTerms(scratch.paymentTerms);
    setCustomerName(scratch.customerName);
    setVendorEdd(scratch.vendorEdd);
    setFreightAmount(scratch.freightAmount);
    setFreightTaxable(scratch.freightTaxable);
    setSelectedKeys(new Set(scratch.selectedKeys));
    setPoLines(
      scratch.poLines.length > 0
        ? scratch.poLines.map((line) => ({ ...line }))
        : [newLine()],
    );
    setPendingAttachments(scratch.pendingAttachments);
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [vendorRows, scope, inventory] = await Promise.all([
        listVendorOptions(),
        resolveVendorOrgScope().catch(() => null),
        fromInventory
          ? listProcurementInventory().catch(() => [] as ProcurementInventoryRow[])
          : Promise.resolve([] as ProcurementInventoryRow[]),
      ]);
      setVendors(vendorRows);
      setOrgScope(scope);
      setStockRows(inventory.filter(isGrnNonBilledStockRow));
      if (orderIdParam) {
        const order = await getPurchaseOrder(orderIdParam);
        if ((order.status || "").toLowerCase() !== "draft") {
          throw new Error("Only a draft purchase order can be re-edited.");
        }
        setVendorId(order.vendor_id || "");
        const nextEntity = (order.entity_code || "CDT").trim().toUpperCase() || "CDT";
        setEntityCode(nextEntity);
        setDocumentDate(
          (order.document_date || "").slice(0, 10) || new Date().toISOString().slice(0, 10),
        );
        setPaymentTerms(order.payment_terms || "Net 30 days");
        setCustomerName((order.customer_name || "").trim());
        setVendorEdd((order.expected_delivery_date || "").slice(0, 10));
        setNextPo((order.company_po_number || order.document_number || "").trim());
        setVendorSupplyState(normalizeIndianState(order.source_of_supply || "") || "");
        setFreightAmount(
          order.freight_amount != null ? String(order.freight_amount) : "0",
        );
        setFreightTaxable(Number(order.freight_tax_rate || 0) > 0);
        const location = companyPoLocationByEntityCode(nextEntity);
        const savedBilling = (order.billing_address || "").trim();
        const savedShipping = (order.shipping_address || "").trim();
        setBillingAddress(
          savedBilling || formatCompanyBillingAddress(location),
        );
        if (savedShipping) {
          const presets = shippingOptionsForLocation(location);
          const matchedPreset = presets.find(
            (row) =>
              stripGstPanFromAddress(row.address).trim() ===
              stripGstPanFromAddress(savedShipping).trim(),
          );
          if (matchedPreset) {
            setShippingAddressId(matchedPreset.id);
            setShippingAddress(matchedPreset.address);
          } else {
            const extraId = newCustomShippingId();
            setPoShippingExtras((current) => [
              ...current.filter((row) => row.address !== savedShipping),
              { id: extraId, address: savedShipping },
            ]);
            setShippingAddressId(extraId);
            setShippingAddress(savedShipping);
          }
        } else {
          const shipId = defaultShippingIdForLocation(location);
          setShippingAddressId(shipId);
          setShippingAddress(
            formatCompanyShippingAddress(location.addressHeader, shipId),
          );
        }
        const mapped = (order.lines || [])
          .filter((ln) => Number(ln.quantity) > 0)
          .map((ln) => {
            const parsed = parseStoredPoLine(
              (ln.product_name || "").trim(),
              ln.description,
            );
            return {
              id: ln.id,
              productName: parsed.productName,
              description: parsed.description,
              hsnSac: parsed.hsnSac,
              quantity: Number(ln.quantity) || 0,
              unitCost:
                Number(ln.unit_cost) > 0 ? String(Number(ln.unit_cost)) : "",
              taxPercentage: String(Math.round(Number(ln.tax_rate) || 18)),
            };
          });
        setPoLines(mapped.length > 0 ? mapped : [newLine()]);
        const docs = await listScmPoAttachments(orderIdParam).catch(
          () => [] as ScmCommercialAttachment[],
        );
        setSavedAttachments(docs);
      }
      const scratch = readManualCreatePoScratch(
        manualCreatePoScratchKey({ fromInventory, orderId: orderIdParam }),
      );
      if (scratch) applyManualCreatePoScratch(scratch);
    } catch (err) {
      setError(formatApiError(err, "Failed to load vendors"));
    } finally {
      setLoading(false);
      hydratedScratchRef.current = true;
    }
  }, [fromInventory, orderIdParam]);

  useEffect(() => {
    void load();
  }, [load]);

  const scratchSnapshotRef = useRef<ManualCreatePoScratch | null>(null);
  scratchSnapshotRef.current = {
    vendorId,
    vendorSupplyState,
    entityCode,
    billingAddress,
    shippingAddressId,
    shippingAddress,
    poShippingExtras,
    customShippingDraft,
    documentDate,
    paymentTerms,
    customerName,
    vendorEdd,
    freightAmount,
    freightTaxable,
    selectedKeys: [...selectedKeys],
    poLines,
    pendingAttachments,
  };

  useEffect(() => {
    skipScratchSaveRef.current = false;
    return () => {
      if (skipScratchSaveRef.current) return;
      if (!hydratedScratchRef.current) return;
      const snapshot = scratchSnapshotRef.current;
      if (snapshot) writeManualCreatePoScratch(scratchKey, snapshot);
    };
  }, [scratchKey]);

  useEffect(() => {
    const names = new Set<string>();
    stockRows.forEach((row, index) => {
      if (!selectedKeys.has(stockRowKey(row, index))) return;
      const name = (row.customer_name || "").trim();
      if (name) names.add(name);
    });
    if (names.size !== 1) return;
    const only = [...names][0]!;
    setCustomerName((current) => current.trim() || only);
  }, [selectedKeys, stockRows]);

  const stockSummary = useMemo(
    () => buildProcurementInventoryStockSummary(stockRows),
    [stockRows],
  );

  const selectedVendor = useMemo(
    () => vendors.find((v) => v.id === vendorId) ?? null,
    [vendors, vendorId],
  );

  const vendorStateOptions = useMemo(
    () => vendorSupplyStates(selectedVendor),
    [selectedVendor],
  );

  const vendorStateMissing = useMemo(
    () =>
      Boolean(selectedVendor) &&
      Boolean(
        vendorMissingSupplyStateMessage(selectedVendor, {
          supplyStateOnForm: vendorSupplyState,
        }),
      ),
    [selectedVendor, vendorSupplyState],
  );

  const sortedVendors = useMemo(
    () =>
      [...vendors].sort((a, b) => {
        const aOk = vendorHasSupplyState(a);
        const bOk = vendorHasSupplyState(b);
        if (aOk !== bOk) return aOk ? -1 : 1;
        return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
      }),
    [vendors],
  );

  useEffect(() => {
    if (!selectedVendor) {
      setVendorSupplyState("");
      return;
    }
    const states = vendorSupplyStates(selectedVendor);
    setVendorSupplyState((current) => {
      if (current && states.some((s) => s.toLowerCase() === current.toLowerCase())) {
        return current;
      }
      return states[0] || "";
    });
  }, [selectedVendor]);

  const selectedVendorEntry = useMemo(() => {
    if (!selectedVendor) return null;
    return (
      findVendorAddressEntryByState(selectedVendor, vendorSupplyState)?.entry ||
      selectedVendor.addressEntries?.[0] ||
      null
    );
  }, [selectedVendor, vendorSupplyState]);

  const vendorBillingAddressText = useMemo(() => {
    if (!selectedVendor) return "";
    return vendorAddressForState(selectedVendor, vendorSupplyState);
  }, [selectedVendor, vendorSupplyState]);

  const vendorGstNumber = useMemo(() => {
    if (!selectedVendor) return "";
    return (
      selectedVendorEntry?.gstNumber?.trim() ||
      selectedVendor.taxNumber?.trim() ||
      ""
    );
  }, [selectedVendor, selectedVendorEntry]);

  const allStockSelected =
    stockRows.length > 0 &&
    stockRows.every((row, index) => selectedKeys.has(stockRowKey(row, index)));

  useEffect(() => {
    if (orderIdParam) return;
    const byProduct = new Map<string, { quantity: number; unitCost: number }>();
    stockRows.forEach((row, index) => {
      const key = stockRowKey(row, index);
      if (!selectedKeys.has(key)) return;
      const name = productLabel(row);
      const entry = byProduct.get(name) ?? { quantity: 0, unitCost: 0 };
      entry.quantity += 1;
      const cost = Number(row.unit_cost) || 0;
      if (cost > 0) entry.unitCost = cost;
      byProduct.set(name, entry);
    });
    const stockDerived: PoLineDraft[] = Array.from(byProduct.entries()).map(
      ([productName, data], idx) => ({
        id: `stock-line-${idx}-${productName}`,
        productName,
        description: "From inventory stock",
        hsnSac: "",
        quantity: data.quantity,
        unitCost: data.unitCost > 0 ? String(data.unitCost) : "",
        taxPercentage: "18",
        fromStock: true,
      }),
    );
    setPoLines((current) => {
      const manual = current.filter((line) => !line.fromStock);
      if (stockDerived.length === 0) {
        return manual.length > 0 ? manual : [newLine()];
      }
      return [...stockDerived, ...manual.filter((line) => (line.productName || "").trim() || line.description || moneyValue(line.unitCost) > 0 || line.quantity !== 1)];
    });
  }, [orderIdParam, selectedKeys, stockRows]);

  function togglePoGrnGroup(group: {
    productName: string;
    companyPoNumber: string;
    grnNumber: string;
  }) {
    const keys = keysForPoGrnGroup(stockRows, group);
    const state = groupSelectionState(keys, selectedKeys);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (state === "all") {
        for (const key of keys) next.delete(key);
      } else {
        for (const key of keys) next.add(key);
      }
      return next;
    });
  }

  function toggleAllStock() {
    if (allStockSelected) {
      setSelectedKeys(new Set());
      return;
    }
    setSelectedKeys(new Set(stockRows.map((row, index) => stockRowKey(row, index))));
  }

  const companyLocation = useMemo(
    () => companyPoLocationByEntityCode(entityCode),
    [entityCode],
  );
  const shippingSelectOptions = useMemo(() => {
    const presets = shippingOptionsForLocation(companyLocation);
    const extras = poShippingExtras.filter(
      (extra) => !presets.some((preset) => preset.address === extra.address),
    );
    return [...presets, ...extras];
  }, [companyLocation, poShippingExtras]);
  const showShippingDropdown = true;

  function applyEntityLocation(nextEntity: string) {
    const location = companyPoLocationByEntityCode(nextEntity);
    const shipId = defaultShippingIdForLocation(location);
    setEntityCode(nextEntity);
    setBillingAddress(formatCompanyBillingAddress(location));
    setShippingAddressId(shipId);
    setShippingAddress(formatCompanyShippingAddress(location.addressHeader, shipId));
    setShippingMenuOpen(false);
  }

  useEffect(() => {
    if (!shippingMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (target && !shippingMenuRef.current?.contains(target)) {
        setShippingMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [shippingMenuOpen]);

  useEffect(() => {
    if (orderIdParam) {
      setPeekBusy(false);
      setPeekError(null);
      return;
    }
    let cancelled = false;
    setPeekBusy(true);
    setPeekError(null);
    void peekNextCompanyPoNumber(entityCode)
      .then((row) => {
        if (!cancelled) setNextPo((row.company_po_number || "").trim());
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setNextPo("");
          setPeekError(
            err instanceof Error && err.message.trim()
              ? err.message
              : "Could not load the next PO number.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setPeekBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entityCode, orderIdParam]);

  function onShippingAddressChange(shippingId: string) {
    const custom = poShippingExtras.find((row) => row.id === shippingId);
    if (custom) {
      setShippingAddressId(custom.id);
      setShippingAddress(custom.address);
      setShippingMenuOpen(false);
      return;
    }
    setShippingAddressId(shippingId);
    setShippingAddress(
      formatCompanyShippingAddress(companyLocation.addressHeader, shippingId),
    );
    setShippingMenuOpen(false);
  }

  function openCustomShippingDialog() {
    setCustomShippingError(null);
    setCustomShippingDraft(
      emptyCustomShippingDraft({
        companyName: companyLocation.addressHeader,
      }),
    );
    setShippingMenuOpen(false);
    setCustomShippingOpen(true);
  }

  function applyCustomShipping() {
    const companyName = customShippingDraft.companyName.trim();
    const street = customShippingDraft.street.trim();
    const city = customShippingDraft.city.trim();
    const state = customShippingDraft.state.trim();
    const pincode = customShippingDraft.pincode.trim();
    if (!companyName || !street || !city || !state || !pincode) {
      setCustomShippingError("Company name, street, city, state, and pincode are required.");
      return;
    }
    const address = formatCustomShippingAddress({
      companyName,
      street,
      city,
      state,
      pincode,
    });
    const existing = poShippingExtras.find((row) => row.address === address);
    const option = existing || { id: newCustomShippingId(), address };
    if (!existing) {
      setPoShippingExtras((current) => [...current, option]);
    }
    setShippingAddressId(option.id);
    setShippingAddress(option.address);
    setCustomShippingOpen(false);
    setCustomShippingError(null);
  }

  const itemsSubtotal = useMemo(
    () =>
      poLines.reduce((sum, line) => {
        if (!(line.productName || "").trim()) return sum;
        return sum + Math.max(0, line.quantity) * moneyValue(line.unitCost);
      }, 0),
    [poLines],
  );

  const itemsGst = useMemo(
    () =>
      poLines.reduce((sum, line) => {
        if (!(line.productName || "").trim()) return sum;
        const amount = Math.max(0, line.quantity) * moneyValue(line.unitCost);
        return sum + (amount * toNumber(line.taxPercentage)) / 100;
      }, 0),
    [poLines],
  );

  const freight = toNumber(freightAmount);
  const freightGst = freightTaxable ? (freight * 18) / 100 : 0;
  const gstAmount = itemsGst + freightGst;
  const grandTotal = itemsSubtotal + freight + gstAmount;

  const taxBreakdown = useMemo(() => {
    const buckets = poLines
      .filter((line) => (line.productName || "").trim())
      .map((line) => ({
        taxableAmount: Math.max(0, line.quantity) * moneyValue(line.unitCost),
        taxPct: toNumber(line.taxPercentage),
      }));
    if (freightTaxable && freight > 0) {
      buckets.push({ taxableAmount: freight, taxPct: 18 });
    }
    return buildPoTaxesFromBuckets({
      buckets,
      sourceOfSupply: normalizeIndianState(vendorSupplyState),
      destinationOfSupply: companyLocation.gstState,
    });
  }, [
    poLines,
    freightTaxable,
    freight,
    vendorSupplyState,
    companyLocation.gstState,
  ]);

  function updatePoLine(
    id: string,
    patch: Partial<
      Pick<
        PoLineDraft,
        "productName" | "description" | "hsnSac" | "quantity" | "unitCost" | "taxPercentage"
      >
    >,
  ) {
    setPoLines((current) =>
      current.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  }

  function removePoLine(id: string) {
    setPoLines((current) => {
      if (current.length <= 1) return current;
      return current.filter((line) => line.id !== id);
    });
  }

  function duplicatePoLine(id: string) {
    setPoLines((current) => {
      const index = current.findIndex((line) => line.id === id);
      if (index < 0) return current;
      const source = current[index];
      const copy: PoLineDraft = {
        ...source,
        id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        fromStock: false,
      };
      const next = [...current];
      next.splice(index + 1, 0, copy);
      return next;
    });
  }

  function openVendorDialog() {
    setVendorDraft(emptyVendorFormDraft());
    setVendorDialogError(null);
    setVendorDialogOpen(true);
  }

  async function saveVendorDialog() {
    const validationError = validateVendorFormDraft(vendorDraft);
    if (validationError) {
      setVendorDialogError(validationError);
      return;
    }
    if (!orgScope?.company_id || !orgScope?.branch_id) {
      setVendorDialogError("Missing company/branch scope. Open Vendors or SCM first.");
      return;
    }
    setVendorDialogBusy(true);
    setVendorDialogError(null);
    try {
      const created = await createVendorOption({
        vendor_name: vendorDraft.vendorName.trim(),
        company_id: orgScope.company_id,
        branch_id: orgScope.branch_id,
        addressEntries: buildVendorAddressEntriesFromForm(vendorDraft),
        email: vendorDraft.email,
        mobile: vendorDraft.mobile,
        contactFirstName: vendorDraft.contactFirstName,
        contactLastName: vendorDraft.contactLastName,
        documents: vendorDraft.documents,
      });
      setVendors((current) =>
        [...current.filter((v) => v.id !== created.id), created].sort((a, b) =>
          a.label.localeCompare(b.label),
        ),
      );
      setVendorId(created.id);
      setVendorDialogOpen(false);
    } catch (err) {
      setVendorDialogError(
        err instanceof ApiClientError ? err.message : "Failed to create vendor",
      );
    } finally {
      setVendorDialogBusy(false);
    }
  }

  async function onPreviewDraftPdf() {
    const previewLines = poLines
      .filter((line) => (line.productName || "").trim() && line.quantity > 0)
      .map((line) => ({
        product_name: (line.productName || "").trim(),
        description: (line.description || "").trim() || null,
        hsn_code: (line.hsnSac || "").trim() || null,
        quantity: Math.max(0, line.quantity),
        unit_cost: moneyValue(line.unitCost),
        tax_rate: toNumber(line.taxPercentage),
      }));
    if (previewLines.length === 0) {
      setError("Add at least one line with a product name and quantity greater than 0 to preview.");
      return;
    }
    if (!vendorId || !selectedVendor) {
      setError("Select a vendor before previewing the PO PDF.");
      return;
    }
    if (!vendorEdd) {
      setError("Enter EDD before previewing the PO PDF.");
      return;
    }

    const taxPct =
      previewLines.reduce((sum, line) => sum + (Number(line.tax_rate) || 0), 0) /
        previewLines.length || 18;

    setPdfBusy(true);
    setError(null);
    try {
      const input = purchaseOrderPdfInputFromOrder(
        {
          document_number: nextPo || "DRAFT-PO",
          document_date: documentDate,
          expected_delivery_date: vendorEdd || null,
          company_po_number: nextPo || "DRAFT-PO",
          payment_terms: paymentTerms,
          entity_code: companyLocation.entityCode,
          source_module: "procurement",
          source_document_type: "inventory_initiated",
          source_of_supply: normalizeIndianState(vendorSupplyState) || null,
          freight_amount: freight,
          freight_tax_rate: freightTaxable ? 18 : 0,
          lines: previewLines,
        },
        {
          name: selectedVendor.label,
          address: vendorBillingAddressText || selectedVendorEntry?.address || "",
          gstin: vendorGstNumber,
        },
        {
          taxPct,
          billingAddress,
          shippingAddress,
          sourceOfSupply: normalizeIndianState(vendorSupplyState),
          destinationOfSupply: companyLocation.gstState,
          taxes: taxBreakdown,
          freightChargesInr: freight,
        },
      );
      input.customerGstin = vendorGstNumber.trim() || undefined;
      const built = await downloadPurchaseOrderPdf(input, undefined, {
        asBase64: true,
        preview: true,
        watermark: true,
      });
      const base64 = built && "base64" in built ? built.base64 : "";
      if (!base64) {
        setError("Failed to preview PO PDF");
        return;
      }
      setPdfPreviewDataUrl(`data:application/pdf;base64,${base64}`);
    } catch (err) {
      setError(
        err instanceof Error && err.message.trim()
          ? err.message
          : "Failed to preview draft PO PDF",
      );
    } finally {
      setPdfBusy(false);
    }
  }

  async function onCreatePo(mode: "draft" | "finalize") {
    if (!vendorId) {
      setError("Select a vendor.");
      return;
    }
    if (!vendorEdd) {
      setError("EDD is required.");
      return;
    }
    if (!customerName.trim()) {
      setError("Customer name is required.");
      return;
    }
    if (savedAttachments.length + pendingAttachments.length === 0) {
      setError("Attach at least one document before saving this purchase order.");
      return;
    }
    const stateError = vendorMissingSupplyStateMessage(selectedVendor, {
      supplyStateOnForm: vendorSupplyState,
    });
    if (stateError) {
      setError(stateError);
      return;
    }

    const selectedRows = stockRows.filter((row, index) =>
      selectedKeys.has(stockRowKey(row, index)),
    );
    const unitsByProduct = new Map<string, ProcurementInventoryRow[]>();
    for (const row of selectedRows) {
      const name = productLabel(row);
      const list = unitsByProduct.get(name) ?? [];
      list.push(row);
      unitsByProduct.set(name, list);
    }

    const stockUnitIds: string[] = [];
    const importLineIds: string[] = [];
    const lines: Array<{
      product_name: string;
      description?: string | null;
      quantity: number;
      unit_cost: number;
      tax_rate: number;
    }> = [];

    for (const line of poLines) {
      const product = (line.productName || "").trim();
      if (!product) continue;
      const description = (line.description || "").trim();
      const hsn = (line.hsnSac || "").trim();
      let productName = product;
      if (hsn) {
        productName = `${productName} | HSN ${hsn}`.slice(0, 255);
      }
      const taxRate = Math.max(0, Number(line.taxPercentage) || 0);

      if (line.fromStock) {
        const available = unitsByProduct.get(product) ?? [];
        const qty = Math.min(
          Math.max(1, Math.floor(line.quantity)),
          available.length || line.quantity,
        );
        const consume = available.slice(0, Math.min(qty, available.length));
        for (const row of consume) {
          if (row.stock_unit_id) stockUnitIds.push(row.stock_unit_id);
          else if (row.import_line_id) importLineIds.push(row.import_line_id);
        }
        if (consume.length === 0 && available.length === 0) continue;
        const stockUnitCost = moneyValue(line.unitCost);
        if (stockUnitCost <= 0) {
          setError(`Line '${product}' needs a rate greater than 0.`);
          return;
        }
        lines.push({
          product_name: productName,
          description: description || null,
          quantity: consume.length > 0 ? consume.length : qty,
          unit_cost: stockUnitCost,
          tax_rate: taxRate,
        });
        continue;
      }

      const quantity = Math.max(0, line.quantity);
      if (quantity <= 0) continue;
      const unitCost = moneyValue(line.unitCost);
      if (unitCost <= 0) {
        setError(`Line '${product}' needs a rate greater than 0.`);
        return;
      }
      lines.push({
        product_name: productName,
        description: description || null,
        quantity,
        unit_cost: unitCost,
        tax_rate: taxRate,
      });
    }

    if (lines.length === 0) {
      setError("Add at least one line with a product name and quantity greater than 0.");
      return;
    }
    if (selectedKeys.size > 0 && stockUnitIds.length === 0 && importLineIds.length === 0) {
      setError("Selected stock units are missing inventory IDs. Reload the page and try again.");
      return;
    }

    setBusy(true);
    setError(null);
    setSaveNotice(null);
    try {
      const order = await createPoFromInventory({
        vendor_id: vendorId,
        entity_code: entityCode,
        document_date: documentDate,
        payment_terms: paymentTerms,
        expected_delivery_date: vendorEdd || null,
        approved_by_name: null,
        lines,
        stock_unit_ids: stockUnitIds,
        import_line_ids: importLineIds,
        existing_order_id: orderIdParam || null,
        freight_amount: freight,
        freight_tax_rate: freightTaxable ? 18 : 0,
        source_of_supply: normalizeIndianState(vendorSupplyState) || null,
        billing_address: stripGstPanFromAddress(billingAddress.trim()),
        shipping_address: stripGstPanFromAddress(shippingAddress.trim()),
        customer_name: customerName.trim(),
      });
      const branchId = orgScope?.branch_id || order.branch_id || "";
      if (pendingAttachments.length > 0) {
        if (!branchId) {
          throw new Error("Select a branch in your session before attaching documents.");
        }
        for (const file of pendingAttachments) {
          await uploadScmPoAttachment(order.id, {
            file_name: file.name,
            content_base64: await fileToBase64(file),
            content_type: file.type || "application/octet-stream",
            branch_id: branchId,
            company_id: orgScope?.company_id || order.company_id || null,
            category: "other",
            remarks: file.name,
          });
        }
        setPendingAttachments([]);
        const docs = await listScmPoAttachments(order.id).catch(
          () => [] as ScmCommercialAttachment[],
        );
        setSavedAttachments(docs);
      }
      if (mode === "draft") {
        const qs = new URLSearchParams();
        qs.set("orderId", order.id);
        if (fromInventory) qs.set("from", "inventory");
        const snapshot = scratchSnapshotRef.current;
        if (snapshot) {
          writeManualCreatePoScratch(
            manualCreatePoScratchKey({ fromInventory, orderId: order.id }),
            { ...snapshot, pendingAttachments: [] },
          );
        }
        skipScratchSaveRef.current = true;
        clearManualCreatePoScratch(
          manualCreatePoScratchKey({ fromInventory, orderId: null }),
        );
        if (orderIdParam !== order.id) {
          router.replace(`/procurement/orders/create?${qs.toString()}`);
        }
        setSaveNotice("Draft saved. The form stays at this stage so you can continue editing.");
        setBusy(false);
        return;
      }
      skipScratchSaveRef.current = true;
      clearManualCreatePoScratchFlow({ fromInventory, orderId: order.id });
      clearManualCreatePoScratch(
        manualCreatePoScratchKey({ fromInventory, orderId: orderIdParam }),
      );
      const poPdf = await buildScmPoPrintPdfAttachment(order.id, {
        lines: lines.map((ln) => ({
          product_name: ln.product_name,
          description: ln.description,
          quantity: ln.quantity,
          unit_cost: ln.unit_cost,
          tax_rate: ln.tax_rate,
        })),
      });
      await requestScmFinalizeApproval(order.id, {
        po_pdf_base64: poPdf?.base64 ?? null,
        po_pdf_filename: poPdf?.filename ?? null,
      });
      router.replace(`/procurement/orders/${order.id}?approval=pending`);
    } catch (err) {
      setError(formatApiError(err, "Failed to create purchase order"));
      setBusy(false);
    }
  }

  const backHref = fromInventory ? "/procurement/inventory" : "/procurement/orders";
  const backLabel = fromInventory ? "Inventory" : "Purchase Orders";

  return (
    <div className={cn(procurementUi.page, "max-w-[1400px]")}>
      <PageHeader
        backHref={backHref}
        backLabel={backLabel}
        title={orderIdParam ? "Edit purchase order" : "Create purchase order"}
        titleClassName="text-2xl font-semibold tracking-tight sm:text-3xl"
      />

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      {saveNotice ? (
        <div className="rounded-md border border-border bg-muted/20 px-3 py-2 text-sm text-foreground">
          {saveNotice}
        </div>
      ) : null}

      <section className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">PO details</h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <FinanceField label="PO number" error={peekError ?? undefined}>
            <Input
              readOnly
              className="h-8 font-mono text-sm font-medium tabular-nums"
              value={peekBusy ? "Loading…" : nextPo || "-"}
            />
          </FinanceField>

          <FinanceField label="Purchase date">
            <Input
              type="date"
              className="h-8"
              value={documentDate}
              disabled={busy}
              onChange={(e) => setDocumentDate(e.target.value)}
            />
          </FinanceField>

          <FinanceField label="Payment terms">
            <Input
              className="h-8"
              value={paymentTerms}
              disabled={busy}
              onChange={(e) => setPaymentTerms(e.target.value)}
            />
          </FinanceField>

          <FinanceField label="EDD *">
            <Input
              type="date"
              required
              className="h-8 cursor-pointer transition-colors duration-200"
              value={vendorEdd}
              disabled={busy}
              onChange={(e) => setVendorEdd(e.target.value)}
              aria-label="Expected delivery date"
            />
          </FinanceField>

          <FinanceField label="Customer name *">
            <Input
              className="h-8"
              value={customerName}
              disabled={busy}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Customer for this PO"
              aria-label="Customer name"
            />
          </FinanceField>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">Vendor</h2>
        <div className="space-y-4">
          <div className="max-w-xl">
            <div className="flex gap-2">
              <FinanceSelect
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                disabled={busy || loading}
                className="min-w-0 flex-1"
              >
                <option value="">Select vendor</option>
                {sortedVendors.map((v) => {
                  const hasState = vendorHasSupplyState(v);
                  return (
                    <option key={v.id} value={v.id} disabled={!hasState}>
                      {hasState
                        ? `${v.label}${vendorPickerDetail(v) ? ` — ${vendorPickerDetail(v)}` : ""}`
                        : vendorLabelWithStates(v)}
                    </option>
                  );
                })}
              </FinanceSelect>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 cursor-pointer transition-colors duration-200"
                disabled={busy}
                onClick={openVendorDialog}
              >
                <Plus className="mr-1 size-3.5" />
                Add vendor
              </Button>
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Vendors without State on Primary Address cannot be used for Create PO — fill State
              on the vendor master first (needed for IGST / CGST / SGST).
            </p>
          </div>

          {vendorId ? (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <FinanceField
                  label="Vendor supply state *"
                  error={
                    vendorStateMissing
                      ? "State is required on the vendor master before Create PO."
                      : undefined
                  }
                >
                  {vendorStateOptions.length > 1 ? (
                    <FinanceSelect
                      value={vendorSupplyState}
                      onChange={(e) => setVendorSupplyState(e.target.value)}
                      disabled={busy}
                      aria-label="Vendor supply state"
                      aria-required
                    >
                      <option value="">Select state…</option>
                      {vendorStateOptions.map((state) => (
                        <option key={state} value={state}>
                          {state}
                        </option>
                      ))}
                    </FinanceSelect>
                  ) : vendorStateOptions.length === 1 ? (
                    <Input
                      value={vendorSupplyState}
                      readOnly
                      className="h-8 cursor-default bg-muted/30 font-medium text-foreground"
                      aria-label="Vendor supply state"
                    />
                  ) : (
                    <Input
                      value=""
                      readOnly
                      placeholder="State not defined"
                      className="h-8 cursor-default border-amber-300 bg-amber-50/80 font-medium text-amber-950"
                      aria-label="Vendor supply state"
                      aria-invalid
                    />
                  )}
                </FinanceField>
                <FinanceField label="GST number">
                  <Input
                    value={vendorGstNumber || "-"}
                    readOnly
                    className="h-8 cursor-default bg-muted/30 font-medium text-foreground"
                    aria-label="Vendor GST number"
                  />
                </FinanceField>
              </div>
              {vendorStateMissing ? (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  State not defined for this vendor.{" "}
                  <Link
                    href="/procurement/vendors"
                    className="font-semibold underline underline-offset-2 transition-colors duration-200 hover:text-amber-800"
                  >
                    Open Vendors
                  </Link>
                  , edit the vendor, fill State on Primary Address, then create the PO.
                </p>
              ) : null}
              <FinanceField label="Vendor billing address">
                <FinanceTextarea
                  value={vendorBillingAddressText}
                  readOnly
                  rows={Math.min(12, Math.max(5, vendorBillingAddressText.split(/\n/).length + 1))}
                  placeholder="No address on file for this state"
                  className="min-h-[7rem] cursor-default resize-none overflow-hidden whitespace-pre-wrap bg-muted/30 font-medium text-foreground"
                />
              </FinanceField>
            </div>
          ) : null}
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Our company &amp; addresses
        </h2>
        <div className="mb-4 max-w-md">
          <FinanceField label="Entity">
            <FinanceSelect
              value={entityCode}
              onChange={(e) => applyEntityLocation(e.target.value)}
              disabled={busy || loading}
            >
              {COMPANY_PO_LOCATIONS.map((opt) => (
                <option key={opt.entityCode} value={opt.entityCode}>{opt.label}</option>
              ))}
            </FinanceSelect>
          </FinanceField>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-x-6">
          <FinanceField label="Billing address">
            <FinanceTextarea
              value={stripGstPanFromAddress(billingAddress)}
              readOnly
              rows={8}
              className="min-h-[11rem] cursor-default resize-none overflow-y-auto bg-muted/30 font-medium text-foreground"
            />
          </FinanceField>
          <div className="block space-y-1">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Shipping address
            </span>
            <div className="flex items-start gap-2">
              {showShippingDropdown ? (
                <div ref={shippingMenuRef} className="relative min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={busy}
                    aria-haspopup="listbox"
                    aria-expanded={shippingMenuOpen}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setShippingMenuOpen((open) => !open);
                    }}
                    className={cn(
                      "flex min-h-[11rem] w-full cursor-pointer items-start gap-2 rounded-lg border border-input bg-muted/30 px-2.5 py-2 text-left text-sm font-medium text-foreground transition-colors duration-200",
                      "hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                      busy && "cursor-not-allowed opacity-50",
                    )}
                  >
                    <span className="min-w-0 flex-1 whitespace-pre-wrap">{shippingAddress}</span>
                    <ChevronDown
                      className={cn(
                        "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-200",
                        shippingMenuOpen && "rotate-180",
                      )}
                    />
                  </button>
                  {shippingMenuOpen && !busy ? (
                    <ul
                      role="listbox"
                      className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-md"
                    >
                      {shippingSelectOptions.map((option) => {
                        const selected = shippingAddressId === option.id;
                        return (
                          <li key={option.id} role="option" aria-selected={selected}>
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onShippingAddressChange(option.id);
                              }}
                              className={cn(
                                "w-full cursor-pointer rounded-md px-2.5 py-2 text-left text-sm font-medium whitespace-pre-wrap transition-colors duration-150",
                                selected
                                  ? "bg-primary/10 text-foreground"
                                  : "text-foreground hover:bg-muted/60",
                              )}
                            >
                              {option.address}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              ) : (
                <FinanceTextarea
                  value={shippingAddress}
                  readOnly
                  rows={8}
                  className="min-h-[11rem] min-w-0 flex-1 cursor-default resize-none overflow-y-auto bg-muted/30 font-medium text-foreground"
                />
              )}
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-8 shrink-0 cursor-pointer transition-colors duration-200"
                disabled={busy}
                onClick={openCustomShippingDialog}
                aria-label="Add one-time shipping address for this PO"
                title="Add one-time shipping address for this PO"
              >
                <Plus className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      </section>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div>
            <h2 className="text-sm font-medium tracking-tight text-foreground">Line items</h2>
            <p className="text-xs text-muted-foreground">
              Stock-selected lines deduct inventory on create. Add manual lines for products not from stock.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              disabled={busy}
              onClick={() => setPoLines((current) => [...current, newLine()])}
            >
              <Plus className="mr-1.5 size-3.5" />
              Add line
            </Button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead className="border-b border-border bg-muted/20 text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5">Product</th>
                <th className="px-3 py-2.5">Description</th>
                <th className="px-3 py-2.5">HSN/SAC</th>
                <th className="px-3 py-2.5 text-right">Qty</th>
                <th className="px-3 py-2.5 text-right">Rate (INR)</th>
                <th className="px-3 py-2.5 text-right">Tax %</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5 text-right"> </th>
              </tr>
            </thead>
            <tbody>
              {poLines.map((line) => (
                <tr key={line.id} className="border-b border-border/60">
                  <td className="px-3 py-2">
                    <Input
                      className="h-8"
                      value={line.productName}
                      disabled={busy || Boolean(line.fromStock)}
                      readOnly={Boolean(line.fromStock)}
                      placeholder="Product name"
                      onChange={(e) =>
                        updatePoLine(line.id, { productName: e.target.value })
                      }
                    />
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      className="h-8"
                      value={line.description}
                      disabled={busy}
                      placeholder="Description"
                      onChange={(e) =>
                        updatePoLine(line.id, { description: e.target.value })
                      }
                    />
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      className="h-8 w-28"
                      value={line.hsnSac}
                      disabled={busy}
                      placeholder="HSN/SAC"
                      onChange={(e) =>
                        updatePoLine(line.id, { hsnSac: e.target.value })
                      }
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Input
                      className="ml-auto h-8 w-20 text-right tabular-nums"
                      inputMode="numeric"
                      value={String(line.quantity)}
                      disabled={busy || Boolean(line.fromStock)}
                      readOnly={Boolean(line.fromStock)}
                      onChange={(e) => {
                        const n = Math.max(0, Math.floor(toNumber(e.target.value)));
                        updatePoLine(line.id, { quantity: n });
                      }}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Input
                      className="ml-auto h-8 w-28 text-right tabular-nums"
                      inputMode="decimal"
                      value={line.unitCost}
                      disabled={busy}
                      onChange={(e) => {
                        const next = parseMoneyDraft(e.target.value);
                        if (next === null) return;
                        updatePoLine(line.id, { unitCost: next });
                      }}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <FinanceSelect
                      value={line.taxPercentage}
                      onChange={(e) =>
                        updatePoLine(line.id, { taxPercentage: e.target.value })
                      }
                      disabled={busy}
                      className="ml-auto h-8 w-[88px]"
                    >
                      {TAX_OPTIONS.map((pct) => (
                        <option key={pct} value={pct}>{pct}%</option>
                      ))}
                    </FinanceSelect>
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {(line.quantity * moneyValue(line.unitCost)).toFixed(2)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex justify-end gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="cursor-pointer text-muted-foreground transition-colors duration-200 hover:text-foreground"
                        disabled={busy}
                        aria-label="Duplicate line"
                        title="Duplicate line"
                        onClick={() => duplicatePoLine(line.id)}
                      >
                        <Copy className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="cursor-pointer text-muted-foreground transition-colors duration-200 hover:text-destructive"
                        disabled={busy || line.fromStock || poLines.length <= 1}
                        aria-label="Remove line"
                        title="Remove line"
                        onClick={() => removePoLine(line.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <section className="grid gap-4 rounded-lg border border-border bg-card p-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <FinanceField label="Freight (INR)">
              <Input
                className="h-8 tabular-nums"
                inputMode="decimal"
                value={freightAmount}
                disabled={busy}
                onChange={(e) => setFreightAmount(e.target.value)}
              />
            </FinanceField>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={freightTaxable}
              disabled={busy}
              onChange={(e) => setFreightTaxable(e.target.checked)}
            />
            Apply GST on freight (18% when taxable)
          </label>
        </div>
        <div className="space-y-2 rounded-md border border-border/60 bg-muted/15 p-4 text-sm">
          <div className="flex justify-between tabular-nums">
            <span className="text-muted-foreground">Items subtotal</span>
            <span>{itemsSubtotal.toFixed(2)}</span>
          </div>
          <div className="flex justify-between tabular-nums">
            <span className="text-muted-foreground">Freight</span>
            <span>{freight.toFixed(2)}</span>
          </div>
          {taxBreakdown.length > 0 ? (
            taxBreakdown.map((tax) => (
              <div key={tax.label} className="flex justify-between tabular-nums">
                <span className="text-muted-foreground">{tax.label}</span>
                <span>{tax.amountInr.toFixed(2)}</span>
              </div>
            ))
          ) : (
            <div className="flex justify-between tabular-nums">
              <span className="text-muted-foreground">GST</span>
              <span>{gstAmount.toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between border-t border-border/60 pt-2 text-base font-semibold tabular-nums">
            <span>Estimated total</span>
            <span>{grandTotal.toFixed(2)}</span>
          </div>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Attach document *</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">
              At least one supporting document is required to save a draft or send for approval.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer gap-1.5 transition-colors duration-200"
            disabled={busy || loading}
            onClick={() => attachInputRef.current?.click()}
          >
            <Paperclip className="size-3.5" aria-hidden />
            Attach document
          </Button>
          <input
            ref={attachInputRef}
            type="file"
            className="hidden"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              if (files.length === 0) return;
              try {
                for (const file of files) assertSafeUploadFile(file);
              } catch (err) {
                setError(
                  err instanceof Error && err.message.trim()
                    ? err.message
                    : "This file type cannot be attached.",
                );
                return;
              }
              setPendingAttachments((current) => [...current, ...files]);
              setError(null);
            }}
          />
        </div>
        {savedAttachments.length + pendingAttachments.length === 0 ? (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            No document attached yet. Attach a file before Draft PO or Send for admin approval.
          </p>
        ) : (
          <ul className="space-y-2">
            {savedAttachments.map((doc) => (
              <li
                key={doc.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/10 px-3 py-2 text-xs"
              >
                <span className="min-w-0 truncate font-medium text-foreground">
                  {doc.file_name}
                </span>
                <span className="shrink-0 text-muted-foreground">Saved</span>
              </li>
            ))}
            {pendingAttachments.map((file, index) => (
              <li
                key={`${file.name}-${file.size}-${index}`}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-3 py-2 text-xs"
              >
                <span className="min-w-0 truncate font-medium text-foreground">{file.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 cursor-pointer px-2 text-muted-foreground transition-colors duration-200 hover:text-destructive"
                  disabled={busy}
                  onClick={() =>
                    setPendingAttachments((current) =>
                      current.filter((_, idx) => idx !== index),
                    )
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap justify-end gap-2">
        <Link
          href={backHref}
          className={cn(
            buttonVariants({ variant: "outline" }),
            "cursor-pointer transition-colors duration-200",
          )}
        >
          Cancel
        </Link>
        <Button
          type="button"
          variant="outline"
          className="cursor-pointer transition-colors duration-200"
          disabled={busy || loading || pdfBusy || !vendorId || vendorStateMissing}
          onClick={() => void onPreviewDraftPdf()}
          title={
            vendorStateMissing
              ? "Fill State on the vendor master before previewing the PO"
              : "Preview draft PO PDF with DRAFT watermark"
          }
        >
          <Eye className="mr-1.5 size-3.5" />
          {pdfBusy ? "Preparing…" : "Preview PO PDF"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="cursor-pointer border-slate-300 bg-white text-slate-800 transition-colors duration-200 hover:bg-slate-100 hover:text-slate-900"
          disabled={
            busy ||
            loading ||
            pdfBusy ||
            !vendorId ||
            vendorStateMissing ||
            savedAttachments.length + pendingAttachments.length === 0
          }
          onClick={() => {
            setError(null);
            setDraftDialogOpen(true);
          }}
          title={
            vendorStateMissing
              ? "Fill State on the vendor master before saving a draft PO"
              : "Save as draft with the same company PO number. It is not sent for approval."
          }
        >
          {busy ? "Saving draft…" : "Draft PO"}
        </Button>
        <Button
          type="button"
          className="cursor-pointer transition-colors duration-200"
          disabled={
            busy ||
            loading ||
            pdfBusy ||
            !vendorId ||
            vendorStateMissing ||
            savedAttachments.length + pendingAttachments.length === 0
          }
          onClick={() => void onCreatePo("finalize")}
          title={
            vendorStateMissing
              ? "Fill State on the vendor master before creating the PO"
              : undefined
          }
        >
          {busy ? "Sending…" : "Send for admin approval"}
        </Button>
      </div>

      {vendorDialogOpen ? (
        <div
          className="fixed inset-0 z-[210] flex items-center justify-center bg-foreground/40 p-4"
          role="presentation"
          onClick={() => {
            if (!vendorDialogBusy) setVendorDialogOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-medium">Add vendor</h3>
            {vendorDialogError ? (
              <p className="mt-2 text-sm text-destructive">{vendorDialogError}</p>
            ) : null}
            <div className="mt-4">
              <VendorFormFields
                value={vendorDraft}
                onChange={setVendorDraft}
                disabled={vendorDialogBusy}
                showVendorType={false}
              />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                disabled={vendorDialogBusy}
                onClick={() => setVendorDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                disabled={vendorDialogBusy}
                onClick={() => void saveVendorDialog()}
              >
                {vendorDialogBusy ? "Saving…" : "Save vendor"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={draftDialogOpen}
        title="Save PO as draft?"
        confirmLabel={busy ? "Saving…" : "Save draft"}
        cancelLabel="Cancel"
        busy={busy}
        overlayClassName="z-[220]"
        onConfirm={() => {
          setDraftDialogOpen(false);
          void onCreatePo("draft");
        }}
        onCancel={() => {
          if (!busy) setDraftDialogOpen(false);
        }}
      >
        <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            The purchase order is saved as a draft with the company PO number shown on this page.
            It is not sent for approval. You can edit it later and send it when ready.
          </p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={customShippingOpen}
        title="One-time shipping address"
        description="Used on this purchase order only. Not saved to company address lists for later POs."
        confirmLabel="Use this address"
        cancelLabel="Cancel"
        contentClassName="max-w-lg max-h-[85vh] overflow-y-auto p-6"
        onConfirm={applyCustomShipping}
        onCancel={() => {
          setCustomShippingOpen(false);
          setCustomShippingError(null);
        }}
      >
        <div className="mt-4 space-y-3">
          {customShippingError ? (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
              {customShippingError}
            </p>
          ) : null}
          <FinanceField label="Company name *">
            <Input
              value={customShippingDraft.companyName}
              onChange={(e) =>
                setCustomShippingDraft((current) => ({
                  ...current,
                  companyName: e.target.value,
                }))
              }
              className="h-9"
            />
          </FinanceField>
          <FinanceField label="Street *">
            <Input
              value={customShippingDraft.street}
              onChange={(e) =>
                setCustomShippingDraft((current) => ({
                  ...current,
                  street: e.target.value,
                }))
              }
              className="h-9"
            />
          </FinanceField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FinanceField label="City *">
              <Input
                value={customShippingDraft.city}
                onChange={(e) =>
                  setCustomShippingDraft((current) => ({
                    ...current,
                    city: e.target.value,
                  }))
                }
                className="h-9"
              />
            </FinanceField>
            <FinanceField label="Pincode *">
              <Input
                value={customShippingDraft.pincode}
                onChange={(e) =>
                  setCustomShippingDraft((current) => ({
                    ...current,
                    pincode: e.target.value,
                  }))
                }
                className="h-9"
              />
            </FinanceField>
          </div>
          <FinanceField label="State *">
            <FinanceSelect
              value={customShippingDraft.state}
              onChange={(e) =>
                setCustomShippingDraft((current) => ({
                  ...current,
                  state: e.target.value,
                }))
              }
            >
              <option value="">Select state…</option>
              {INDIAN_STATES.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </FinanceSelect>
          </FinanceField>
        </div>
      </ConfirmDialog>

      {pdfPreviewDataUrl
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
              role="dialog"
              aria-modal="true"
              aria-label="PO preview"
            >
              <div className="flex max-h-[90vh] w-full max-w-3xl flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-sm">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    PO preview
                  </h2>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="cursor-pointer transition-colors duration-200"
                    onClick={() => setPdfPreviewDataUrl(null)}
                  >
                    Close
                  </Button>
                </div>
                <DocumentPreviewContent
                  fileName="PO-preview.pdf"
                  dataUrl={pdfPreviewDataUrl}
                  mimeType="application/pdf"
                  viewOnly
                  nativePdf
                  frameClassName="max-h-[70vh]"
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
