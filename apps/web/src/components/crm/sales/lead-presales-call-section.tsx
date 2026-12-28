"use client";

import { useEffect, useMemo, useState } from "react";
import { PhoneCall } from "lucide-react";

import { CrmSection } from "@/components/crm/crm-ui";
import { FinanceField } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  formatPresalesCallByProduct,
  isPresalesCallReadyForProducts,
  parsePresalesCallByProduct,
  presalesRowsForProductTypes,
  summarizePresalesCall,
  type PresalesCallByProduct,
  type PresalesCallProductEntry,
} from "@/lib/crm/lead-presales-call";
import {
  isCloudLeadProductType,
  isServicesOnlyLeadProductType,
  parseLeadProductTypes,
} from "@/lib/crm/lead-product-options";
import { ApiClientError } from "@/services/api-client";
import {
  listCrmMemberOptions,
  updateSalesLead,
  type Option,
  type SalesLead,
} from "@/services/sales-crm-service";

type LeadPresalesCallSectionProps = {
  lead: SalesLead;
  onSaved: (lead: SalesLead) => void;
};

type PresalesContactOption = {
  userId: string;
  label: string;
  email?: string;
};

/** Non-cloud sales leads with product type(s) must align PreSales before BOQ/SOW. */
function needsPresalesCallGate(lead: SalesLead): boolean {
  if (!lead.company_account_id) return false;
  if (isCloudLeadProductType(lead.product_type)) return false;
  const productTypes = parseLeadProductTypes(lead.product_type);
  return productTypes.length > 0;
}

function seedMapFromLead(lead: SalesLead): PresalesCallByProduct {
  const fromJson = parsePresalesCallByProduct(lead.presales_call_by_product);
  const productTypes = parseLeadProductTypes(lead.product_type);
  if (Object.keys(fromJson).length > 0) {
    const seeded: PresalesCallByProduct = {};
    for (const productType of productTypes) {
      const existing = fromJson[productType];
      seeded[productType] = existing
        ? {
            // Legacy "No" answers are cleared — alignment is mandatory.
            aligned: existing.aligned === true ? true : null,
            contact_name: existing.aligned === true ? existing.contact_name : "",
            contact_user_id: existing.aligned === true ? existing.contact_user_id : "",
          }
        : {
            aligned: null,
            contact_name: "",
            contact_user_id: "",
          };
    }
    return seeded;
  }
  // Legacy single-field leads: apply the same answer to every product type.
  if (lead.presales_call_aligned == null && !lead.presales_call_contact_name) {
    return Object.fromEntries(
      productTypes.map((productType) => [
        productType,
        { aligned: null, contact_name: "", contact_user_id: "" },
      ]),
    );
  }
  const legacyAligned = lead.presales_call_aligned === true;
  const legacy: PresalesCallProductEntry = {
    aligned: legacyAligned ? true : null,
    contact_name: legacyAligned ? (lead.presales_call_contact_name ?? "") : "",
    contact_user_id: "",
  };
  return Object.fromEntries(productTypes.map((productType) => [productType, { ...legacy }]));
}

function contactLabel(option: PresalesContactOption): string {
  const name = option.label.trim();
  const email = (option.email || "").trim();
  if (name && email && !name.includes(email)) return `${name} (${email})`;
  return name || email || option.userId;
}

function toContactOptions(members: Option[]): PresalesContactOption[] {
  const out: PresalesContactOption[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const userId = (member.userId || "").trim();
    if (!userId || seen.has(userId)) continue;
    seen.add(userId);
    out.push({
      userId,
      label: member.label,
      email: member.email,
    });
  }
  return out;
}

