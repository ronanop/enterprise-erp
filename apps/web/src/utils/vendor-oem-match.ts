import type {
  VendorAddressEntry,
  VendorOption,
} from "@/services/procurement-service";
import { normalizeIndianState } from "@/utils/indian-states";

/** True when the vendor master has at least one address State (not Source of Supply). */
export function vendorHasSupplyState(
  vendor: VendorOption | null | undefined,
): boolean {
  return vendorSupplyStates(vendor).length > 0;
}

/** Vendor name with address State(s) for Create PO pickers. */
export function vendorLabelWithStates(
  vendor: VendorOption | null | undefined,
): string {
  const name = (vendor?.label || "").trim();
  if (!name) return "";
  const states = vendorSupplyStates(vendor);
  if (states.length === 0) return `${name} (State not defined)`;
  return `${name} — ${states.join(", ")}`;
}

/**
 * Unique address States from the vendor master (full names, e.g. Haryana not HR).
 * IGST / CGST+SGST place-of-supply uses this State only — never Source of Supply.
 */
export function vendorSupplyStates(
  vendor: VendorOption | null | undefined,
): string[] {
  if (!vendor?.addressEntries?.length) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of vendor.addressEntries) {
    const state = normalizeIndianState(
      entry.billing?.state || entry.shipping?.state || "",
    );
    if (!state) continue;
    const key = state.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(state);
  }
  return out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/**
 * Block PO create when the vendor master has no address State.
 * IGST vs CGST+SGST is driven by that State (not Source of Supply).
 */
export function vendorMissingSupplyStateMessage(
  vendor: VendorOption | null | undefined,
  options?: { supplyStateOnForm?: string | null },
): string | null {
  if (!vendor) return null;
  const bookStates = vendorSupplyStates(vendor);
  const formState = normalizeIndianState(options?.supplyStateOnForm || "");
  const name = (vendor.label || "This vendor").trim() || "This vendor";
  if (bookStates.length === 0) {
    return `${name} has no State on Primary Address. Open Vendors → Edit vendor, fill State, then create the PO. IGST / CGST / SGST depend on that state.`;
  }
  if (!formState) {
    return "Select the vendor State before creating the PO. GST (IGST / CGST / SGST) is calculated from that state.";
  }
  const allowed = bookStates.some(
    (state) => state.toLowerCase() === formState.toLowerCase(),
  );
  if (!allowed) {
    return `Selected State must match ${name}'s address State on the vendor master (${bookStates.join(", ")}).`;
  }
  return null;
}

/** Address entry matching a billing/shipping State (falls back to first entry). */
export function findVendorAddressEntryByState(
  vendor: VendorOption | null | undefined,
  state: string | null | undefined,
): { entry: VendorAddressEntry; index: number } | null {
  if (!vendor?.addressEntries?.length) return null;
  const needle = normalizeIndianState(state).toLowerCase();
  if (!needle) {
    return { entry: vendor.addressEntries[0], index: 0 };
  }
  const index = vendor.addressEntries.findIndex((entry) => {
    const candidates = [entry.billing?.state, entry.shipping?.state].map((value) =>
      normalizeIndianState(value).toLowerCase(),
    );
    return candidates.includes(needle);
  });
  if (index < 0) return null;
  return { entry: vendor.addressEntries[index], index };
}

