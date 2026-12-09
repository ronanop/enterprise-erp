/**
 * Preserve company-workspace context when opening record detail pages
 * and returning via the back arrow.
 */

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
