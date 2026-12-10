import {
  BarChart3,
  CreditCard,
  FileText,
  LayoutDashboard,
  Package,
  Receipt,
  Settings,
  Shield,
  ShoppingCart,
  Tags,
  Truck,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ShopFeatures, UIMode } from '../types/erp';

export type NavShopFlagKey =
  | 'multi_unit_enabled'
  | 'price_lists_enabled'
  | 'qr_payments_enabled'
  | 'offline_mode_enabled';

export interface NavItemConfig {
  id: string;
  to: string;
  labelKey: string;
  fallbackLabel: string;
  icon: LucideIcon;
  minMode: UIMode;
  permission?: string;
  anyOf?: string[];
  feature?: keyof ShopFeatures;
  shopFlag?: NavShopFlagKey;
  superUserOnly?: boolean;
}

export function isUiModeAllowed(currentMode: UIMode | undefined, minMode: UIMode): boolean {
  const effective: UIMode = currentMode === 'ADVANCED' ? 'ADVANCED' : 'SIMPLE';
  return effective === 'ADVANCED' || minMode === 'SIMPLE';
}

export const NAV_CONFIG: NavItemConfig[] = [
  {
    id: 'dashboard',
    to: '/dashboard',
    labelKey: 'nav.dashboard',
    fallbackLabel: 'Dashboard',
    icon: LayoutDashboard,
    minMode: 'ADVANCED',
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
    id: 'pos',
    to: '/pos',
    labelKey: 'nav.pos',
    fallbackLabel: 'POS Billing',
    icon: ShoppingCart,
    minMode: 'SIMPLE',
    permission: 'sales.pos_checkout',
  },
  {
    id: 'invoices',
    to: '/invoices',
    labelKey: 'nav.invoices',
    fallbackLabel: 'Invoices',
    icon: FileText,
    minMode: 'ADVANCED',
    anyOf: ['sales.view_all_invoices', 'sales.view_own_invoices'],
  },
  {
    id: 'priceLists',
    to: '/price-lists',
    labelKey: 'nav.priceLists',
    fallbackLabel: 'Price Lists',
    icon: Tags,
    minMode: 'ADVANCED',
    permission: 'sales.manage_price_lists',
    shopFlag: 'price_lists_enabled',
  },
  {
    id: 'inventory',
    to: '/inventory',
    labelKey: 'nav.inventory',
    fallbackLabel: 'Inventory',
    icon: Package,
    minMode: 'SIMPLE',
    permission: 'inventory.view_products',
  },
  {
    id: 'purchasing',
    to: '/purchasing',
    labelKey: 'nav.purchasing',
    fallbackLabel: 'Purchasing',
    icon: Truck,
    minMode: 'ADVANCED',
    anyOf: ['purchasing.view', 'purchasing.manage'],
  },
  {
    id: 'expenses',
    to: '/expenses',
    labelKey: 'nav.expenses',
    fallbackLabel: 'Expenses',
    icon: Receipt,
    minMode: 'ADVANCED',
    anyOf: ['expenses.view', 'expenses.manage'],
  },
  {
    id: 'customers',
    to: '/customers',
    labelKey: 'nav.customers',
    fallbackLabel: 'Customers',
    icon: Users,
    minMode: 'SIMPLE',
    anyOf: ['credit.view_customers', 'credit.lookup_customers'],
    feature: 'enable_credit_module',
  },
  {
    id: 'cheques',
    to: '/cheques',
    labelKey: 'nav.cheques',
    fallbackLabel: 'PD Cheques',
    icon: CreditCard,
    minMode: 'ADVANCED',
    permission: 'cheques.view',
    feature: 'enable_credit_module',
  },
  {
    id: 'reports',
    to: '/reports',
    labelKey: 'nav.reports',
    fallbackLabel: 'Reports',
    icon: BarChart3,
    minMode: 'SIMPLE',
    anyOf: [
      'dashboard.view_owner',
      'dashboard.view_operational',
      'dashboard.view_finance',
      'dashboard.view_profit',
    ],
  },
  {
    id: 'staff',
    to: '/staff',
    labelKey: 'nav.staff',
    fallbackLabel: 'Staff',
    icon: UserCog,
    minMode: 'ADVANCED',
    anyOf: ['staff.manage', 'staff.manage_cashiers_only'],
  },
  {
    id: 'settings',
    to: '/settings',
    labelKey: 'nav.settings',
    fallbackLabel: 'Settings',
    icon: Settings,
    minMode: 'SIMPLE',
    anyOf: ['settings.manage_shop', 'audit.view_all', 'audit.view_staff'],
  },
  {
    id: 'platformAdmin',
    to: '/platform-admin',
    labelKey: 'nav.platformAdmin',
    fallbackLabel: 'Tenant Management',
    icon: Shield,
    minMode: 'SIMPLE',
    superUserOnly: true,
  },
];
