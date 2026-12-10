import React, { Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import axios from 'axios';
import { apiClient, syncAuthMe } from './api/client';
import {
  FeatureGuard,
  ModeGuard,
  PermissionGuard,
  ProtectedRoute,
  PublicOnlyRoute,
  ShopFlagGuard,
  SuperUserGuard,
  TenantShopGuard,
} from './components/Guards';
import { Layout } from './components/Layout';
import { ToastContainer } from './components/ToastContainer';
import { ChangePasswordPage } from './features/auth/ChangePasswordPage';
import { ForbiddenPage } from './features/auth/ForbiddenPage';
import { LoginPage } from './features/auth/LoginPage';
import { normalizeShopProfile, useAuthStore } from './stores/authStore';
import { getStoredOfflineSessionGrant } from './lib/offlineDb';
import { useOnline } from './hooks/useOnline';
import type { MeResponse, UserProfile } from './types/erp';

const LandingPage = React.lazy(() =>
  import('./features/marketing/LandingPage').then((m) => ({ default: m.LandingPage }))
);
const RegisterShopPage = React.lazy(() =>
  import('./features/auth/RegisterShopPage').then((m) => ({ default: m.RegisterShopPage }))
);
const TermsPage = React.lazy(() =>
  import('./features/legal/TermsPage').then((m) => ({ default: m.TermsPage }))
);
const PrivacyPage = React.lazy(() =>
  import('./features/legal/PrivacyPage').then((m) => ({ default: m.PrivacyPage }))
);
const DashboardPage = React.lazy(() =>
  import('./features/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const PosCheckoutPage = React.lazy(() =>
  import('./features/pos/PosCheckoutPage').then((m) => ({ default: m.PosCheckoutPage }))
);
const InvoicesPage = React.lazy(() =>
  import('./features/invoices/InvoicesPage').then((m) => ({ default: m.InvoicesPage }))
);
const PriceListsPage = React.lazy(() =>
  import('./features/sales/PriceListsPage').then((m) => ({ default: m.PriceListsPage }))
);
const ReportsPage = React.lazy(() =>
  import('./features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage }))
);
const InventoryPage = React.lazy(() =>
  import('./features/inventory/InventoryPage').then((m) => ({ default: m.InventoryPage }))
);
const PurchasingPage = React.lazy(() =>
  import('./features/purchasing/PurchasingPage').then((m) => ({ default: m.PurchasingPage }))
);
const ExpensesPage = React.lazy(() =>
  import('./features/expenses/ExpensesPage').then((m) => ({ default: m.ExpensesPage }))
);
const CustomersPage = React.lazy(() =>
  import('./features/customers/CustomersPage').then((m) => ({ default: m.CustomersPage }))
);
const ChequesPage = React.lazy(() =>
  import('./features/cheques/ChequesPage').then((m) => ({ default: m.ChequesPage }))
);
const StaffPage = React.lazy(() =>
  import('./features/staff/StaffPage').then((m) => ({ default: m.StaffPage }))
);
const SettingsPage = React.lazy(() =>
  import('./features/settings/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const PlatformAdminPage = React.lazy(() =>
  import('./features/platform/PlatformAdminPage').then((m) => ({ default: m.PlatformAdminPage }))
);

const AuthFocusSync: React.FC = () => {
  const isAuthenticated = useAuthStore((s) => Boolean(s.accessToken && s.user));
  const isOnline = useOnline();

  useQuery({
    queryKey: ['auth', 'me'],
    queryFn: syncAuthMe,
    enabled: isAuthenticated && isOnline,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
    retry: false,
  });

  return null;
};

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
});

const BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api';

export const App: React.FC = () => {
  const {
    isInitialized,
    isOfflineSession,
    setAuth,
    setOfflineSessionAuth,
    clearAuth,
    setInitialized,
  } = useAuthStore();
  const isOnline = useOnline();

  useEffect(() => {
    // -------------------------------------------------------------------------
    // Silent Session Restore on Application Mount (with Offline Grant Fallback)
    // -------------------------------------------------------------------------
    const restoreSession = async () => {
      try {
        const refreshResponse = await axios.post<{ access: string }>(
          `${BASE_URL}/auth/token/refresh/`,
          {},
          {
            withCredentials: true,
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
            },
          }
        );

        const newAccessToken = refreshResponse.data.access;

        const meResponse = await apiClient.get<MeResponse>('/auth/me/', {
          headers: {
            Authorization: `Bearer ${newAccessToken}`,
          },
        });

        const meData = meResponse.data;
        const normalizedShop = normalizeShopProfile(meData.shop);

        const userProfile: UserProfile = {
          id: meData.id,
          public_id: meData.public_id,
          username: meData.username,
          email: meData.email,
          first_name: meData.first_name,
          last_name: meData.last_name,
          role: meData.role,
          is_superuser: Boolean(meData.is_superuser),
          must_change_password: meData.must_change_password,
          preferred_language: meData.preferred_language,
        };

        setAuth(
          userProfile,
          normalizedShop,
          newAccessToken,
          meData.permissions ?? [],
          Boolean(meData.must_change_password)
        );
      } catch (err: unknown) {
        const isNetworkOffline =
          (typeof navigator !== 'undefined' && !navigator.onLine) ||
          (axios.isAxiosError(err) && !err.response);

        if (isNetworkOffline) {
          const grant = await getStoredOfflineSessionGrant();
          const grantValid =
            grant &&
            grant.offline_mode_enabled &&
            Date.parse(grant.offline_grant_expires_at) > Date.now();
          if (grantValid && grant) {
            const offlinePermissions = [
              'sales.pos_checkout',
              'inventory.view_products',
              ...(grant.can_apply_discount ? ['sales.apply_discount'] : []),
              ...(grant.allow_offline_credit_sales ? ['credit.lookup_customers'] : []),
            ];
            setOfflineSessionAuth(
              {
                id: grant.operator_id,
                public_id: grant.operator_public_id,
                username: grant.operator_username,
                email: '',
                first_name: grant.operator_username,
                last_name: '',
                role: grant.operator_role,
              },
              {
                id: grant.shop_id,
                public_id: grant.shop_public_id,
                name: grant.shop_name,
                address: grant.shop_address,
                phone: grant.shop_phone,
                tax_mode: grant.tax_mode,
                tax_rate_pct: grant.tax_rate_pct,
                tax_label: grant.tax_label,
                offline_mode_enabled: grant.offline_mode_enabled,
                allow_offline_credit_sales: grant.allow_offline_credit_sales,
                enable_pos_customer_phone: grant.enable_pos_customer_phone,
                multi_unit_enabled: Boolean(grant.multi_unit_enabled),
                price_lists_enabled: Boolean(grant.price_lists_enabled),
                qr_payments_enabled: grant.qr_payments_enabled ?? true,
                require_qr_reference: grant.require_qr_reference ?? true,
                ui_mode: grant.ui_mode ?? 'SIMPLE',
                features: {
                  enable_credit_module: grant.enable_credit_module,
                  enable_whatsapp_alerts: false,
                },
              },
              offlinePermissions
            );
            setInitialized(true);
            return;
          }
        }
        clearAuth();
      } finally {
        setInitialized(true);
      }
    };

    if (!isInitialized || (isOfflineSession && isOnline)) {
      void restoreSession();
    }
  }, [
    isInitialized,
    isOfflineSession,
    isOnline,
    setAuth,
    setOfflineSessionAuth,
    clearAuth,
    setInitialized,
  ]);

  if (!isInitialized) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
          <p className="text-sm font-semibold text-slate-600">Initializing Modulr ERP...</p>
        </div>
      </div>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <AuthFocusSync />
      <ToastContainer />
      <BrowserRouter>
        <Suspense
          fallback={
            <div className="flex h-screen w-full items-center justify-center bg-slate-50">
              <div className="h-9 w-9 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
            </div>
          }
        >
        <Routes>
          {/* Public Marketing, Legal & Zero-Gateway Plan Checkout */}
          <Route path="/" element={<LandingPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/register" element={<RegisterShopPage />} />
          <Route path="/checkout" element={<RegisterShopPage />} />

          {/* Public Login Route */}
          <Route element={<PublicOnlyRoute />}>
            <Route path="/login" element={<LoginPage />} />
          </Route>

          {/* Protected Application Routes */}
          <Route element={<ProtectedRoute />}>
            <Route path="/change-password" element={<ChangePasswordPage />} />
            <Route path="/forbidden" element={<ForbiddenPage />} />
            <Route element={<Layout />}>
              <Route element={<TenantShopGuard />}>
                {/* Advanced-Mode-only Modules */}
                <Route element={<ModeGuard minMode="ADVANCED" />}>
                  <Route
                    element={
                      <PermissionGuard
                        anyOf={[
                          'dashboard.view_owner',
                          'dashboard.view_operational',
                          'dashboard.view_profit',
                          'dashboard.view_cashier',
                          'dashboard.view_inventory',
                          'dashboard.view_finance',
                        ]}
                      />
                    }
                  >
                    <Route path="/dashboard" element={<DashboardPage />} />
                  </Route>
                  <Route
                    element={
                      <PermissionGuard
                        anyOf={['sales.view_all_invoices', 'sales.view_own_invoices']}
                      />
                    }
                  >
                    <Route path="/invoices" element={<InvoicesPage />} />
                  </Route>
                  <Route element={<ShopFlagGuard flag="price_lists_enabled" />}>
                    <Route element={<PermissionGuard permission="sales.manage_price_lists" />}>
                      <Route path="/price-lists" element={<PriceListsPage />} />
                    </Route>
                  </Route>
                  <Route
                    element={
                      <PermissionGuard anyOf={['purchasing.view', 'purchasing.manage']} />
                    }
                  >
                    <Route path="/purchasing" element={<PurchasingPage />} />
                  </Route>
                  <Route
                    element={
                      <PermissionGuard anyOf={['expenses.view', 'expenses.manage']} />
                    }
                  >
                    <Route path="/expenses" element={<ExpensesPage />} />
                  </Route>
                  <Route element={<FeatureGuard feature="enable_credit_module" />}>
                    <Route element={<PermissionGuard permission="cheques.view" />}>
                      <Route path="/cheques" element={<ChequesPage />} />
                    </Route>
                  </Route>
                  <Route
                    element={
                      <PermissionGuard anyOf={['staff.manage', 'staff.manage_cashiers_only']} />
                    }
                  >
                    <Route path="/staff" element={<StaffPage />} />
                  </Route>
                </Route>

                {/* Simple + Advanced Core Store Modules */}
                <Route element={<PermissionGuard permission="sales.pos_checkout" />}>
                  <Route path="/pos" element={<PosCheckoutPage />} />
                </Route>
                <Route
                  element={
                    <PermissionGuard
                      anyOf={[
                        'dashboard.view_owner',
                        'dashboard.view_operational',
                        'dashboard.view_finance',
                        'dashboard.view_profit',
                      ]}
                    />
                  }
                >
                  <Route path="/reports" element={<ReportsPage />} />
                </Route>
                <Route element={<PermissionGuard permission="inventory.view_products" />}>
                  <Route path="/inventory" element={<InventoryPage />} />
                </Route>
                <Route element={<FeatureGuard feature="enable_credit_module" />}>
                  <Route
                    element={
                      <PermissionGuard
                        anyOf={['credit.view_customers', 'credit.lookup_customers']}
                      />
                    }
                  >
                    <Route path="/customers" element={<CustomersPage />} />
                  </Route>
                </Route>
                <Route
                  element={
                    <PermissionGuard
                      anyOf={['settings.manage_shop', 'audit.view_all', 'audit.view_staff']}
                    />
                  }
                >
                  <Route path="/settings" element={<SettingsPage />} />
                </Route>
              </Route>
              <Route element={<SuperUserGuard />}>
                <Route path="/platform-admin" element={<PlatformAdminPage />} />
              </Route>
            </Route>
          </Route>

          {/* Fallback Catch-all Route */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  );
};

export default App;
