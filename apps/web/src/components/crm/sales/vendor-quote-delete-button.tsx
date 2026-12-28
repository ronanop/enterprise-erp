"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isCrmModuleAdmin } from "@/lib/crm/crm-module-access";
import { cn } from "@/lib/utils";
import { ApiClientError } from "@/services/api-client";
import { deleteAttachment } from "@/services/sales-crm-service";

export const VENDOR_QUOTE_CATEGORIES: readonly string[] = ["oem_quote", "vendor_quote"];

export function isVendorQuoteCategory(category: string | null | undefined): boolean {
  return Boolean(category && VENDOR_QUOTE_CATEGORIES.includes(category));
}

/** CRM admin-only delete for a vendor quotation file. */
export function VendorQuoteDeleteButton({
  attachmentId,
  fileName,
  entityType,
  disabled,
  iconOnly,
  className,
  onDeleted,
}: {
  attachmentId: string;
  fileName: string;
  entityType?: string | null;
  disabled?: boolean;
  iconOnly?: boolean;
  className?: string;
  onDeleted: () => void | Promise<void>;
}) {
  const { user, adminModuleKeys } = useAuthUser();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isCrmModuleAdmin(adminModuleKeys, user?.userType)) return null;

  async function onConfirm() {
    setBusy(true);
    setError(null);
    try {
      await deleteAttachment(attachmentId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete vendor quote");
      setBusy(false);
      return;
    }
    setBusy(false);
    setOpen(false);
    await onDeleted();
  }

  const stageNote =
    entityType === "opportunity"
      ? " If no vendor quote remains and no quote has been created, the opportunity returns to Attach Vendor Quotation."
      : "";

  return (
    <>
      <Button
        type="button"
        variant={iconOnly ? "ghost" : "outline"}
        size="sm"
        className={cn(
          "h-7 cursor-pointer px-2 text-[11px] text-destructive transition-colors duration-200 hover:bg-destructive/10 hover:text-destructive",
          className,
        )}
        disabled={disabled || busy}
        aria-label={`Delete vendor quote ${fileName}`}
        title="Delete vendor quote"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Trash2 className="size-3" aria-hidden />
        {iconOnly ? null : "Delete"}
      </Button>
      {open
        ? createPortal(
            <div onClick={(event) => event.stopPropagation()}>
              <ConfirmDialog
                open
                tone="destructive"
                title="Delete vendor quote?"
                description={`"${fileName}" will be moved to the Recycle Bin.${stageNote}`}
                confirmLabel="Delete"
                busy={busy}
                overlayClassName="z-[220]"
                onConfirm={() => void onConfirm()}
                onCancel={() => {
                  if (!busy) setOpen(false);
                }}
              >
                {error ? (
                  <p className="text-xs text-destructive" role="alert">
                    {error}
                  </p>
                ) : null}
              </ConfirmDialog>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
