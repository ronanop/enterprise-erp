"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCrmReturnNav } from "@/hooks/use-crm-return-nav";
import { sanitizeCrmReturnPath } from "@/lib/crm/company-workspace-href";
import { ArrowLeft, ClipboardCheck, IndianRupee, MapPin, Plus, Trash2 } from "lucide-react";

import { CrmErrorBanner, CrmPage, CrmSection } from "@/components/crm/crm-ui";
import { CrmCustomFieldsSection } from "@/components/crm/sales/crm-custom-fields-section";
import { OvfDistributorMarginSection } from "@/components/crm/sales/ovf-distributor-margin-section";
import { OvfOrderTrackingSection } from "@/components/crm/sales/ovf-order-tracking-section";
import { CrmSessionEmployeeField } from "@/components/crm/sales/crm-session-employee-field";
import { EntityAttachmentsList } from "@/components/crm/sales/entity-attachments-list";
import {
  OvfOrderLinesSection,
  buildAdditionalChargeVerticals,
  computeOvfMargins,
  customerRowsFromQuoteLines,
  mergeCustomerRowsWithPoAttachments,
  mergeVendorRowsWithQuoteAttachments,
  persistOvfOrderLinesAfterCreate,
  persistOvfOrderLinesOnUpdate,
  resolveCustomerChargeRows,
  resolveVendorChargeRows,
  sumLineTotals,
  validateChargeAttachments,
  vendorRowsFromQuoteLines,
  dedupeAttachmentsByFileName,
  supportingRowsFromOvfLines,
  serviceRowsFromOvfLines,
  type CustomerChargeRow,
  type SupportingItemRow,
  type VendorChargeRow,
} from "@/components/crm/sales/ovf-order-lines-section";
import {
  RequiredFieldsDialog,
  missingRequiredMessage,
} from "@/components/crm/sales/required-fields-dialog";
import {
  FinanceField,
  FinanceTextarea,
} from "@/components/finance/journals/finance-form-field";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiClientError, formatApiError } from "@/services/api-client";
import { extractCustomerPo } from "@/services/crm-deal-controls-service";
import { useAuthUser } from "@/hooks/use-auth-user";
import { useCrmSettingsEffective } from "@/hooks/use-crm-settings";
import { useUnsavedChangesWarning } from "@/hooks/use-unsaved-changes";
import { formFieldsMap, pushRequired } from "@/lib/crm/crm-settings-ui";
import { loadCrmDistributorOptions } from "@/lib/crm/lead-distributor-options";
import { computeFinanceCostPct } from "@/lib/crm/ovf-finance-cost";
import { resolveSessionEmployeeLabel } from "@/lib/crm/session-employee";
import {
  addOvfLine,
  createAttachment,
  createOvf,
  fetchAttachmentContentBase64,
  fileToBase64,
  fullName,
  getCompany,
  getOpportunity,
  getOpportunityBlueprint,
  getOvf,
  getQuote,
  getSalesLead,
  listAttachments,
  listContacts,
  listCrmMemberOptions,
  listMyJobs,
  listOvfLines,
  listOvfs,
  listQuoteLines,
  listQuotes,
  requestOvfFreight,
  requestOvfSupportingItems,
  saveOvfCustomerPos,
  updateOvf,
  updateOvfLine,
  type Attachment,
  type Opportunity,
  type Ovf,
  type OvfCustomerPo,
  type OvfCustomerPoInput,
  type Quote,
} from "@/services/sales-crm-service";

type OvfDraft = {
  po_number: string;
  po_date: string;
  delivery_period: string;
  customer_name: string;
  quote_name: string;
  billing_address: string;
  billing_state: string;
  billing_country: string;
  owner_name: string;
  billing_contact_person: string;
  shipping_address: string;
  shipping_state: string;
  shipping_country: string;
  shipping_contact_person: string;
  account_name: string;
  installation_details: string;
  technology_segment: string;
  sub_technology_segment: string;
  vendor_payment_days: string;
  customer_payment_days: string;
  freight: string;
  additional_charges: string;
  finance_cost_pct: string;
  approval_status: string;
  delivery_weeks_min: string;
  delivery_weeks_max: string;
  negotiated_by: string;
  negotiation_remark: string;
  early_payment_discount_pct: string;
  freight_medium: string;
  freight_weight_kg: string;
  freight_insurance: boolean;
};

/** One customer PO + its ship-to (1:1). `key` is stable client-side; `id` is the server row. */
type PoDraft = {
  key: string;
  id?: string;
  po_number: string;
  po_date: string;
  shipping_address: string;
  shipping_state: string;
  shipping_country: string;
  shipping_contact_person: string;
  freight_amount?: number | null;
  freight_requested_at?: string | null;
  freight_provided_at?: string | null;
};

function newPoKey(): string {
  return `po-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function emptyPoDraft(seed: Partial<PoDraft> = {}): PoDraft {
  return {
    key: newPoKey(),
    po_number: "",
    po_date: "",
    shipping_address: "",
    shipping_state: "",
    shipping_country: "",
    shipping_contact_person: "",
    ...seed,
  };
}

function poDraftFromServer(row: OvfCustomerPo): PoDraft {
  return {
    key: row.id,
    id: row.id,
    po_number: row.po_number ?? "",
    po_date: row.po_date ? String(row.po_date).slice(0, 10) : "",
    shipping_address: row.shipping_address ?? "",
    shipping_state: row.shipping_state ?? "",
    shipping_country: row.shipping_country ?? "",
    shipping_contact_person: row.shipping_contact_person ?? "",
    freight_amount: row.freight_amount ?? null,
    freight_requested_at: row.freight_requested_at ?? null,
    freight_provided_at: row.freight_provided_at ?? null,
  };
}

function poDraftInput(draft: PoDraft): OvfCustomerPoInput {
  return {
    id: draft.id ?? null,
    po_number: draft.po_number.trim() || null,
    po_date: draft.po_date || null,
    shipping_address: draft.shipping_address.trim() || null,
    shipping_state: draft.shipping_state.trim() || null,
    shipping_country: draft.shipping_country.trim() || null,
    shipping_contact_person: draft.shipping_contact_person.trim() || null,
  };
}

function poLabel(draft: PoDraft, index: number): string {
  const number = draft.po_number.trim();
  return number ? `PO #${index + 1} · ${number}` : `PO #${index + 1}`;
}

function weeksFromDeliveryPeriod(value: string | null | undefined): [string, string] {
  const match = /(\d{1,3})\s*(?:(?:-|–|to)\s*(\d{1,3}))?\s*(?:weeks?|wks?|w)\b/i.exec(value ?? "");
  if (!match) return ["", ""];
  return [match[1], match[2] ?? match[1]];
}

function productTypeIncludesServices(productType: string | null | undefined): boolean {
  return (productType || "")
    .replace(/&/g, ",")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .includes("services");
}

/** Prefer opp.has_services; fall back to opp/lead product_type (legacy rows often lack the flag). */
function opportunityIncludesServices(
  opportunity: Opportunity | null,
  leadProductType?: string | null,
): boolean {
  if (!opportunity) return false;
  if (opportunity.has_services) return true;
  if (productTypeIncludesServices(opportunity.product_type)) return true;
  return productTypeIncludesServices(leadProductType);
}

const NUMBER_NO_SPIN =
  "[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none";

