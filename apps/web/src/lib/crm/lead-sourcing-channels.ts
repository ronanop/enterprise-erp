/** Lead sourcing channels driven by selected lead product types. */

/** B2B / Open Market — offered for every selected product type. */
export const HARDWARE_SOURCING_CHANNELS = ["B2B", "Open Market"] as const;
export const SERVICE_SOURCING_CHANNELS = ["Outsourced", "Cache Service"] as const;

export type HardwareSourcingChannel = (typeof HARDWARE_SOURCING_CHANNELS)[number];
export type ServiceSourcingChannel = (typeof SERVICE_SOURCING_CHANNELS)[number];

/**
 * Stored in ``lead.deal_type`` as JSON, e.g.
 * ``{"hardware":["B2B"],"software":["Open Market"],"service":"Outsourced"}``.
 * Product-type keys are lower-cased type names; ``service`` (singular) is the
 * Services delivery channel read by the API for service POs.
 */
export type LeadSourcingChannels = {
  /** B2B / Open Market per product type key (see ``sourcingChannelKey``). */
  byType?: Record<string, string[]>;
  service?: string;
};

const SERVICE_DELIVERY_KEY = "service";

export function sourcingChannelKey(productType: string): string {
  return productType.trim().toLowerCase();
}

function hasServiceProductType(productTypes: readonly string[]): boolean {
  return productTypes.some((type) => {
    const normalized = sourcingChannelKey(type);
    return normalized === "services" || normalized === "service";
  });
}

/** Product types that need a B2B / Open Market choice (all selected types). */
export function leadSourcingProductTypes(productTypes: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const type of productTypes) {
    const label = type.trim();
    const key = sourcingChannelKey(label);
    if (!label || key === SERVICE_DELIVERY_KEY || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

export function leadNeedsServiceSourcing(productTypes: readonly string[]): boolean {
  return hasServiceProductType(productTypes);
}

function normalizeChannelList(value: unknown): string[] | undefined {
  const allowed = new Set<string>(HARDWARE_SOURCING_CHANNELS);
  const fromList = (items: unknown[]): string[] =>
    items
      .map((item) => String(item ?? "").trim())
      .filter((item) => item && allowed.has(item));

  if (Array.isArray(value)) {
    const rows = fromList(value);
    return rows.length > 0 ? rows : undefined;
  }
  if (typeof value === "string") {
    const rows = fromList(value.split(","));
    return rows.length > 0 ? rows : undefined;
  }
  return undefined;
}

export function parseLeadSourcingChannels(
  dealType: string | null | undefined,
): LeadSourcingChannels {
  const raw = (dealType ?? "").trim();
  if (!raw || !raw.startsWith("{")) {
    // Legacy free-text deal_type values are not mapped into the new channels.
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const byType: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key === SERVICE_DELIVERY_KEY) continue;
      const channels = normalizeChannelList(value);
      if (channels) byType[sourcingChannelKey(key)] = channels;
    }
    return {
      byType: Object.keys(byType).length > 0 ? byType : undefined,
      service: typeof parsed.service === "string" ? parsed.service : undefined,
    };
  } catch {
    return {};
  }
}

export function channelsForProductType(
  channels: LeadSourcingChannels,
  productType: string,
): string[] {
  return channels.byType?.[sourcingChannelKey(productType)] ?? [];
}

/** Product types still missing a B2B / Open Market choice. */
export function missingSourcingProductTypes(
  channels: LeadSourcingChannels,
  productTypes: readonly string[],
): string[] {
  return leadSourcingProductTypes(productTypes).filter(
    (type) => channelsForProductType(channels, type).length === 0,
  );
}

export function formatLeadSourcingChannels(
  channels: LeadSourcingChannels,
  productTypes: readonly string[],
): string | null {
  const payload: Record<string, string | string[]> = {};
  for (const type of leadSourcingProductTypes(productTypes)) {
    const selected = channelsForProductType(channels, type);
    if (selected.length > 0) payload[sourcingChannelKey(type)] = selected;
  }
  if (hasServiceProductType(productTypes) && channels.service?.trim()) {
    payload[SERVICE_DELIVERY_KEY] = channels.service.trim();
  }
  if (Object.keys(payload).length === 0) return null;
  return JSON.stringify(payload);
}

export function displayLeadSourcingChannels(
  dealType: string | null | undefined,
  productType: string | null | undefined,
): string {
  const types = (productType ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const channels = parseLeadSourcingChannels(dealType);
  const parts: string[] = [];
  for (const type of leadSourcingProductTypes(types)) {
    const selected = channelsForProductType(channels, type);
    if (selected.length > 0) parts.push(`${type}: ${selected.join(", ")}`);
  }
  if (hasServiceProductType(types) && channels.service) {
    parts.push(`Service delivery: ${channels.service}`);
  }
  if (parts.length > 0) return parts.join("; ");
  const legacy = (dealType ?? "").trim();
  if (legacy && !legacy.startsWith("{")) return legacy;
  return "-";
}
