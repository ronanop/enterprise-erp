import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Platform } from "react-native";

const MIN_SPINNER_MS = 650;
const WEB_TRIGGER_PX = 72;
const WEB_PULL_MAX = 120;

type Options = {
  onRefresh: () => Promise<void>;
  /** Web/PWA: attach native listeners to this host (FlatList shell). */
  webHostRef?: RefObject<unknown | null>;
};

function resolveDomHost(raw: unknown): HTMLElement | null {
  if (!raw || typeof raw !== "object") return null;
  const el = raw as HTMLElement & {
    getNode?: () => HTMLElement | null;
  };
  if (typeof el.addEventListener === "function") return el;
  if (typeof el.getNode === "function") {
    const via = el.getNode();
    if (via && typeof via.addEventListener === "function") return via;
  }
  return null;
}

/**
 * Instagram-style pull-to-refresh.
 * Native uses RefreshControl; web/PWA uses top-edge pull (touch + pointer +
 * wheel) because RN-web RefreshControl / bounce is unreliable.
 */
export function useFeedPullRefresh({ onRefresh, webHostRef }: Options) {
  const [refreshing, setRefreshing] = useState(false);
  const [webPull, setWebPull] = useState(0);
  const atTopRef = useRef(true);
  const pullingRef = useRef(false);
  const startYRef = useRef(0);
  const webPullRef = useRef(0);
  const busyRef = useRef(false);
  const refreshingRef = useRef(false);

  const setPull = useCallback((next: number) => {
    webPullRef.current = next;
    setWebPull(next);
  }, []);

  const runRefresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    refreshingRef.current = true;
    setRefreshing(true);
    const started = Date.now();
    try {
      await onRefresh();
    } finally {
      const wait = Math.max(0, MIN_SPINNER_MS - (Date.now() - started));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      refreshingRef.current = false;
      setRefreshing(false);
      setPull(0);
      busyRef.current = false;
      pullingRef.current = false;
    }
  }, [onRefresh, setPull]);

  const onScrollOffset = useCallback(
    (y: number) => {
      atTopRef.current = y <= 4;
      if (!atTopRef.current && webPullRef.current > 0 && !refreshingRef.current) {
        setPull(0);
      }
    },
    [setPull],
  );

  const beginPull = useCallback((pageY: number) => {
    if (refreshingRef.current || !atTopRef.current) return false;
    pullingRef.current = true;
    startYRef.current = pageY;
    return true;
  }, []);

  const movePull = useCallback(
    (pageY: number) => {
      if (!pullingRef.current || refreshingRef.current) return;
      if (!atTopRef.current) {
        setPull(0);
        pullingRef.current = false;
        return;
      }
      const delta = Math.max(0, pageY - startYRef.current);
      setPull(Math.min(WEB_PULL_MAX, delta * 0.55));
    },
    [setPull],
  );

  const endPull = useCallback(() => {
    if (!pullingRef.current) return;
    pullingRef.current = false;
    if (webPullRef.current >= WEB_TRIGGER_PX) {
      void runRefresh();
    } else {
      setPull(0);
    }
  }, [runRefresh, setPull]);

  // Web/PWA: capture listeners on the list shell. RN onTouch* missed FlatList
  // scrollport events; reading webPull from state on touchend was often stale.
  useEffect(() => {
    if (Platform.OS !== "web" || !webHostRef) return;

    let host: HTMLElement | null = null;
    let wheelReset: ReturnType<typeof setTimeout> | null = null;
    let wheelAcc = 0;
    let poll: ReturnType<typeof setInterval> | null = null;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      beginPull(e.touches[0].clientY);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pullingRef.current || e.touches.length !== 1) return;
      movePull(e.touches[0].clientY);
      if (webPullRef.current > 8 && atTopRef.current) {
        e.preventDefault();
      }
    };
    const onTouchEnd = () => endPull();

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      beginPull(e.clientY);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (!pullingRef.current) return;
      movePull(e.clientY);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      endPull();
    };

    const onWheel = (e: WheelEvent) => {
      if (refreshingRef.current || !atTopRef.current) {
        wheelAcc = 0;
        return;
      }
      if (e.deltaY >= 0) {
        wheelAcc = 0;
        if (webPullRef.current > 0) setPull(0);
        return;
      }
      wheelAcc += -e.deltaY;
      setPull(Math.min(WEB_PULL_MAX, wheelAcc * 0.35));
      if (wheelReset) clearTimeout(wheelReset);
      wheelReset = setTimeout(() => {
        if (webPullRef.current >= WEB_TRIGGER_PX) {
          wheelAcc = 0;
          void runRefresh();
        } else {
          wheelAcc = 0;
          setPull(0);
        }
      }, 140);
    };

    const opts: AddEventListenerOptions = { capture: true, passive: false };

    const detach = () => {
      if (!host) return;
      host.removeEventListener("touchstart", onTouchStart, opts);
      host.removeEventListener("touchmove", onTouchMove, opts);
      host.removeEventListener("touchend", onTouchEnd, opts);
      host.removeEventListener("touchcancel", onTouchEnd, opts);
      host.removeEventListener("pointerdown", onPointerDown, opts);
      host.removeEventListener("pointermove", onPointerMove, opts);
      host.removeEventListener("pointerup", onPointerUp, opts);
      host.removeEventListener("pointercancel", onPointerUp, opts);
      host.removeEventListener("wheel", onWheel, opts);
    };

    const attach = (node: HTMLElement) => {
      detach();
      host = node;
      host.addEventListener("touchstart", onTouchStart, opts);
      host.addEventListener("touchmove", onTouchMove, opts);
      host.addEventListener("touchend", onTouchEnd, opts);
      host.addEventListener("touchcancel", onTouchEnd, opts);
      host.addEventListener("pointerdown", onPointerDown, opts);
      host.addEventListener("pointermove", onPointerMove, opts);
      host.addEventListener("pointerup", onPointerUp, opts);
      host.addEventListener("pointercancel", onPointerUp, opts);
      host.addEventListener("wheel", onWheel, opts);
    };

    const tryAttach = () => {
      const node = resolveDomHost(webHostRef.current);
      if (node) {
        attach(node);
        if (poll) {
          clearInterval(poll);
          poll = null;
        }
        return true;
      }
      return false;
    };

    if (!tryAttach()) {
      let tries = 0;
      poll = setInterval(() => {
        tries += 1;
        if (tryAttach() || tries > 40) {
          if (poll) clearInterval(poll);
          poll = null;
        }
      }, 50);
    }

    return () => {
      if (poll) clearInterval(poll);
      if (wheelReset) clearTimeout(wheelReset);
      detach();
    };
  }, [beginPull, endPull, movePull, runRefresh, setPull, webHostRef]);

  return {
    refreshing,
    webPull,
    webPullProgress: Math.min(1, webPull / WEB_TRIGGER_PX),
    runRefresh,
    onScrollOffset,
  };
}
