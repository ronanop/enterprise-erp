import { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { colors, radii } from "@/theme/colors";

type Props = {
  /** Number of placeholder rows. */
  rows?: number;
  /** Optional fixed height for each bar. */
  rowHeight?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * Inline loading placeholder for one card/section — keeps the page shell
 * painted while only this box shows a soft pulse.
 */
export function SectionSkeleton({
  rows = 3,
  rowHeight = 14,
  style,
}: Props) {
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.4,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <View style={[styles.wrap, style]} accessibilityLabel="Loading">
      {Array.from({ length: rows }).map((_, index) => (
        <Animated.View
          key={index}
          style={[
            styles.bar,
            {
              height: rowHeight,
              width: index === rows - 1 ? "62%" : "100%",
              opacity: pulse,
            },
          ]}
        />
      ))}
    </View>
  );
}

/** Compact punch/history row placeholders. */
export function PunchRowsSkeleton({ count = 3 }: { count?: number }) {
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.4,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <View style={styles.punchWrap} accessibilityLabel="Loading punches">
      {Array.from({ length: count }).map((_, index) => (
        <View key={index} style={styles.punchRow}>
          <Animated.View style={[styles.punchIcon, { opacity: pulse }]} />
          <View style={styles.punchCopy}>
            <Animated.View
              style={[styles.bar, styles.punchTitle, { opacity: pulse }]}
            />
            <Animated.View
              style={[styles.bar, styles.punchMeta, { opacity: pulse }]}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Two side-by-side leave balance card placeholders. */
export function BalanceCardsSkeleton({ count = 2 }: { count?: number }) {
  const pulse = useRef(new Animated.Value(0.45)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.4,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <View style={styles.balanceRow} accessibilityLabel="Loading leave balances">
      {Array.from({ length: count }).map((_, index) => (
        <Animated.View
          key={index}
          style={[styles.balanceCard, { opacity: pulse }]}
        >
          <View style={styles.balanceTop}>
            <View style={styles.balanceIcon} />
            <View style={styles.balanceFraction} />
          </View>
          <View style={styles.balanceName} />
          <View style={styles.balanceHint} />
          <View style={styles.balanceTrack} />
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10, paddingVertical: 4 },
  bar: {
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceLow,
  },
  punchWrap: { gap: 10, paddingVertical: 4 },
  punchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 4,
  },
  punchIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surfaceLow,
  },
  punchCopy: { flex: 1, gap: 8 },
  punchTitle: { height: 14, width: "55%" },
  punchMeta: { height: 12, width: "78%" },
  balanceRow: {
    flexDirection: "row",
    gap: 12,
  },
  balanceCard: {
    flex: 1,
    minHeight: 120,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceLow,
    padding: 14,
    gap: 10,
  },
  balanceTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  balanceIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.surfaceContainer,
  },
  balanceFraction: {
    width: 48,
    height: 16,
    borderRadius: radii.xs,
    backgroundColor: colors.surfaceContainer,
  },
  balanceName: {
    width: "72%",
    height: 12,
    borderRadius: radii.xs,
    backgroundColor: colors.surfaceContainer,
  },
  balanceHint: {
    width: "55%",
    height: 10,
    borderRadius: radii.xs,
    backgroundColor: colors.surfaceContainer,
  },
  balanceTrack: {
    marginTop: 4,
    width: "100%",
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceContainer,
  },
});
