import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import type { BottomTabBarProps } from "expo-router/tabs";
import {
  IconCalendar,
  IconFeed,
  IconFingerprint,
  IconHome,
  IconHub,
  IconTask,
  IconUser,
  IconWallet,
  type IconProps,
} from "@/components/icons";
import { colors, radii } from "@/theme/colors";
import { NAV_HEIGHT } from "@/theme/tokens";

/** RN-web does not export useReducedMotion — match media safely. */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (
      Platform.OS !== "web" ||
      typeof window === "undefined" ||
      !window.matchMedia
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);
  return reduced;
}

const TAB_ORDER = ["feed", "task", "attendance", "hub", "profile"] as const;

/** Nested Hub destinations (hidden from the dock) highlight Hub while open. */
const TAB_PARENT: Record<string, (typeof TAB_ORDER)[number]> = {
  home: "hub",
  leave: "hub",
  payslips: "hub",
};

const ICONS: Record<string, (p: IconProps) => React.ReactElement> = {
  feed: IconFeed,
  attendance: IconFingerprint,
  task: IconTask,
  hub: IconHub,
  profile: IconUser,
  home: IconHome,
  leave: IconCalendar,
  payslips: IconWallet,
};

/** Short dock labels (8-pt rhythm + 5-across fit). */
const LABELS: Record<string, string> = {
  feed: "Feed",
  attendance: "Attend",
  task: "Task",
  hub: "Hub",
  profile: "Profile",
};

const A11Y_LABELS: Record<string, string> = {
  feed: "Feed",
  attendance: "Attendance",
  task: "Task",
  hub: "Hub",
  profile: "Profile",
};

/** 60/30/10 — accent only on active; idle at ~60% opacity hierarchy. */
const ACTIVE = colors.primary;
const IDLE = "rgba(90,100,120,0.58)";
const IDLE_LABEL = "rgba(10,22,40,0.48)";
const TRACK_PAD_X = 8;
const INDICATOR_INSET_X = 4;
const INDICATOR_INSET_Y = 6;

type TabItemProps = {
  routeKey: string;
  name: string;
  focused: boolean;
  reduceMotion: boolean;
  onPress: () => void;
};

function TabItem({
  routeKey,
  name,
  focused,
  reduceMotion,
  onPress,
}: TabItemProps) {
  const Icon = ICONS[name];
  const scale = useRef(new Animated.Value(focused ? 1 : 0.96)).current;
  const labelOpacity = useRef(new Animated.Value(focused ? 1 : 0.72)).current;

  useEffect(() => {
    if (reduceMotion) {
      scale.setValue(1);
      labelOpacity.setValue(focused ? 1 : 0.72);
      return;
    }
    Animated.parallel([
      Animated.spring(scale, {
        toValue: focused ? 1 : 0.96,
        useNativeDriver: true,
        friction: 7,
        tension: 160,
        overshootClamping: true,
      }),
      Animated.timing(labelOpacity, {
        toValue: focused ? 1 : 0.72,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start();
  }, [focused, labelOpacity, reduceMotion, scale]);

  if (!Icon) return null;

  const color = focused ? ACTIVE : IDLE;

  return (
    <Pressable
      key={routeKey}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={A11Y_LABELS[name] ?? LABELS[name]}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.tab,
        pressed ? styles.tabPressed : null,
      ]}
    >
      <Animated.View
        style={[styles.tabInner, { transform: [{ scale }] }]}
      >
        <View style={styles.iconWell}>
          <Icon size={22} color={color} />
        </View>
        <Animated.Text
          numberOfLines={1}
          style={[
            styles.label,
            focused ? styles.labelActive : styles.labelIdle,
            { opacity: labelOpacity },
          ]}
        >
          {LABELS[name]}
        </Animated.Text>
      </Animated.View>
    </Pressable>
  );
}

/**
 * Premium sticky bottom dock — soft elevated surface, sliding active pill,
 * clear active/idle hierarchy (thumb-zone primary chrome).
 */
export function BottomNav({
  state,
  emitter,
  navigateToTab,
  insets,
}: BottomTabBarProps) {
  const reduceMotion = usePrefersReducedMotion();
  const [trackWidth, setTrackWidth] = useState(0);
  const indicatorX = useRef(new Animated.Value(0)).current;
  const settledIndex = useRef(-1);

  const visibleRoutes = useMemo(
    () =>
      TAB_ORDER.map((name) =>
        state.routes.find((route) => route.name === name),
      ).filter((route): route is (typeof state.routes)[number] => Boolean(route)),
    [state.routes],
  );

  const activeRoute = state.routes[state.index];
  const rawActiveName = activeRoute?.name ?? visibleRoutes[0]?.name;
  const activeName = TAB_PARENT[rawActiveName ?? ""] ?? rawActiveName;
  const activeIndex = Math.max(
    0,
    visibleRoutes.findIndex((r) => r.name === activeName),
  );
  const slotCount = Math.max(1, visibleRoutes.length);
  const slotWidth =
    trackWidth > 0 ? (trackWidth - TRACK_PAD_X * 2) / slotCount : 0;
  const indicatorWidth = Math.max(0, slotWidth - INDICATOR_INSET_X * 2);

  useEffect(() => {
    if (slotWidth <= 0) return;
    const target = TRACK_PAD_X + activeIndex * slotWidth + INDICATOR_INSET_X;
    if (reduceMotion) {
      indicatorX.setValue(target);
      settledIndex.current = activeIndex;
      return;
    }
    if (settledIndex.current < 0) {
      indicatorX.setValue(target);
      settledIndex.current = activeIndex;
      return;
    }
    if (settledIndex.current === activeIndex) {
      indicatorX.setValue(target);
      return;
    }
    settledIndex.current = activeIndex;
    Animated.spring(indicatorX, {
      toValue: target,
      useNativeDriver: true,
      friction: 8,
      tension: 140,
      overshootClamping: true,
      restDisplacementThreshold: 0.2,
      restSpeedThreshold: 0.2,
    }).start();
  }, [activeIndex, indicatorX, reduceMotion, slotWidth]);

  function onTrackLayout(event: LayoutChangeEvent) {
    const w = event.nativeEvent.layout.width;
    setTrackWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
  }

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrap,
        { paddingBottom: Math.max(0, insets.bottom) },
      ]}
    >
      {/* Soft top highlight — separates dock from content without a hard rule. */}
      <View pointerEvents="none" style={styles.topSheen} />

      <View
        style={styles.track}
        accessibilityRole="tablist"
        onLayout={onTrackLayout}
      >
        {indicatorWidth > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.indicator,
              {
                width: indicatorWidth,
                transform: [{ translateX: indicatorX }],
              },
            ]}
          >
            <View style={styles.indicatorAccent} />
          </Animated.View>
        ) : null}

        {visibleRoutes.map((route) => {
          const focused = route.name === activeName;

          function onPress() {
            const event = emitter.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigateToTab(route.key);
            }
          }

          return (
            <TabItem
              key={route.key}
              routeKey={route.key}
              name={route.name}
              focused={focused}
              reduceMotion={reduceMotion}
              onPress={onPress}
            />
          );
        })}
      </View>
    </View>
  );
}

