"use client";

import { useEffect, useMemo, useState } from "react";
import { Truck } from "lucide-react";

import { CrmDetailGrid, CrmDetailItem, CrmSection } from "@/components/crm/crm-ui";
import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatApiError } from "@/services/api-client";
import { markOvfFullPayment } from "@/services/crm-deal-controls-service";
import { updateOvf, type Ovf } from "@/services/sales-crm-service";

function dateInputValue(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "";
}

function computePaymentAgeingDays(ovf: Ovf, invoiceDateOverride?: string): number {
  if (ovf.payment_delay_days != null) return ovf.payment_delay_days;
  if (ovf.full_payment_received) return 0;
  const invoiceDate = (invoiceDateOverride || ovf.invoice_submitted_at || "").slice(0, 10);
  if (!invoiceDate) return 0;
  const start = new Date(invoiceDate);
  const now = new Date();
  const diff = Math.floor((now.getTime() - start.getTime()) / 86_400_000);
  return Math.max(0, diff);
}

type Props = {
  ovf: Ovf;
  onSaved?: (ovf: Ovf) => void;
  disabled?: boolean;
};

export function OvfOrderTrackingSection({ ovf, onSaved, disabled }: Props) {
  const [soNumber, setSoNumber] = useState(ovf.so_number ?? "");
  const [eddWarehouse, setEddWarehouse] = useState(dateInputValue(ovf.edd_warehouse));
  const [eddCustomer, setEddCustomer] = useState(dateInputValue(ovf.edd_customer));
  const [invoiceSubmittedAt, setInvoiceSubmittedAt] = useState(dateInputValue(ovf.invoice_submitted_at));
  const [fullPayment, setFullPayment] = useState(ovf.full_payment_received ? "yes" : "no");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSoNumber(ovf.so_number ?? "");
    setEddWarehouse(dateInputValue(ovf.edd_warehouse));
    setEddCustomer(dateInputValue(ovf.edd_customer));
    setInvoiceSubmittedAt(dateInputValue(ovf.invoice_submitted_at));
    setFullPayment(ovf.full_payment_received ? "yes" : "no");
  }, [
    ovf.id,
    ovf.version,
    ovf.so_number,
    ovf.edd_warehouse,
    ovf.edd_customer,
    ovf.invoice_submitted_at,
    ovf.full_payment_received,
  ]);

  const paymentAgeingDays = useMemo(
    () =>
      computePaymentAgeingDays({
        ...ovf,
        invoice_submitted_at: invoiceSubmittedAt
          ? `${invoiceSubmittedAt}T00:00:00.000Z`
          : ovf.invoice_submitted_at,
        full_payment_received: fullPayment === "yes",
      }),
    [ovf, invoiceSubmittedAt, fullPayment],
  );

  async function onSave() {
    setSaving(true);
    setError(null);
    try {
      const invoiceIso = invoiceSubmittedAt
        ? `${invoiceSubmittedAt}T00:00:00.000Z`
        : null;
      let latest = await updateOvf(ovf.id, {
        so_number: soNumber.trim() || null,
        edd_warehouse: eddWarehouse || null,
        edd_customer: eddCustomer || null,
        invoice_submitted_at: invoiceIso,
        payment_delay_days: fullPayment === "yes" ? 0 : paymentAgeingDays,
        version: ovf.version,
      });
      if (fullPayment === "yes" && !ovf.full_payment_received) {
        latest = await markOvfFullPayment(ovf.id, {
          received_date: invoiceSubmittedAt || new Date().toISOString().slice(0, 10),
        });
      }
      onSaved?.(latest);
    } catch (err) {
      setError(formatApiError(err, "Failed to save order tracking"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmSection
      title="Order Tracking"
      icon={Truck}
      actions={
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="cursor-pointer"
          disabled={disabled || saving}
          onClick={() => void onSave()}
        >
          {saving ? "Saving…" : "Save tracking"}
        </Button>
      }
    >
      {error ? <p className="mb-3 text-xs font-medium text-red-600">{error}</p> : null}
      <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
        <FinanceField label="Sales Order (SO) Number">
          <Input
            value={soNumber}
            onChange={(e) => setSoNumber(e.target.value)}
            disabled={disabled}
            className="h-9 text-[13px]"
          />
        </FinanceField>
        <FinanceField label="EDD (Warehouse)">
          <Input
            type="date"
            value={eddWarehouse}
            onChange={(e) => setEddWarehouse(e.target.value)}
            disabled={disabled}
            className="h-9 cursor-pointer text-[13px]"
          />
        </FinanceField>
        <FinanceField label="EDD (Customer)">
          <Input
            type="date"
            value={eddCustomer}
            onChange={(e) => setEddCustomer(e.target.value)}
            disabled={disabled}
            className="h-9 cursor-pointer text-[13px]"
          />
        </FinanceField>
        <FinanceField label="Invoice Submitted On">
          <Input
            type="date"
            value={invoiceSubmittedAt}
            onChange={(e) => setInvoiceSubmittedAt(e.target.value)}
            disabled={disabled}
            className="h-9 cursor-pointer text-[13px]"
          />
        </FinanceField>
        <FinanceField label="Full Payment Received">
          <FinanceSelect
            value={fullPayment}
            onChange={(e) => setFullPayment(e.target.value)}
            disabled={disabled || Boolean(ovf.full_payment_received)}
          >
            <option value="no">No</option>
            <option value="yes">Yes</option>
          </FinanceSelect>
        </FinanceField>
      </div>
      <div className="mt-3">
        <CrmDetailGrid>
          <CrmDetailItem label="Payment Ageing (days)">{paymentAgeingDays}</CrmDetailItem>
        </CrmDetailGrid>
      </div>
    </CrmSection>
  );
}