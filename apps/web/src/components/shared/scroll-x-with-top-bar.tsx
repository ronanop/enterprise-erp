"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Horizontal scroller for wide tables that shows a second scrollbar above the content,
 * so users on long tables do not have to scroll to the very bottom to move sideways.
 *
 * The top bar is sticky and stays in sync with the real scroller. It only appears when the
 * content is actually wider than the container. Put it in a wrapper that uses `overflow-clip`
 * (not `overflow-hidden`), otherwise the sticky bar cannot stick to the page scroller.
 */
export function ScrollXWithTopBar({
  children,
  className,
  scrollClassName,
}: {
  children: ReactNode;
  /** Wrapper around both the top bar and the scroller. */
  className?: string;
  /** Classes for the real horizontal scroller (the one that holds the table). */
  scrollClassName?: string;
}) {
  const topRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState(0);
  const [overflowing, setOverflowing] = useState(false);

  const measure = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    setContentWidth(body.scrollWidth);
    setOverflowing(body.scrollWidth > body.clientWidth + 1);
  }, []);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    for (const child of Array.from(body.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [children, measure]);

  // Assigning the same scrollLeft does not fire another scroll event, so the two never loop.
  const syncFromTop = useCallback(() => {
    const top = topRef.current;
    const body = bodyRef.current;
    if (top && body && body.scrollLeft !== top.scrollLeft) body.scrollLeft = top.scrollLeft;
  }, []);
  const syncFromBody = useCallback(() => {
    const top = topRef.current;
    const body = bodyRef.current;
    if (top && body && top.scrollLeft !== body.scrollLeft) top.scrollLeft = body.scrollLeft;
  }, []);

  return (
    <div className={className}>
      <div
        ref={topRef}
        onScroll={syncFromTop}
        aria-hidden
        className={cn(
          "erp-scroll sticky top-0 z-20 overflow-x-auto overflow-y-hidden border-b border-border/60 bg-card",
          !overflowing && "hidden",
        )}
      >
        <div style={{ width: contentWidth, height: 1 }} />
      </div>
      <div ref={bodyRef} onScroll={syncFromBody} className={scrollClassName}>
        {children}
      </div>
    </div>
  );
}
