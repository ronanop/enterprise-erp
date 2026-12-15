"use client";

import { useCallback, useEffect } from "react";

/** Shown for in-app leave / browser back. Reload uses the browser’s native dialog. */
export const UNSAVED_CHANGES_MESSAGE =
  "You have unsaved changes. Do you really want to leave this page?";

/**
 * Warn before leaving when the form is dirty.
 * Covers browser reload/close, Back/Forward, and in-app link clicks (Next.js nav).
 */
export function useUnsavedChangesWarning(
  dirty: boolean,
  message: string = UNSAVED_CHANGES_MESSAGE,
) {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const onPopState = () => {
      if (window.confirm(message)) return;
      history.pushState(null, "", window.location.href);
    };
    history.pushState(null, "", window.location.href);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [dirty, message]);

  useEffect(() => {
    if (!dirty) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
      try {
        const url = new URL(anchor.href, window.location.href);
        if (
          url.origin === window.location.origin &&
          url.pathname === window.location.pathname &&
          url.search === window.location.search
        ) {
          return;
        }
      } catch {
        return;
      }
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty, message]);

  const confirmLeave = useCallback(() => {
    if (!dirty) return true;
    return window.confirm(message);
  }, [dirty, message]);

  return { confirmLeave };
}
