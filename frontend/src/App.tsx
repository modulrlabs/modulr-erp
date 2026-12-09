import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import axios from 'axios';
import { apiClient, syncAuthMe } from './api/client';
import {
  FeatureGuard,
  PermissionGuard,
  ProtectedRoute,
  PublicOnlyRoute,
  SuperUserGuard,
  TenantShopGuard,
} from './components/Guards';
import { Layout } from './components/Layout';
import { ToastContainer } from './components/ToastContainer';
import { ChangePasswordPage } from './features/auth/ChangePasswordPage';
import { ForbiddenPage } from './features/auth/ForbiddenPage';
import { LoginPage } from './features/auth/LoginPage';
import { RegisterShopPage } from './features/auth/RegisterShopPage';
import { ChequesPage } from './features/cheques/ChequesPage';
import { CustomersPage } from './features/customers/CustomersPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { ExpensesPage } from './features/expenses/ExpensesPage';
import { InventoryPage } from './features/inventory/InventoryPage';
import { InvoicesPage } from './features/invoices/InvoicesPage';
import { PrivacyPage } from './features/legal/PrivacyPage';
import { TermsPage } from './features/legal/TermsPage';
import { LandingPage } from './features/marketing/LandingPage';
import { PlatformAdminPage } from './features/platform/PlatformAdminPage';
import { PosCheckoutPage } from './features/pos/PosCheckoutPage';
import { PurchasingPage } from './features/purchasing/PurchasingPage';
import { ReportsPage } from './features/reports/ReportsPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { StaffPage } from './features/staff/StaffPage';
import { normalizeShopProfile, useAuthStore } from './stores/authStore';
import { getStoredOfflineSessionGrant } from './lib/offlineDb';
import { useOnline } from './hooks/useOnline';
import type { MeResponse, UserProfile } from './types/erp';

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
                <Route element={<PermissionGuard permission="sales.pos_checkout" />}>
                  <Route path="/pos" element={<PosCheckoutPage />} />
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
                  <Route
                    element={
                      <PermissionGuard
                        anyOf={['credit.view_customers', 'credit.lookup_customers']}
                      />
                    }
                  >
                    <Route path="/customers" element={<CustomersPage />} />
                  </Route>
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
      </BrowserRouter>
    </QueryClientProvider>
  );
};

export default App;