async function extractPoFieldsFromAttachments(
  opportunityId: string,
  attachments: Attachment[],
): Promise<{
  po_number: string | null;
  po_date: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  delivery_weeks_min: number | null;
  delivery_weeks_max: number | null;
  fields_found: string[];
} | null> {
  const poAtt = attachments.find((row) => row.category === "customer_po");
  if (!poAtt) return null;
  try {
    const { content_base64 } = await fetchAttachmentContentBase64(poAtt.id);
    return await extractCustomerPo(opportunityId, {
      file_name: poAtt.file_name,
      content_base64,
      capture_gst: false,
    });
  } catch {
    return null;
  }
}

async function distributorOptionsForOpportunity(opportunityRow: Opportunity): Promise<string[]> {
  if (!opportunityRow.lead_id) return loadCrmDistributorOptions(null);
  try {
    const lead = await getSalesLead(opportunityRow.lead_id);
    return loadCrmDistributorOptions(lead.distributor_name);
  } catch {
    return loadCrmDistributorOptions(null);
  }
}

export function OvfFormPage({ quoteId, ovfId }: { quoteId?: string; ovfId?: string }) {
  const router = useRouter();
  const { preserveHref, returnToFromQuery } = useCrmReturnNav();
  const { user } = useAuthUser();
  const { settings } = useCrmSettingsEffective();
  const isEdit = Boolean(ovfId);
  const [ovf, setOvf] = useState<Ovf | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [opportunity, setOpportunity] = useState<Opportunity | null>(null);
  const [vendorNameOptions, setVendorNameOptions] = useState<string[]>([]);
  const [form, setForm] = useState<OvfDraft>({
    po_number: "",
    po_date: "",
    delivery_period: "",
    customer_name: "",
    quote_name: "",
    billing_address: "",
    billing_state: "",
    billing_country: "",
    owner_name: "",
    billing_contact_person: "",
    shipping_address: "",
    shipping_state: "",
    shipping_country: "",
    shipping_contact_person: "",
    account_name: "",
    installation_details: "",
    technology_segment: "",
    sub_technology_segment: "",
    vendor_payment_days: "",
    customer_payment_days: "",
    freight: "",
    additional_charges: "",
    finance_cost_pct: "",
    approval_status: "not_required",
    delivery_weeks_min: "",
    delivery_weeks_max: "",
    negotiated_by: "",
    negotiation_remark: "",
    early_payment_discount_pct: "",
    freight_medium: "road",
    freight_weight_kg: "",
    freight_insurance: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [requestingFreight, setRequestingFreight] = useState(false);
  const [requestingSupporting, setRequestingSupporting] = useState(false);
  const [poReadNote, setPoReadNote] = useState<string | null>(null);
  const [freightPending, setFreightPending] = useState(false);
  const [poDrafts, setPoDrafts] = useState<PoDraft[]>(() => [emptyPoDraft()]);
  const [pendingFreightPoIds, setPendingFreightPoIds] = useState<Set<string>>(() => new Set());
  const [supportingPending, setSupportingPending] = useState(false);
  const [supportingPricesPending, setSupportingPricesPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mandateOpen, setMandateOpen] = useState(false);
  const [mandateMessage, setMandateMessage] = useState("");
  const [customerRows, setCustomerRows] = useState<CustomerChargeRow[]>([]);
  const [vendorRows, setVendorRows] = useState<VendorChargeRow[]>([]);
  const [supportingRows, setSupportingRows] = useState<SupportingItemRow[]>([]);
  const [serviceChargeTotal, setServiceChargeTotal] = useState(0);
  const [leadProductType, setLeadProductType] = useState<string | null>(null);
  const [marginInputsDirty, setMarginInputsDirty] = useState(false);
  const [customFields, setCustomFields] = useState<Record<string, unknown>>({});
  const [ovfAttachments, setOvfAttachments] = useState<Attachment[]>([]);
  const [dirty, setDirty] = useState(false);
  const trackEditsRef = useRef(false);

  useEffect(() => {
    if (loading) {
      trackEditsRef.current = false;
      return;
    }
    setDirty(false);
    const id = window.requestAnimationFrame(() => {
      trackEditsRef.current = true;
    });
    return () => window.cancelAnimationFrame(id);
  }, [loading]);

  const markDirty = useCallback(() => {
    if (trackEditsRef.current) setDirty(true);
  }, []);

  useUnsavedChangesWarning(dirty && !saving);

  const showSupportingItems = opportunityIncludesServices(opportunity, leadProductType);
  const freightBlocked =
    freightPending ||
    (poDrafts.length > 0 &&
      poDrafts.every((draft) => Boolean(draft.id) && pendingFreightPoIds.has(draft.id as string)));
  const customerPoOptions = useMemo(
    () => poDrafts.map((draft, index) => ({ key: draft.key, label: poLabel(draft, index) })),
    [poDrafts],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMarginInputsDirty(false);
    try {
      if (isEdit && ovfId) {
        const ovfRow = await getOvf(ovfId);
        if (ovfRow.locked) {
          throw new ApiClientError("This OVF is locked and cannot be edited.", 409);
        }
        if (ovfRow.blueprint_state !== "draft") {
          throw new ApiClientError(
            "OVF cannot be edited after it has been sent for approval.",
            409,
          );
        }
        if (ovfRow.deal_won || ovfRow.shared_to_scm) {
          throw new ApiClientError(
            "OVF cannot be edited after it is shared to SCM or marked Deal Won.",
            409,
          );
        }
        const [
          quoteRow,
          opportunityRow,
          ovfLines,
          quoteLines,
          attachments,
          opportunityAttachments,
          linkedQuoteAttachments,
        ] = await Promise.all([
          getQuote(ovfRow.quote_id),
          getOpportunity(ovfRow.opportunity_id),
          listOvfLines(ovfId).catch(() => []),
          listQuoteLines(ovfRow.quote_id).catch(() => []),
          listAttachments("ovf", ovfId).catch(() => []),
          listAttachments("opportunity", ovfRow.opportunity_id).catch(() => []),
          listAttachments("quote", ovfRow.quote_id).catch(() => []),
        ]);
        const ovfPoAttachments = dedupeAttachmentsByFileName(
          attachments.filter((row) => row.category === "customer_po"),
        );
        const ovfQuoteAttachments = attachments.filter((row) => row.category === "vendor_quote");
        const poAttachments =
          ovfPoAttachments.length > 0
            ? ovfPoAttachments
            : dedupeAttachmentsByFileName(
              opportunityAttachments.filter((row) => row.category === "customer_po"),
            );
        const fromOpportunityQuotes = opportunityAttachments.filter(
          (row) => row.category === "oem_quote" || row.category === "vendor_quote",
        );
        const fromLinkedQuote = linkedQuoteAttachments.filter(
          (row) => row.category === "vendor_quote",
        );
        const quoteAttachments =
          ovfQuoteAttachments.length > 0
            ? ovfQuoteAttachments
            : fromOpportunityQuotes.length > 0
              ? fromOpportunityQuotes
              : fromLinkedQuote;
        const copyPriorPo = ovfPoAttachments.length === 0 && poAttachments.length > 0;
        const copyPriorQuote = ovfQuoteAttachments.length === 0 && quoteAttachments.length > 0;
        setOvfAttachments(attachments);
        setOvf(ovfRow);
        setCustomFields((ovfRow.custom_fields as Record<string, unknown> | undefined) ?? {});
        setQuote(quoteRow);
        setOpportunity(opportunityRow);
        if (opportunityRow.lead_id) {
          const leadRow = await getSalesLead(opportunityRow.lead_id).catch(() => null);
          setLeadProductType(leadRow?.product_type ?? null);
        } else {
          setLeadProductType(null);
        }
        const pendingTasks = await listMyJobs({
          entity_type: "ovf",
          entity_id: ovfId,
          status: "pending",
        }).catch(() => []);
        const freightTasks = pendingTasks.filter((task) => task.action === "provide_freight");
        // A task without sub_entity_id is the legacy single OVF-wide request.
        setFreightPending(freightTasks.some((task) => !task.sub_entity_id));
        setPendingFreightPoIds(
          new Set(
            freightTasks
              .map((task) => task.sub_entity_id)
              .filter((id): id is string => Boolean(id)),
          ),
        );
        setSupportingPending(
          pendingTasks.some((task) => task.action === "provide_supporting_items"),
        );
        setSupportingPricesPending(
          pendingTasks.some((task) => task.action === "price_supporting_items"),
        );
        setVendorNameOptions(await distributorOptionsForOpportunity(opportunityRow));
        setCustomerRows(
          mergeCustomerRowsWithPoAttachments(
            resolveCustomerChargeRows(ovfLines, quoteLines),
            poAttachments,
            { copyOnSave: copyPriorPo },
          ),
        );
        setVendorRows(
          mergeVendorRowsWithQuoteAttachments(
            resolveVendorChargeRows(ovfLines, quoteLines, quoteRow?.quote_no),
            quoteAttachments,
            { copyOnSave: copyPriorQuote },
          ),
        );
        setSupportingRows(supportingRowsFromOvfLines(ovfLines));
        setServiceChargeTotal(sumLineTotals(serviceRowsFromOvfLines(ovfLines)));
        const extracted =
          !(ovfRow.po_number ?? "").trim()
            ? await extractPoFieldsFromAttachments(ovfRow.opportunity_id, opportunityAttachments)
            : null;
        setForm({
          po_number: ovfRow.po_number ?? extracted?.po_number ?? "",
          po_date: ovfRow.po_date
            ? String(ovfRow.po_date).slice(0, 10)
            : extracted?.po_date ?? "",
          delivery_period: ovfRow.delivery_period ?? "",
          customer_name: ovfRow.customer_name ?? "",
          quote_name: ovfRow.quote_name ?? "",
          billing_address: ovfRow.billing_address ?? extracted?.billing_address ?? "",
          billing_state: ovfRow.billing_state ?? "",
          billing_country: ovfRow.billing_country ?? "",
          owner_name: ovfRow.owner_name ?? "",
          billing_contact_person: ovfRow.billing_contact_person ?? "",
          shipping_address: ovfRow.shipping_address ?? extracted?.shipping_address ?? "",
          shipping_state: ovfRow.shipping_state ?? "",
          shipping_country: ovfRow.shipping_country ?? "",
          shipping_contact_person: ovfRow.shipping_contact_person ?? "",
          account_name: ovfRow.account_name ?? "",
          installation_details: ovfRow.installation_details ?? "",
          technology_segment: ovfRow.technology_segment ?? "",
          sub_technology_segment: ovfRow.sub_technology_segment ?? "",
          vendor_payment_days: String(ovfRow.vendor_payment_days ?? ""),
          customer_payment_days: String(ovfRow.customer_payment_days ?? ""),
          freight: String(ovfRow.freight ?? ""),
          additional_charges: String(ovfRow.additional_charges ?? ""),
          finance_cost_pct: String(ovfRow.finance_cost_pct ?? ""),
          approval_status: ovfRow.approval_status || "not_required",
          delivery_weeks_min:
            ovfRow.delivery_weeks_min != null
              ? String(ovfRow.delivery_weeks_min)
              : extracted?.delivery_weeks_min != null
                ? String(extracted.delivery_weeks_min)
                : weeksFromDeliveryPeriod(ovfRow.delivery_period)[0],
          delivery_weeks_max:
            ovfRow.delivery_weeks_max != null
              ? String(ovfRow.delivery_weeks_max)
              : extracted?.delivery_weeks_max != null
                ? String(extracted.delivery_weeks_max)
                : weeksFromDeliveryPeriod(ovfRow.delivery_period)[1],
          negotiated_by: ovfRow.negotiated_by ?? "",
          negotiation_remark: ovfRow.negotiation_remark ?? "",
          early_payment_discount_pct:
            ovfRow.early_payment_discount_pct ? String(ovfRow.early_payment_discount_pct) : "",
          freight_medium: ovfRow.freight_medium ?? "road",
          freight_weight_kg: ovfRow.freight_weight_kg != null ? String(ovfRow.freight_weight_kg) : "",
          freight_insurance: Boolean(ovfRow.freight_insurance),
        });
        setPoDrafts(
          ovfRow.customer_pos && ovfRow.customer_pos.length > 0
            ? ovfRow.customer_pos.map(poDraftFromServer)
            : [
              emptyPoDraft({
                po_number: ovfRow.po_number ?? extracted?.po_number ?? "",
                po_date: ovfRow.po_date
                  ? String(ovfRow.po_date).slice(0, 10)
                  : extracted?.po_date ?? "",
                shipping_address: ovfRow.shipping_address ?? extracted?.shipping_address ?? "",
                shipping_state: ovfRow.shipping_state ?? "",
                shipping_country: ovfRow.shipping_country ?? "",
                shipping_contact_person: ovfRow.shipping_contact_person ?? "",
              }),
            ],
        );
        if (extracted?.fields_found?.length) {
          setPoReadNote(
            `Filled from attached customer PO: ${extracted.fields_found.join(", ").replaceAll("_", " ")}.`,
          );
        }
        return;
      }

      if (!quoteId) {
        throw new ApiClientError("Quote is required to create an OVF.", 400);
      }

      setOvfAttachments([]);
      const quoteRow = await getQuote(quoteId);
      const opportunityRow = await getOpportunity(quoteRow.opportunity_id);
      const [companyRow, contactRows, memberRows, blueprint, existingOvfs, opportunityAttachments, quoteAttachments] =
        await Promise.all([
          opportunityRow.company_account_id
            ? getCompany(opportunityRow.company_account_id).catch(() => null)
            : Promise.resolve(null),
          opportunityRow.company_account_id
            ? listContacts(opportunityRow.company_account_id).catch(() => [])
            : Promise.resolve([]),
          listCrmMemberOptions().catch(() => []),
          getOpportunityBlueprint(quoteRow.opportunity_id).catch(() => null),
          listOvfs({ opportunity_id: quoteRow.opportunity_id }).catch(() => []),
          listAttachments("opportunity", quoteRow.opportunity_id).catch(() => []),
          listAttachments("quote", quoteId).catch(() => []),
        ]);
      if (quoteRow.quote_stage !== "accepted") {
        const siblingsPreview = await listQuotes({ opportunity_id: quoteRow.opportunity_id }).catch(
          () => [],
        );
        const parentIds = new Set(
          siblingsPreview.map((row) => row.parent_quote_id).filter((id): id is string => Boolean(id)),
        );
        const isSplitParent = siblingsPreview.some((row) => row.parent_quote_id === quoteRow.id);
        if (!isSplitParent || !siblingsPreview.some((row) => row.quote_stage === "accepted" && !parentIds.has(row.id))) {
          throw new ApiClientError("OVF can only be created from an accepted quote.", 409);
        }
      }
      if (!blueprint || blueprint.state !== "ovf_ready" || blueprint.locked) {
        throw new ApiClientError(
          `OVF can only be created when the opportunity is at OVF Ready (current: ${blueprint?.state ?? "unknown"}).`,
          409,
        );
      }
      if (existingOvfs.length > 0) {
        throw new ApiClientError(
          "An OVF already exists for this opportunity. Open that OVF to continue.",
          409,
        );
      }
      const siblingQuotes = await listQuotes({ opportunity_id: quoteRow.opportunity_id }).catch(
        () => [],
      );
      const parentIdsWithChildren = new Set(
        siblingQuotes.map((row) => row.parent_quote_id).filter((id): id is string => Boolean(id)),
      );
      const sourceQuotes = siblingQuotes
        .filter((row) => row.quote_stage === "accepted" && !parentIdsWithChildren.has(row.id))
        .sort((a, b) => a.quote_no.localeCompare(b.quote_no));
      if (sourceQuotes.length === 0) {
        throw new ApiClientError(
          "No accepted quote is available for OVF. Accept the quote (or its splits) first.",
          409,
        );
      }
      const selectedContact =
        contactRows.find((row) => row.id === quoteRow.contact_id) ??
        contactRows.find((row) => row.is_primary) ??
        contactRows[0] ??
        null;
      const ownerName =
        resolveSessionEmployeeLabel(memberRows, user) ||
        quoteRow.owner_name?.trim() ||
        memberRows.find((member) => member.id === opportunityRow.owner_employee_id)?.label ||
        "";
      const contactName = selectedContact ? fullName(selectedContact) : "";
      const billingAddress = companyRow
        ? [
          companyRow.billing_street,
          companyRow.billing_city,
          companyRow.billing_code,
        ]
          .filter(Boolean)
          .join(", ")
        : "";
      const shippingAddress = companyRow
        ? [
          companyRow.shipping_street,
          companyRow.shipping_city,
          companyRow.shipping_code,
        ]
          .filter(Boolean)
          .join(", ")
        : "";
      const priorCustomerPos = dedupeAttachmentsByFileName(
        opportunityAttachments.filter((row) => row.category === "customer_po"),
      );
      const vendorQuoteById = new Map(
        [
          ...opportunityAttachments.filter(
            (row) => row.category === "oem_quote" || row.category === "vendor_quote",
          ),
          ...quoteAttachments.filter(
            (row) => row.category === "vendor_quote" || row.category === "oem_quote",
          ),
        ].map((row) => [row.id, row]),
      );
      const splitSource =
        siblingQuotes.find((row) => parentIdsWithChildren.has(row.id)) ?? null;
      const displayQuote = splitSource ?? sourceQuotes[0] ?? quoteRow;
      const customerQuoteLines = splitSource
        ? await listQuoteLines(splitSource.id).catch(() => [])
        : await listQuoteLines(displayQuote.id).catch(() => []);
      const vendorQuoteRows = (
        await Promise.all(
          sourceQuotes.map(async (src) => {
            const lines = await listQuoteLines(src.id).catch(() => []);
            return vendorRowsFromQuoteLines(lines, src.quote_no);
          }),
        )
      ).flat();
      const priorVendorQuotes = [...vendorQuoteById.values()];
      setQuote(displayQuote);
      setOpportunity(opportunityRow);
      if (opportunityRow.lead_id) {
        const leadRow = await getSalesLead(opportunityRow.lead_id).catch(() => null);
        setLeadProductType(leadRow?.product_type ?? null);
      } else {
        setLeadProductType(null);
      }
      setVendorNameOptions(await distributorOptionsForOpportunity(opportunityRow));
      setCustomerRows(
        mergeCustomerRowsWithPoAttachments(
          customerRowsFromQuoteLines(customerQuoteLines),
          priorCustomerPos,
          { copyOnSave: true },
        ),
      );
      setVendorRows(
        mergeVendorRowsWithQuoteAttachments(vendorQuoteRows, priorVendorQuotes, {
          copyOnSave: true,
        }),
      );
      setSupportingRows([]);
      setFreightPending(false);
      setSupportingPending(false);
      setSupportingPricesPending(false);
      const extracted = await extractPoFieldsFromAttachments(
        quoteRow.opportunity_id,
        opportunityAttachments,
      );
      setForm((current) => ({
        ...current,
        customer_name: companyRow?.customer_name ?? displayQuote.entity_name ?? "",
        quote_name: displayQuote.subject ?? "",
        billing_address:
          (displayQuote.entity_address ?? billingAddress) || extracted?.billing_address || "",
        billing_state: companyRow?.billing_state ?? "",
        billing_country:
          displayQuote.billing_country ?? companyRow?.billing_country ?? "",
        owner_name: ownerName,
        billing_contact_person: contactName || displayQuote.entity_contact || "",
        shipping_address:
          shippingAddress || extracted?.shipping_address || "",
        shipping_state: companyRow?.shipping_state ?? "",
        shipping_country:
          displayQuote.shipping_country ?? companyRow?.shipping_country ?? "",
        shipping_contact_person: contactName || displayQuote.entity_contact || "",
        account_name: companyRow?.customer_name ?? displayQuote.entity_name ?? "",
        po_number: extracted?.po_number ?? current.po_number,
        po_date: extracted?.po_date ?? current.po_date,
        delivery_weeks_min:
          extracted?.delivery_weeks_min != null
            ? String(extracted.delivery_weeks_min)
            : current.delivery_weeks_min,
        delivery_weeks_max:
          extracted?.delivery_weeks_max != null
            ? String(extracted.delivery_weeks_max)
            : current.delivery_weeks_max,
      }));
      const firstPo = emptyPoDraft({
        po_number: extracted?.po_number ?? "",
        po_date: extracted?.po_date ?? "",
        shipping_address: shippingAddress || extracted?.shipping_address || "",
        shipping_state: companyRow?.shipping_state ?? "",
        shipping_country: displayQuote.shipping_country ?? companyRow?.shipping_country ?? "",
        shipping_contact_person: contactName || displayQuote.entity_contact || "",
      });
      setPoDrafts([firstPo]);
      setPendingFreightPoIds(new Set());
      setCustomerRows((rows) => rows.map((row) => ({ ...row, poKey: firstPo.key })));
      if (extracted?.fields_found?.length) {
        setPoReadNote(
          `Filled from attached customer PO: ${extracted.fields_found.join(", ").replaceAll("_", " ")}.`,
        );
      } else if (priorCustomerPos.length > 0) {
        setPoReadNote("Could not read PO number/date from the attached file — enter them manually.");
      }
    } catch (err) {
      setError(formatApiError(err, "Failed to load OVF details"));
    } finally {
      setLoading(false);
    }
  }, [isEdit, ovfId, quoteId, user]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const refreshOvfAttachments = useCallback(async () => {
    if (!ovfId) return;
    const rows = await listAttachments("ovf", ovfId).catch(() => [] as Attachment[]);
    setOvfAttachments(rows);
    const alive = new Set(rows.map((row) => row.id));
    setCustomerRows((prev) =>
      prev.map((row) => ({
        ...row,
        poFiles: row.poFiles.filter(
          (file) => !file.attachmentId || alive.has(file.attachmentId) || file.copyOnSave,
        ),
      })),
    );
    setVendorRows((prev) =>
      prev.map((row) => ({
        ...row,
        quoteFiles: row.quoteFiles.filter(
          (file) => !file.attachmentId || alive.has(file.attachmentId) || file.copyOnSave,
        ),
      })),
    );
    markDirty();
  }, [ovfId, markDirty]);

  function setField<K extends keyof OvfDraft>(key: K, value: OvfDraft[K]) {
    markDirty();
    if (
      key === "vendor_payment_days" ||
      key === "customer_payment_days" ||
      key === "additional_charges"
    ) {
      setMarginInputsDirty(true);
    }
    setForm((current) => ({ ...current, [key]: value }));
  }

  function onCustomerRowsChange(rows: CustomerChargeRow[]) {
    markDirty();
    setMarginInputsDirty(true);
    const prevIds = new Set(
      customerRows.flatMap((row) =>
        row.poFiles.map((file) => file.attachmentId).filter((id): id is string => Boolean(id)),
      ),
    );
    const nextIds = new Set(
      rows.flatMap((row) =>
        row.poFiles.map((file) => file.attachmentId).filter((id): id is string => Boolean(id)),
      ),
    );
    const removed = [...prevIds].filter((id) => !nextIds.has(id));
    if (removed.length > 0) {
      setOvfAttachments((prev) => prev.filter((att) => !removed.includes(att.id)));
    }
    setCustomerRows(rows);
  }

  function onVendorRowsChange(rows: VendorChargeRow[]) {
    markDirty();
    setMarginInputsDirty(true);
    const prevIds = new Set(
      vendorRows.flatMap((row) =>
        row.quoteFiles.map((file) => file.attachmentId).filter((id): id is string => Boolean(id)),
      ),
    );
    const nextIds = new Set(
      rows.flatMap((row) =>
        row.quoteFiles.map((file) => file.attachmentId).filter((id): id is string => Boolean(id)),
      ),
    );
    const removed = [...prevIds].filter((id) => !nextIds.has(id));
    if (removed.length > 0) {
      setOvfAttachments((prev) => prev.filter((att) => !removed.includes(att.id)));
    }
    setVendorRows(rows);
  }

  const financeCostPct = useMemo(
    () =>
      computeFinanceCostPct(
        Number(form.vendor_payment_days) || 0,
        Number(form.customer_payment_days) || 0,
      ),
    [form.vendor_payment_days, form.customer_payment_days],
  );

  const supportingTotal = useMemo(
    () => supportingRows.reduce((sum, row) => sum + (Number(row.total) || 0), 0),
    [supportingRows],
  );
  const additionalChargesFromVerticals = supportingTotal + serviceChargeTotal;
  const additionalChargeRows = useMemo(
    () =>
      buildAdditionalChargeVerticals({
        supportingTotal,
        serviceVisitsTotal: serviceChargeTotal,
        recordedAdditional: Number(form.additional_charges) || 0,
      }),
    [supportingTotal, serviceChargeTotal, form.additional_charges],
  );

  // Supporting + service visit costs are Additional Charges (not vendor purchase).
  useEffect(() => {
    if (supportingRows.length === 0 && serviceChargeTotal <= 0) return;
    const next = additionalChargesFromVerticals.toFixed(2);
    setForm((current) => {
      if (current.additional_charges === next) return current;
      return { ...current, additional_charges: next };
    });
    setMarginInputsDirty(true);
  }, [supportingRows.length, supportingTotal, serviceChargeTotal, additionalChargesFromVerticals]);

  const margins = computeOvfMargins({
    customerRows,
    vendorRows,
    freight: form.freight,
    financeCostPct,
  });
  const hasChargeVerticals = supportingRows.length > 0 || serviceChargeTotal > 0;
  const supportingDescriptionNote = useMemo(() => {
    for (const row of supportingRows) {
      const note = (row.description ?? "").trim();
      if (note) return note;
    }
    return "";
  }, [supportingRows]);
  const totalMarginAmount =
    margins.totalMarginAmount - (Number(form.additional_charges) || 0);
  const totalMarginPct = margins.totalSaleValue
    ? (totalMarginAmount / margins.totalSaleValue) * 100
    : 0;
  const marginAmountDisplay =
    marginInputsDirty && Number.isFinite(totalMarginAmount) ? totalMarginAmount.toFixed(2) : "";
  const marginPctDisplay =
    marginInputsDirty && Number.isFinite(totalMarginPct)
      ? Number(totalMarginPct.toFixed(10)).toString()
      : "";

  function ovfPayload() {
    // Ignore bogus lead times (e.g. PO "350W" misread as weeks) — API allows 1..260 only.
    const rawMin = Number(form.delivery_weeks_min);
    const rawMax = Number(form.delivery_weeks_max);
    const sane = (n: number) => Number.isFinite(n) && n >= 1 && n <= 260 ? Math.trunc(n) : null;
    const weeksMin = sane(rawMin) ?? sane(rawMax);
    const weeksMax = sane(rawMax) ?? sane(rawMin);
    const primaryPo = poDrafts[0] ?? emptyPoDraft();
    return {
      po_number: primaryPo.po_number.trim(),
      po_date: primaryPo.po_date || null,
      delivery_period:
        weeksMax != null
          ? weeksMin === weeksMax
            ? `${weeksMax} weeks`
            : `${weeksMin}-${weeksMax} weeks`
          : null,
      delivery_weeks_min: weeksMin,
      delivery_weeks_max: weeksMax,
      negotiated_by: form.negotiated_by || null,
      negotiation_remark: form.negotiation_remark.trim() || null,
      early_payment_discount_pct: Number(form.early_payment_discount_pct) || 0,
      customer_name: form.customer_name.trim() || null,
      quote_name: form.quote_name.trim() || null,
      billing_address: form.billing_address.trim() || null,
      billing_state: form.billing_state.trim() || null,
      billing_country: form.billing_country.trim() || null,
      owner_name: form.owner_name.trim() || null,
      billing_contact_person: form.billing_contact_person.trim() || null,
      shipping_address: primaryPo.shipping_address.trim() || null,
      shipping_state: primaryPo.shipping_state.trim() || null,
      shipping_country: primaryPo.shipping_country.trim() || null,
      shipping_contact_person: primaryPo.shipping_contact_person.trim() || null,
      account_name: form.account_name.trim() || null,
      technology_segment: form.technology_segment.trim() || null,
      sub_technology_segment: form.sub_technology_segment.trim() || null,
      installation_details: form.installation_details.trim() || null,
      vendor_payment_days: Number(form.vendor_payment_days) || 0,
      customer_payment_days: Number(form.customer_payment_days) || 0,
      additional_charges: Number(Number(form.additional_charges || 0).toFixed(2)),
      total_margin_amount: Number(totalMarginAmount.toFixed(2)),
      total_margin_pct: Number(totalMarginPct.toFixed(10)),
      finance_cost_pct: Number(financeCostPct.toFixed(2)),
      custom_fields: customFields,
    };
  }

  function updatePoDraft(key: string, patch: Partial<PoDraft>) {
    markDirty();
    setPoDrafts((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)),
    );
  }

  function addPoDraft() {
    if (saving) return;
    markDirty();
    const anchor = poDrafts[0];
    const next = emptyPoDraft({
      // Same customer: start from the first ship-to's state/country, user edits the address.
      shipping_state: anchor?.shipping_state ?? "",
      shipping_country: anchor?.shipping_country ?? "",
    });
    setPoDrafts((current) => [...current, next]);
    // Existing items stay on PO #1 until the user moves them.
    if (anchor) {
      setCustomerRows((rows) =>
        rows.map((row) => (row.poKey ? row : { ...row, poKey: anchor.key })),
      );
    }
  }

  function removePoDraft(key: string) {
    if (saving || poDrafts.length <= 1) return;
    markDirty();
    const remaining = poDrafts.filter((draft) => draft.key !== key);
    setPoDrafts(remaining);
    setCustomerRows((rows) =>
      rows.map((row) => {
        if (remaining.length === 1) return { ...row, poKey: remaining[0].key };
        return row.poKey === key ? { ...row, poKey: undefined } : row;
      }),
    );
  }

  /** Return a human-readable problem with the PO / ship-to / item mapping, or null. */
  function poMappingProblem(): string | null {
    if (poDrafts.length <= 1) return null;
    const seen = new Set<string>();
    for (const [index, draft] of poDrafts.entries()) {
      const number = draft.po_number.trim();
      if (!number) return `PO #${index + 1}: enter the customer PO number.`;
      if (!draft.shipping_address.trim()) return `${poLabel(draft, index)}: enter the ship-to address.`;
      const dedupeKey = number.toLowerCase();
      if (seen.has(dedupeKey)) return `Customer PO number ${number} is used more than once.`;
      seen.add(dedupeKey);
    }
    const assignable = customerRows.filter((row) => row.product_name.trim());
    const unassigned = assignable.find((row) => !row.poKey);
    if (unassigned) {
      return `Assign "${unassigned.product_name}" to a customer PO — items cannot be left unassigned.`;
    }
    for (const [index, draft] of poDrafts.entries()) {
      if (!assignable.some((row) => row.poKey === draft.key)) {
        return `${poLabel(draft, index)} has no items. In Order Lines → "Customer PO / Ship-to" column, pick this PO for the items that ship to it (use "Add row" to split a quantity), or remove the PO.`;
      }
    }
    return null;
  }

  /** Merge server rows into drafts (by id, else by position) and keep freight status fresh. */
  function applyServerPos(serverPos: OvfCustomerPo[] | undefined) {
    if (!serverPos || serverPos.length === 0) return;
    setPoDrafts((current) =>
      current.map((draft, index) => {
        const match = serverPos.find((row) => row.id === draft.id) ?? serverPos[index];
        if (!match) return draft;
        return {
          ...draft,
          id: match.id,
          freight_amount: match.freight_amount ?? null,
          freight_requested_at: match.freight_requested_at ?? null,
          freight_provided_at: match.freight_provided_at ?? null,
        };
      }),
    );
  }

  function poIdMapFrom(serverPos: OvfCustomerPo[] | undefined): Map<string, string> {
    const map = new Map<string, string>();
    poDrafts.forEach((draft, index) => {
      const match = serverPos?.find((row) => row.id === draft.id) ?? serverPos?.[index];
      if (match) map.set(draft.key, match.id);
    });
    return map;
  }

  /** Persist the PO list and each item's PO on an existing OVF (used before Ask SCM). */
  async function syncCustomerPosToServer(targetId: string): Promise<Map<string, string>> {
    const saved = await saveOvfCustomerPos(targetId, poDrafts.map(poDraftInput));
    const map = poIdMapFrom(saved);
    applyServerPos(saved);
    for (const row of customerRows) {
      const poId = row.poKey ? map.get(row.poKey) : undefined;
      if (row.serverId && poId && row.product_name.trim()) {
        await updateOvfLine(row.serverId, {
          product_name: row.product_name.trim(),
          customer_po_id: poId,
        });
      }
    }
    return map;
  }

  async function ensureOvfTargetId(): Promise<string | null> {
    if (!quote || !opportunity) return null;
    let targetId = ovfId ?? ovf?.id ?? null;
    if (targetId) return targetId;
    try {
      const created = await createOvf({
        quote_id: quote.id,
        branch_id: opportunity.branch_id,
        ...ovfPayload(),
        customer_pos: poDrafts.map(poDraftInput),
      });
      applyServerPos(created.customer_pos);
      await persistOvfOrderLinesAfterCreate(
        created.id,
        created.branch_id,
        created.company_id ?? opportunity.company_account_id,
        customerRows,
        vendorRows,
        { listOvfLines, addOvfLine, updateOvfLine, createAttachment, fileToBase64 },
        poIdMapFrom(created.customer_pos),
      ).catch(() => undefined);
      targetId = created.id;
      setOvf(created);
    } catch (createErr) {
      const existing = await listOvfs({ opportunity_id: opportunity.id }).catch(() => []);
      const found = existing.find((row) => row.quote_id === quote.id) ?? existing[0];
      if (!found) throw createErr;
      targetId = found.id;
      setOvf(found);
    }
    return targetId;
  }

  async function onAskScmFreight() {
    if (!quote || !opportunity || freightBlocked || requestingFreight || saving) return;
    const mappingProblem = poMappingProblem();
    if (mappingProblem) {
      setError(mappingProblem);
      return;
    }
    const primaryPo = poDrafts[0];
    if (!primaryPo?.shipping_address.trim()) {
      setError("Enter the ship-to address before asking SCM for freight.");
      return;
    }
    setRequestingFreight(true);
    setError(null);
    try {
      const existedBefore = Boolean(ovfId ?? ovf?.id);
      const targetId = await ensureOvfTargetId();
      if (!targetId) return;
      // Existing OVF: push the latest PO / ship-to / item mapping before SCM prices it.
      if (existedBefore) await syncCustomerPosToServer(targetId);

      const updated = await requestOvfFreight(targetId, {});
      setOvf(updated);
      applyServerPos(updated.customer_pos);
      const freshTasks = await listMyJobs({
        entity_type: "ovf",
        entity_id: targetId,
        status: "pending",
      }).catch(() => []);
      const freightTasks = freshTasks.filter((task) => task.action === "provide_freight");
      setFreightPending(freightTasks.some((task) => !task.sub_entity_id));
      setPendingFreightPoIds(
        new Set(
          freightTasks.map((task) => task.sub_entity_id).filter((id): id is string => Boolean(id)),
        ),
      );
      setForm((f) => ({
        ...f,
        freight: updated.freight != null ? String(updated.freight) : f.freight,
        approval_status: updated.approval_status ?? f.approval_status,
      }));

      if (!ovfId) {
        router.replace(preserveHref(`/crm/ovf/${targetId}/edit`));
      }
    } catch (err) {
      setError(formatApiError(err, "Failed to request freight from SCM"));
    } finally {
      setRequestingFreight(false);
    }
  }

  async function onAskOpsSupportingItems() {
    if (!quote || !opportunity || supportingPending || requestingSupporting || saving) return;
    setRequestingSupporting(true);
    setError(null);
    try {
      const targetId = await ensureOvfTargetId();
      if (!targetId) return;

      const updated = await requestOvfSupportingItems(targetId, {});
      setOvf(updated);
      setSupportingPending(true);

      if (!ovfId) {
        router.replace(preserveHref(`/crm/ovf/${targetId}/edit`));
      }
    } catch (err) {
      setError(formatApiError(err, "Failed to request supporting items from Operations"));
    } finally {
      setRequestingSupporting(false);
    }
  }

  async function onSave() {
    if (!quote || !opportunity) return;
    const missing: string[] = [];
    const ovfFields = formFieldsMap(settings, "ovf");
    const primaryPo = poDrafts[0];
    pushRequired(missing, ovfFields, "po_number", "PO Number", !primaryPo?.po_number.trim(), true);
    if (!primaryPo?.shipping_address.trim()) missing.push("Shipping Address");
    if (missing.length > 0) {
      setMandateMessage(missingRequiredMessage(missing));
      setMandateOpen(true);
      return;
    }
    const mappingProblem = poMappingProblem();
    if (mappingProblem) {
      setError(mappingProblem);
      return;
    }
    const chargeError = validateChargeAttachments(customerRows, vendorRows);
    if (chargeError) {
      setError(chargeError);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (isEdit && ovfId) {
        const payload = ovfPayload();
        const saved = await updateOvf(ovfId, payload);
        const savedPos = await saveOvfCustomerPos(saved.id, poDrafts.map(poDraftInput));
        await persistOvfOrderLinesOnUpdate(
          saved.id,
          saved.branch_id,
          saved.company_id ?? opportunity.company_account_id,
          customerRows,
          vendorRows,
          { addOvfLine, updateOvfLine, createAttachment, fileToBase64 },
          poIdMapFrom(savedPos),
        );
        await updateOvf(saved.id, {
          additional_charges: payload.additional_charges,
          total_margin_amount: payload.total_margin_amount,
          total_margin_pct: payload.total_margin_pct,
          finance_cost_pct: payload.finance_cost_pct,
        });
        trackEditsRef.current = false;
        setDirty(false);
        router.push(preserveHref(`/crm/ovf/${saved.id}`));
        return;
      }

      const created = await createOvf({
        quote_id: quote.id,
        branch_id: opportunity.branch_id,
        ...ovfPayload(),
        customer_pos: poDrafts.map(poDraftInput),
      });
      await persistOvfOrderLinesAfterCreate(
        created.id,
        created.branch_id,
        created.company_id ?? opportunity.company_account_id,
        customerRows,
        vendorRows,
        { listOvfLines, addOvfLine, updateOvfLine, createAttachment, fileToBase64 },
        poIdMapFrom(created.customer_pos),
      );
      trackEditsRef.current = false;
      setDirty(false);
      router.push(preserveHref(`/crm/ovf/${created.id}`));
    } catch (err) {
      setError(formatApiError(err, isEdit ? "Failed to update OVF" : "Failed to create OVF"));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="h-96 animate-pulse rounded-xl bg-muted/60" />;
  }

  const backHref = isEdit && ovfId
    ? preserveHref(`/crm/ovf/${ovfId}`)
    : sanitizeCrmReturnPath(returnToFromQuery) ??
      preserveHref(`/crm/opportunities/${opportunity?.id ?? ""}`);
  const backLabel = isEdit ? ovf?.ovf_no ?? "OVF" : "Opportunity";

  return (
    <CrmPage onChange={markDirty}>
      <Link
        href={backHref}
        className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary transition-opacity duration-200 hover:opacity-80"
      >
        <ArrowLeft className="size-3.5" /> {backLabel}
      </Link>
      <PageHeader
        title={isEdit ? `Edit ${ovf?.ovf_no ?? "OVF"}` : "Create OVF Module"}
        actions={
          <div className="flex items-center gap-2">
            <Link
              href={backHref}
              className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-border px-3 text-sm font-medium transition-colors duration-200 hover:bg-muted"
            >
              Cancel
            </Link>
            <Button type="button" className="cursor-pointer" disabled={saving} onClick={() => void onSave()}>
              {saving ? "Saving…" : isEdit ? "Save changes" : "Save"}
            </Button>
          </div>
        }
      />
      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <CrmSection title="OVF Module Information" icon={ClipboardCheck}>
        <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
          <FinanceField label="Customer Name"><Input value={form.customer_name} onChange={(event) => setField("customer_name", event.target.value)} /></FinanceField>
          <FinanceField label="Quote Name"><Input value={form.quote_name} onChange={(event) => setField("quote_name", event.target.value)} /></FinanceField>
          <FinanceField label="Billing Address"><Input value={form.billing_address} onChange={(event) => setField("billing_address", event.target.value)} /></FinanceField>
          <FinanceField label="Quote No"><Input value={quote?.quote_no ?? "-"} disabled /></FinanceField>
          <FinanceField label="Billing State"><Input value={form.billing_state} onChange={(event) => setField("billing_state", event.target.value)} /></FinanceField>
          <CrmSessionEmployeeField label="OVF Module Owner" value={form.owner_name} />
          <FinanceField label="Billing Contact Person"><Input value={form.billing_contact_person} onChange={(event) => setField("billing_contact_person", event.target.value)} /></FinanceField>
          <FinanceField label="Billing Country"><Input value={form.billing_country} onChange={(event) => setField("billing_country", event.target.value)} /></FinanceField>
          <FinanceField label="OVF sent to SCM team">
            <Input value={ovf?.shared_to_scm ? "Yes" : "No"} disabled />
          </FinanceField>
          <FinanceField label="Installation/Service Details">
            <FinanceTextarea value={form.installation_details} onChange={(event) => setField("installation_details", event.target.value)} />
          </FinanceField>
        </div>
      </CrmSection>

      <CrmSection title="Customer POs & Ship-to" icon={MapPin}>
        <p className="mb-3 text-xs text-muted-foreground">
          One OVF for this opportunity. Each customer PO maps to its own ship-to address; assign every
          item to exactly one PO in Order Lines.
        </p>
        <div className="space-y-3">
          {poDrafts.map((draft, index) => {
            const itemCount = customerRows.filter(
              (row) => row.product_name.trim() && row.poKey === draft.key,
            ).length;
            const freightPendingHere = Boolean(draft.id && pendingFreightPoIds.has(draft.id));
            return (
              <div
                key={draft.key}
                className="rounded-lg border border-border/80 bg-background p-3"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <span>PO #{index + 1}</span>
                    {poDrafts.length > 1 ? (
                      <span className="text-xs font-normal text-muted-foreground">
                        {itemCount} item{itemCount === 1 ? "" : "s"}
                      </span>
                    ) : null}
                    {freightPendingHere ? (
                      <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                        Freight requested
                      </span>
                    ) : draft.freight_amount != null ? (
                      <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                        Freight ₹
                        {Number(draft.freight_amount).toLocaleString("en-IN", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    ) : null}
                  </div>
                  {poDrafts.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 cursor-pointer gap-1 px-2 text-xs text-destructive transition-colors duration-200 hover:bg-destructive/10 hover:text-destructive"
                      disabled={saving}
                      aria-label={`Remove PO #${index + 1}`}
                      onClick={() => removePoDraft(draft.key)}
                    >
                      <Trash2 className="size-3.5" aria-hidden /> Remove
                    </Button>
                  ) : null}
                </div>
                <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
                  <FinanceField label="PO Number *">
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Input
                        value={draft.po_number}
                        onChange={(event) => updatePoDraft(draft.key, { po_number: event.target.value })}
                      />
                      {index === 0 && poReadNote ? (
                        <p className="text-[11px] text-muted-foreground">{poReadNote}</p>
                      ) : null}
                    </div>
                  </FinanceField>
                  <FinanceField label="Customer PO Date">
                    <Input
                      type="date"
                      value={draft.po_date}
                      onChange={(event) => updatePoDraft(draft.key, { po_date: event.target.value })}
                    />
                  </FinanceField>
                  <FinanceField label="Shipping Address *">
                    <Input
                      value={draft.shipping_address}
                      onChange={(event) =>
                        updatePoDraft(draft.key, { shipping_address: event.target.value })
                      }
                    />
                  </FinanceField>
                  <FinanceField label="Shipping Contact Person">
                    <Input
                      value={draft.shipping_contact_person}
                      onChange={(event) =>
                        updatePoDraft(draft.key, { shipping_contact_person: event.target.value })
                      }
                    />
                  </FinanceField>
                  <FinanceField label="Shipping State">
                    <Input
                      value={draft.shipping_state}
                      onChange={(event) => updatePoDraft(draft.key, { shipping_state: event.target.value })}
                    />
                  </FinanceField>
                  <FinanceField label="Shipping Country">
                    <Input
                      value={draft.shipping_country}
                      onChange={(event) =>
                        updatePoDraft(draft.key, { shipping_country: event.target.value })
                      }
                    />
                  </FinanceField>
                </div>
              </div>
            );
          })}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3 cursor-pointer gap-1.5 transition-colors duration-200"
          disabled={saving}
          onClick={addPoDraft}
        >
          <Plus className="size-3.5" aria-hidden /> Add another customer PO
        </Button>
      </CrmSection>

      <CrmSection title="Charges and Details" icon={IndianRupee}>
        <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
          <FinanceField label="Total Margin in Amount">
            <Input
              type="text"
              readOnly
              className={`${NUMBER_NO_SPIN} cursor-default bg-muted/50`}
              value={marginAmountDisplay}
              placeholder="-"
              title="Customer - Vendor - Freight - Additional charges - Finance cost + Early-payment saving"
            />
          </FinanceField>
          <FinanceField label="Vendor Payments Terms">
            <Input
              type="number"
              min={0}
              className={NUMBER_NO_SPIN}
              value={form.vendor_payment_days}
              onChange={(event) => setField("vendor_payment_days", event.target.value)}
            />
          </FinanceField>
          <FinanceField label="Total Margin in Percentage">
            <Input
              type="text"
              readOnly
              className={`${NUMBER_NO_SPIN} cursor-default bg-muted/50`}
              value={marginPctDisplay}
              placeholder="-"
              title="Total Margin Amount ÷ Customer Total × 100"
            />
          </FinanceField>
          <FinanceField label="Customer Payment Term">
            <Input
              type="number"
              min={0}
              className={NUMBER_NO_SPIN}
              value={form.customer_payment_days}
              onChange={(event) => setField("customer_payment_days", event.target.value)}
            />
          </FinanceField>
          <FinanceField label="Freight Charges (₹)">
            <div className="flex min-w-0 flex-col gap-2">
              <Input
                type="text"
                readOnly
                aria-readonly="true"
                className="cursor-default bg-muted/50"
                value={
                  form.freight.trim()
                    ? Number(form.freight).toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })
                    : "—"
                }
              />
              {freightBlocked ? (
                <p className="text-xs text-muted-foreground">
                  Waiting on SCM to enter freight in Procurement → My Jobs
                  {poDrafts.length > 1 ? " (one request per customer PO / ship-to)." : "."}
                </p>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-fit cursor-pointer"
                  disabled={requestingFreight || saving || !quote || !opportunity}
                  onClick={() => void onAskScmFreight()}
                >
                  {requestingFreight
                    ? "Requesting…"
                    : poDrafts.length > 1
                      ? `Ask SCM for freight (${poDrafts.length} ship-tos)`
                      : "Ask SCM for freight"}
                </Button>
              )}
            </div>
          </FinanceField>
          <FinanceField label="Finance Cost (%)">
            <Input
              type="text"
              readOnly
              className={`${NUMBER_NO_SPIN} cursor-default bg-muted/50`}
              value={financeCostPct.toFixed(2)}
              title="IF(customer > vendor, 0.5%/15 × (customer − vendor), 0) (2 d.p.)"
            />
          </FinanceField>
          <FinanceField label="Additional Charges (₹)">
            <Input
              type={hasChargeVerticals ? "text" : "number"}
              readOnly={hasChargeVerticals}
              aria-readonly={hasChargeVerticals ? "true" : undefined}
              min={hasChargeVerticals ? undefined : 0}
              step={hasChargeVerticals ? undefined : "0.01"}
              className={
                hasChargeVerticals
                  ? `${NUMBER_NO_SPIN} cursor-default bg-muted/50`
                  : NUMBER_NO_SPIN
              }
              value={
                hasChargeVerticals
                  ? additionalChargesFromVerticals.toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })
                  : form.additional_charges
              }
              onChange={(event) => setField("additional_charges", event.target.value)}
              title={
                hasChargeVerticals
                  ? "Sum of supporting items and service visits (outside Vendor PO)"
                  : undefined
              }
            />
          </FinanceField>
        </div>
      </CrmSection>

      <OvfDistributorMarginSection
        ovf={ovf}
        disabled={saving}
        onSaved={(row) => setOvf(row)}
      />

      {ovf?.shared_to_scm ? (
        <OvfOrderTrackingSection
          ovf={ovf}
          disabled={saving}
          onSaved={(row) => setOvf(row)}
        />
      ) : null}

      <OvfOrderLinesSection
        customerRows={customerRows}
        vendorRows={vendorRows}
        onCustomerRowsChange={onCustomerRowsChange}
        onVendorRowsChange={onVendorRowsChange}
        vendorNameOptions={vendorNameOptions}
        supportingRows={showSupportingItems ? supportingRows : undefined}
        supportingDescription={
          showSupportingItems ? supportingDescriptionNote : undefined
        }
        supportingHeaderRight={
          showSupportingItems ? (
            supportingPending ? (
              <p className="text-xs text-muted-foreground">
                Waiting on Operations to enter items in My Jobs.
              </p>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit cursor-pointer"
                disabled={requestingSupporting || saving || !quote || !opportunity}
                onClick={() => void onAskOpsSupportingItems()}
              >
                {requestingSupporting ? "Requesting…" : "Ask Operations for supporting items"}
              </Button>
            )
          ) : undefined
        }
        supportingAwaitingScmPrices={
          showSupportingItems &&
          supportingRows.length > 0 &&
          (supportingPricesPending ||
            supportingRows.every((row) => (Number(row.unit_price) || 0) <= 0))
        }
        additionalChargeRows={additionalChargeRows}
        customerPoOptions={customerPoOptions}
        disabled={saving}
        attachmentsPanel={
          isEdit && ovfId && ovf ? (
            <EntityAttachmentsList
              attachments={ovfAttachments}
              entityType="ovf"
              entityId={ovfId}
              branchId={ovf.branch_id}
              companyId={ovf.company_id}
              onChanged={refreshOvfAttachments}
            />
          ) : undefined
        }
      />

      <CrmCustomFieldsSection
        entity="ovf"
        values={customFields}
        onChange={(next) => {
          markDirty();
          setCustomFields(next);
        }}
      />

      <RequiredFieldsDialog
        open={mandateOpen}
        message={mandateMessage}
        onClose={() => setMandateOpen(false)}
      />
    </CrmPage>
  );
}
