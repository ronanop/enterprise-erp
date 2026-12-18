"use client";

import { useEffect, useState } from "react";

import { AttachmentPreviewDialog } from "@/components/crm/sales/attachment-preview-dialog";
import {
  ATTACHMENT_PREVIEW_EVENT,
  type AttachmentPreviewRequest,
} from "@/lib/crm/attachment-preview";

/** Listens for attachment preview requests and shows the in-app dialog. */
export function AttachmentPreviewHost() {
  const [request, setRequest] = useState<AttachmentPreviewRequest | null>(null);

  useEffect(() => {
    function onPreview(event: Event) {
      const custom = event as CustomEvent<AttachmentPreviewRequest>;
      if (!custom.detail?.fileName && !custom.detail?.attachmentId && !custom.detail?.blob) {
        return;
      }
      custom.preventDefault();
      setRequest(custom.detail);
    }
    window.addEventListener(ATTACHMENT_PREVIEW_EVENT, onPreview as EventListener);
    return () => {
      window.removeEventListener(ATTACHMENT_PREVIEW_EVENT, onPreview as EventListener);
    };
  }, []);

  return (
    <AttachmentPreviewDialog request={request} onClose={() => setRequest(null)} />
  );
}
