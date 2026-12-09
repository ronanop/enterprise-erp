import { useEffect, useMemo, useState, type ComponentType } from "react";
import {
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { SubHeader } from "@/components/AppHeader";
import { Avatar, Screen } from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import { useMyProfilePhotoUri } from "@/hooks/use-my-profile-photo";
import { resolveCompanyDisplayName } from "@/lib/company-display";
import { getPersonalSnapshot } from "@/lib/ess-snapshot-cache";
import { essService } from "@/services/ess-service";
import { colors, radii } from "@/theme/colors";
import { RADIUS_CARD } from "@/theme/tokens";
import { formatDisplayDateDDMMYYYY } from "@/utils/datetime";

type QrCodeProps = {
  value: string;
  size: number;
  color: string;
  backgroundColor: string;
};

function displayOrDash(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "—";
}

export default function DigitalIdScreen() {
  const { me } = useAuth();
  const photoUri = useMyProfilePhotoUri();
  const { width, height } = useWindowDimensions();
  const [QrCode, setQrCode] = useState<ComponentType<QrCodeProps> | null>(null);
  const [companyName, setCompanyName] = useState<string | null>(() =>
    resolveCompanyDisplayName(me?.email, me?.company_name),
  );

  useEffect(() => {
    let cancelled = false;
    try {
      // Lazy require so a QR module failure cannot take down app startup / route graph.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("react-native-qrcode-svg") as {
        default?: ComponentType<QrCodeProps>;
      };
      if (!cancelled && mod.default) setQrCode(() => mod.default!);
    } catch {
      // QR is enrichment only — card still works without it.
    }
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const fromDomain = resolveCompanyDisplayName(me?.email);
      if (fromDomain) {
        setCompanyName(fromDomain);
        return;
      }
      const fromMe = me?.company_name?.trim();
      if (fromMe) {
        setCompanyName(fromMe);
        return;
      }
      if (!me?.employee_id) return;
      try {
        const snap = await getPersonalSnapshot(me.employee_id);
        const cached = snap?.hrms?.company?.trim();
        if (cached) {
          if (!cancelled) setCompanyName(cached);
          return;
        }
      } catch {
        // Fall through to live fetch.
      }
      try {
        const res = await essService.hrmsProfile();
        const name = res.data?.company?.trim();
        if (!cancelled && name) setCompanyName(name);
      } catch {
        // Company is optional enrichment.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [me?.employee_id, me?.company_name, me?.email]);

  const qrValue = useMemo(() => {
    if (!me) return "iConnect+ Digital ID";
    return [
      "iConnect+ Digital ID",
      `Name: ${me.display_name}`,
      `Employee ID: ${me.employee_code || me.employee_id}`,
      `Email: ${me.email || ""}`,
      me.mobile ? `Phone: ${me.mobile}` : null,
      companyName ? `Company: ${companyName}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }, [me, companyName]);

  const joining = me?.date_of_joining
    ? formatDisplayDateDDMMYYYY(me.date_of_joining)
    : null;

  const detailRows = useMemo(() => {
    if (!me) return [];
    const rows: { label: string; value: string }[] = [
      { label: "Employee ID", value: displayOrDash(me.employee_code) },
      { label: "Email", value: displayOrDash(me.email) },
      { label: "Phone", value: displayOrDash(me.mobile) },
    ];
    if (joining) rows.push({ label: "Joined", value: joining });
    if (companyName) rows.push({ label: "Company", value: companyName });
    return rows;
  }, [me, joining, companyName]);

  const cardMax = Math.min(width - 32, 420);
  const qrSize = Math.min(96, Math.max(72, Math.round(cardMax * 0.28)));
  const companyLabel = companyName?.trim() || "Employee Digital ID";

  return (
    <Screen
      animateEntrance={false}
      header={<SubHeader title="Digital ID" />}
      contentStyle={styles.content}
    >
      {!me ? (
        <Text style={styles.empty}>Profile unavailable</Text>
      ) : (
        <View
          style={[
            styles.cardShell,
            {
              maxWidth: cardMax,
              maxHeight: Math.max(420, height - 140),
            },
          ]}
        >
          <LinearGradient
            colors={["#0B57D0", "#2563EB", "#1D4ED8"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.cardBanner}
          >
            <Text style={styles.brandMark} numberOfLines={2}>
              {companyLabel}
            </Text>
            {companyName ? (
              <Text style={styles.bannerTitle}>Employee Digital ID</Text>
            ) : null}
          </LinearGradient>

          <View style={styles.cardBody}>
            <View style={styles.identity}>
              <Avatar
                name={me.display_name}
                size="lg"
                ring
                uri={photoUri}
                style={styles.photo}
              />
              <Text style={styles.name} numberOfLines={1}>
                {me.display_name}
              </Text>
              <Text style={styles.role} numberOfLines={1}>
                {displayOrDash(me.designation)}
              </Text>
              <View style={styles.idPill}>
                <Text style={styles.idPillText}>
                  {displayOrDash(me.employee_code)}
                </Text>
              </View>
            </View>

            <View style={styles.details}>
              {detailRows.map((row, index) => (
                <DetailRow
                  key={row.label}
                  label={row.label}
                  value={row.value}
                  last={index === detailRows.length - 1}
                />
              ))}
            </View>

            <View style={styles.qrBlock}>
              <View style={styles.qrFrame}>
                {QrCode ? (
                  <QrCode
                    value={qrValue}
                    size={qrSize}
                    color={colors.onSurface}
                    backgroundColor="#FFFFFF"
                  />
                ) : (
                  <Text style={styles.qrFallback}>ID code unavailable</Text>
                )}
              </View>
              <Text style={styles.qrHint}>
                Show this ID at the gate or reception
              </Text>
            </View>
          </View>
        </View>
      )}
    </Screen>
  );
}

function DetailRow({
  label,
  value,
  last = false,
}: {
  label: string;
  value: string;
  last?: boolean;
}) {
  return (
    <View style={[styles.detailRow, last ? styles.detailRowLast : null]}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingTop: 8,
    paddingBottom: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: {
    textAlign: "center",
    color: colors.onSurfaceVariant,
    fontSize: 14,
  },
  cardShell: {
    width: "100%",
    flex: 1,
    borderRadius: RADIUS_CARD,
    overflow: "hidden",
    backgroundColor: colors.surfaceLowest,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(200,206,220,0.55)",
    borderCurve: "continuous",
    ...Platform.select({
      ios: {
        shadowColor: "#0B1C30",
        shadowOpacity: 0.12,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 8 },
      },
      android: { elevation: 4 },
      default: {},
    }),
  },
  cardBanner: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 18,
    gap: 4,
    flexShrink: 0,
  },
  brandMark: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: "rgba(255,255,255,0.95)",
  },
  bannerTitle: {
    fontSize: 16,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: "#FFFFFF",
  },
  cardBody: {
    flex: 1,
    marginTop: -12,
    paddingHorizontal: 12,
    paddingBottom: 12,
    gap: 10,
    justifyContent: "space-between",
  },
  identity: {
    alignItems: "center",
    gap: 2,
    paddingTop: 2,
    flexShrink: 0,
  },
  photo: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 3,
    borderColor: "#FFFFFF",
  },
  name: {
    marginTop: 6,
    fontSize: 17,
    fontWeight: "700",
    letterSpacing: -0.2,
    textAlign: "center",
    color: colors.onSurface,
  },
  role: {
    fontSize: 12,
    fontWeight: "500",
    textAlign: "center",
    color: colors.onSurfaceVariant,
  },
  idPill: {
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.full,
    backgroundColor: colors.primaryMuted,
  },
  idPillText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.3,
    color: colors.primary,
    fontVariant: ["tabular-nums"],
  },
  details: {
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: colors.surfaceLow,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(200,206,220,0.45)",
    borderCurve: "continuous",
    flexShrink: 1,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(200,206,220,0.45)",
  },
  detailRowLast: {
    borderBottomWidth: 0,
  },
  detailLabel: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.3,
    textTransform: "uppercase",
    color: colors.onSurfaceVariant,
    flexShrink: 0,
  },
  detailValue: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "right",
    color: colors.onSurface,
  },
  qrBlock: {
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  qrFrame: {
    padding: 8,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(200,206,220,0.7)",
    borderCurve: "continuous",
  },
  qrHint: {
    fontSize: 11,
    fontWeight: "500",
    textAlign: "center",
    color: colors.onSurfaceVariant,
  },
  qrFallback: {
    fontSize: 11,
    fontWeight: "600",
    textAlign: "center",
    color: colors.onSurfaceVariant,
    paddingVertical: 24,
    paddingHorizontal: 12,
  },
});
