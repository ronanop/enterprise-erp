import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EntityAttachmentsList } from "@/components/crm/sales/entity-attachments-list";
import { OpportunityAttachmentsPanel } from "@/components/crm/sales/opportunity-attachments-panel";
import type { Opportunity } from "@/services/sales-crm-service";

const createAttachment = vi.hoisted(() =>
  vi.fn<(payload: { file_name: string }) => Promise<void>>(async () => {}),
);

vi.mock("@/hooks/use-auth-user", () => ({
  useAuthUser: () => ({ user: { userType: "user" }, adminModuleKeys: [] }),
}));
vi.mock("@/services/sales-crm-service", () => ({
  createAttachment,
  deleteAttachment: vi.fn(),
  downloadAttachment: vi.fn(),
  fileToBase64: vi.fn(async () => "QUJD"),
  listAttachments: vi.fn(async () => []),
  listOvfs: vi.fn(async () => []),
  listQuotes: vi.fn(async () => []),
  openAttachmentInNewTab: vi.fn(),
}));

const pdf = (name: string) => new File(["%PDF"], name, { type: "application/pdf" });
const uploadedNames = () => createAttachment.mock.calls.map(([payload]) => payload.file_name);

describe("opportunity attachment uploads", () => {
  beforeEach(() => createAttachment.mockClear());

  it("uploads every file picked in the attachments list", async () => {
    const onChanged = vi.fn();
    render(
      <EntityAttachmentsList
        attachments={[]}
        entityType="opportunity"
        entityId="o1"
        branchId="b1"
        onChanged={onChanged}
      />,
    );
    const input = screen.getByLabelText<HTMLInputElement>("Choose attachments");
    expect(input.multiple).toBe(true);

    fireEvent.change(input, { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(uploadedNames()).toEqual(["a.pdf", "b.pdf"]);
  });

  it("collects and uploads several files from the attachments panel", async () => {
    render(
      <OpportunityAttachmentsPanel
        open
        opportunityId="o1"
        opportunity={{ id: "o1", branch_id: "b1", company_id: "c1" } as Opportunity}
        onClose={vi.fn()}
      />,
    );
    const input = screen.getByLabelText<HTMLInputElement>("Choose files");
    expect(input.multiple).toBe(true);

    fireEvent.change(input, { target: { files: [pdf("a.pdf"), pdf("b.pdf")] } });
    fireEvent.change(input, { target: { files: [pdf("c.pdf")] } });
    await userEvent.click(screen.getByRole("button", { name: "Upload 3 files" }));

    await waitFor(() => expect(screen.getByText("No files selected")).toBeTruthy());
    expect(uploadedNames()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
  });
});
