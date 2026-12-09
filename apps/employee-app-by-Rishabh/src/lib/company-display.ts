/**
 * Display company legal name for Digital ID / badges.
 * Email-domain mapping wins over ERP/HRMS labels for known orgs.
 */
const COMPANY_BY_EMAIL_DOMAIN: Record<string, string> = {
  "vyuha.ai": "VYUHA AI LABS Private Limited",
  "cachedigitech.com": "Cache Digitech Private Limited",
};

export function companyNameFromEmail(
  email: string | null | undefined,
): string | null {
  const domain = email?.trim().toLowerCase().split("@")[1];
  if (!domain) return null;
  return COMPANY_BY_EMAIL_DOMAIN[domain] ?? null;
}

/** Prefer domain mapping, then any API/HRMS fallback. */
export function resolveCompanyDisplayName(
  email: string | null | undefined,
  fallback?: string | null,
): string | null {
  return companyNameFromEmail(email) ?? (fallback?.trim() || null);
}
