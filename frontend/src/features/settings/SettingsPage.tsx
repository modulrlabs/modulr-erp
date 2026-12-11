import React, { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  CreditCard,
  Globe,
  KeyRound,
  MonitorSmartphone,
  Percent,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Wand2,
  WifiOff,
} from 'lucide-react';
import { syncAuthMe } from '../../api/client';
import { getPosDevices, revokePosDevice } from '../../api/offline';
import { Can } from '../../components/Can';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
import { useAnyPermission, usePermission } from '../../hooks/usePermission';
import { getPlanDisplayName } from '../../lib/pricing';
import { useAuthStore } from '../../stores/authStore';
import type { BelowCostPolicy, BusinessType, ShopSettings, TaxMode, UIMode } from '../../types/erp';
import { UpgradePlanModal } from '../marketing/UpgradePlanModal';
import {
  getAuditLogs,
  getShopSettings,
  setManagerApprovalPin,
  updateShopSettings,
} from './settings.api';

type SettingsTab = 'general' | 'billing' | 'tax' | 'managers' | 'devices' | 'audit';

const SettingsBillingTab = React.lazy(() =>
  import('../billing/SettingsBillingTab').then((m) => ({ default: m.SettingsBillingTab }))
);

const BUSINESS_TYPE_OPTIONS: { value: BusinessType; label: string }[] = [
  { value: 'GROCERIES', label: 'Groceries & Mini-Mart' },
  { value: 'FRUITS_VEGETABLES', label: 'Fruits & Vegetables' },
  { value: 'BAKERY_SWEETS', label: 'Bakery & Sweets' },
  { value: 'CLOTHING_FASHION', label: 'Clothing & Fashion' },
  { value: 'BEAUTY_COSMETICS', label: 'Beauty & Cosmetics' },
  { value: 'MOBILE_ACCESSORIES', label: 'Mobile Phones & Accessories' },
  { value: 'ELECTRONICS_GADGETS', label: 'Electronics & Gadgets' },
  { value: 'COMPUTERS_IT', label: 'Computers & IT' },
  { value: 'HOME_FURNITURE', label: 'Home & Furniture' },
  { value: 'HARDWARE_CONSTRUCTION', label: 'Hardware & Construction' },
  { value: 'VEHICLE_SPARE_PARTS', label: 'Vehicle Spare Parts' },
  { value: 'AGRICULTURE_FARMING', label: 'Agriculture & Farming' },
  { value: 'PETS_ANIMALS', label: 'Pets & Animal Supplies' },
  { value: 'KIDS_BABY', label: 'Kids & Baby Store' },
  { value: 'SPORTS_OUTDOOR', label: 'Sports & Outdoor' },
  { value: 'BOOKS_STATIONERY', label: 'Books & Stationery' },
  { value: 'OTHER_RETAIL', label: 'Other Retail' },
];

const MANAGER_TOGGLES: {
  key: keyof Pick<
    ShopSettings,
    | 'managers_can_edit_products'
    | 'managers_can_view_cost_price'
    | 'managers_can_view_profit'
    | 'managers_can_manage_purchasing'
    | 'managers_can_manage_cashiers'
  >;
  label: string;
  description: string;
}[] = [
  {
    key: 'managers_can_edit_products',
    label: 'Manage Products & Categories',
    description: 'Allow managers to create and edit products, prices, and categories.',
  },
  {
    key: 'managers_can_view_cost_price',
    label: 'View Cost Prices',
    description: 'Allow managers to see product cost prices in inventory and invoices.',
  },
  {
    key: 'managers_can_view_profit',
    label: 'View Profit Metrics',
    description: 'Allow managers to view gross profit cards on the dashboard.',
  },
  {
    key: 'managers_can_manage_purchasing',
    label: 'Manage Purchasing & Stock Adjustments',
    description: 'Allow managers to record purchases and manual stock adjustments.',
  },
  {
    key: 'managers_can_manage_cashiers',
    label: 'Manage Cashier Accounts',
    description: 'Allow managers to create, deactivate, and reset passwords for Cashiers.',
  },
];

