import { useEffect, useState, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
} from "react-native-safe-area-context";
import { DEVICE_MODAL_HOST_ID } from "@/components/ui/AppModal";

/** iPhone 15/16 Pro logical screen size (points). */
const SCREEN_W = 393;
const SCREEN_H = 852;
const BEZEL = 12;
const DEVICE_W = SCREEN_W + BEZEL * 2;
const DEVICE_H = SCREEN_H + BEZEL * 2;
const PAGE_MARGIN = 24;
/** Below this browser width the web build is assumed to be on a real phone. */
const FRAME_MIN_WIDTH = 600;

const INSETS = { top: 54, bottom: 34, left: 0, right: 0 };
const FRAME = { x: 0, y: 0, width: SCREEN_W, height: SCREEN_H };

function useStableWindowSize() {
  const dims = useWindowDimensions();
  const [size, setSize] = useState(() => ({
    width: Math.max(0, dims.width),
    height: Math.max(0, dims.height),
  }));

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") {
      setSize({
        width: Math.max(0, dims.width),
        height: Math.max(0, dims.height),
      });
      return;
    }

    const read = () => {
      const vv = window.visualViewport;
      const width = Math.max(
        1,
        Math.round(vv?.width ?? window.innerWidth ?? dims.width),
      );
      const height = Math.max(
        1,
        Math.round(vv?.height ?? window.innerHeight ?? dims.height),
      );
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };

    read();
    window.addEventListener("resize", read);
    window.visualViewport?.addEventListener("resize", read);
    window.visualViewport?.addEventListener("scroll", read);
    // First paint often reports 0×0 or stale chrome height — remeasure after layout.
    const t1 = window.setTimeout(read, 0);
    const t2 = window.setTimeout(read, 100);
    const t3 = window.setTimeout(read, 300);
    return () => {
      window.removeEventListener("resize", read);
      window.visualViewport?.removeEventListener("resize", read);
      window.visualViewport?.removeEventListener("scroll", read);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [dims.width, dims.height]);

  return size;
}

/**
 * Web-only preview chrome: renders the app inside an iPhone mockup on desktop
 * browsers and supplies device safe-area insets so screens lay out as on iOS.
 */
export function WebDeviceFrame({ children }: { children: ReactNode }) {
  const { width, height } = useStableWindowSize();
  const framed = Platform.OS === "web" && width >= FRAME_MIN_WIDTH;

  // Always wrap SafeAreaProvider so mobile web gets real insets after first paint.
  const tree = framed ? (
    <FramedDevice width={width} height={height}>
      {children}
    </FramedDevice>
  ) : (
    <View style={styles.fill}>{children}</View>
  );

  return (
    <SafeAreaProvider
      initialMetrics={
        framed
          ? { frame: FRAME, insets: INSETS }
          : {
              frame: { x: 0, y: 0, width, height },
              insets: { top: 0, right: 0, bottom: 0, left: 0 },
            }
      }
    >
      {tree}
    </SafeAreaProvider>
  );
}

