import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";

/**
 * ESS icon set for the Expo employee app.
 * Lucide-like: 24×24 viewBox, stroke 1.85, round caps/joins.
 */

export type IconProps = {
  size?: number;
  color?: string;
  filled?: boolean;
};

const STROKE = 1.85;

function useBase(size = 22, color = "currentColor") {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: color,
    strokeWidth: STROKE,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
}

export function IconHome({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M3 10.5 12 3l9 7.5" />
      <Path d="M5 9.8V20h14V9.8" />
      <Path d="M9.5 20v-6h5v6" />
    </Svg>
  );
}

export function IconCalendar({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Rect x="3" y="4" width="18" height="18" rx="2.5" />
      <Path d="M16 2v4" />
      <Path d="M8 2v4" />
      <Path d="M3 10h18" />
      <Path d="M8 14h.01" />
      <Path d="M12 14h.01" />
      <Path d="M16 14h.01" />
      <Path d="M8 18h.01" />
      <Path d="M12 18h.01" />
    </Svg>
  );
}

/** Calendar with range marks — roster / schedule. */
export function IconCalendarRange({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Rect x="3" y="4" width="18" height="18" rx="2.5" />
      <Path d="M16 2v4" />
      <Path d="M8 2v4" />
      <Path d="M3 10h18" />
      <Path d="M8 14h3" />
      <Path d="M13 14h3" />
      <Path d="M8 18h8" />
    </Svg>
  );
}

export function IconClock({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Circle cx="12" cy="12" r="9" />
      <Path d="M12 7v5.2l3.2 1.9" />
    </Svg>
  );
}

export function IconWallet({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Rect x="2" y="6" width="20" height="13" rx="2.5" />
      <Path d="M2 10h20" />
      <Path d="M16 14.5h2.5" />
    </Svg>
  );
}

export function IconUser({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Circle cx="12" cy="8" r="3.5" />
      <Path d="M5 20c1.6-3.4 4-5 7-5s5.4 1.6 7 5" />
    </Svg>
  );
}

/** Envelope — email / contact. */
export function IconMail({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18V8A1.5 1.5 0 0 1 4 6.5z" />
      <Path d="m3.5 8 8.5 6 8.5-6" />
    </Svg>
  );
}

/** Handset — phone / mobile. */
export function IconPhone({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M7.2 3.8c.5-.5 1.3-.6 1.9-.3l1.8 1c.5.3.8.8.7 1.4l-.3 1.9c-.1.5.1 1 .5 1.3l1.7 1.7c.3.4.8.6 1.3.5l1.9-.3c.6-.1 1.1.2 1.4.7l1 1.8c.3.6.2 1.4-.3 1.9l-1.1 1.1c-.6.6-1.5.9-2.3.7-2.1-.4-4.6-1.9-6.8-4.1S5.5 10.4 5.1 8.3c-.2-.8.1-1.7.7-2.3z" />
    </Svg>
  );
}

/** Briefcase — designation / role. */
export function IconBriefcase({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M8 7V5.5A1.5 1.5 0 0 1 9.5 4h5A1.5 1.5 0 0 1 16 5.5V7" />
      <Path d="M4.5 9.5h15A1.5 1.5 0 0 1 21 11v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5V11a1.5 1.5 0 0 1 1.5-1.5z" />
      <Path d="M3 13.5h18" />
    </Svg>
  );
}

/** Lucide-style file-text — documents / policies. */
export function IconFileText({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M14 2H7a2.5 2.5 0 0 0-2.5 2.5v15A2.5 2.5 0 0 0 7 22h10a2.5 2.5 0 0 0 2.5-2.5V8z" />
      <Path d="M14 2v6h6" />
      <Path d="M9 13h6" />
      <Path d="M9 17h6" />
      <Path d="M9 9h1.5" />
    </Svg>
  );
}

/** Bar chart — performance. */
export function IconChart({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M3 3v18h18" />
      <Path d="M7 16v-5" />
      <Path d="M12 16V8" />
      <Path d="M17 16v-9" />
    </Svg>
  );
}

/** Open book — training. */
export function IconBookOpen({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 6.5C10.2 5.2 8 4.5 5.5 4.5H4v13h1.5c2.5 0 4.7.7 6.5 2" />
      <Path d="M12 6.5c1.8-1.3 4-2 6.5-2H20v13h-1.5c-2.5 0-4.7.7-6.5 2" />
      <Path d="M12 6.5V19.5" />
    </Svg>
  );
}