export function LeadPresalesCallSection({ lead, onSaved }: LeadPresalesCallSectionProps) {
  const productTypes = useMemo(
    () => parseLeadProductTypes(lead.product_type),
    [lead.product_type],
  );
  const [byProduct, setByProduct] = useState<PresalesCallByProduct>(() => seedMapFromLead(lead));
  const [contacts, setContacts] = useState<PresalesContactOption[]>([]);
  const [contactsLoading, setContactsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setByProduct(seedMapFromLead(lead));
  }, [lead.id, lead.presales_call_by_product, lead.presales_call_aligned, lead.presales_call_contact_name, lead.product_type]);

  useEffect(() => {
    let cancelled = false;
    setContactsLoading(true);
    void listCrmMemberOptions()
      .then((rows) => {
        if (!cancelled) setContacts(toContactOptions(rows));
      })
      .catch(() => {
        if (!cancelled) setContacts([]);
      })
      .finally(() => {
        if (!cancelled) setContactsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectOptions = useMemo(
    () =>
      contacts.map((contact) => ({
        value: contact.userId,
        label: contactLabel(contact),
        description: contact.email,
      })),
    [contacts],
  );

  if (!needsPresalesCallGate(lead)) return null;

  const rows = presalesRowsForProductTypes(productTypes, byProduct);
  const ready = isPresalesCallReadyForProducts(productTypes, byProduct);
  const canEdit = lead.blueprint_state === "open";
  const servicesOnly = isServicesOnlyLeadProductType(lead.product_type);
  const docLabel = servicesOnly ? "SOW" : "BOQ / SOW";
  const docPhrase = servicesOnly ? "SOW" : "BOQ and SOW";

  function setProductEntry(productType: string, patch: Partial<PresalesCallProductEntry>) {
    setByProduct((prev) => ({
      ...prev,
      [productType]: {
        aligned: prev[productType]?.aligned ?? null,
        contact_name: prev[productType]?.contact_name ?? "",
        contact_user_id: prev[productType]?.contact_user_id ?? "",
        ...patch,
      },
    }));
    setError(null);
  }

  async function onSave() {
    if (!canEdit) return;
    if (productTypes.length === 0) {
      setError("Select product type(s) on the lead before confirming PreSales alignment.");
      return;
    }
    const nextMap: PresalesCallByProduct = {};
    for (const productType of productTypes) {
      const entry = byProduct[productType];
      const contactUserId = (entry?.contact_user_id || "").trim();
      if (!contactUserId) {
        setError(`Select the PreSales contact person for ${productType}.`);
        return;
      }
      const selected = contacts.find((contact) => contact.userId === contactUserId);
      nextMap[productType] = {
        aligned: true,
        contact_user_id: contactUserId,
        contact_name:
          (entry?.contact_name || "").trim() ||
          (selected ? (selected.label || selected.email || "").trim() : ""),
      };
    }
    setSaving(true);
    setError(null);
    try {
      const summary = summarizePresalesCall(nextMap);
      const updated = await updateSalesLead(lead.id, {
        version: lead.version,
        presales_call_by_product: formatPresalesCallByProduct(nextMap),
        presales_call_aligned: summary.aligned,
        presales_call_contact_name: summary.contact_name,
      });
      setByProduct(nextMap);
      onSaved(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to save PreSales alignment");
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmSection title="PreSales Call Alignment" icon={PhoneCall}>
      <p className="mb-3 text-sm text-muted-foreground">
        Align PreSales for each selected product type before {docPhrase} attachment is routed to My
        Jobs for the selected contact only.
      </p>
      {productTypes.length === 0 ? (
        <p className="text-sm text-amber-700">
          No product types on this lead. Edit the lead and select product type(s) first.
        </p>
      ) : (
        <div className="space-y-4">
          {rows.map(({ productType, entry }) => {
            const orphanSelected =
              Boolean(entry.contact_user_id) &&
              !contacts.some((contact) => contact.userId === entry.contact_user_id);
            const optionsForRow = orphanSelected
              ? [
                  {
                    value: entry.contact_user_id,
                    label: entry.contact_name || entry.contact_user_id,
                  },
                  ...selectOptions,
                ]
              : selectOptions;
            return (
              <div
                key={productType}
                className="rounded-lg border border-border/70 bg-muted/20 p-3"
              >
                <p className="mb-2 text-sm font-semibold text-foreground">{productType}</p>
                <FinanceField label="PreSales contact person *">
                  <SearchableSelect
                    value={entry.contact_user_id}
                    onChange={(selectedId) => {
                      const selected = contacts.find((contact) => contact.userId === selectedId);
                      setProductEntry(productType, {
                        aligned: selectedId ? true : null,
                        contact_user_id: selectedId,
                        contact_name: selected
                          ? (selected.label || selected.email || "").trim()
                          : "",
                      });
                    }}
                    options={optionsForRow}
                    placeholder={
                      contactsLoading ? "Loading employees…" : `Select ${productType} contact…`
                    }
                    searchPlaceholder="Search employees…"
                    disabled={!canEdit || saving || contactsLoading}
                    allowCustomValue={false}
                    searchable
                  />
                </FinanceField>
              </div>
            );
          })}
        </div>
      )}
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
      {ready ? (
        <p className="mt-3 text-sm text-emerald-700">
          PreSales aligned for all product types — {docLabel} attachment My Jobs go to the selected
          contacts only.
        </p>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          Select a PreSales contact for every product type to unlock {docPhrase}.
        </p>
      )}
      {canEdit ? (
        <div className="mt-3">
          <Button
            type="button"
            size="sm"
            className="cursor-pointer"
            disabled={saving || productTypes.length === 0}
            onClick={() => void onSave()}
          >
            {saving ? "Saving…" : ready ? "Update PreSales alignment" : `Save & continue to ${docLabel}`}
          </Button>
        </div>
      ) : null}
    </CrmSection>
  );
}

export function leadNeedsPresalesCallGate(lead: SalesLead): boolean {
  return needsPresalesCallGate(lead);
}

export function leadPresalesCallReady(lead: SalesLead): boolean {
  if (!needsPresalesCallGate(lead)) return true;
  const productTypes = parseLeadProductTypes(lead.product_type);
  const map = seedMapFromLead(lead);
  return isPresalesCallReadyForProducts(productTypes, map);
}
