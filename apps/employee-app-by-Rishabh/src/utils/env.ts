/**
 * ESS API base — override via EXPO_PUBLIC_API_URL / EXPO_PUBLIC_API_URL_WEB.
 * Store / EAS builds bake production; local .env can point at LAN / localhost.
 *
 * Native (Expo Go / device): use EXPO_PUBLIC_API_URL (LAN IP — never 127.0.0.1).
 * Web: prefer EXPO_PUBLIC_API_URL_WEB (127.0.0.1 is fine in the browser).
 */
import { Platform } from "react-native";

const PROD_ESS_API = "https://ess-api.iconnectplus.in/api/v1";

function resolveApiBase(): string {
  const lan = process.env.EXPO_PUBLIC_API_URL?.trim();
  const web = process.env.EXPO_PUBLIC_API_URL_WEB?.trim();
  const fromEnv =
    Platform.OS === "web" ? web || lan : lan || web;
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  return PROD_ESS_API;
}

export const ESS_API_BASE = resolveApiBase();
export const ESS_API_HEALTH = `${ESS_API_BASE}/health`;

export const env = {
  apiUrl: ESS_API_BASE,
  healthUrl: ESS_API_HEALTH,
  appName: process.env.EXPO_PUBLIC_APP_NAME ?? "iConnect+",
  useMock: false,
  /** ERP web shell — project forms / complex CRM jobs open here. */
  erpWebUrl: (
    process.env.EXPO_PUBLIC_ERP_WEB_URL ?? "https://erp.iconnectplus.in"
  ).replace(/\/$/, ""),
  privacyPolicyUrl:
    process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL ??
    "https://iconnectplus.in/legal/privacy",
  termsUrl:
    process.env.EXPO_PUBLIC_TERMS_URL ?? "https://iconnectplus.in/legal/terms",
  dataDeletionUrl:
    process.env.EXPO_PUBLIC_DATA_DELETION_URL ??
    "https://iconnectplus.in/legal/data-deletion",
  supportEmail:
    process.env.EXPO_PUBLIC_SUPPORT_EMAIL ?? "erp@iconnectplus.in",
} as const;
