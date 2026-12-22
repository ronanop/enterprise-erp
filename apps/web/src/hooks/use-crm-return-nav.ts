"use client";

import { usePathname, useSearchParams } from "next/navigation";

import {
  CRM_RETURN_PARAM,
  crmBackHref,
  crmCurrentPath,
  crmRecordHref,
  withCrmNavParams,
} from "@/lib/crm/company-workspace-href";

export function useCrmReturnNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentPath = crmCurrentPath(pathname, searchParams);
  const companyFromQuery = searchParams.get("company");
  const returnToFromQuery = searchParams.get(CRM_RETURN_PARAM);

  return {
    searchParams,
    currentPath,
    companyFromQuery,
    returnToFromQuery,
    recordHref: (href: string, companyAccountId?: string | null) =>
      crmRecordHref(href, {
        companyAccountId: companyAccountId ?? companyFromQuery,
        returnTo: currentPath,
      }),
    preserveHref: (href: string) => withCrmNavParams(href, searchParams),
    backHref: (
      section: "ovf" | "leads" | "opportunities" | "quotes" | "contacts",
      fallback: string,
    ) => crmBackHref(returnToFromQuery, section, companyFromQuery, fallback),
  };
}
