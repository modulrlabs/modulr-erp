import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  Shield,
  ShoppingCart,
  Store,
  Truck,
  User,
  UserCog,
  Users,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useIdleTimeout } from '../hooks/useIdleTimeout';
import { useOnline } from '../hooks/useOnline';
import { useAuthStore } from '../stores/authStore';
import type { ShopFeatures } from '../types/erp';
import { Can } from './Can';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  permission?: string;
  anyOf?: string[];
  feature?: keyof ShopFeatures;
  superUserOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  {
    to: '/dashboard',
    label: 'Dashboard',
    icon: LayoutDashboard,
    anyOf: [
      'dashboard.view_owner',
      'dashboard.view_operational',
      'dashboard.view_profit',
      'dashboard.view_cashier',
      'dashboard.view_inventory',
      'dashboard.view_finance',
    ],
  },
  {
    to: '/pos',
    label: 'POS Billing',
    icon: ShoppingCart,
    permission: 'sales.pos_checkout',
  },
  {
    to: '/invoices',
    label: 'Invoices',
    icon: FileText,
    anyOf: ['sales.view_all_invoices', 'sales.view_own_invoices'],
  },
  {
    to: '/reports',
    label: 'Reports',
    icon: BarChart3,
    anyOf: [
      'dashboard.view_owner',
      'dashboard.view_operational',
      'dashboard.view_finance',
      'dashboard.view_profit',
    ],
  },
  {
    to: '/inventory',
    label: 'Inventory',
    icon: Package,
    permission: 'inventory.view_products',
  },
  {
    to: '/purchasing',
    label: 'Purchasing',
    icon: Truck,
    anyOf: ['purchasing.view', 'purchasing.manage'],
  },
  {
    to: '/expenses',
    label: 'Expenses',
    icon: Receipt,
    anyOf: ['expenses.view', 'expenses.manage'],
  },
  {
    to: '/customers',
    label: 'Customers',
    icon: Users,
    anyOf: ['credit.view_customers', 'credit.lookup_customers'],
    feature: 'enable_credit_module',
  },
  {
    to: '/cheques',
    label: 'PD Cheques',
    icon: CreditCard,
    permission: 'cheques.view',
    feature: 'enable_credit_module',
  },
  {
    to: '/staff',
    label: 'Staff',
    icon: UserCog,
    anyOf: ['staff.manage', 'staff.manage_cashiers_only'],
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: Settings,
    anyOf: ['settings.manage_shop', 'audit.view_all', 'audit.view_staff'],
  },
  {
    to: '/platform-admin',
    label: 'Tenant Management',
    icon: Shield,
    superUserOnly: true,
  },
];

function getRoleBadgeColor(role?: string, isPurePlatformAdmin = false): string {
  if (isPurePlatformAdmin) return 'bg-purple-100 text-purple-800 border border-purple-200';
  if (role === 'OWNER') return 'bg-purple-100 text-purple-700';
  if (role === 'MANAGER') return 'bg-indigo-100 text-indigo-700';
  if (role === 'INVENTORY_MANAGER') return 'bg-teal-100 text-teal-700';
  if (role === 'ACCOUNTANT') return 'bg-amber-100 text-amber-800';
  return 'bg-blue-100 text-blue-700';
}

