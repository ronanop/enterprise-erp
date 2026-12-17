import { useEffect, useRef } from "react";
import {
  Animated,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { ReactElement, ReactNode } from "react";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { colors } from "@/theme/colors";
import { GUTTER, TAB_CLEARANCE } from "@/theme/tokens";

type Props = {
  children: ReactNode;
  scroll?: boolean;
  /** Full-bleed sticky header rendered above the scroll area. */
  header?: ReactNode;
  /** Full-bleed strip (offline/demo banners) above the header. */
  banner?: ReactNode;
  /**
   * Viewport-fixed layer above the body, for FABs and similar floating
   * actions that must not scroll with the content.
   */
  overlay?: ReactNode;
  /**
   * Extra bottom padding for tab-root screens so content clears BottomNav.
   * Includes safe-area — nav is absolute sticky and does not reserve layout.
   */
  tabClearance?: boolean;
  /** Soft fade/slide-in on mount. Disable on tab roots to avoid switch jitter. */
  animateEntrance?: boolean;
  /** Pull-to-refresh for scroll screens. */
  refreshControl?: ReactElement;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
};

function resolveBottomPad(
  tabClearance: boolean | undefined,
  insetsBottom: number,
  contentStyle: StyleProp<ViewStyle> | undefined,
): number {
  const flat = StyleSheet.flatten(contentStyle) as ViewStyle | undefined;
  const stylePad =
    typeof flat?.paddingBottom === "number" ? flat.paddingBottom : 0;
  const safe = Math.max(0, insetsBottom);
  // Absolute sticky nav overlays the scene — pad content by track + safe area.
  const base = tabClearance ? TAB_CLEARANCE + safe : 24 + safe;
  // Always win over contentStyle.paddingBottom so last rows stay reachable.
  return Math.max(base, stylePad);
}

export function Screen({
  children,
  scroll,
  header,
  banner,
  overlay,
  tabClearance,
  animateEntrance = true,
  refreshControl,
  style,
  contentStyle,
}: Props) {
  const insets = useSafeAreaInsets();
  const entrance = useRef(new Animated.Value(animateEntrance ? 0 : 1)).current;
  const bottomPad = resolveBottomPad(tabClearance, insets.bottom, contentStyle);

  useEffect(() => {
    if (!animateEntrance) {
      entrance.setValue(1);
      return;
    }
    entrance.setValue(0);
    Animated.timing(entrance, {
      toValue: 1,
      duration: 240,
      useNativeDriver: true,
    }).start();
  }, [animateEntrance, entrance]);

  // Opacity-only on web / scroll parents — translateY + useNativeDriver on RN-web
  // can leave the screen stuck offset until a full reload.
  const entranceStyle = animateEntrance
    ? scroll || Platform.OS === "web"
      ? { opacity: entrance }
      : {
          opacity: entrance,
          transform: [
            {
              translateY: entrance.interpolate({
                inputRange: [0, 1],
                outputRange: [8, 0],
              }),
            },
          ],
        }
    : undefined;

  // paddingBottom last so tab clearance is never overridden by contentStyle.
  const paddedContentStyle: StyleProp<ViewStyle> = [
    styles.content,
    contentStyle,
    { paddingBottom: bottomPad },
  ];

  const body = scroll ? (
    <Animated.View style={[styles.body, entranceStyle]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={paddedContentStyle}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
        bounces
        alwaysBounceVertical
        scrollEventThrottle={16}
        refreshControl={refreshControl}
      >
        {children}
      </ScrollView>
    </Animated.View>
  ) : (
    <Animated.View
      style={[styles.body, paddedContentStyle, entranceStyle]}
    >
      {children}
    </Animated.View>
  );

  return (
    <SafeAreaView style={[styles.safe, style]} edges={["top", "left", "right"]}>
      <DemoModeBanner />
      {banner}
      {header}
      {body}
      {overlay ? (
        <View style={styles.overlay} pointerEvents="box-none">
          {overlay}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1, minHeight: 0 },
  scroll: { flex: 1 },
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: GUTTER,
  },
});
