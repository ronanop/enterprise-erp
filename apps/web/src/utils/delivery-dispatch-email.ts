import type { DeliveryChallanRecord } from "@/utils/delivery-challan-storage";
import type { DeliveryStatusFormValue } from "@/components/procurement/delivery-status-form";

/** Customer / vendor outbound mail is disabled for PO fulfillment. */

export async function sendDeliveryDispatchNotification(
  _challan: DeliveryChallanRecord,
  _status: DeliveryStatusFormValue,
  _options?: { timeoutMs?: number },
): Promise<{ ok: boolean; message?: string; to?: string; skipped?: boolean }> {
  return { ok: true, skipped: true, message: "Customer dispatch email is disabled." };
}

export async function sendDeliveryOutcomeNotification(
  _challan: DeliveryChallanRecord,
  _status: DeliveryStatusFormValue,
  _outcome: "Delivered" | "Failed delivery" | "Delayed",
  _options?: { timeoutMs?: number },
): Promise<{ ok: boolean; message?: string; to?: string; skipped?: boolean }> {
  return { ok: true, skipped: true, message: "Customer outcome email is disabled." };
}

export async function sendDeliveryDeliveredNotification(
  challan: DeliveryChallanRecord,
  status: DeliveryStatusFormValue,
  options?: { timeoutMs?: number },
): Promise<{ ok: boolean; message?: string; to?: string }> {
  return sendDeliveryOutcomeNotification(challan, status, "Delivered", options);
}
