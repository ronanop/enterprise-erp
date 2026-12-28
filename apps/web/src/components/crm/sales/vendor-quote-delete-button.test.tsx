import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EntityAttachmentsList } from "@/components/crm/sales/entity-attachments-list";
import type { Attachment } from "@/services/sales-crm-service";

const auth = vi.hoisted(() => ({ adminModuleKeys: [] as string[] }));
const deleteAttachment = vi.hoisted(() => vi.fn<(id: string) => Promise<void>>(async () => {}));

vi.mock("@/hooks/use-auth-user", () => ({
  useAuthUser: () => ({ user: { userType: "user" }, adminModuleKeys: auth.adminModuleKeys }),
}));
vi.mock("@/services/sales-crm-service", () => ({
  createAttachment: vi.fn(),
  deleteAttachment,
  downloadAttachment: vi.fn(),
  fileToBase64: vi.fn(),
  openAttachmentInNewTab: vi.fn(),
}));

function attachment(id: string, category: string): Attachment {
  return { id, category, entity_type: "quote", file_name: `${id}.eml` } as Attachment;
}

function renderList(onChanged = vi.fn()) {
  render(
    <EntityAttachmentsList
      attachments={[attachment("vq", "vendor_quote"), attachment("po", "customer_po")]}
      entityType="quote"
      entityId="q1"
      branchId="b1"
      readOnly
      onChanged={onChanged}
    />,
  );
  return onChanged;
}

describe("VendorQuoteDeleteButton", () => {
  beforeEach(() => {
    deleteAttachment.mockClear();
    auth.adminModuleKeys = [];
  });

  it("is hidden from non-admins", () => {
    renderList();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  it("lets a CRM admin delete a vendor quote from a read-only list", async () => {
    auth.adminModuleKeys = ["crm"];
    const onChanged = renderList();
    expect(screen.getAllByRole("button", { name: /Delete/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Delete vendor quote vq.eml" }));
    expect(deleteAttachment).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(deleteAttachment).toHaveBeenCalledWith("vq");
  });
});