/** Door / room. */
export function IconDoor({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M5 21V5.5A2.5 2.5 0 0 1 7.5 3H14v18" />
      <Path d="M14 3h2.5A2.5 2.5 0 0 1 19 5.5V21" />
      <Path d="M3 21h18" />
      <Circle cx="11.5" cy="12" r="0.9" fill={color} stroke="none" />
    </Svg>
  );
}

/** Megaphone — announcements. */
export function IconMegaphone({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M3 11v2a1 1 0 0 0 1 1h1.5l7.5 4.5V5.5L5.5 10H4a1 1 0 0 0-1 1z" />
      <Path d="M15.5 8.2a4.5 4.5 0 0 1 0 7.6" />
      <Path d="M7 15.5v2.2a2.3 2.3 0 0 0 3.8 1.7L12 18" />
    </Svg>
  );
}

/** Shield-check — policies / compliance. */
export function IconShield({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 3 5 6.5v5.2c0 4.2 2.8 7.3 7 8.3 4.2-1 7-4.1 7-8.3V6.5L12 3z" />
      <Path d="M9.2 12.2 11 14l3.8-3.8" />
    </Svg>
  );
}

export function IconFingerprint({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 11a3 3 0 0 0-3 3v1" />
      <Path d="M12 8a6 6 0 0 0-6 6v1.5" />
      <Path d="M12 5a9 9 0 0 0-9 9" />
      <Path d="M12 11a3 3 0 0 1 3 3v4" />
      <Path d="M12 8a6 6 0 0 1 5.2 3" />
      <Path d="M15 18.5c.5 1 1.2 1.5 2 1.5a2.5 2.5 0 0 0 2.5-2.5V14" />
      <Path d="M9 17v1a3 3 0 0 1-3 3" />
    </Svg>
  );
}

export function IconPunch(props: IconProps) {
  return <IconFingerprint {...props} />;
}

export function IconBell({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      <Path d="M4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.5 18 8a6 6 0 0 0-12 0c0 4.5-1.41 5.956-2.738 7.327A1 1 0 0 0 4 17z" />
    </Svg>
  );
}

export function IconSparkle({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 3.2 13.4 8.6 18.8 10 13.4 11.4 12 16.8 10.6 11.4 5.2 10 10.6 8.6 12 3.2z" />
      <Path d="M18.5 14.2 19.2 16.8 21.8 17.5 19.2 18.2 18.5 20.8 17.8 18.2 15.2 17.5 17.8 16.8 18.5 14.2z" />
    </Svg>
  );
}

export function IconLocation({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M20 10.5c0 5.2-8 11.5-8 11.5S4 15.7 4 10.5a8 8 0 1 1 16 0z" />
      <Circle cx="12" cy="10.5" r="2.6" />
    </Svg>
  );
}

export function IconDownload({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 4v10" />
      <Path d="M8 10l4 4 4-4" />
      <Path d="M5 19h14" />
    </Svg>
  );
}

export function IconPlus({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 5v14" />
      <Path d="M5 12h14" />
    </Svg>
  );
}

export function IconChevronRight({ size = 18, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M9 6l6 6-6 6" />
    </Svg>
  );
}

export function IconBack({ size = 18, color = "#0b1c30" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M15 6l-6 6 6 6" />
    </Svg>
  );
}

export function IconCheck({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M5 12.5 9.5 17 19 7.5" />
    </Svg>
  );
}

export function IconAlert({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M12 4 3.5 19h17L12 4z" />
      <Path d="M12 10v4" />
      <Path d="M12 16h.01" />
    </Svg>
  );
}

export function IconHelp({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Circle cx="12" cy="12" r="9" />
      <Path d="M9.1 9.2a2.9 2.9 0 0 1 5.5 1.5c0 2-2.6 2.4-2.6 4" />
      <Path d="M12 17.2h.01" />
    </Svg>
  );
}

export function IconLogout({ size = 22, color = "#ba1a1a" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M10 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20H10" />
      <Path d="M14 8l4 4-4 4" />
      <Path d="M18 12H9" />
    </Svg>
  );
}

export function IconEye({ size = 22, color = "#434655" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <Circle cx="12" cy="12" r="3" />
    </Svg>
  );
}

export function IconEyeOff({ size = 22, color = "#434655" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M3 3l18 18" />
      <Path d="M10.5 10.5a3 3 0 0 0 4.2 4.2" />
      <Path d="M7 7.2C4.6 8.6 3 12 3 12s3.5 7 10 7c1.7 0 3.2-.4 4.5-1" />
      <Path d="M14 6.3A10.5 10.5 0 0 1 13 5c6.5 0 10 7 10 7a18 18 0 0 1-2.2 3.2" />
    </Svg>
  );
}

