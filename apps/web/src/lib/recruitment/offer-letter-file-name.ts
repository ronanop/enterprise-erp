/** Build a download-friendly letter file name from candidate + role + HR letter label. */
export function buildOfferLetterFileName(opts: {
  candidateName?: string | null;
  role?: string | null;
  offerCode?: string | null;
  /** HR letter template name, e.g. "Letter of Intent" */
  letterLabel?: string | null;
}): string {
  const letterLabel =
    String(opts.letterLabel || "")
      .trim()
      .replace(/\s+/g, " ") || "Letter of Intent";
  const name = String(opts.candidateName || "")
    .trim()
    .replace(/\s+/g, " ");
  const role = String(opts.role || "")
    .trim()
    .replace(/\s+/g, " ");
  const parts = [name, role, letterLabel].filter(Boolean);
  let base = parts.join(" ").trim() || letterLabel;
  if (!name && opts.offerCode) {
    base = `Offer ${opts.offerCode} ${letterLabel}`;
  }
  const safe = base
    .replace(/[^\w.\- ]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${safe || letterLabel}.pdf`;
}