function FramedDevice({
  children,
  width,
  height,
}: {
  children: ReactNode;
  width: number;
  height: number;
}) {
  const rawScale = Math.min(
    1,
    (height - PAGE_MARGIN * 2) / DEVICE_H,
    (width - PAGE_MARGIN * 2) / DEVICE_W,
  );
  // Guard first-paint 0×0 / negative sizes that flip or shove the mockup off-screen.
  const scale = Number.isFinite(rawScale)
    ? Math.min(1, Math.max(0.35, rawScale))
    : 1;
  const slotW = Math.round(DEVICE_W * scale);
  const slotH = Math.round(DEVICE_H * scale);

  return (
    <View style={styles.page}>
      {/* Layout slot matches the *visual* scaled size so centering is stable. */}
      <View style={[styles.slot, { width: slotW, height: slotH }]}>
        <View
          // @ts-expect-error RN-web accepts transformOrigin; native ignores it.
          style={[
            styles.device,
            {
              transform: [{ scale }],
              // Scale from top-left inside the pre-sized slot (avoids center-origin jump).
              transformOrigin: "top left",
            },
          ]}
        >
          <View style={[styles.sideButton, styles.actionButton]} />
          <View style={[styles.sideButton, styles.volumeUp]} />
          <View style={[styles.sideButton, styles.volumeDown]} />
          <View style={[styles.sideButton, styles.powerButton]} />

          <View style={styles.screen}>
            <SafeAreaFrameContext.Provider value={FRAME}>
              <SafeAreaInsetsContext.Provider value={INSETS}>
                {children}
              </SafeAreaInsetsContext.Provider>
            </SafeAreaFrameContext.Provider>

            <View style={styles.statusBar} pointerEvents="none">
              <Text style={styles.clock}>9:41</Text>
              <View style={styles.statusIcons}>
                <View style={styles.signal}>
                  {[4, 6, 8, 10].map((h) => (
                    <View key={h} style={[styles.signalBar, { height: h }]} />
                  ))}
                </View>
                <View style={styles.battery}>
                  <View style={styles.batteryFill} />
                </View>
                <View style={styles.batteryCap} />
              </View>
            </View>
            <View style={styles.island} pointerEvents="none" />
            <View style={styles.homeIndicator} pointerEvents="none" />

            {Platform.OS === "web" ? (
              <div
                id={DEVICE_MODAL_HOST_ID}
                style={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 20000,
                  pointerEvents: "none",
                  overflow: "hidden",
                  borderRadius: 52,
                }}
              />
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

const INK = "#0b1c30";

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    height: "100%",
    overflow: "hidden",
    backgroundColor: "#F4F6FA",
  },
  page: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#D8DEE9",
    overflow: "hidden",
  },
  slot: {
    alignItems: "flex-start",
    justifyContent: "flex-start",
    overflow: "hidden",
  },
  device: {
    width: DEVICE_W,
    height: DEVICE_H,
    padding: BEZEL,
    borderRadius: 64,
    backgroundColor: "#0A0C10",
    borderWidth: 2,
    borderColor: "#2C3038",
    shadowColor: "#0A1628",
    shadowOpacity: 0.32,
    shadowRadius: 48,
    shadowOffset: { width: 0, height: 28 },
  },
  screen: {
    flex: 1,
    overflow: "hidden",
    borderRadius: 52,
    backgroundColor: "#F4F6FA",
    // Contain position:fixed descendants (e.g. web modals) within the screen.
    transform: [{ translateX: 0 }],
  },
  sideButton: {
    position: "absolute",
    width: 4,
    borderRadius: 2,
    backgroundColor: "#2a2d33",
  },
  actionButton: { left: -5, top: 150, height: 32 },
  volumeUp: { left: -5, top: 210, height: 62 },
  volumeDown: { left: -5, top: 286, height: 62 },
  powerButton: { right: -5, top: 250, height: 96 },
  statusBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: INSETS.top,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 32,
    paddingTop: 6,
  },
  clock: { fontSize: 16, fontWeight: "600", color: INK, letterSpacing: -0.2 },
  statusIcons: { flexDirection: "row", alignItems: "center", gap: 6 },
  signal: { flexDirection: "row", alignItems: "flex-end", gap: 1.5 },
  signalBar: { width: 3, borderRadius: 1, backgroundColor: INK },
  battery: {
    width: 24,
    height: 12,
    padding: 1.5,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: "rgba(11,28,48,0.4)",
  },
  batteryFill: { flex: 1, borderRadius: 2, backgroundColor: INK },
  batteryCap: {
    width: 1.5,
    height: 4,
    marginLeft: -4,
    borderTopRightRadius: 1,
    borderBottomRightRadius: 1,
    backgroundColor: "rgba(11,28,48,0.4)",
  },
  island: {
    position: "absolute",
    top: 11,
    alignSelf: "center",
    width: 126,
    height: 37,
    borderRadius: 20,
    backgroundColor: "#000000",
  },
  homeIndicator: {
    position: "absolute",
    bottom: 8,
    alignSelf: "center",
    width: 134,
    height: 5,
    borderRadius: 3,
    backgroundColor: INK,
  },
});
