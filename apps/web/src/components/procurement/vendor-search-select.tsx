"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ChevronDown, Search } from "lucide-react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { VendorOption } from "@/services/procurement-service";
import {
  IN_STOCK_DISTRIBUTOR_LABEL,
  isInStockDistributor,
} from "@/utils/ovf-stock";
import { vendorPickerDetail, vendorSupplyStates } from "@/utils/vendor-oem-match";

type MenuCoords = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
};

type VendorPickRow = {
  id?: string;
  label: string;
  states: string[];
  detail: string;
  selectable: boolean;
};

type VendorSearchSelectProps = {
  value: string;
  vendors: VendorOption[];
  onChange: (label: string, vendor: VendorOption | null) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** Always offer IN STOCK as the first selectable option. */
  includeInStock?: boolean;
  /**
   * Vendors without State stay visible but disabled — Create PO needs State for GST.
   * Defaults to true.
   */
  requireSupplyState?: boolean;
  /** Exact vendor master row when several records share the same name. */
  selectedVendorId?: string | null;
};

export function VendorSearchSelect({
  value,
  vendors,
  onChange,
  disabled = false,
  placeholder = "Select vendor…",
  className,
  includeInStock = false,
  requireSupplyState = true,
  selectedVendorId = null,
}: VendorSearchSelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const options = useMemo(() => {
    const rows: VendorPickRow[] = vendors
      .filter((vendor) => {
        const label = vendor.label.trim();
        return Boolean(label) && !isInStockDistributor(label);
      })
      .map((vendor) => {
        const states = vendorSupplyStates(vendor);
        return {
          id: vendor.id,
          label: vendor.label.trim(),
          states,
          detail: vendorPickerDetail(vendor),
          selectable: !requireSupplyState || states.length > 0,
        };
      });
    rows.sort((a, b) => {
      if (a.selectable !== b.selectable) return a.selectable ? -1 : 1;
      const byName = a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
      if (byName !== 0) return byName;
      return a.detail.localeCompare(b.detail, undefined, { sensitivity: "base" });
    });

    const withStock: VendorPickRow[] = includeInStock
      ? [{ label: IN_STOCK_DISTRIBUTOR_LABEL, states: [], detail: "", selectable: true }, ...rows]
      : rows;

    const current = value.trim();
    const hasCurrent = withStock.some((row) => {
      if (selectedVendorId && row.id) return row.id === selectedVendorId;
      return row.label.toLowerCase() === current.toLowerCase();
    });
    if (current && !hasCurrent && !isInStockDistributor(current)) {
      return [
        {
          id: selectedVendorId || undefined,
          label: current,
          states: [] as string[],
          detail: "",
          selectable: !requireSupplyState,
        },
        ...withStock,
      ];
    }
    return withStock;
  }, [vendors, value, includeInStock, requireSupplyState, selectedVendorId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((row) => {
      if (row.label.toLowerCase().includes(q)) return true;
      if (row.detail.toLowerCase().includes(q)) return true;
      return row.states.some((state) => state.toLowerCase().includes(q));
    });
  }, [options, search]);

  const selectedRow = useMemo(() => {
    const id = (selectedVendorId || "").trim();
    if (id) {
      const byId = options.find((row) => row.id === id);
      if (byId) return byId;
    }
    const key = value.trim().toLowerCase();
    if (!key) return null;
    return options.find((row) => row.label.toLowerCase() === key) || null;
  }, [options, selectedVendorId, value]);

  const selectedStates = selectedRow?.states || [];

  const valueMissingFromMaster = useMemo(() => {
    const key = value.trim().toLowerCase();
    if (!key || isInStockDistributor(value)) return false;
    if ((selectedVendorId || "").trim() && selectedRow?.id === selectedVendorId) return false;
    return !vendors.some((row) => row.label.trim().toLowerCase() === key);
  }, [value, vendors, selectedVendorId, selectedRow]);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menu = menuRef.current;
    const estimated = menu?.offsetHeight || 320;
    const gap = 4;
    const pad = 8;
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    const placeAbove = spaceBelow < estimated && spaceAbove > spaceBelow;
    const available = Math.max(140, placeAbove ? spaceAbove - gap : spaceBelow - gap);
    const width = Math.min(Math.max(rect.width, 280), window.innerWidth - pad * 2);
    let left = rect.left;
    left = Math.min(Math.max(pad, left), window.innerWidth - width - pad);
    const height = Math.min(estimated, available);
    const top = placeAbove
      ? Math.max(pad, rect.top - gap - height)
      : rect.bottom + gap;
    setCoords({ top, left, width, maxHeight: available });
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  function openPicker() {
    if (disabled) return;
    updatePosition();
    setOpen(true);
    setSearch("");
    window.setTimeout(() => searchRef.current?.focus(), 0);
  }

  function closePicker() {
    setOpen(false);
    setSearch("");
  }

  function selectOption(row: VendorPickRow) {
    if (!row.selectable) return;
    const vendor = row.id ? vendors.find((item) => item.id === row.id) || null : null;
    onChange(row.label, vendor);
    closePicker();
  }

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const id = requestAnimationFrame(() => updatePosition());
    return () => cancelAnimationFrame(id);
  }, [open, updatePosition, filtered.length, search]);

  useEffect(() => {
    if (!open) return;
    function onDocumentMouseDown(event: MouseEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      closePicker();
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closePicker();
    }
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDocumentMouseDown);
      window.addEventListener("keydown", onKey);
    }, 0);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDocumentMouseDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  const triggerText = value.trim() || placeholder;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => (open ? closePicker() : openPicker())}
        title={
          valueMissingFromMaster
            ? "Not in vendor master — first add this vendor in the vendor database."
            : value.trim() &&
                selectedStates.length === 0 &&
                !isInStockDistributor(value)
              ? "State not defined — fill State on the vendor master, then you can create a PO for this distributor."
              : value.trim() || undefined
        }
        className={cn(
          "flex h-8 w-full min-w-[160px] max-w-[360px] cursor-pointer items-center justify-between gap-1.5 rounded-md border border-border bg-background px-2 text-left text-xs transition-colors duration-200",
          "hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          disabled && "cursor-not-allowed opacity-70 hover:bg-background",
          !value.trim() && "text-muted-foreground",
          (valueMissingFromMaster ||
            (value.trim() &&
              selectedStates.length === 0 &&
              !isInStockDistributor(value))) &&
            "border-amber-300 text-amber-950",
          className,
        )}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="min-w-0 truncate">{triggerText}</span>
          {selectedStates.length > 0 ? (
            <span className="max-w-[42%] shrink-0 truncate text-[10px] font-normal text-muted-foreground">
              {selectedStates.join(", ")}
            </span>
          ) : null}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>

      {mounted && open && coords
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              className="fixed z-[220] overflow-hidden rounded-lg border border-border/80 bg-card shadow-lg"
              style={{
                top: coords.top,
                left: coords.left,
                width: Math.max(coords.width, 420),
                maxHeight: coords.maxHeight,
              }}
            >
              <div className="relative border-b border-border/60 p-2">
                <Search
                  className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  ref={searchRef}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search vendor, state, or address…"
                  className="h-8 pl-8 text-xs"
                  aria-label="Search vendors"
                />
              </div>
              <ul
                className="overflow-y-auto p-1"
                style={{ maxHeight: Math.max(96, coords.maxHeight - 52) }}
              >
                {filtered.length === 0 ? (
                  <li className="px-2.5 py-3 text-center text-xs text-muted-foreground">
                    No vendors match your search.
                  </li>
                ) : (
                  filtered.map((row, index) => {
                    const selected = row.id
                      ? row.id === (selectedVendorId || selectedRow?.id)
                      : row.label.toLowerCase() === value.trim().toLowerCase() &&
                        !selectedVendorId;
                    const missingState =
                      requireSupplyState &&
                      !row.selectable &&
                      !isInStockDistributor(row.label);
                    const vendorHref = row.id
                      ? `/procurement/vendors?edit=${encodeURIComponent(row.id)}`
                      : "/procurement/vendors";
                    const itemKey = row.id || `${row.label}-${index}`;
                    if (missingState) {
                      return (
                        <li key={itemKey}>
                          <div
                            role="option"
                            aria-selected={false}
                            aria-disabled
                            title="State not defined — fill State on the vendor master, then you can create a PO for this distributor."
                            className="flex w-full flex-col items-stretch rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground opacity-90"
                          >
                            <span className="flex min-w-0 items-baseline justify-between gap-2">
                              <span className="min-w-0 truncate font-medium">{row.label}</span>
                              {row.states.length > 0 ? (
                                <span className="shrink-0 text-[10px] text-muted-foreground">
                                  {row.states.join(", ")}
                                </span>
                              ) : null}
                            </span>
                            {row.detail ? (
                              <span className="mt-0.5 truncate text-[10px] leading-snug text-muted-foreground">
                                {row.detail}
                              </span>
                            ) : null}
                            <span className="mt-0.5 text-[10px] leading-snug text-amber-800">
                              State not defined —{" "}
                              <Link
                                href={vendorHref}
                                className="cursor-pointer font-semibold underline underline-offset-2 transition-colors duration-150 hover:text-amber-950"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  closePicker();
                                }}
                              >
                                open vendor page
                              </Link>{" "}
                              to fill State, then Create PO for this distributor.
                            </span>
                          </div>
                        </li>
                      );
                    }
                    return (
                      <li key={itemKey}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={selected}
                          title={row.detail ? `${row.label} — ${row.detail}` : row.label}
                          className={cn(
                            "flex w-full flex-col items-stretch rounded-md px-2.5 py-1.5 text-left text-xs transition-colors duration-150 cursor-pointer",
                            selected
                              ? "bg-sky-50 font-medium text-sky-950"
                              : "text-foreground hover:bg-muted/60",
                          )}
                          onClick={() => selectOption(row)}
                        >
                          <span className="flex min-w-0 items-baseline justify-between gap-2">
                            <span className="min-w-0 truncate font-medium">{row.label}</span>
                            {row.states.length > 0 ? (
                              <span className="max-w-[46%] shrink-0 truncate text-[10px] font-normal text-muted-foreground">
                                {row.states.join(", ")}
                              </span>
                            ) : null}
                          </span>
                          {row.detail ? (
                            <span className="mt-0.5 truncate text-[10px] font-normal text-muted-foreground">
                              {row.detail}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
