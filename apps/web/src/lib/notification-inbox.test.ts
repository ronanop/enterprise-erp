import { describe, expect, it } from "vitest";

import {
  filterInboxForModule,
  mapInboxHref,
  resolveNotificationModuleScope,
  type InboxNotification,
} from "@/lib/notification-inbox";

function item(partial: Partial<InboxNotification> & Pick<InboxNotification, "id" | "kind">): InboxNotification {
  return {
    title: "t",
    body: "b",
    unread: true,
    created_at: "2026-01-01T00:00:00Z",
    href: null,
    read_at: null,
    ...partial,
  };
}

describe("notification-inbox module scope", () => {
  it("resolves module scopes from pathname", () => {
    expect(resolveNotificationModuleScope("/home")).toBe("all");
    // HRMS is retired in this ERP; leftover /hr paths stay platform-wide.
    expect(resolveNotificationModuleScope("/hr/leave")).toBe("all");
    expect(resolveNotificationModuleScope("/finance/journals")).toBe("finance");
    expect(resolveNotificationModuleScope("/procurement/orders")).toBe("procurement");
    expect(resolveNotificationModuleScope("/service/service-slas")).toBe("service");
    expect(resolveNotificationModuleScope("/crm/leads")).toBe("crm");
    expect(resolveNotificationModuleScope("/projects/my-jobs")).toBe("projects");
  });

  it("filters finance notifications by href/kind", () => {
    const rows = [
      item({ id: "1", kind: "domain.finance.journal_posted", href: "/finance/journals/1" }),
      item({ id: "2", kind: "leave", href: "/hr/ess-inbox" }),
    ];
    const filtered = filterInboxForModule(rows, "finance");
    expect(filtered.map((r) => r.id)).toEqual(["1"]);
  });

  it("matches service notifications explicitly and excludes them from hr", () => {
    const rows = [
      item({
        id: "svc-1",
        kind: "service.ticket_opened",
        href: "/service/service-request-tickets/abc",
      }),
      item({ id: "svc-2", kind: "svc.roster_open_reminder", href: null }),
      item({ id: "hr-1", kind: "leave", href: "/hr/ess-inbox" }),
    ];
    expect(filterInboxForModule(rows, "service").map((r) => r.id)).toEqual(["svc-1", "svc-2"]);
    expect(filterInboxForModule(rows, "hr").map((r) => r.id)).toEqual(["hr-1"]);
    expect(filterInboxForModule(rows, "all").map((r) => r.id)).toEqual(["svc-1", "svc-2", "hr-1"]);
  });

  it("maps unknown kinds to home instead of HR", () => {
    expect(mapInboxHref(null, "info")).toBe("/home");
    expect(mapInboxHref("/finance/ar", "x")).toBe("/finance/ar");
    expect(mapInboxHref(null, "service.ticket_assigned")).toBe("/service");
  });
});
