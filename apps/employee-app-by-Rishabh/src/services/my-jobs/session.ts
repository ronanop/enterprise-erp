import { apiClient } from "@/services/api-client";

export type ErpSessionHints = {
  userId: string | null;
  userType: string | null;
  adminModuleKeys: string[];
  isErpAdmin: boolean;
};

const ADMIN_TYPES = new Set(["super_admin", "tenant_admin"]);

/**
 * Load foundation /auth/me so My Jobs admin inbox matches web ERP
 * (admin_module_keys + user_type), not ESS-only ess_role.
 */
export async function loadErpSessionHints(
  fallbackUserId?: string | null,
): Promise<ErpSessionHints> {
  try {
    const res = await apiClient<{
      user?: { id?: string; user_type?: string };
      admin_module_keys?: string[];
    }>("/auth/me");
    const userType = res.data?.user?.user_type ?? null;
    const adminModuleKeys = Array.isArray(res.data?.admin_module_keys)
      ? res.data!.admin_module_keys!
      : [];
    return {
      userId: res.data?.user?.id ?? fallbackUserId ?? null,
      userType,
      adminModuleKeys,
      isErpAdmin: Boolean(userType && ADMIN_TYPES.has(userType)),
    };
  } catch {
    return {
      userId: fallbackUserId ?? null,
      userType: null,
      adminModuleKeys: [],
      isErpAdmin: false,
    };
  }
}
