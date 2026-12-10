import { create } from 'zustand';
import i18n, { applyDocumentLanguage } from '../i18n';
import { purgeOfflineCachesOnLogout } from '../lib/offlineDb';
import { setSentryShopTag } from '../lib/sentry';
import type { MeResponse, ShopProfile, UIMode, UserProfile, UserRole } from '../types/erp';

interface AuthState {
  // In-memory access token only: NEVER written to localStorage or sessionStorage
  // to protect against Cross-Site Scripting (XSS) token theft.
  accessToken: string | null;
  user: UserProfile | null;
  shop: ShopProfile | null;
  permissions: string[];
  mustChangePassword: boolean;
  isOfflineSession: boolean;
  isInitialized: boolean;

  setAuth: (
    user: UserProfile,
    shop: ShopProfile | null,
    accessToken: string,
    permissions?: string[],
    mustChangePassword?: boolean
  ) => void;
  setOfflineSessionAuth: (
    user: UserProfile,
    shop: ShopProfile,
    permissions: string[]
  ) => void;
  setAccessToken: (accessToken: string | null) => void;
  setUser: (user: UserProfile | null) => void;
  setShop: (shop: ShopProfile | null) => void;
  setPermissions: (permissions: string[]) => void;
  setMustChangePassword: (mustChangePassword: boolean) => void;
  setInitialized: (isInitialized: boolean) => void;
  clearAuth: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  user: null,
  shop: null,
  permissions: [],
  mustChangePassword: false,
  isOfflineSession: false,
  isInitialized: false,

  setAuth: (user, shop, accessToken, permissions = [], mustChangePassword = false) => {
    setSentryShopTag(shop?.public_id ?? null);
    if (
      user.preferred_language === 'en' ||
      user.preferred_language === 'si' ||
      user.preferred_language === 'ta'
    ) {
      applyDocumentLanguage(user.preferred_language);
      if (i18n.language !== user.preferred_language) {
        void i18n.changeLanguage(user.preferred_language);
      }
    }
    set({
      user,
      shop,
      accessToken,
      permissions,
      mustChangePassword,
      isOfflineSession: false,
      isInitialized: true,
    });
  },

  setOfflineSessionAuth: (user, shop, permissions) => {
    setSentryShopTag(shop?.public_id ?? null);
    set({
      user,
      shop,
      accessToken: null,
      permissions,
      mustChangePassword: false,
      isOfflineSession: true,
      isInitialized: true,
    });
  },

  setAccessToken: (accessToken) => set({ accessToken }),
  setUser: (user) => set({ user }),
  setShop: (shop) => {
    setSentryShopTag(shop?.public_id ?? null);
    set({ shop });
  },
  setPermissions: (permissions) => set({ permissions }),
  setMustChangePassword: (mustChangePassword) => set({ mustChangePassword }),
  setInitialized: (isInitialized) => set({ isInitialized }),

  clearAuth: () => {
    setSentryShopTag(null);
    void purgeOfflineCachesOnLogout();
    set({
      accessToken: null,
      user: null,
      shop: null,
      permissions: [],
      mustChangePassword: false,
      isOfflineSession: false,
      isInitialized: true,
    });
  },
}));

export function normalizeShopProfile(shopData: MeResponse['shop'] | ShopProfile | null): ShopProfile | null {
  if (!shopData) return null;
  const raw = shopData as MeResponse['shop'] & { features?: ShopProfile['features'] };
  if (!raw) return null;
  return {
    id: raw.id,
    public_id: raw.public_id,
    name: raw.name,
    address: raw.address,
    phone: raw.phone,
    is_active: raw.is_active,
    plan_tier: raw.plan_tier,
    billing_cycle: raw.billing_cycle,
    requested_plan: raw.requested_plan,
    applied_coupon: raw.applied_coupon,
    discount_percent: raw.discount_percent,
    discount_ends_at: raw.discount_ends_at,
    payment_reference: raw.payment_reference,
    subscription_status: raw.subscription_status,
    effective_subscription_status: raw.effective_subscription_status,
    trial_ends_at: raw.trial_ends_at,
    subscription_ends_at: raw.subscription_ends_at,
    days_remaining: raw.days_remaining,
    days_until_expiry: raw.days_until_expiry ?? raw.days_remaining,
    is_subscription_valid: raw.is_subscription_valid ?? true,
    max_staff: raw.max_staff,
    staff_count: raw.staff_count,
    referral_code: raw.referral_code ?? '',
    tax_mode: raw.tax_mode || 'NONE',
    tax_rate_pct: raw.tax_rate_pct ?? '0.00',
    tax_label: raw.tax_label || 'VAT',
    require_pos_shift: Boolean(raw.require_pos_shift),
    enable_pos_customer_phone: raw.enable_pos_customer_phone ?? true,
    return_window_days: raw.return_window_days ?? 14,
    require_manager_approval_for_returns: raw.require_manager_approval_for_returns ?? true,
    whatsapp_supplier_alerts_enabled: Boolean(raw.whatsapp_supplier_alerts_enabled),
    offline_mode_enabled: Boolean(raw.offline_mode_enabled),
    allow_offline_credit_sales: Boolean(raw.allow_offline_credit_sales),
    multi_unit_enabled: Boolean(raw.multi_unit_enabled),
    price_lists_enabled: Boolean(raw.price_lists_enabled),
    qr_payments_enabled: raw.qr_payments_enabled ?? true,
    require_qr_reference: raw.require_qr_reference ?? true,
    block_sale_below_cost: raw.block_sale_below_cost ?? 'OFF',
    business_type: raw.business_type ?? 'OTHER_RETAIL',
    ui_mode: raw.ui_mode ?? 'SIMPLE',
    onboarding_completed: raw.onboarding_completed ?? false,
    enable_batch_expiry: Boolean(raw.enable_batch_expiry),
    receipt_footer: raw.receipt_footer ?? '',
    features: raw.features || {
      enable_credit_module: Boolean(raw.enable_credit_module),
      enable_whatsapp_alerts: Boolean(raw.enable_whatsapp_alerts),
    },
  };
}

/**
 * Role & UI-mode-aware default home route helper.
 */
export function getDefaultHomeRoute(
  role?: UserRole,
  isSuperuser?: boolean,
  hasPermissions = true,
  uiMode: UIMode = 'SIMPLE'
): string {
  if (isSuperuser && !hasPermissions) {
    return '/platform-admin';
  }
  if (uiMode === 'SIMPLE') {
    switch (role) {
      case 'INVENTORY_MANAGER':
        return '/inventory';
      case 'ACCOUNTANT':
        return '/reports';
      case 'OWNER':
      case 'MANAGER':
      case 'CASHIER':
      default:
        return isSuperuser && !hasPermissions ? '/platform-admin' : '/pos';
    }
  }
  switch (role) {
    case 'INVENTORY_MANAGER':
      return '/inventory';
    case 'CASHIER':
      return '/pos';
    case 'OWNER':
    case 'MANAGER':
    case 'ACCOUNTANT':
      return '/dashboard';
    default:
      return isSuperuser ? '/platform-admin' : '/pos';
  }
}