export const Layout: React.FC = () => {
  const { user, shop, clearAuth } = useAuthStore();
  const isPurePlatformAdmin = Boolean(user?.is_superuser && !shop);
  const navigate = useNavigate();
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);
  const [isCollapsed, setIsCollapsed] = React.useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = React.useState(false);
  const isOnline = useOnline();

  useIdleTimeout();

  const handleLogout = async () => {
    try {
      setIsLoggingOut(true);
      await apiClient.post(
        '/auth/logout/',
        {},
        {
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
          },
        }
      );
    } catch {
      // Proceed with frontend session teardown even if network/backend already wiped cookie
    } finally {
      clearAuth();
      setIsLoggingOut(false);
      setIsMobileDrawerOpen(false);
      navigate('/login');
    }
  };

  const renderNavLinks = (collapsed: boolean, onItemClick?: () => void) => {
    const visibleItems = isPurePlatformAdmin
      ? NAV_ITEMS.filter((item) => item.superUserOnly)
      : NAV_ITEMS;

    return (
      <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-1">
        {visibleItems.map((item) => {
          if (item.feature && !shop?.features?.[item.feature]) {
            return null;
          }
          const Icon = item.icon;
          const linkEl = (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={onItemClick}
              title={collapsed ? item.label : undefined}
              className={({ isActive }) =>
                `flex min-h-[44px] items-center rounded-xl text-sm font-semibold whitespace-nowrap transition-colors ${
                  collapsed ? 'justify-center px-2' : 'gap-3 px-3'
                } ${
                  isActive
                    ? 'bg-indigo-50 text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span>{item.label}</span>}
            </NavLink>
          );
          if (item.superUserOnly) {
            return user?.is_superuser === true ? linkEl : null;
          }
          return (
            <Can key={item.to} permission={item.permission} anyOf={item.anyOf}>
              {linkEl}
            </Can>
          );
        })}
      </nav>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 flex font-sans">
      {/* ===================================================================== */}
      {/* DESKTOP / TABLET FIXED SIDEBAR (lg and up)                            */}
      {/* ===================================================================== */}
      <aside
        aria-label="Primary Navigation"
        className={`print:hidden hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 lg:left-0 z-30 border-r border-slate-200 bg-white transition-all duration-200 ${
          isCollapsed ? 'lg:w-16' : 'lg:w-64'
        }`}
      >
        {/* Brand Header & Collapse Toggle */}
        <div
          className={`flex h-16 items-center border-b border-slate-100 px-3 ${
            isCollapsed ? 'justify-center' : 'justify-between gap-2'
          }`}
        >
          {!isCollapsed && (
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm shadow-indigo-200">
                <Store className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <span className="block text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
                  Modulr ERP
                </span>
                {isPurePlatformAdmin ? (
                  <span className="block text-xs font-semibold text-indigo-600 truncate">
                    Platform Control
                  </span>
                ) : (
                  shop && (
                    <span className="block text-xs font-medium text-slate-500 truncate">
                      {shop.name}
                    </span>
                  )
                )}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setIsCollapsed((prev) => !prev)}
            aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors cursor-pointer"
          >
            {isCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Vertical Navigation Links */}
        {renderNavLinks(isCollapsed)}

        {/* Sidebar Footer: User Info & Logout */}
        <div className="border-t border-slate-100 p-2.5 space-y-2">
          {user && !isCollapsed && (
            <div className="flex items-center gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                <User className="h-4 w-4" />
              </div>
              <div className="min-w-0 text-left">
                <span className="block text-xs font-semibold text-slate-800 truncate">
                  {user.username}
                </span>
                <span
                  className={`mt-0.5 inline-block text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded ${getRoleBadgeColor(
                    user.role,
                    isPurePlatformAdmin
                  )}`}
                >
                  {isPurePlatformAdmin ? 'SUPERADMIN' : user.role}
                </span>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleLogout}
            disabled={isLoggingOut}
            title="Sign out of Modulr ERP"
            aria-label="Logout"
            className={`flex min-h-[44px] w-full items-center rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-red-50 hover:border-red-200 hover:text-red-600 transition-colors shadow-2xs disabled:opacity-50 cursor-pointer ${
              isCollapsed ? 'justify-center px-2' : 'justify-center gap-2 px-3'
            }`}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!isCollapsed && <span>{isLoggingOut ? 'Signing out...' : 'Logout'}</span>}
          </button>
        </div>
      </aside>

      {/* ===================================================================== */}
      {/* MOBILE SLIDE-OVER DRAWER (< lg)                                       */}
      {/* ===================================================================== */}
      {isMobileDrawerOpen && (
        <div className="print:hidden fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
            onClick={() => setIsMobileDrawerOpen(false)}
          />
          <aside
            aria-label="Mobile Navigation"
            className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white h-full shadow-2xl border-r border-slate-200"
          >
            <div className="flex h-16 items-center justify-between border-b border-slate-100 px-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm shadow-indigo-200">
                  <Store className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <span className="block text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
                    Modulr ERP
                  </span>
                  {isPurePlatformAdmin ? (
                    <span className="block text-xs font-semibold text-indigo-600 truncate">
                      Platform Control
                    </span>
                  ) : (
                    shop && (
                      <span className="block text-xs font-medium text-slate-500 truncate">
                        {shop.name}
                      </span>
                    )
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {renderNavLinks(false, () => setIsMobileDrawerOpen(false))}

            <div className="border-t border-slate-100 p-3 space-y-2.5">
              {user && (
                <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                    <User className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-800 truncate">
                      {user.username}
                    </span>
                    <span
                      className={`mt-0.5 inline-block text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.2 rounded ${getRoleBadgeColor(
                        user.role,
                        isPurePlatformAdmin
                      )}`}
                    >
                      {isPurePlatformAdmin ? 'SUPERADMIN' : user.role}
                    </span>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-red-50 hover:border-red-200 hover:text-red-600 transition-colors disabled:opacity-50"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span>{isLoggingOut ? 'Signing out...' : 'Logout'}</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MAIN CONTENT SHELL                                                    */}
      {/* ===================================================================== */}
      <div
        className={`flex-1 min-w-0 flex flex-col transition-all duration-200 ${
          isCollapsed ? 'lg:pl-16' : 'lg:pl-64'
        }`}
      >
        {!isOnline && (
          <div
            role="alert"
            className="print:hidden bg-amber-600 text-white px-4 py-2 text-xs sm:text-sm font-medium flex items-center justify-center gap-2 shadow-sm"
          >
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              {shop?.offline_mode_enabled
                ? 'Offline POS Mode active — POS bills queue locally and sync automatically when connection returns.'
                : 'You are offline. Checkouts and data updates are paused until your connection returns.'}
            </span>
          </div>
        )}

        {shop && shop.is_subscription_valid === false && (
          <div
            role="alert"
            className="print:hidden bg-red-600 text-white px-4 py-2.5 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 shadow-sm text-center"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              Subscription Expired — Read-only mode active. Contact Modulrlabs to renew.
            </span>
          </div>
        )}

        {shop &&
          shop.is_subscription_valid !== false &&
          shop.subscription_status === 'TRIAL' &&
          shop.days_remaining != null &&
          shop.days_remaining <= 5 && (
            <div
              role="status"
              className="print:hidden bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 text-center"
            >
              <Clock className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                Free Trial: {shop.days_remaining} day{shop.days_remaining === 1 ? '' : 's'}{' '}
                remaining — Contact Modulrlabs to activate your subscription
              </span>
            </div>
          )}

        {/* Mobile Compact Top Header (< lg) */}
        <header className="print:hidden lg:hidden sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 backdrop-blur-md px-4 gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-2 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
                <Store className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <span className="block text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
                  Modulr ERP
                </span>
                {isPurePlatformAdmin ? (
                  <span className="block text-[11px] font-semibold text-indigo-600 truncate">
                    Platform Control
                  </span>
                ) : (
                  shop && (
                    <span className="block text-[11px] font-medium text-slate-500 truncate">
                      {shop.name}
                    </span>
                  )
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {user && (
              <span
                className={`hidden sm:inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-md ${getRoleBadgeColor(
                  user.role,
                  isPurePlatformAdmin
                )}`}
              >
                {isPurePlatformAdmin ? 'SUPERADMIN' : user.role}
              </span>
            )}
            <button
              type="button"
              onClick={handleLogout}
              disabled={isLoggingOut}
              aria-label="Logout"
              title="Sign out of Modulr ERP"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-red-50 hover:border-red-200 hover:text-red-600 disabled:opacity-50"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        {/* Main Page Content */}
        <main className="flex-1 w-full max-w-7xl mx-auto px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
