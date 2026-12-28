/**
 * Preserve company-workspace context when opening record detail pages
 * and returning via the back arrow.
 */

export const CRM_RETURN_PARAM = "returnTo";

type SearchLike = {
  get(name: string): string | null;
  toString(): string;
};

export function withCompanyQuery(
  href: string,
  companyAccountId?: string | null,
): string {
  if (!companyAccountId) return href;
  const join = href.includes("?") ? "&" : "?";
  return `${href}${join}company=${encodeURIComponent(companyAccountId)}`;
}

export function companySectionBackHref(
  section: "ovf" | "leads" | "opportunities" | "quotes" | "contacts",
  companyAccountId: string | null | undefined,
  fallback: string,
): string {
  if (companyAccountId) {
    return `/crm/companies/${companyAccountId}/${section}`;
  }
  return fallback;
}

/** Allow only in-app CRM paths so `returnTo` cannot become an open redirect. */
export function sanitizeCrmReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value.startsWith("/crm")) return null;
  if (value.startsWith("//")) return null;
  if (value.includes("://") || value.includes("\\") || /[\r\n]/.test(value)) return null;
  try {
    const url = new URL(value, "http://local.invalid");
    if (url.origin !== "http://local.invalid") return null;
    if (!url.pathname.startsWith("/crm")) return null;
    if (url.pathname.includes("..")) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function crmCurrentPath(pathname: string, searchParams: SearchLike): string {
  const qs = searchParams.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function crmRecordHref(
  href: string,
  opts?: { companyAccountId?: string | null; returnTo?: string | null },
): string {
  let next = withCompanyQuery(href, opts?.companyAccountId);
  const returnTo = sanitizeCrmReturnPath(opts?.returnTo);
  if (returnTo) {
    const join = next.includes("?") ? "&" : "?";
    next = `${next}${join}${CRM_RETURN_PARAM}=${encodeURIComponent(returnTo)}`;
  }
  return next;
}

export function crmBackHref(
  returnTo: string | null | undefined,
  section: "ovf" | "leads" | "opportunities" | "quotes" | "contacts",
  companyAccountId: string | null | undefined,
  fallback: string,
): string {
  return sanitizeCrmReturnPath(returnTo) ?? companySectionBackHref(section, companyAccountId, fallback);
}

/** Copy company / returnTo / from onto another URL for the same record (edit, after save). */
export function withCrmNavParams(href: string, searchParams: SearchLike): string {
  let next = crmRecordHref(href, {
    companyAccountId: searchParams.get("company"),
    returnTo: searchParams.get(CRM_RETURN_PARAM),
  });
  const from = searchParams.get("from");
  if (from && !/[?&]from=/.test(next)) {
    const join = next.includes("?") ? "&" : "?";
    next = `${next}${join}from=${encodeURIComponent(from)}`;
  }
  return next;
}
