/** Date helpers for HR UI — store ISO (yyyy-mm-dd), display Indian dd-mm-yyyy. */

const WEEKDAY_ONLY =
  /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday),?\s*$/i;

/** Normalize Excel / ISO / DMY strings to `yyyy-mm-dd` for `<input type="date">`. */
export function toIsoDate(value: unknown): string {
  const s = String(value ?? "").trim();
  if (!s || WEEKDAY_ONLY.test(s)) return "";

  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const iso = s.slice(0, 10);
    return Number.isNaN(Date.parse(`${iso}T00:00:00`)) ? "" : iso;
  }

  const dmy = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (dmy) {
    const day = dmy[1]!.padStart(2, "0");
    const month = dmy[2]!.padStart(2, "0");
    let year = dmy[3]!;
    if (year.length === 2) {
      const n = Number(year);
      year = String(n >= 70 ? 1900 + n : 2000 + n);
    }
    const iso = `${year}-${month}-${day}`;
    return Number.isNaN(Date.parse(`${iso}T00:00:00`)) ? "" : iso;
  }

  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    }
  }
  return "";
}

/** First value that parses to a real calendar date (ISO yyyy-mm-dd). */
export function pickIsoDate(...values: unknown[]): string {
  for (const v of values) {
    const iso = toIsoDate(v);
    if (iso) return iso;
  }
  return "";
}

/** Display as `dd-mm-yyyy` (e.g. 22-02-1990). Never returns weekday junk. */
export function formatDateDdMmYyyy(value: unknown): string {
  const iso = toIsoDate(value);
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return "";
  return `${d}-${m}-${y}`;
}
