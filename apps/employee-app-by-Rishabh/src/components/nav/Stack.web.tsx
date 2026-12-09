import { useMemo, type ComponentProps } from "react";
import {
  Stack as JSStack,
  TransitionPresets,
  type StackNavigationOptions,
} from "expo-router/js-stack";
import { colors } from "@/theme/colors";

type StackProps = ComponentProps<typeof JSStack>;
type Options = StackNavigationOptions;

type NativeishOptions = Omit<Options, "presentation"> & {
  animation?: string;
  contentStyle?: Options["cardStyle"];
  presentation?: string;
  animationEnabled?: boolean;
};

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Map native-stack style options (`animation`, `contentStyle`) onto the JS stack
 * card API so layouts stay platform-blind.
 */
function mapOptions(options: NativeishOptions | undefined): Options {
  const { animation, contentStyle, presentation, cardStyle, ...rest } =
    options ?? {};

  const reduced = prefersReducedMotion();
  const next: NativeishOptions = {
    headerShown: false,
    gestureEnabled: true,
    ...rest,
    cardStyle: [
      { flex: 1, backgroundColor: colors.background },
      contentStyle as object | undefined,
      cardStyle as object | undefined,
    ].filter(Boolean) as Options["cardStyle"],
  };

  if (reduced || animation === "none") {
    next.animationEnabled = false;
    return next as Options;
  }

  // Prefer fade over slide-from-bottom on web — bottom slides are what leave
  // the shell stuck "starting from below" when the first transition aborts.
  if (
    presentation === "modal" ||
    presentation === "formSheet" ||
    presentation === "fullScreenModal" ||
    animation === "slide_from_bottom" ||
    animation === "fade_from_bottom"
  ) {
    Object.assign(next, TransitionPresets.ModalFadeTransition);
  } else if (animation === "fade") {
    Object.assign(next, TransitionPresets.ModalFadeTransition);
  } else {
    Object.assign(next, TransitionPresets.SlideFromRightIOS);
  }

  return next as Options;
}

/**
 * Web stack with iOS-style slide / modal transitions.
 *
 * Important: keep `JSStack.Screen` identity — Expo Router's layout parser
 * checks `child.type === Screen` by reference.
 */
export function Stack({ screenOptions, ...rest }: StackProps) {
  const resolved = useMemo(() => {
    if (typeof screenOptions === "function") {
      return ((args: never) =>
        mapOptions(
          (screenOptions as (a: never) => NativeishOptions)(args),
        )) as StackProps["screenOptions"];
    }
    return mapOptions(screenOptions as NativeishOptions | undefined);
  }, [screenOptions]);

  return <JSStack {...rest} screenOptions={resolved} />;
}

Stack.Screen = JSStack.Screen;
Stack.Protected = JSStack.Protected;
