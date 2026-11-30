/**
 * Auto letterhead PDF (logo + footer) for composed HR letters.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

import { loadPdfImageDataUrl, pdfImageFormat, CACHE_LOGO_PATH } from "@/utils/pdf-letterhead";

function bytesToDataUrl(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return `data:application/pdf;base64,${btoa(binary)}`;
}

/** Build a simple A4 letterhead with company logo (top) and footer text. */
export async function buildHrLetterheadPdf(opts?: {
  companyName?: string;
  companyAddress?: string;
  logoDataUrl?: string | null;
}): Promise<string> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]); // A4
  const { width, height } = page.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const company = (opts?.companyName || "Cache Digitech Pvt. Ltd.").trim();
  const address = (
    opts?.companyAddress ||
    "CRC2 Building, Ground floor, 337 Sultanpur, New Delhi-110030 | www.cachedigitech.com"
  ).trim();

  let logoUrl = opts?.logoDataUrl || null;
  if (!logoUrl) logoUrl = await loadPdfImageDataUrl(CACHE_LOGO_PATH);

  if (logoUrl?.startsWith("data:image")) {
    try {
      const base64 = logoUrl.split(",")[1] || "";
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const format = pdfImageFormat(logoUrl);
      const image = format === "PNG" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const maxW = 140;
      const maxH = 42;
      const scale = Math.min(maxW / image.width, maxH / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      page.drawImage(image, {
        x: 48,
        y: height - 36 - h,
        width: w,
        height: h,
      });
    } catch {
      page.drawText(company, {
        x: 48,
        y: height - 48,
        size: 14,
        font: fontBold,
        color: rgb(0.1, 0.2, 0.3),
      });
    }
  } else {
    page.drawText(company, {
      x: 48,
      y: height - 48,
      size: 14,
      font: fontBold,
      color: rgb(0.1, 0.2, 0.3),
    });
  }

  page.drawLine({
    start: { x: 48, y: height - 88 },
    end: { x: width - 48, y: height - 88 },
    thickness: 0.8,
    color: rgb(0.55, 0.6, 0.65),
  });

  page.drawLine({
    start: { x: 48, y: 52 },
    end: { x: width - 48, y: 52 },
    thickness: 0.6,
    color: rgb(0.55, 0.6, 0.65),
  });
  const footerSize = 7.5;
  const footerWidth = font.widthOfTextAtSize(address, footerSize);
  page.drawText(address, {
    x: Math.max(48, (width - footerWidth) / 2),
    y: 36,
    size: footerSize,
    font,
    color: rgb(0.35, 0.38, 0.42),
    maxWidth: width - 96,
  });

  const pdfBytes = await doc.save();
  return bytesToDataUrl(pdfBytes);
}