const continuous =
  Platform.OS === "ios" ? ({ borderCurve: "continuous" as const } as const) : {};

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    backgroundColor: colors.surfaceLowest,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(11,87,208,0.08)",
    zIndex: 50,
    ...Platform.select({
      ios: {
        shadowColor: "#0A1628",
        shadowOpacity: 0.08,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: -4 },
      },
      android: {
        // Soft lift without a hard elevation slab under rounded content.
        elevation: 10,
      },
      web: {
        boxShadow:
          "0 -8px 24px rgba(10,22,40,0.06), 0 -1px 0 rgba(11,87,208,0.06)",
      } as object,
      default: {},
    }),
  },
  topSheen: {
    position: "absolute",
    top: 0,
    left: 24,
    right: 24,
    height: 1,
    backgroundColor: "rgba(255,255,255,0.9)",
    opacity: 0.9,
  },
  track: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    height: NAV_HEIGHT,
    paddingHorizontal: TRACK_PAD_X,
  },
  indicator: {
    position: "absolute",
    top: INDICATOR_INSET_Y,
    bottom: INDICATOR_INSET_Y,
    left: 0,
    borderRadius: radii.md,
    backgroundColor: "rgba(11,87,208,0.09)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(11,87,208,0.14)",
    zIndex: 0,
    overflow: "hidden",
    ...continuous,
  },
  /** Tiny brand accent at the top of the active pill — peak visual cue. */
  indicatorAccent: {
    position: "absolute",
    top: 0,
    left: 16,
    right: 16,
    height: 2,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
    backgroundColor: colors.primary,
    opacity: 0.9,
  },
  tab: {
    flex: 1,
    height: "100%",
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
    ...Platform.select({
      web: {
        cursor: "pointer",
        transitionProperty: "opacity",
        transitionDuration: "150ms",
      } as object,
      default: {},
    }),
  },
  tabPressed: {
    opacity: 0.78,
  },
  tabInner: {
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    minWidth: 56,
  },
  iconWell: {
    width: 40,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
  },
  label: {
    fontSize: 10,
    lineHeight: 12,
    letterSpacing: 0.2,
    textAlign: "center",
    maxWidth: 72,
  },
  labelActive: {
    fontWeight: "600",
    color: ACTIVE,
  },
  labelIdle: {
    fontWeight: "500",
    color: IDLE_LABEL,
  },
});
