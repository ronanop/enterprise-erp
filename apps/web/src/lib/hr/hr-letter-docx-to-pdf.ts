/**
 * Convert a filled HR letter .docx into a PDF matching the Word preview.
 * Renders the same mammoth HTML in an off-screen host in the main window
 * (avoids iframe "Document is not attached to a Window" + app CSS lab() colors).
 */

import html2canvas from "html2canvas-pro";
import { jsPDF } from "jspdf";

import type { HrLetterMergeValues } from "@/lib/hr/hr-letter-merge";
import { docxDataUrlToBodyHtml, mergeHrLetterDocx } from "@/lib/hr/merge-hr-letter-docx";

function bytesToDataUrl(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:application/pdf;base64,${btoa(binary)}`;
}

const SAFE_CSS = `
  [data-hr-letter-pdf-root] {
    box-sizing: border-box !important;
    width: 794px !important;
    padding: 48px !important;
    background: #ffffff !important;
    color: #111111 !important;
    font-family: Calibri, "Segoe UI", Arial, sans-serif !important;
    font-size: 12pt !important;
    line-height: 1.45 !important;
  }
  [data-hr-letter-pdf-root],
  [data-hr-letter-pdf-root] * {
    color: #111111 !important;
    background-color: transparent !important;
    border-color: #cccccc !important;
    outline-color: #cccccc !important;
    text-decoration-color: #111111 !important;
    box-shadow: none !important;
    text-shadow: none !important;
    filter: none !important;
    -webkit-filter: none !important;
    backdrop-filter: none !important;
  }
  [data-hr-letter-pdf-root] {
    background-color: #ffffff !important;
  }
  [data-hr-letter-pdf-root] p {
    margin: 0 0 0.55em !important;
  }
  [data-hr-letter-pdf-root] table {
    width: 100% !important;
    border-collapse: collapse !important;
    background: #ffffff !important;
  }
  [data-hr-letter-pdf-root] td,
  [data-hr-letter-pdf-root] th {
    border: 1px solid #cccccc !important;
    padding: 4px 6px !important;
    background: #ffffff !important;
    vertical-align: top !important;
  }
  [data-hr-letter-pdf-root] img {
    max-width: 100% !important;
    height: auto !important;
  }
  [data-hr-letter-pdf-root] mark,
  [data-hr-letter-pdf-root] mark.hr-field {
    background-color: #fef3c7 !important;
    color: #92400e !important;
    padding: 0 0.15em !important;
    border-radius: 2px !important;
    font-family: ui-monospace, Consolas, monospace !important;
  }
`;

function forceSafeInlineColors(root: HTMLElement) {
  const walk = (el: Element) => {
    if (el instanceof HTMLElement) {
      // Clear any inline colors that may contain lab()/oklch()
      el.style.removeProperty("color");
      el.style.removeProperty("background");
      el.style.removeProperty("background-color");
      el.style.removeProperty("border-color");
      el.style.removeProperty("outline-color");
      el.style.removeProperty("box-shadow");
      el.style.removeProperty("filter");
      el.style.removeProperty("text-shadow");
      const tag = el.tagName.toLowerCase();
      if (tag === "mark") {
        el.style.setProperty("background-color", "#fef3c7", "important");
        el.style.setProperty("color", "#92400e", "important");
      }
    }
    for (const child of Array.from(el.children)) walk(child);
  };
  walk(root);
}

/** Merge values into Word template, then PDF the same HTML as the preview. */
export async function composeHrLetterPdfFromDocx(opts: {
  docxDataUrl: string;
  values: HrLetterMergeValues;
}): Promise<string> {
  const mergedDocx = await mergeHrLetterDocx({
    docxDataUrl: opts.docxDataUrl,
    values: opts.values,
  });
  const bodyHtml = await docxDataUrlToBodyHtml(mergedDocx);
  if (!bodyHtml.trim()) {
    throw new Error("Letter is empty after merge — check tokens in the Word template.");
  }

  const host = document.createElement("div");
  host.setAttribute("data-hr-letter-pdf-root", "1");
  host.style.cssText =
    "position:fixed;left:-12000px;top:0;width:794px;z-index:-1;overflow:visible;" +
    "background:#ffffff;color:#111111;pointer-events:none;";

  const styleEl = document.createElement("style");
  styleEl.setAttribute("data-hr-pdf", "1");
  styleEl.textContent = SAFE_CSS;

  const content = document.createElement("div");
  content.innerHTML = bodyHtml;
  forceSafeInlineColors(content);

  host.appendChild(styleEl);
  host.appendChild(content);
  document.body.appendChild(host);

  // Ensure layout + attachment to window before capture
  void host.offsetHeight;
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

  try {
    if (!host.isConnected || !host.ownerDocument?.defaultView) {
      throw new Error("Letter host is not attached to the window.");
    }

    const canvas = await html2canvas(host, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: "#ffffff",
      width: 794,
      windowWidth: 794,
      scrollX: 0,
      scrollY: 0,
      onclone: (clonedDoc, clonedEl) => {
        // Drop page stylesheets that use lab()/oklch — they break html2canvas parsing
        clonedDoc.querySelectorAll("head link[rel='stylesheet'], head style").forEach((node) => {
          if ((node as HTMLElement).getAttribute?.("data-hr-pdf") === "1") return;
          node.remove();
        });
        const reset = clonedDoc.createElement("style");
        reset.setAttribute("data-hr-pdf", "1");
        reset.textContent = SAFE_CSS;
        clonedDoc.head.appendChild(reset);

        if (clonedEl instanceof HTMLElement) {
          forceSafeInlineColors(clonedEl);
          clonedEl.style.backgroundColor = "#ffffff";
          clonedEl.style.color = "#111111";
        }
      },
    });

    const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgWidth = pageWidth;
    const pxPerPage = Math.floor((pageHeight * canvas.width) / imgWidth);

    const pageCanvas = document.createElement("canvas");
    const pageCtx = pageCanvas.getContext("2d");
    if (!pageCtx) throw new Error("Could not build PDF pages.");

    let rendered = 0;
    let pageIndex = 0;
    while (rendered < canvas.height) {
      const sliceHeight = Math.min(pxPerPage, canvas.height - rendered);
      pageCanvas.width = canvas.width;
      pageCanvas.height = sliceHeight;
      pageCtx.fillStyle = "#ffffff";
      pageCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      pageCtx.drawImage(
        canvas,
        0,
        rendered,
        canvas.width,
        sliceHeight,
        0,
        0,
        canvas.width,
        sliceHeight,
      );
      const sliceData = pageCanvas.toDataURL("image/jpeg", 0.92);
      const sliceMm = (sliceHeight * imgWidth) / canvas.width;
      if (pageIndex > 0) pdf.addPage();
      pdf.addImage(sliceData, "JPEG", 0, 0, imgWidth, sliceMm);
      rendered += sliceHeight;
      pageIndex += 1;
    }

    const out = pdf.output("arraybuffer");
    return bytesToDataUrl(new Uint8Array(out));
  } finally {
    host.remove();
  }
}
