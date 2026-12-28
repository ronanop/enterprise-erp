import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BlueprintActions } from "@/components/crm/sales/blueprint-actions";

vi.mock("@/hooks/use-auth-user", () => ({ useAuthUser: () => ({ user: null }) }));
vi.mock("@/services/crm-deal-controls-service", () => ({ extractCustomerPo: vi.fn() }));
vi.mock("@/services/sales-crm-service", () => ({
  fileToBase64: vi.fn(async () => "QUJD"),
  getNextDealRegNumber: vi.fn(),
  getQuoteMargin: vi.fn(),
  listApprovalStepOwners: vi.fn(async () => []),
  listCrmApprovalUsers: vi.fn(async () => []),
  openLocalFilePreview: vi.fn(),
}));

async function openVendorQuoteDialog() {
  const onAction = vi.fn(async () => {});
  render(
    <BlueprintActions allowedActions={["attach_oem_quote"]} entityType="opportunity" onAction={onAction} />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Attach Vendor Quotation/i }));
  const input = await waitFor(() => {
    const el = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!el) throw new Error("file input missing");
    return el;
  });
  return { onAction, input };
}

describe("BlueprintActions vendor quote upload", () => {
  it("sends the file content once", async () => {
    const { onAction, input } = await openVendorQuoteDialog();
    const file = new File(["From: a@b.c"], "quote.eml", { type: "message/rfc822" });
    fireEvent.change(input, { target: { files: [file] } });

    const buttons = screen.getAllByRole("button", { name: /Attach Vendor Quotation/i });
    await userEvent.click(buttons[buttons.length - 1]);

    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    expect(onAction).toHaveBeenCalledWith("attach_oem_quote", {
      files: [{ file_name: "quote.eml", content_type: "message/rfc822", content_base64: "QUJD" }],
      file_name: "quote.eml",
      content_type: "message/rfc822",
    });
  });

  it("explains when a file is too large", async () => {
    const { onAction, input } = await openVendorQuoteDialog();
    const file = new File(["x"], "big.eml", { type: "message/rfc822" });
    Object.defineProperty(file, "size", { value: 30 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText(/Each file must be 25 MB or smaller/)).toBeTruthy();
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe("BlueprintActions customer PO upload", () => {
  it("keeps earlier files when more are added", async () => {
    render(
      <BlueprintActions allowedActions={["attach_po"]} entityType="opportunity" onAction={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Attach Customer PO/i }));
    const input = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (!el) throw new Error("file input missing");
      return el;
    });
    const pdf = (name: string) => new File(["%PDF"], name, { type: "application/pdf" });
    const first = pdf("po-1.pdf");

    fireEvent.change(input, { target: { files: [first, pdf("po-2.pdf")] } });
    fireEvent.change(input, { target: { files: [pdf("po-3.pdf"), first] } });

    expect(await screen.findByText("3 files selected")).toBeTruthy();
    for (const name of ["po-1.pdf", "po-2.pdf", "po-3.pdf"]) {
      expect(screen.getByText(name)).toBeTruthy();
    }
  });
});