function tidyAddressSpacing(text: string): string {
  return text
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .replace(/,+/g, ",")
    .replace(/\s+,/g, ",")
    .replace(/,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function collapseDuplicateAddressSegments(text: string): string {
  const parts = tidyAddressSpacing(text)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }
  return out.join(", ");
}

function stripTrailingAddressParts(street: string, parts: string[]): string {
  let value = street;
  let changed = true;
  while (changed) {
    changed = false;
    for (const part of parts) {
      const token = (part || "").trim();
      if (!token) continue;
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|,)\\s*${escaped}\\s*$`, "i");
      if (re.test(value)) {
        value = value.replace(re, "").replace(/[,\s]+$/g, "").trim();
        changed = true;
      }
    }
  }
  return value;
}

/** Street + city / state / pincode / country, without repeating those fields. */
export function formatVendorPdfAddress(
  billing?: {
    street?: string | null;
    city?: string | null;
    state?: string | null;
    pincode?: string | null;
    country?: string | null;
  } | null,
  fallback = "",
): string {
  const city = (billing?.city || "").trim();
  const state = (billing?.state || "").trim();
  const pincode = (billing?.pincode || "").trim();
  const country = (billing?.country || "").trim();
  let street = collapseDuplicateAddressSegments(
    (billing?.street || fallback || "").trim(),
  );
  street = stripTrailingAddressParts(street, [city, state, pincode, country]);
  const lines: string[] = [];
  if (street) lines.push(street);
  const cityStatePin = [city, state, pincode].filter(Boolean).join(", ");
  if (cityStatePin) lines.push(cityStatePin);
  if (country) lines.push(country);
  return lines.join("\n");
}

/** Display address for a vendor + selected state. */
export function vendorAddressForState(
  vendor: VendorOption | null | undefined,
  state: string | null | undefined,
): string {
  const matched = findVendorAddressEntryByState(vendor, state);
  if (!matched) {
    return formatVendorPdfAddress(null, vendor?.address || "");
  }
  const billing = matched.entry.billing;
  if (billing && (billing.street || billing.city || billing.pincode)) {
    return formatVendorPdfAddress(billing);
  }
  return formatVendorPdfAddress(null, matched.entry.address || vendor?.address || "");
}

/** Split CRM multi-select party names (comma / semicolon). */
export function splitPartyNames(raw: string | null | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw
    .replace(/;/g, ",")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Rank party→vendor label. Higher is better (exact > first-word > token/prefix). */
export function scoreVendorLabelForParty(label: string, party: string): number {
  const key = label.trim().toLowerCase();
  const needle = party.trim().toLowerCase();
  if (!key || !needle) return 0;
  if (key === needle) return 4;
  const words = key.split(/\s+/);
  const first = words[0] || "";
  if (first === needle) return 3;
  const tokens = new Set(needle.split(/\s+/).filter(Boolean));
  if (first && tokens.has(first)) return 2;
  if (key.startsWith(`${needle} `) || key.startsWith(needle)) return 1;
  for (const token of tokens) {
    if (token === first || key.startsWith(`${token} `) || key.startsWith(token)) return 1;
  }
  return 0;
}

/** @deprecated OEM is brand, not vendor - use scoreVendorLabelForParty / matchVendorByDistributor. */
export function scoreVendorLabelForOem(label: string, oem: string): number {
  return scoreVendorLabelForParty(label, oem);
}

/** Short address/state line so same-named vendors stay distinguishable. */
export function vendorPickerDetail(vendor: VendorOption | null | undefined): string {
  if (!vendor) return "";
  const states = vendorSupplyStates(vendor);
  const address = (vendor.address || "").replace(/\s+/g, " ").trim();
  const shortAddress =
    address.length > 56 ? `${address.slice(0, 55).trimEnd()}…` : address;
  return [...states, shortAddress].filter(Boolean).join(" · ");
}

/** Resolve a plan/PO vendor by id first, then name+state, then name. */
export function matchVendorForPlanRow(
  vendors: VendorOption[],
  input: {
    vendorId?: string | null;
    name?: string | null;
    state?: string | null;
  },
): VendorOption | null {
  const id = (input.vendorId || "").trim();
  if (id) {
    const byId = vendors.find((row) => String(row.id) === id);
    if (byId) return byId;
  }
  const name = (input.name || "").trim();
  if (!name) return null;
  const needle = name.toLowerCase();
  const sameName = vendors.filter((row) => row.label.trim().toLowerCase() === needle);
  const state = normalizeIndianState(input.state).toLowerCase();
  if (state) {
    const byState = sameName.find((row) =>
      vendorSupplyStates(row).some((value) => value.toLowerCase() === state),
    );
    if (byState) return byState;
  }
  if (sameName.length === 1) return sameName[0];
  return matchVendorByDistributor(vendors, name);
}

/**
 * Pick best procurement vendor for a CRM distributor name.
 * Distributor ≡ vendor. OEM / brand must not be passed here.
 */
export function matchVendorByDistributor(
  vendors: VendorOption[],
  distributorName: string | null | undefined,
): VendorOption | null {
  const parties = splitPartyNames(distributorName).map((name) => name.toLowerCase());
  if (parties.length === 0) return null;

  const ranked = vendors
    .map((row) => {
      const score = Math.max(
        ...parties.map((party) => scoreVendorLabelForParty(row.label, party)),
        0,
      );
      return score > 0 ? { row, score, hasState: vendorHasSupplyState(row) } : null;
    })
    .filter(
      (entry): entry is { row: VendorOption; score: number; hasState: boolean } =>
        entry != null,
    )
    // Prefer a master record that already has State (needed for GST / Create PO).
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.hasState) - Number(a.hasState) ||
        a.row.label.length - b.row.label.length,
    );

  return ranked[0]?.row ?? null;
}

/** @deprecated Use matchVendorByDistributor - OEM is brand, not the buy-side vendor. */
export function matchVendorByOem(
  vendors: VendorOption[],
  _oemName: string | null | undefined,
  distributorName?: string | null,
): VendorOption | null {
  return matchVendorByDistributor(vendors, distributorName);
}

function normalizeDistributorDisplayName(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  // Legacy placeholder when OVF vendor rows had no distributor filled in CRM.
  if (trimmed.toLowerCase() === "vendor") return null;
  return trimmed;
}

/** Display name for procurement vendor column: CRM distributor only (not PO/master vendor). */
export function resolveVendorDisplayName(input: {
  vendor_name?: string | null;
  distributor_name?: string | null;
  oem_name?: string | null;
  open_distributor_names?: string[] | null;
}): string {
  const distributor = normalizeDistributorDisplayName(input.distributor_name);
  if (distributor) return distributor;
  const open = (input.open_distributor_names || [])
    .map((name) => normalizeDistributorDisplayName(name))
    .filter((name): name is string => Boolean(name));
  if (open.length > 0) return open.join(", ");
  return "-";
}
