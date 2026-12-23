"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronLeft } from "lucide-react";

import { FEEDBACK_FORM_URL, navigation } from "@/config/navigation";
import { filterNavigationGroups, hasModuleAssignments } from "@/lib/module-access";
import { NavBadge } from "@/components/layout/module-sidebar";
import { SidebarAccountSection } from "@/components/layout/sidebar-account-section";
import {
  SIDEBAR_EASE as EASE,
  SIDEBAR_LABEL_MS as LABEL_MS,
  SIDEBAR_WIDTH_MS as WIDTH_MS,
  SidebarRail,
  useSidebarCollapse,
} from "@/components/layout/sidebar-rail";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { pendingMyJobsBadge, usePendingMyJobs } from "@/hooks/use-pending-my-jobs";
import { cn } from "@/lib/utils";

function isActivePath(pathname: string, href: string) {
  if (href === "/home") return pathname === "/home";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppSidebar() {
  const pathname = usePathname();
  const [openMenus, setOpenMenus] = useState<Record<string, boolean>>({});
  const { collapsed, layoutCollapsed, toggle: toggleCollapsed } = useSidebarCollapse();
  const {
    user,
    loading: userLoading,
    moduleKeys,
    adminModuleKeys,
    status: authStatus,
    refresh,
  } = useAuthUser();

  const pendingMyJobs = usePendingMyJobs();
  const hasModules = hasModuleAssignments(moduleKeys, user?.userType, adminModuleKeys);
  const sessionReady = authStatus === "authenticated";
  const sessionPending = userLoading || authStatus === "loading";

  const navGroups = useMemo(() => {
    if (sessionPending || authStatus === "error") {
      return navigation
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              item.href === "/" ||
              item.href === "/home" ||
              item.href === "/my-jobs" ||
              item.href === "/tasks" ||
              item.href === FEEDBACK_FORM_URL,
          ),
        }))
        .filter((group) => group.items.length > 0);
    }
    return filterNavigationGroups(navigation, moduleKeys, user?.userType, adminModuleKeys);
  }, [adminModuleKeys, moduleKeys, user?.userType, sessionPending, authStatus]);

  /** Flat list for collapsed icon rail — equal gaps, no section spacing. */
  const flatItems = useMemo(
    () => navGroups.flatMap((group) => group.items),
    [navGroups],
  );

  return (
    <SidebarRail collapsed={collapsed} layoutCollapsed={layoutCollapsed} aria-label="ERP modules">
      {/* Fill the animated rail — icons must live in the visible width (not a clipped 260px column). */}
      <div className="flex h-full w-full flex-col">
        <SidebarAccountSection collapsed={collapsed} />

        <nav
          data-sidebar-scroll
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-none py-2",
            "scrollbar-none [-ms-overflow-style:none] [scrollbar-width:none]",
            "[&::-webkit-scrollbar]:hidden",
            collapsed ? "px-0" : "px-2.5",
          )}
        >
          {authStatus === "error" ? (
            <div
              className={cn(
                "mb-4 space-y-2 rounded-lg border border-sidebar-border/80 bg-white/5 px-3 py-2.5 text-[12px] leading-relaxed text-sidebar-foreground/70",
                collapsed && "pointer-events-none opacity-0",
              )}
              style={{
                transition: `opacity ${LABEL_MS}ms ${EASE}`,
              }}
            >
              <p>Could not load modules. Retry to restore your menu.</p>
              <button
                type="button"
                className="cursor-pointer text-[12px] font-medium text-sidebar-primary underline-offset-2 hover:underline"
                onClick={() => void refresh()}
                tabIndex={collapsed ? -1 : 0}
              >
                Retry
              </button>
            </div>
          ) : null}
          {sessionReady && !hasModules ? (
            <div
              className={cn(
                "mb-4 rounded-lg border border-sidebar-border/80 bg-white/5 px-3 py-2.5 text-[12px] leading-relaxed text-sidebar-foreground/70",
                collapsed && "pointer-events-none opacity-0",
              )}
              style={{
                transition: `opacity ${LABEL_MS}ms ${EASE}`,
              }}
            >
              No modules assigned yet. Tasks stay available above — contact your ERP administrator for module access.
            </div>
          ) : null}

          {collapsed ? (
            <ul className="flex flex-col items-center gap-2.5 py-1">
              {flatItems.map((item) => {
                const active = isActivePath(pathname, item.href);
                const Icon = item.icon;
                const collapsedBadge = pendingMyJobsBadge(item.href, pendingMyJobs);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      {...(item.inApp
                        ? {}
                        : { target: "_blank", rel: "noopener noreferrer" })}
                      title={item.title}
                      aria-label={item.title}
                      className={cn(
                        "relative flex size-10 cursor-pointer items-center justify-center rounded-full transition-colors duration-200",
                        active
                          ? "bg-sidebar-accent text-sidebar-primary shadow-sm ring-1 ring-sidebar-primary/30"
                          : "bg-white/[0.08] text-sidebar-foreground/80 hover:bg-white/[0.14] hover:text-sidebar-foreground",
                      )}
                    >
                      {Icon ? (
                        <Icon className="size-[18px]" strokeWidth={1.75} />
                      ) : (
                        <span className="size-[18px]" />
                      )}
                      {collapsedBadge && collapsedBadge > 0 ? (
                        <NavBadge count={collapsedBadge} collapsed pulse />
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            navGroups.map((group) => (
              <div key={group.title} className="mb-5">
                <p className="mb-2 px-2.5 text-[11px] font-semibold tracking-[0.12em] text-sidebar-foreground/55 uppercase">
                  {group.title}
                </p>
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const kids = item.children ?? [];
                    const childActive = kids.some((child) => isActivePath(pathname, child.href));
                    const active = isActivePath(pathname, item.href);
                    const override = openMenus[item.href];
                    const expanded =
                      kids.length > 0 && (override ?? (childActive || active));
                    const Icon = item.icon;
                    const href = item.href;
                    const rowActive = active && !childActive;
                    const badge = pendingMyJobsBadge(href, pendingMyJobs);
                    return (
                      <li key={item.href}>
                        <div className="relative flex items-center">
                          <Link
                            href={href}
                            {...(item.inApp
                              ? {}
                              : { target: "_blank", rel: "noopener noreferrer" })}
                            title={item.title}
                            aria-label={badge ? `${item.title} (${badge})` : undefined}
                            aria-current={rowActive ? "page" : undefined}
                            className={cn(
                              "group relative flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-[14px]",
                              "cursor-pointer transition-colors duration-200",
                              kids.length > 0 && "pr-9",
                              rowActive
                                ? "-mr-2.5 rounded-r-none bg-background text-foreground"
                                : "text-sidebar-foreground/90 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                            )}
                          >
                            {Icon ? (
                              <Icon
                                className={cn(
                                  "size-5 shrink-0",
                                  rowActive
                                    ? "text-foreground"
                                    : active
                                      ? "text-sidebar-primary"
                                      : "text-sidebar-foreground/75 group-hover:text-sidebar-foreground",
                                )}
                                strokeWidth={1.75}
                              />
                            ) : (
                              <span className="size-5 shrink-0" />
                            )}
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate tracking-tight",
                                rowActive ? "font-semibold" : "font-medium",
                              )}
                            >
                              {item.title}
                            </span>
                            {badge && badge > 0 ? <NavBadge count={badge} pulse /> : null}
                          </Link>
                          {kids.length > 0 ? (
                            <button
                              type="button"
                              aria-label={expanded ? `Collapse ${item.title}` : `Expand ${item.title}`}
                              aria-expanded={expanded}
                              className={cn(
                                "absolute right-1 z-10 flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                                rowActive
                                  ? "text-foreground/70 hover:bg-foreground/10 hover:text-foreground"
                                  : "text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                              )}
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                setOpenMenus((prev) => ({ ...prev, [item.href]: !expanded }));
                              }}
                            >
                              <ChevronDown
                                className={cn(
                                  "size-3.5 transition-transform duration-200 motion-reduce:transition-none",
                                  expanded && "rotate-180",
                                )}
                                aria-hidden
                              />
                            </button>
                          ) : null}
                        </div>
                        {expanded ? (
                          <ul className="mt-0.5 ml-4 space-y-0.5 border-l border-sidebar-border/70 pl-2">
                            {kids.map((child) => {
                              const nestedActive = isActivePath(pathname, child.href);
                              return (
                                <li key={child.href}>
                                  <Link
                                    href={child.href}
                                    title={child.title}
                                    aria-current={nestedActive ? "page" : undefined}
                                    className={cn(
                                      "flex cursor-pointer items-center rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150",
                                      nestedActive
                                        ? "-mr-2.5 rounded-r-none bg-background font-semibold text-foreground"
                                        : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                                    )}
                                  >
                                    <span className="min-w-0 truncate">{child.title}</span>
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </nav>

        <div
          className={cn(
            "mt-auto border-t border-sidebar-border p-2.5",
            collapsed && "flex justify-center",
          )}
        >
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "cursor-pointer bg-transparent text-sidebar-foreground/70 shadow-none",
              "transition-colors duration-200",
              "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              "aria-expanded:bg-transparent aria-expanded:text-sidebar-foreground/70",
              "active:scale-100",
              collapsed
                ? "size-10 rounded-full bg-white/[0.08] p-0 hover:bg-white/[0.14] aria-expanded:bg-white/[0.08]"
                : "w-full justify-center",
            )}
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
          >
            <ChevronLeft
              className="size-4 shrink-0 motion-reduce:!transition-none"
              style={{
                transform: collapsed ? "rotate(180deg)" : "rotate(0deg)",
                transition: `transform ${WIDTH_MS}ms ${EASE}`,
              }}
            />
            {!collapsed ? <span className="ml-1.5 text-xs">Collapse</span> : null}
          </Button>
        </div>
      </div>
    </SidebarRail>
  );
}
