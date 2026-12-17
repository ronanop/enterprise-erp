import type { ReactElement } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { AppHeader } from "@/components/AppHeader";
import {
  IconBookOpen,
  IconBriefcase,
  IconCalendar,
  IconCalendarRange,
  IconChart,
  IconClock,
  IconDoor,
  IconFileText,
  IconHelp,
  IconMegaphone,
  IconShield,
  IconWallet,
} from "@/components/icons";
import { Screen } from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import { colors, radii, spacing } from "@/theme/colors";

type MenuIcon = (props: { size?: number; color?: string }) => ReactElement;

type ServiceItem = {
  label: string;
  href: Href;
  Icon: MenuIcon;
};

type ServiceSection = {
  title: string;
  hint: string;
  tint: string;
  tintBorder: string;
  iconColor: string;
  items: ServiceItem[];
};

/** Unique services only — column count follows item count for even rows. */
const SECTIONS: ServiceSection[] = [
  {
    title: "Time & leave",
    hint: "Schedules and time away",
    tint: "rgba(11,87,208,0.12)",
    tintBorder: "rgba(11,87,208,0.16)",
    iconColor: colors.primary,
    items: [
      { label: "Apply Leave", href: "/(tabs)/leave", Icon: IconCalendar },
      { label: "Timesheet", href: "/timesheet", Icon: IconClock },
      { label: "Roster", href: "/roster", Icon: IconCalendarRange },
    ],
  },
  {
    title: "Pay & growth",
    hint: "Compensation and development",
    tint: "rgba(13,148,99,0.12)",
    tintBorder: "rgba(13,148,99,0.18)",
    iconColor: colors.success,
    items: [
      { label: "Payslip", href: "/(tabs)/payslips", Icon: IconWallet },
      { label: "Performance", href: "/performance", Icon: IconChart },
      { label: "Training", href: "/training", Icon: IconBookOpen },
      { label: "Documents", href: "/documents", Icon: IconFileText },
    ],
  },
  {
    title: "Workplace",
    hint: "Day-to-day office tools",
    tint: "rgba(61,74,99,0.12)",
    tintBorder: "rgba(61,74,99,0.18)",
    iconColor: colors.secondary,
    items: [
      { label: "My Jobs", href: "/my-jobs" as Href, Icon: IconBriefcase },
      { label: "Meeting rooms", href: "/rooms", Icon: IconDoor },
      { label: "Policies", href: "/compliance", Icon: IconShield },
      { label: "Announcements", href: "/announcements", Icon: IconMegaphone },
      { label: "Help", href: "/support", Icon: IconHelp },
    ],
  },
];

/**
 * Services hub — compact, centered icon grid.
 * 3 items → 3 columns (one even row); 4 items → 2×2.
 */
export default function HubScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const firstName = me?.display_name?.trim().split(/\s+/)[0];

  return (
    <Screen
      scroll
      tabClearance
      animateEntrance={false}
      header={
        <AppHeader
          name={me?.display_name}
          title="Services"
          showAvatar={false}
        />
      }
      contentStyle={styles.content}
    >
      <View style={styles.intro}>
        <Text style={styles.introTitle}>
          {firstName ? `Hi ${firstName}` : "Services"}
        </Text>
        <Text style={styles.introHint}>
          Leave, pay, My Jobs, and workplace tools — tap to open.
        </Text>
      </View>

      {SECTIONS.map((section) => {
        const columns = section.items.length === 3 ? 3 : 2;
        return (
          <View key={section.title} style={styles.section}>
            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>{section.title}</Text>
              <Text style={styles.sectionHint}>{section.hint}</Text>
            </View>

            <View style={styles.panel}>
              <View style={styles.grid}>
                {section.items.map((item) => {
                  const Icon = item.Icon;
                  return (
                    <View
                      key={item.label}
                      style={[
                        styles.tileSlot,
                        columns === 3 ? styles.tileSlot3 : styles.tileSlot2,
                      ]}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={item.label}
                        onPress={() => router.push(item.href)}
                        style={({ pressed }) => [
                          styles.tile,
                          pressed ? styles.tilePressed : null,
                        ]}
                      >
                        <View
                          style={[
                            styles.iconWell,
                            {
                              backgroundColor: section.tint,
                              borderColor: section.tintBorder,
                            },
                          ]}
                        >
                          <Icon size={26} color={section.iconColor} />
                        </View>
                        <Text style={styles.tileLabel} numberOfLines={2}>
                          {item.label}
                        </Text>
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            </View>
          </View>
        );
      })}
    </Screen>
  );
}

const continuous =
  Platform.OS === "ios" ? ({ borderCurve: "continuous" as const } as const) : {};

const styles = StyleSheet.create({
  content: {
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
    gap: 24,
  },
  intro: {
    gap: 4,
    paddingHorizontal: 4,
  },
  introTitle: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.4,
    lineHeight: 28,
    color: colors.onSurface,
  },
  introHint: {
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 20,
    color: colors.onSurfaceVariant,
  },
  section: {
    gap: 10,
  },
  sectionHead: {
    gap: 2,
    paddingHorizontal: 4,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.onSurfaceVariant,
  },
  sectionHint: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
    color: "rgba(90,100,120,0.8)",
  },
  /** One soft surface per section — tiles sit inside, not as oversized cards. */
  panel: {
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceLowest,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(200,206,220,0.55)",
    paddingTop: 8,
    paddingBottom: 4,
    paddingHorizontal: 4,
    ...continuous,
    ...Platform.select({
      ios: {
        shadowColor: "#0A1628",
        shadowOpacity: 0.04,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 2 },
      },
      android: { elevation: 1 },
      web: {
        boxShadow: "0 2px 8px rgba(10,22,40,0.04)",
      } as object,
      default: {},
    }),
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  tileSlot: {
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  tileSlot2: {
    width: "50%",
  },
  tileSlot3: {
    width: "33.333%",
  },
  tile: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 8,
    borderRadius: radii.md,
    minHeight: 96,
    ...Platform.select({
      web: {
        cursor: "pointer",
        transitionProperty: "background-color, opacity, transform",
        transitionDuration: "150ms",
      } as object,
      default: {},
    }),
  },
  tilePressed: {
    backgroundColor: colors.surfaceLow,
    opacity: 0.92,
    transform: [{ scale: 0.97 }],
  },
  iconWell: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    ...continuous,
  },
  tileLabel: {
    width: "100%",
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: -0.1,
    lineHeight: 16,
    textAlign: "center",
    color: colors.onSurface,
  },
});