export function IconEdit({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M4 20h4l10-10-4-4L4 16v4z" />
      <Path d="M13 7l4 4" />
    </Svg>
  );
}

export function IconQr({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M4 4h6v6H4z" />
      <Path d="M14 4h6v6h-6z" />
      <Path d="M4 14h6v6H4z" />
      <Path d="M14 14h2v2h-2z" />
      <Path d="M18 14h2v2h-2z" />
      <Path d="M14 18h2v2h-2z" />
      <Path d="M18 18h2v2h-2z" />
    </Svg>
  );
}

export function IconClose({ size = 22, color = "#0b1c30" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M6 6l12 12" />
      <Path d="M18 6 6 18" />
    </Svg>
  );
}

export function IconMore({ size = 22, color = "#0b1c30" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Circle cx="12" cy="5" r="1.6" fill={color} stroke="none" />
      <Circle cx="12" cy="12" r="1.6" fill={color} stroke="none" />
      <Circle cx="12" cy="19" r="1.6" fill={color} stroke="none" />
    </Svg>
  );
}

export function IconHeart({
  size = 22,
  color = "#0b1c30",
  filled = false,
}: IconProps & { filled?: boolean }) {
  return (
    <Svg {...useBase(size, color)}>
      <Path
        d="M12 20s-7-4.4-7-9.2A3.8 3.8 0 0 1 12 7.5a3.8 3.8 0 0 1 7 3.3C19 15.6 12 20 12 20z"
        fill={filled ? color : "none"}
      />
    </Svg>
  );
}

export function IconComment({ size = 22, color = "#0b1c30" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H10l-4 3.5V16H7.5A2.5 2.5 0 0 1 5 13.5v-7z" />
    </Svg>
  );
}

export function IconPlay({ size = 22, color = "#ffffff" }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M8 5.5v13l11-6.5L8 5.5z" />
    </Svg>
  );
}

export function IconLogin({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Path d="M14 4h3.5A2.5 2.5 0 0 1 20 6.5v11A2.5 2.5 0 0 1 17.5 20H14" />
      <Path d="M10 8l-4 4 4 4" />
      <Path d="M6 12h9" />
    </Svg>
  );
}

export function IconTask({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Rect x="4" y="3.5" width="16" height="17" rx="2.5" />
      <Path d="M9 3.5v-1h6v1" />
      <Path d="M8 10h.01" />
      <Path d="M11 10h5" />
      <Path d="M8 14h.01" />
      <Path d="M11 14h5" />
      <Path d="M8 18h.01" />
      <Path d="M11 18h5" />
    </Svg>
  );
}

export function IconFeed({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Circle cx="6" cy="18" r="1.6" fill={color} stroke="none" />
      <Path d="M4.5 11.5a7 7 0 0 1 8 8" />
      <Path d="M4.5 6a12.5 12.5 0 0 1 13.5 13.5" />
    </Svg>
  );
}

export function IconHub({ size = 22, color = "#004ac6" }: IconProps) {
  return (
    <Svg {...useBase(size, color)}>
      <Circle cx="12" cy="12" r="2.5" />
      <Circle cx="5.5" cy="6.5" r="2" />
      <Circle cx="18.5" cy="6.5" r="2" />
      <Circle cx="5.5" cy="17.5" r="2" />
      <Circle cx="18.5" cy="17.5" r="2" />
      <Path d="M10 10.5 7 8" />
      <Path d="M14 10.5 17 8" />
      <Path d="M10 13.5 7 16" />
      <Path d="M14 13.5 17 16" />
    </Svg>
  );
}

export function IconSearch({ size = 18, color = "#737686" }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2}>
      <Circle cx="11" cy="11" r="7" />
      <Path d="M20 20l-3.5-3.5" strokeLinecap="round" />
    </Svg>
  );
}

export function IconBrand({ size = 40 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" fill="none">
      <Defs>
        <LinearGradient id="brandGrad" x1="0" y1="0" x2="48" y2="48">
          <Stop offset="0" stopColor="#0B57D0" />
          <Stop offset="1" stopColor="#2563EB" />
        </LinearGradient>
      </Defs>
      <Rect width="48" height="48" rx="14" fill="url(#brandGrad)" />
      <Circle cx="24" cy="18" r="6" stroke="#ffffff" strokeWidth="2.2" fill="none" />
      <Path
        d="M12 36c2.5-5 6.5-7.5 12-7.5S33.5 31 36 36"
        stroke="#ffffff"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
    </Svg>
  );
}
