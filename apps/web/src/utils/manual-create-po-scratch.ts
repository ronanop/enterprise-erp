/**
 * In-memory Create PO scratch — survives SPA navigation in this tab,
 * gone on refresh / hard reload because the JS heap resets.
 */

export type ManualCreatePoScratch = {
  vendorId: string;
  vendorSupplyState: string;
  entityCode: string;
  billingAddress: string;
  shippingAddressId: string;
  shippingAddress: string;
  poShippingExtras: Array<{ id: string; address: string }>;
  customShippingDraft: {
    companyName: string;
    street: string;
    city: string;
    state: string;
    pincode: string;
  };
  documentDate: string;
  paymentTerms: string;
  customerName: string;
  vendorEdd: string;
  freightAmount: string;
  freightTaxable: boolean;
  selectedKeys: string[];
  poLines: Array<{
    id: string;
    productName: string;
    description: string;
    hsnSac: string;
    quantity: number;
    unitCost: string;
    taxPercentage: string;
    fromStock?: boolean;
  }>;
  pendingAttachments: File[];
};

const store = new Map<string, ManualCreatePoScratch>();

export function manualCreatePoScratchKey(input: {
  fromInventory: boolean;
  orderId?: string | null;
}): string {
  const orderId = (input.orderId || "").trim() || "new";
  return `manual:${input.fromInventory ? "inventory" : "orders"}:${orderId}`;
}

export function readManualCreatePoScratch(
  key: string,
): ManualCreatePoScratch | null {
  return store.get(key) ?? null;
}

export function writeManualCreatePoScratch(
  key: string,
  scratch: ManualCreatePoScratch,
): void {
  store.set(key, scratch);
}

export function clearManualCreatePoScratch(key: string): void {
  store.delete(key);
}

export function clearManualCreatePoScratchFlow(input: {
  fromInventory: boolean;
  orderId?: string | null;
}): void {
  clearManualCreatePoScratch(
    manualCreatePoScratchKey({ fromInventory: input.fromInventory, orderId: null }),
  );
  if (input.orderId) {
    clearManualCreatePoScratch(manualCreatePoScratchKey(input));
  }
}