export const SettingsPage: React.FC = () => {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const isOwner = user?.role === 'OWNER';
  const canManageShop = usePermission('settings.manage_shop');
  const canManagePosDevices = user?.role === 'OWNER' || user?.role === 'MANAGER';
  const canViewAudit = useAnyPermission(['audit.view_all', 'audit.view_staff']);
  const queryClient = useQueryClient();
  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);

  useEffect(() => {
    void syncAuthMe();
  }, []);

  const tabParam = searchParams.get('tab');
  const initialTab: SettingsTab =
    tabParam === 'billing' && isOwner
      ? 'billing'
      : canManageShop
        ? 'general'
        : 'audit';
  const [selectedTab, setSelectedTab] = useState<SettingsTab>(initialTab);
  const activeTab: SettingsTab =
    tabParam === 'billing' && isOwner ? 'billing' : selectedTab;

  const handleSelectTab = (tab: SettingsTab) => {
    setSelectedTab(tab);
    if (tab === 'billing') {
      setSearchParams({ tab: 'billing' }, { replace: true });
    } else if (searchParams.has('tab')) {
      setSearchParams({}, { replace: true });
    }
  };
  const [draft, setDraft] = useState<ShopSettings | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [approvalPinInput, setApprovalPinInput] = useState('');
  const [pinFeedback, setPinFeedback] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);

  // Audit Log state
  const [auditPage, setAuditPage] = useState(1);
  const [actionInput, setActionInput] = useState('');
  const [debouncedAction, setDebouncedAction] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedAction(actionInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [actionInput]);

  const {
    data: settingsData,
    isLoading: isLoadingSettings,
    isError: isSettingsError,
  } = useQuery({
    queryKey: ['shop-settings'],
    queryFn: getShopSettings,
    enabled: canManageShop,
  });

  const {
    data: auditData,
    isLoading: isLoadingAudit,
    isError: isAuditError,
  } = useQuery({
    queryKey: [
      'audit-logs',
      { page: auditPage, action: debouncedAction, dateFrom, dateTo },
    ],
    queryFn: () =>
      getAuditLogs({
        page: auditPage,
        action: debouncedAction || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      }),
    enabled: canViewAudit && activeTab === 'audit',
  });

  const {
    data: posDevicesData,
    isLoading: isLoadingDevices,
    isError: isDevicesError,
  } = useQuery({
    queryKey: ['pos-devices'],
    queryFn: getPosDevices,
    enabled: canManagePosDevices && activeTab === 'devices',
  });

  const revokeDeviceMutation = useMutation({
    mutationFn: (publicId: string) => revokePosDevice(publicId, 'Revoked via Shop Settings'),
    onSuccess: (revoked) => {
      queryClient.invalidateQueries({ queryKey: ['pos-devices'] });
      setSaveError(null);
      setSaveMessage(`POS terminal ${revoked.device_code} (${revoked.device_name}) revoked.`);
      setTimeout(() => setSaveMessage(null), 4000);
    },
    onError: () => {
      setSaveError('Failed to revoke POS terminal.');
    },
  });

  const updateMutation = useMutation({
    mutationFn: updateShopSettings,
    onSuccess: (updated) => {
      queryClient.setQueryData(['shop-settings'], updated);
      queryClient.invalidateQueries({ queryKey: ['shop-settings'] });
      queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      void syncAuthMe();
      setDraft(null);
      setSaveError(null);
      setSaveMessage('Shop settings saved successfully.');
      setTimeout(() => setSaveMessage(null), 3500);
    },
    onError: (err: unknown) => {
      setSaveMessage(null);
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as Record<string, string | string[]> | undefined;
        if (resp) {
          const firstKey = Object.keys(resp)[0];
          const val = resp[firstKey];
          setSaveError(`${firstKey}: ${Array.isArray(val) ? val[0] : val}`);
        } else {
          setSaveError('Failed to save shop settings.');
        }
      } else {
        setSaveError('An unexpected error occurred.');
      }
    },
  });

  const form = draft ?? settingsData;

  const updateField = <K extends keyof ShopSettings>(key: K, value: ShopSettings[K]) => {
    if (!form) return;
    setDraft({ ...form, [key]: value });
  };

  const pinMutation = useMutation({
    mutationFn: (pin: string) => setManagerApprovalPin(pin),
    onSuccess: (data) => {
      void syncAuthMe();
      setApprovalPinInput('');
      setPinError(null);
      setPinFeedback(data.message);
      setTimeout(() => setPinFeedback(null), 3500);
    },
    onError: (err: unknown) => {
      setPinFeedback(null);
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { pin?: string[]; detail?: string } | undefined;
        setPinError(resp?.pin?.[0] || resp?.detail || 'Failed to update approval PIN.');
      } else {
        setPinError('Failed to update approval PIN.');
      }
    },
  });

  const handleSaveGeneralSettings = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaveError(null);
    updateMutation.mutate({
      business_type: form.business_type ?? 'OTHER_RETAIL',
      ui_mode: form.ui_mode ?? 'SIMPLE',
      receipt_footer: form.receipt_footer ?? '',
    });
  };

  const handleSaveTaxSettings = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaveError(null);
    updateMutation.mutate({
      tax_mode: form.tax_mode,
      tax_rate_pct: form.tax_mode === 'NONE' ? '0.00' : form.tax_rate_pct,
      tax_label: form.tax_label.trim() || 'VAT',
      cashier_max_discount_pct: form.cashier_max_discount_pct,
      require_pos_shift: form.require_pos_shift,
      enable_pos_customer_phone: form.enable_pos_customer_phone,
      whatsapp_supplier_alerts_enabled: Boolean(form.whatsapp_supplier_alerts_enabled),
      offline_mode_enabled: Boolean(form.offline_mode_enabled),
      allow_offline_credit_sales: Boolean(form.allow_offline_credit_sales),
      lock_device_after_broken_chain: Math.max(
        1,
        Math.min(100, Number(form.lock_device_after_broken_chain ?? 2) || 2)
      ),
      return_window_days: Number(form.return_window_days ?? 14),
      require_manager_approval_for_returns: Boolean(
        form.require_manager_approval_for_returns ?? true
      ),
      multi_unit_enabled: Boolean(form.multi_unit_enabled),
      price_lists_enabled: Boolean(form.price_lists_enabled),
      qr_payments_enabled: form.qr_payments_enabled ?? true,
      require_qr_reference: form.require_qr_reference ?? true,
      ...(isOwner
        ? { block_sale_below_cost: (form.block_sale_below_cost ?? 'OFF') as BelowCostPolicy }
        : {}),
    });
  };

  const handleSaveManagers = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaveError(null);
    updateMutation.mutate({
      managers_can_edit_products: form.managers_can_edit_products,
      managers_can_view_cost_price: form.managers_can_view_cost_price,
      managers_can_view_profit: form.managers_can_view_profit,
      managers_can_manage_purchasing: form.managers_can_manage_purchasing,
      managers_can_manage_cashiers: form.managers_can_manage_cashiers,
    });
  };

  const auditLogs = auditData?.results ?? [];
  const auditTotal = auditData?.count ?? 0;
  const auditHasNext = Boolean(auditData?.next);
  const auditHasPrev = Boolean(auditData?.previous);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
          Shop Settings &amp; Audit Logs
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
          Configure tax rules, cashier discount limits, manager permissions, and review security logs
        </p>
      </div>

      {/* Subscription & Plan Summary Card */}
      {shop && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <CreditCard className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">Subscription &amp; Plan</h2>
                <p className="text-xs text-slate-500">
                  Tenant plan tier, billing cycle status, and active staff quota
                </p>
              </div>
            </div>
            <span
              className={`inline-flex w-fit items-center rounded-full border px-3 py-1 text-xs font-bold ${
                shop.is_subscription_valid === false
                  ? 'border-red-200 bg-red-50 text-red-700'
                  : shop.subscription_status === 'TRIAL'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700'
              }`}
            >
              {shop.is_subscription_valid === false
                ? shop.subscription_status === 'SUSPENDED'
                  ? 'Suspended (Read-Only)'
                  : 'Expired (Read-Only)'
                : shop.subscription_status === 'TRIAL'
                ? '14-Day Trial Active'
                : 'Active Subscription'}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Plan Tier
              </span>
              <span className="mt-1 block text-sm font-bold text-slate-900">
                {getPlanDisplayName(shop.plan_tier)}
                {shop.billing_cycle && shop.plan_tier !== 'TRIAL' && (
                  <span className="ml-1.5 text-xs font-medium text-slate-500">
                    ({shop.billing_cycle === 'ANNUAL' ? 'Annual' : 'Monthly'})
                  </span>
                )}
              </span>
            </div>

            <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                {shop.subscription_status === 'TRIAL' ? 'Trial Ends' : 'Renewal / Expiry Date'}
              </span>
              <span className="mt-1 block text-sm font-bold text-slate-900">
                {(() => {
                  const target =
                    shop.subscription_status === 'TRIAL'
                      ? shop.trial_ends_at
                      : shop.subscription_ends_at;
                  if (!target) return 'No expiry date set';
                  return new Date(target).toLocaleDateString(undefined, {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                  });
                })()}
                {shop.days_remaining != null && (
                  <span className="ml-1.5 text-xs font-medium text-slate-500">
                    ({shop.days_remaining}d left)
                  </span>
                )}
              </span>
            </div>

            <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Staff Quota
              </span>
              <span className="mt-1 block text-sm font-bold text-slate-900">
                {shop.staff_count ?? 1} / {shop.max_staff ?? 5}{' '}
                <span className="text-xs font-medium text-slate-500">active staff</span>
              </span>
            </div>
          </div>

          {/* Promo & Pending Payment Badges + Upgrade Button */}
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {shop.applied_coupon && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-purple-200 bg-purple-50 px-3 py-1 font-bold text-purple-800">
                  <Sparkles className="h-3.5 w-3.5 text-purple-600" />
                  <span>
                    {shop.applied_coupon}: {shop.discount_percent}% OFF
                    {shop.discount_ends_at
                      ? ` until ${new Date(shop.discount_ends_at).toLocaleDateString()}`
                      : ''}
                  </span>
                </span>
              )}
              {shop.payment_reference && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 font-semibold text-indigo-800">
                  Payment Ref: <code className="font-mono font-bold">{shop.payment_reference}</code>
                  {shop.requested_plan ? ` (${getPlanDisplayName(shop.requested_plan)})` : ''}
                </span>
              )}
            </div>

            {(canManageShop || user?.role === 'OWNER') && (
              <button
                type="button"
                onClick={() => setIsUpgradeModalOpen(true)}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer shrink-0"
              >
                <ArrowUpCircle className="h-4 w-4" />
                <span>Upgrade / Activate Plan</span>
              </button>
            )}
          </div>
        </div>
      )}

      <UpgradePlanModal
        isOpen={isUpgradeModalOpen}
        onClose={() => setIsUpgradeModalOpen(false)}
      />

      {/* Return Approval PIN Card (OWNER & MANAGER) */}
      {(user?.role === 'OWNER' || user?.role === 'MANAGER') && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm max-w-2xl space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">
                Your POS Return Approval PIN
              </h2>
            </div>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                user.has_manager_approval_pin
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-slate-100 text-slate-600'
              }`}
            >
              {user.has_manager_approval_pin ? 'PIN Configured' : 'Not Set'}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Set a fast 4–8 digit PIN to authorize cashier returns on the spot without typing your full account password.
          </p>

          {pinFeedback && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs font-semibold text-emerald-800">
              {pinFeedback}
            </div>
          )}
          {pinError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-semibold text-red-700">
              {pinError}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={approvalPinInput}
              onChange={(e) => setApprovalPinInput(e.target.value)}
              placeholder="Enter 4–8 digit PIN"
              className="flex-1 min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
            <button
              type="button"
              disabled={pinMutation.isPending || approvalPinInput.trim().length < 4}
              onClick={() => pinMutation.mutate(approvalPinInput.trim())}
              className="min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {pinMutation.isPending ? 'Saving...' : 'Save PIN'}
            </button>
            {user.has_manager_approval_pin && (
              <button
                type="button"
                disabled={pinMutation.isPending}
                onClick={() => pinMutation.mutate('')}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Clear PIN
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <Can permission="settings.manage_shop">
          <button
            type="button"
            onClick={() => handleSelectTab('general')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === 'general'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Sliders className="h-4 w-4" />
            <span>{t('settings.tabGeneral')}</span>
          </button>

          {isOwner && (
            <button
              type="button"
              onClick={() => handleSelectTab('billing')}
              className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                activeTab === 'billing'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <CreditCard className="h-4 w-4" />
              <span>{t('billing.tabTitle')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleSelectTab('tax')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === 'tax'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Percent className="h-4 w-4" />
            <span>{t('settings.tabTax')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('managers')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === 'managers'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            <span>Manager Permissions</span>
          </button>
        </Can>

        {canManagePosDevices && (
          <button
            type="button"
            onClick={() => handleSelectTab('devices')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === 'devices'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <MonitorSmartphone className="h-4 w-4" />
            <span>POS Devices</span>
          </button>
        )}

        <Can anyOf={['audit.view_all', 'audit.view_staff']}>
          <button
            type="button"
            onClick={() => handleSelectTab('audit')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === 'audit'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <ClipboardList className="h-4 w-4" />
            <span>Audit Logs</span>
          </button>
        </Can>
      </div>

      {/* Save Feedback */}
      {saveMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{saveMessage}</span>
        </div>
      )}

      {saveError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs sm:text-sm font-semibold text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {/* TAB Billing & Plan */}
      {activeTab === 'billing' && isOwner && (
        <Suspense
          fallback={
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              {t('common.loading')}
            </div>
          }
        >
          <SettingsBillingTab />
        </Suspense>
      )}

      {/* TAB 0: Store Mode, Business Type, Receipt Footer & Wizard */}
      {activeTab === 'general' && canManageShop && (
        <div className="space-y-5 max-w-2xl">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">{t('settings.languageTitle')}</h2>
            </div>
            <p className="text-xs text-slate-500">{t('settings.languageDesc')}</p>
            <div>
              <LanguageSwitcher />
            </div>
          </div>

          {isLoadingSettings ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              {t('common.loading')}
            </div>
          ) : form ? (
            <form
              onSubmit={handleSaveGeneralSettings}
              className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-5"
            >
              <div>
                <h2 className="text-sm font-bold text-slate-900">{t('settings.uiModeTitle')}</h2>
                <p className="text-xs text-slate-500 mt-0.5">{t('settings.uiModeSubtitle')}</p>

                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(['SIMPLE', 'ADVANCED'] as UIMode[]).map((mode) => {
                    const active = (form.ui_mode ?? 'SIMPLE') === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        disabled={!isOwner}
                        onClick={() => updateField('ui_mode', mode)}
                        className={`flex flex-col items-start rounded-xl border p-4 text-left transition-colors ${
                          active
                            ? 'border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/20'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <span className="text-sm font-bold text-slate-900">
                          {mode === 'SIMPLE'
                            ? t('settings.uiModeSimpleTitle')
                            : t('settings.uiModeAdvancedTitle')}
                        </span>
                        <span className="mt-1 text-xs text-slate-600 leading-relaxed">
                          {mode === 'SIMPLE'
                            ? t('settings.uiModeSimpleDesc')
                            : t('settings.uiModeAdvancedDesc')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  {t('settings.businessTypeLabel')}
                </label>
                <select
                  value={form.business_type ?? 'OTHER_RETAIL'}
                  disabled={!isOwner}
                  onChange={(e) => updateField('business_type', e.target.value as BusinessType)}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                >
                  {BUSINESS_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  {t('settings.receiptFooterLabel')}
                </label>
                <input
                  type="text"
                  maxLength={255}
                  value={form.receipt_footer ?? ''}
                  onChange={(e) => updateField('receipt_footer', e.target.value)}
                  placeholder={t('settings.receiptFooterPlaceholder')}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={updateMutation.isPending}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>
                  {updateMutation.isPending ? t('settings.saving') : t('settings.saveStoreSettings')}
                </span>
              </button>
            </form>
          ) : null}

          {isOwner && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {t('settings.reopenWizardTitle')}
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">{t('settings.reopenWizardDesc')}</p>
              </div>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('modulr:open-onboarding'))}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
              >
                <Wand2 className="h-4 w-4" />
                <span>{t('settings.reopenWizardBtn')}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 1: Tax & POS Rules */}
      {activeTab === 'tax' && canManageShop && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm max-w-2xl">
          {isLoadingSettings ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading shop settings...</div>
          ) : isSettingsError || !form ? (
            <div className="text-xs text-red-600">Failed to load shop settings.</div>
          ) : (
            <form onSubmit={handleSaveTaxSettings} className="space-y-4 text-xs font-medium">
              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Tax Mode
                </label>
                <select
                  value={form.tax_mode}
                  onChange={(e) => {
                    const nextMode = e.target.value as TaxMode;
                    setDraft({
                      ...form,
                      tax_mode: nextMode,
                      tax_rate_pct: nextMode === 'NONE' ? '0.00' : form.tax_rate_pct,
                    });
                  }}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                >
                  <option value="NONE">No Tax (NONE)</option>
                  <option value="INCLUSIVE">Tax Inclusive (INCLUSIVE)</option>
                  <option value="EXCLUSIVE">Tax Exclusive (EXCLUSIVE)</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Tax Rate (%)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    disabled={form.tax_mode === 'NONE'}
                    value={form.tax_mode === 'NONE' ? '0.00' : form.tax_rate_pct}
                    onChange={(e) => updateField('tax_rate_pct', e.target.value)}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Tax Label
                  </label>
                  <input
                    type="text"
                    maxLength={32}
                    value={form.tax_label}
                    onChange={(e) => updateField('tax_label', e.target.value)}
                    placeholder="e.g. VAT"
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Cashier Max Discount (%)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={form.cashier_max_discount_pct}
                  onChange={(e) => updateField('cashier_max_discount_pct', e.target.value)}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Maximum invoice discount percentage a Cashier can apply at POS (0.00 to 100.00).
                </p>
              </div>

              <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={Boolean(form.require_pos_shift)}
                  onChange={(e) => updateField('require_pos_shift', e.target.checked)}
                  className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                />
                <div className="space-y-0.5">
                  <span className="block text-sm font-bold text-slate-900">
                    Require Open Cash Register Shift for POS
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    When enabled, cashiers must open a register shift with an opening float before checking out customers.
                  </span>
                </div>
              </label>

              <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={Boolean(form.enable_pos_customer_phone)}
                  onChange={(e) => updateField('enable_pos_customer_phone', e.target.checked)}
                  className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                />
                <div className="space-y-0.5">
                  <span className="block text-sm font-bold text-slate-900">
                    Show Customer Phone Input on POS (for WhatsApp Receipts)
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    Allows cashiers to enter an optional Sri Lankan phone number during checkout to open WhatsApp directly to the customer&apos;s chat.
                  </span>
                </div>
              </label>

              <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={Boolean(form.whatsapp_supplier_alerts_enabled)}
                  onChange={(e) =>
                    updateField('whatsapp_supplier_alerts_enabled', e.target.checked)
                  }
                  className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                />
                <div className="space-y-0.5">
                  <span className="block text-sm font-bold text-slate-900">
                    Enable WhatsApp Alerts for Supplier PD Cheques Due Soon
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    Adds 1-click WhatsApp confirmation links next to upcoming outgoing supplier cheques inside Payables Aging reports.
                  </span>
                </div>
              </label>

              <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <WifiOff className="h-4 w-4 text-indigo-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-950">
                    Offline-Resilient POS &amp; Security Policy
                  </h3>
                </div>

                <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={Boolean(form.offline_mode_enabled)}
                    onChange={(e) => {
                      const nextOffline = e.target.checked;
                      setDraft({
                        ...form,
                        offline_mode_enabled: nextOffline,
                        allow_offline_credit_sales: nextOffline
                          ? Boolean(form.allow_offline_credit_sales)
                          : false,
                      });
                    }}
                    className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <div className="space-y-0.5">
                    <span className="block text-sm font-bold text-slate-900">
                      Enable Offline POS Mode (72h Bound Terminals)
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Lets registered terminals queue tamper-evident SHA-256 hash-chained bills in IndexedDB during internet outages and auto-sync when online.
                    </span>
                  </div>
                </label>

                <label
                  className={`flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 ${
                    form.offline_mode_enabled ? 'cursor-pointer hover:bg-slate-50' : 'opacity-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!form.offline_mode_enabled}
                    checked={Boolean(form.allow_offline_credit_sales)}
                    onChange={(e) =>
                      updateField('allow_offline_credit_sales', e.target.checked)
                    }
                    className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <div className="space-y-0.5">
                    <span className="block text-sm font-bold text-slate-900">
                      Allow Credit Sales While Offline
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Caches minimal customer credit limits locally and allows Store Credit checkouts offline (disabled by default to minimize credit risk).
                    </span>
                  </div>
                </label>

                <div
                  className={`rounded-xl border border-slate-200 bg-white p-3.5 space-y-1.5 ${
                    form.offline_mode_enabled ? '' : 'opacity-60'
                  }`}
                >
                  <label
                    htmlFor="lockBrokenChainThreshold"
                    className="block text-sm font-bold text-slate-900"
                  >
                    {t('settings.lockBrokenChainLabel')}
                  </label>
                  <input
                    id="lockBrokenChainThreshold"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    disabled={!form.offline_mode_enabled}
                    value={form.lock_device_after_broken_chain ?? 2}
                    onChange={(e) => {
                      const parsed = parseInt(e.target.value, 10);
                      updateField(
                        'lock_device_after_broken_chain',
                        Number.isNaN(parsed) ? 2 : parsed
                      );
                    }}
                    className="block w-full sm:w-48 min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none disabled:bg-slate-100"
                  />
                  <p className="text-[11px] text-slate-500">
                    {t('settings.lockBrokenChainHelp')}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-amber-200/80 bg-amber-50/30 p-4 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                  Sales Return &amp; Exchange Rules
                </h3>

                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Return Window (Days)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="3650"
                    value={form.return_window_days ?? 14}
                    onChange={(e) =>
                      updateField('return_window_days', Math.max(0, Number(e.target.value) || 0))
                    }
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Maximum days after invoice date for standard returns (Owner/Manager approval overrides expired windows).
                  </p>
                </div>

                <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={Boolean(form.require_manager_approval_for_returns ?? true)}
                    onChange={(e) =>
                      updateField('require_manager_approval_for_returns', e.target.checked)
                    }
                    className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                  <div className="space-y-0.5">
                    <span className="block text-sm font-bold text-slate-900">
                      Require Owner/Manager Approval for Cashier Returns
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Protects against fake refund fraud by requiring a live Owner/Manager password or PIN on all cashier-initiated returns.
                    </span>
                  </div>
                </label>
              </div>

              {isOwner && (
                <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/30 p-4 space-y-3">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-950">
                      {t('settings.sellingOptions.title')}
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {t('settings.sellingOptions.subtitle')}
                    </p>
                  </div>

                  <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={Boolean(form.multi_unit_enabled)}
                      onChange={(e) => updateField('multi_unit_enabled', e.target.checked)}
                      className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                    />
                    <div className="space-y-0.5">
                      <span className="block text-sm font-bold text-slate-900">
                        {t('settings.sellingOptions.multiUnitTitle')}
                      </span>
                      <span className="block text-[11px] text-slate-500">
                        {t('settings.sellingOptions.multiUnitDesc')}
                      </span>
                    </div>
                  </label>

                  <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={Boolean(form.price_lists_enabled)}
                      onChange={(e) => updateField('price_lists_enabled', e.target.checked)}
                      className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                    />
                    <div className="space-y-0.5">
                      <span className="block text-sm font-bold text-slate-900">
                        {t('settings.sellingOptions.priceListsTitle')}
                      </span>
                      <span className="block text-[11px] text-slate-500">
                        {t('settings.sellingOptions.priceListsDesc')}
                      </span>
                    </div>
                  </label>

                  <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={form.qr_payments_enabled ?? true}
                      onChange={(e) => updateField('qr_payments_enabled', e.target.checked)}
                      className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                    />
                    <div className="space-y-0.5">
                      <span className="block text-sm font-bold text-slate-900">
                        {t('settings.sellingOptions.qrPaymentsTitle')}
                      </span>
                      <span className="block text-[11px] text-slate-500">
                        {t('settings.sellingOptions.qrPaymentsDesc')}
                      </span>
                    </div>
                  </label>

                  <label
                    className={`flex min-h-[44px] items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 ${
                      (form.qr_payments_enabled ?? true) ? 'cursor-pointer hover:bg-slate-50' : 'opacity-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={!(form.qr_payments_enabled ?? true)}
                      checked={form.require_qr_reference ?? true}
                      onChange={(e) => updateField('require_qr_reference', e.target.checked)}
                      className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                    />
                    <div className="space-y-0.5">
                      <span className="block text-sm font-bold text-slate-900">
                        {t('settings.sellingOptions.requireQrRefTitle')}
                      </span>
                      <span className="block text-[11px] text-slate-500">
                        {t('settings.sellingOptions.requireQrRefDesc')}
                      </span>
                    </div>
                  </label>

                  {(form.ui_mode ?? shop?.ui_mode ?? 'SIMPLE') === 'ADVANCED' && (
                    <div className="pt-1">
                      <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                        {t('settings.sellingOptions.belowCostLabel')}
                      </label>
                      <select
                        value={form.block_sale_below_cost ?? 'OFF'}
                        onChange={(e) =>
                          updateField('block_sale_below_cost', e.target.value as BelowCostPolicy)
                        }
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                      >
                        <option value="OFF">{t('settings.sellingOptions.belowCostOff')}</option>
                        <option value="WARN">{t('settings.sellingOptions.belowCostWarn')}</option>
                        <option value="BLOCK">{t('settings.sellingOptions.belowCostBlock')}</option>
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={updateMutation.isPending}
                  className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-4 w-4" />
                  <span>{updateMutation.isPending ? 'Saving...' : 'Save Tax & POS Rules'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 2: Manager Permissions */}
      {activeTab === 'managers' && canManageShop && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm max-w-2xl">
          {isLoadingSettings ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading shop settings...</div>
          ) : isSettingsError || !form ? (
            <div className="text-xs text-red-600">Failed to load shop settings.</div>
          ) : (
            <form onSubmit={handleSaveManagers} className="space-y-4">
              <div className="divide-y divide-slate-100">
                {MANAGER_TOGGLES.map((toggle) => {
                  const checked = form[toggle.key];
                  return (
                    <label
                      key={toggle.key}
                      className="flex items-start justify-between gap-4 py-3.5 cursor-pointer"
                    >
                      <div>
                        <p className="text-sm font-bold text-slate-900">{toggle.label}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{toggle.description}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => updateField(toggle.key, e.target.checked)}
                        className="mt-1 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 shrink-0 cursor-pointer"
                      />
                    </label>
                  );
                })}
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={updateMutation.isPending}
                  className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-4 w-4" />
                  <span>
                    {updateMutation.isPending ? 'Saving...' : 'Save Manager Permissions'}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 3: Audit Logs */}
      {activeTab === 'audit' && canViewAudit && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              value={actionInput}
              onChange={(e) => {
                setActionInput(e.target.value);
                setAuditPage(1);
              }}
              placeholder="Filter by action (e.g. INVOICE_VOIDED)..."
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
            />
            <input
              type="date"
              aria-label="Audit date from"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setAuditPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
            <input
              type="date"
              aria-label="Audit date to"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setAuditPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          {isAuditError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Failed to load audit logs.</span>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            {isLoadingAudit && auditLogs.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">Loading audit logs...</div>
            ) : auditLogs.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                No audit log entries matched your filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs divide-y divide-slate-100">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    <tr>
                      <th className="py-3 pl-4 pr-3">Timestamp</th>
                      <th className="py-3 px-3">Actor</th>
                      <th className="py-3 px-3">Action</th>
                      <th className="py-3 px-3">Target</th>
                      <th className="py-3 pr-4 pl-3 text-right">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {auditLogs.map((log) => {
                      const isExpanded = expandedLogId === log.public_id;
                      return (
                        <React.Fragment key={log.public_id}>
                          <tr className="hover:bg-slate-50/70">
                            <td className="py-3 pl-4 pr-3 text-slate-500 whitespace-nowrap">
                              {new Date(log.created_at).toLocaleString()}
                            </td>
                            <td className="py-3 px-3 font-mono font-semibold text-slate-800">
                              {log.actor_username || 'system'}
                            </td>
                            <td className="py-3 px-3">
                              <span className="inline-flex rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-indigo-800">
                                {log.action}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-slate-600">
                              <span className="font-semibold">{log.target_model}</span>
                              {log.target_id && (
                                <span className="block font-mono text-[10px] text-slate-400 truncate max-w-[160px]">
                                  {log.target_id}
                                </span>
                              )}
                            </td>
                            <td className="py-3 pr-4 pl-3 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedLogId(isExpanded ? null : log.public_id)
                                }
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                              >
                                <span>{isExpanded ? 'Hide' : 'View'}</span>
                                {isExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50">
                              <td colSpan={5} className="p-4">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                                  <div>
                                    <p className="font-bold uppercase text-slate-500 mb-1">
                                      Before State
                                    </p>
                                    <pre className="rounded-lg border border-slate-200 bg-white p-2.5 overflow-x-auto text-slate-700">
                                      {JSON.stringify(log.before_state, null, 2)}
                                    </pre>
                                  </div>
                                  <div>
                                    <p className="font-bold uppercase text-slate-500 mb-1">
                                      After State
                                    </p>
                                    <pre className="rounded-lg border border-slate-200 bg-white p-2.5 overflow-x-auto text-slate-700">
                                      {JSON.stringify(log.after_state, null, 2)}
                                    </pre>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination Footer */}
            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
              <span>
                Showing <span className="font-semibold text-slate-800">{auditLogs.length}</span> of{' '}
                <span className="font-semibold text-slate-800">{auditTotal}</span> entries (Page{' '}
                {auditPage})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!auditHasPrev || isLoadingAudit}
                  onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!auditHasNext || isLoadingAudit}
                  onClick={() => setAuditPage((p) => p + 1)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Registered POS Devices (Offline Terminal Binding & Revocation) */}
      {activeTab === 'devices' && canManagePosDevices && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Registered Offline POS Terminals
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Every browser terminal receives an individual device code (DEV01, DEV02...) and 72-hour offline operating grant. Revoking a terminal blocks future syncs and re-registration immediately.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            {isLoadingDevices ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Loading registered POS devices...
              </div>
            ) : isDevicesError ? (
              <div className="p-6 text-xs text-red-600">
                Failed to load registered POS devices.
              </div>
            ) : (posDevicesData?.results ?? []).length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <MonitorSmartphone className="h-8 w-8 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-700">
                  No POS devices registered yet
                </p>
                <p className="text-xs text-slate-500">
                  Enable Offline POS Mode and open the POS screen on a terminal browser to bind it automatically.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {(posDevicesData?.results ?? []).map((dev) => (
                  <div
                    key={dev.public_id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-indigo-50 px-2.5 py-0.5 font-mono text-xs font-black text-indigo-700 border border-indigo-200">
                          {dev.device_code}
                        </span>
                        <span className="text-sm font-bold text-slate-900">{dev.device_name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                            dev.is_active
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-red-50 text-red-700 border-red-200'
                          }`}
                        >
                          {dev.is_active ? 'Active' : 'Revoked'}
                        </span>
                        {(dev.broken_chain_count ?? 0) > 0 && (
                          <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700 border border-red-200">
                            {t('settings.brokenChainEventsBadge', {
                              count: dev.broken_chain_count,
                            })}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
                        <span>
                          Registered by: <strong>{dev.registered_by_name}</strong>
                        </span>
                        <span>
                          Synced Sequence: <strong>#{dev.last_sequence_number}</strong>
                        </span>
                        {dev.offline_grant_expires_at && (
                          <span>
                            Grant Expires:{' '}
                            <strong>{new Date(dev.offline_grant_expires_at).toLocaleString()}</strong>
                          </span>
                        )}
                      </div>
                      {!dev.is_active && dev.revoked_at && (
                        <div className="text-[11px] font-semibold text-red-600">
                          Revoked by {dev.revoked_by_name || 'Admin'} on{' '}
                          {new Date(dev.revoked_at).toLocaleString()}
                        </div>
                      )}
                    </div>

                    {dev.is_active && (
                      <button
                        type="button"
                        disabled={revokeDeviceMutation.isPending}
                        onClick={() => revokeDeviceMutation.mutate(dev.public_id)}
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        <ShieldAlert className="h-4 w-4" />
                        <span>Revoke Device</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
