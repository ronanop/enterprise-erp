import { describe, expect, it } from "vitest";

import {
  companySectionBackHref,
  crmBackHref,
  crmRecordHref,
  sanitizeCrmReturnPath,
  withCompanyQuery,
  withCrmNavParams,
} from "@/lib/crm/company-workspace-href";

describe("sanitizeCrmReturnPath", () => {
  it("accepts in-app CRM paths with query strings", () => {
    expect(sanitizeCrmReturnPath("/crm/companies/abc/opportunities")).toBe(
      "/crm/companies/abc/opportunities",
    );
    expect(
      sanitizeCrmReturnPath("/crm/opportunities/opp-1?company=abc&returnTo=%2Fcrm%2Fcompanies%2Fabc"),
    ).toBe("/crm/opportunities/opp-1?company=abc&returnTo=%2Fcrm%2Fcompanies%2Fabc");
  });

  it("rejects open redirects and non-CRM paths", () => {
    expect(sanitizeCrmReturnPath("https://evil.example/crm")).toBeNull();
    expect(sanitizeCrmReturnPath("//evil.example")).toBeNull();
    expect(sanitizeCrmReturnPath("/finance/journals")).toBeNull();
    expect(sanitizeCrmReturnPath("/crm/../login")).toBeNull();
  });
});

describe("crmRecordHref / crmBackHref", () => {
  it("keeps company context and the page opened from", () => {
    const href = crmRecordHref("/crm/opportunities/opp-1", {
      companyAccountId: "co-1",
      returnTo: "/crm/companies/co-1/opportunities",
    });
    expect(href).toContain("company=co-1");
    expect(href).toContain("returnTo=");
    expect(decodeURIComponent(href.split("returnTo=")[1] ?? "")).toBe(
      "/crm/companies/co-1/opportunities",
    );
  });

  it("prefers returnTo over the global list fallback", () => {
    expect(
      crmBackHref(
        "/crm/companies/co-1",
        "opportunities",
        null,
        "/crm/opportunities",
      ),
    ).toBe("/crm/companies/co-1");
    expect(crmBackHref(null, "opportunities", "co-1", "/crm/opportunities")).toBe(
      "/crm/companies/co-1/opportunities",
    );
    expect(companySectionBackHref("opportunities", null, "/crm/opportunities")).toBe(
      "/crm/opportunities",
    );
    expect(withCompanyQuery("/crm/quotes/q1", "co-1")).toBe("/crm/quotes/q1?company=co-1");
  });

  it("copies nav params onto edit and after-save URLs", () => {
    const params = new URLSearchParams(
      "company=co-1&returnTo=%2Fcrm%2Fcompanies%2Fco-1%2Fopportunities&from=my-jobs",
    );
    const href = withCrmNavParams("/crm/opportunities/opp-1/edit", params);
    expect(href).toContain("/crm/opportunities/opp-1/edit?");
    expect(href).toContain("company=co-1");
    expect(href).toContain("returnTo=");
    expect(href).toContain("from=my-jobs");
  });
});
