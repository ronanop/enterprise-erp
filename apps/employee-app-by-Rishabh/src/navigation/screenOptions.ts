import { colors } from "@/theme/colors";

/** Shared push/pop motion for nested and root stacks (native). */
export const stackScreenOptions = {
  headerShown: false,
  contentStyle: { backgroundColor: colors.background },
  animation: "slide_from_right" as const,
  animationDuration: 320,
  gestureEnabled: true,
  fullScreenGestureEnabled: true,
};

/** Soft section swaps inside the tab bar. */
export const tabScreenOptions = {
  headerShown: false,
  // Subtle cross-fade between tabs (indicator spring still owns the chrome motion).
  animation: "fade" as const,
  // CRITICAL (Android): do not mount every tab at once after unlock.
  // Eager mounting (lazy:false) loaded Feed + Attendance SVG + Profile/camera
  // + Leave + Payslips together and crashed the app right after fingerprint unlock.
  lazy: true,
  // height:0 — prevent RN from reserving an empty rectangular spacer above
  // our absolute sticky BottomNav (that spacer was covering content).
  tabBarStyle: {
    position: "absolute" as const,
    left: 0,
    right: 0,
    bottom: 0,
    height: 0,
    backgroundColor: "transparent",
    borderTopWidth: 0,
    elevation: 0,
  },
};
