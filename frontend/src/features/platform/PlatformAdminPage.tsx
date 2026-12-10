import React, { Suspense, useMemo, useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BarChart3,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  RefreshCw,
  Search,
  Settings2,
  Shield,
  Sparkles,
  Users,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { getAdminRevenueMetrics } from '../../api/billing';
import { getPlanConfig, getPlanDisplayName } from '../../lib/pricing';
import type {
  BillingCycle,
  PlanTier,
  PlatformShop,
  PlatformSubscriptionUpdatePayload,
  SubscriptionStatus,
} from '../../types/erp';
import { getPlatformShops, updatePlatformShopSubscription } from './platform.api';

function toDateInputValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysToInputDate(baseIso: string | null, days: number): string {
  const now = new Date();
  const base = baseIso ? new Date(baseIso) : now;
  const start = !Number.isNaN(base.getTime()) && base > now ? base : now;
  const next = new Date(start.getTime() + days * 86400_000);
  return toDateInputValue(next.toISOString());
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function getStatusBadge(shop: PlatformShop): { label: string; className: string } {
  if (!shop.is_subscription_valid || shop.subscription_status === 'EXPIRED') {
    return {
      label: shop.subscription_status === 'SUSPENDED' ? 'Suspended' : 'Expired',
      className: 'bg-red-50 text-red-700 border-red-200',
    };
  }
  if (shop.subscription_status === 'TRIAL') {
    return {
      label: 'Free Trial',
      className: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  return {
    label: 'Active',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  };
}

function getPlanLabel(tier: PlanTier): string {
  return getPlanDisplayName(tier);
}

const PlatformBillingTab = React.lazy(() =>
  import('./PlatformBillingTab').then((m) => ({ default: m.PlatformBillingTab }))
);

type PlatformTab = 'shops' | 'payments' | 'revenue';

export const PlatformAdminPage: React.FC = () => {
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<PlatformTab>('shops');
  const [searchInput, setSearchInput] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // Manage Plan Modal State
  const [selectedShop, setSelectedShop] = useState<PlatformShop | null>(null);
  const [planTier, setPlanTier] = useState<PlanTier>('TRIAL');
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('MONTHLY');
  const [subStatus, setSubStatus] = useState<SubscriptionStatus>('TRIAL');
  const [trialEndsDate, setTrialEndsDate] = useState('');
  const [subEndsDate, setSubEndsDate] = useState('');
  const [maxStaff, setMaxStaff] = useState('5');
  const [hasCreditModule, setHasCreditModule] = useState(false);
  const [requirePosShift, setRequirePosShift] = useState(false);
  const [quickPreset, setQuickPreset] = useState<'trial_14' | 'active_30' | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: ['platform', 'shops'],
    queryFn: () => getPlatformShops(),
  });

  const revenueSummaryQuery = useQuery({
    queryKey: ['billing', 'admin', 'revenue'],
    queryFn: getAdminRevenueMetrics,
  });
  const pendingCount = revenueSummaryQuery.data?.metrics.pending_payments_count ?? 0;

  const updateMutation = useMutation({
    mutationFn: ({
      shopId,
      payload,
    }: {
      shopId: number;
      payload: PlatformSubscriptionUpdatePayload;
    }) => updatePlatformShopSubscription(shopId, payload),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'shops'] });
      setSelectedShop(null);
      setModalError(null);
      setBannerSuccess(`Updated plan and settings for ${updated.name}.`);
      setTimeout(() => setBannerSuccess(null), 4000);
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { detail?: string } | Record<string, string[]> | undefined;
        if (resp && 'detail' in resp && typeof resp.detail === 'string') {
          setModalError(resp.detail);
          return;
        }
        if (resp) {
          const firstKey = Object.keys(resp)[0];
          const val = (resp as Record<string, unknown>)[firstKey];
          setModalError(`${firstKey}: ${Array.isArray(val) ? val[0] : String(val)}`);
          return;
        }
      }
      setModalError('Failed to update shop subscription.');
    },
  });

  const openManageModal = (shop: PlatformShop) => {
    setSelectedShop(shop);
    setPlanTier(shop.plan_tier);
    setBillingCycle(shop.billing_cycle || 'MONTHLY');
    setSubStatus(shop.subscription_status);
    setTrialEndsDate(toDateInputValue(shop.trial_ends_at));
    setSubEndsDate(toDateInputValue(shop.subscription_ends_at));
    setMaxStaff(String(shop.max_staff));
    setHasCreditModule(shop.has_credit_module);
    setRequirePosShift(shop.require_pos_shift);
    setQuickPreset(null);
    setModalError(null);
  };

  const handleApplyTrial14 = () => {
    if (!selectedShop) return;
    setPlanTier('TRIAL');
    setSubStatus('TRIAL');
    setTrialEndsDate(addDaysToInputDate(selectedShop.trial_ends_at, 14));
    setQuickPreset('trial_14');
  };

  const handleApplyActive30 = () => {
    if (!selectedShop) return;
    const promotedTier: PlanTier =
      planTier === 'TRIAL'
        ? ((selectedShop.requested_plan as PlanTier) || 'GROWTH')
        : planTier;
    const tierCfg = getPlanConfig(promotedTier);
    setPlanTier(promotedTier);
    setSubStatus('ACTIVE');
    setMaxStaff(String(Math.max(selectedShop.max_staff, tierCfg.staffLimit)));
    setSubEndsDate(addDaysToInputDate(selectedShop.subscription_ends_at, 30));
    setQuickPreset('active_30');
  };

  const handleOneClickActivateRequested = (shop: PlatformShop) => {
    const targetTier: PlanTier =
      (shop.requested_plan as PlanTier) ||
      (shop.plan_tier === 'TRIAL' ? 'GROWTH' : shop.plan_tier);
    const tierCfg = getPlanConfig(targetTier);
    const cycle: BillingCycle = shop.billing_cycle || 'MONTHLY';
    updateMutation.mutate({
      shopId: shop.id,
      payload: {
        plan_tier: targetTier,
        billing_cycle: cycle,
        subscription_status: 'ACTIVE',
        extend_subscription_days: cycle === 'ANNUAL' ? 365 : 30,
        max_staff: Math.max(shop.max_staff, tierCfg.staffLimit),
        has_credit_module: tierCfg.hasCreditModule,
      },
    });
  };

  const handleSavePlan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShop) return;
    setModalError(null);

    const parsedStaff = Number.parseInt(maxStaff, 10);
    if (Number.isNaN(parsedStaff) || parsedStaff < 1) {
      setModalError('Max staff must be a positive whole number.');
      return;
    }

    const payload: PlatformSubscriptionUpdatePayload = {
      plan_tier: planTier,
      billing_cycle: billingCycle,
      subscription_status: subStatus,
      max_staff: parsedStaff,
      has_credit_module: hasCreditModule,
      require_pos_shift: requirePosShift,
    };

    if (quickPreset === 'trial_14') {
      payload.extend_trial_days = 14;
    } else if (trialEndsDate) {
      payload.trial_ends_at = `${trialEndsDate}T23:59:59Z`;
    } else {
      payload.trial_ends_at = null;
    }

    if (quickPreset === 'active_30') {
      payload.extend_subscription_days = 30;
    } else if (subEndsDate) {
      payload.subscription_ends_at = `${subEndsDate}T23:59:59Z`;
    } else {
      payload.subscription_ends_at = null;
    }

    updateMutation.mutate({ shopId: selectedShop.id, payload });
  };

  const filteredShops = useMemo(() => {
    const rows = data?.shops ?? [];
    const q = searchInput.trim().toLowerCase();

    return rows.filter((shop) => {
      if (statusFilter === 'EXPIRED' && shop.is_subscription_valid) {
        return false;
      }
      if (statusFilter === 'ACTIVE' && (!shop.is_subscription_valid || shop.subscription_status !== 'ACTIVE')) {
        return false;
      }
      if (statusFilter === 'TRIAL' && (!shop.is_subscription_valid || shop.subscription_status !== 'TRIAL')) {
        return false;
      }
      if (statusFilter === 'SUSPENDED' && shop.subscription_status !== 'SUSPENDED') {
        return false;
      }

      if (!q) return true;
      return (
        shop.name.toLowerCase().includes(q) ||
        (shop.owner_name || '').toLowerCase().includes(q) ||
        (shop.owner_email || '').toLowerCase().includes(q) ||
        (shop.phone || '').toLowerCase().includes(q)
      );
    });
  }, [data?.shops, searchInput, statusFilter]);

  const metrics = data?.metrics ?? {
    total_shops: 0,
    active_shops: 0,
    trial_shops: 0,
    expired_shops: 0,
    total_users: 0,
    total_invoices_system_wide: 0,
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full bg-indigo-50 border border-indigo-200 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-indigo-700 mb-2">
            <Shield className="h-3.5 w-3.5" />
            <span>Platform SuperAdmin</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            SaaS Tenant Control Panel
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Monitor tenant subscriptions, extend trials, activate paid plans, and manage store quotas.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void refetch();
            void queryClient.invalidateQueries({ queryKey: ['billing', 'admin'] });
          }}
          disabled={isFetching}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {bannerSuccess && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{bannerSuccess}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('shops')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'shops'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Building2 className="h-4 w-4" />
          <span>Tenant Shops</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('payments')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'payments'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <CreditCard className="h-4 w-4" />
          <span>Payment Queue</span>
          {pendingCount > 0 && (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                activeTab === 'payments'
                  ? 'bg-white text-indigo-700'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {pendingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('revenue')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'revenue'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <BarChart3 className="h-4 w-4" />
          <span>Revenue &amp; SaaS Metrics</span>
        </button>
      </div>

      {activeTab !== 'shops' && (
        <Suspense
          fallback={
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">
              Loading platform billing view...
            </div>
          }
        >
          <PlatformBillingTab mode={activeTab === 'revenue' ? 'revenue' : 'payments'} />
        </Suspense>
      )}

      {activeTab === 'shops' && (
        <>

      {/* System-Wide KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Total Shops
            </span>
            <Building2 className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900">{metrics.total_shops}</p>
        </div>

        <div className="rounded-xl border border-emerald-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
              Active Paid
            </span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-emerald-700">{metrics.active_shops}</p>
        </div>

        <div className="rounded-xl border border-amber-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
              In Free Trial
            </span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-amber-700">{metrics.trial_shops}</p>
        </div>

        <div className="rounded-xl border border-red-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-red-700">
              Expired / Locked
            </span>
            <XCircle className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-red-700">{metrics.expired_shops}</p>
        </div>

        <div className="rounded-xl border border-indigo-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
              Total System Users
            </span>
            <Users className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-indigo-700">{metrics.total_users}</p>
        </div>

        <div className="rounded-xl border border-purple-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-purple-700">
              Total Invoices Processed
            </span>
            <FileText className="h-4 w-4 text-purple-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-purple-700">
            {metrics.total_invoices_system_wide}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by shop name, owner name, email, or phone..."
            className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter shops by status"
          className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 focus:border-indigo-600 focus:outline-none"
        >
          <option value="ALL">All Statuses</option>
          <option value="ACTIVE">Active Paid</option>
          <option value="TRIAL">In Free Trial</option>
          <option value="EXPIRED">Expired / Locked</option>
          <option value="SUSPENDED">Suspended</option>
        </select>
      </div>

      {isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load platform tenant shops. Verify SuperAdmin permissions.</span>
        </div>
      )}

      {/* Shop Directory: Mobile Cards (< md) */}
      <div className="md:hidden space-y-3">
        {isLoading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
            Loading tenant shops...
          </div>
        ) : filteredShops.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
            No tenant shops match the current filters.
          </div>
        ) : (
          filteredShops.map((shop) => {
            const badge = getStatusBadge(shop);
            const endIso =
              shop.subscription_status === 'TRIAL' ? shop.trial_ends_at : shop.subscription_ends_at;
            return (
              <div
                key={shop.id}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 truncate">{shop.name}</h3>
                    <p className="text-xs text-slate-500 truncate">
                      {shop.owner_name || 'No owner'} {shop.owner_email ? `• ${shop.owner_email}` : ''}
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5 text-xs">
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Plan
                    </span>
                    <span className="font-semibold text-slate-800">
                      {getPlanLabel(shop.plan_tier)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Expires
                    </span>
                    <span className="font-semibold text-slate-800">
                      {formatShortDate(endIso)}
                      {shop.days_remaining != null ? ` (${shop.days_remaining}d)` : ''}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Staff Quota
                    </span>
                    <span className="font-semibold text-slate-800">
                      {shop.staff_count} / {shop.max_staff}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold uppercase text-slate-400">
                      Invoices
                    </span>
                    <span className="font-semibold text-slate-800">{shop.invoice_count}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {shop.applied_coupon && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 border border-purple-200 px-2.5 py-0.5 text-[10px] font-bold text-purple-800">
                      <Sparkles className="h-3 w-3" />
                      <span>
                        {shop.applied_coupon} (-{shop.discount_percent}%)
                      </span>
                    </span>
                  )}
                  {(shop.requested_plan || shop.payment_reference) && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[10px] font-semibold text-amber-900">
                      {shop.requested_plan ? `${getPlanLabel(shop.requested_plan as PlanTier)} ` : ''}
                      {shop.payment_reference ? `• Ref: ${shop.payment_reference}` : ''}
                    </span>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  {(shop.requested_plan || shop.payment_reference) && (
                    <button
                      type="button"
                      onClick={() => handleOneClickActivateRequested(shop)}
                      disabled={updateMutation.isPending}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                    >
                      <Zap className="h-4 w-4" />
                      <span>Activate Requested Plan</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openManageModal(shop)}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer"
                  >
                    <Settings2 className="h-4 w-4" />
                    <span>Manage Plan</span>
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Shop Directory: Desktop Table (>= md) */}
      <div className="hidden md:block rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="py-12 text-center text-xs text-slate-400">Loading tenant shops...</div>
        ) : filteredShops.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            No tenant shops match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs divide-y divide-slate-100">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="py-3 pl-4 pr-3">Shop</th>
                  <th className="py-3 px-3">Owner</th>
                  <th className="py-3 px-3">Plan &amp; Status</th>
                  <th className="py-3 px-3">Expiry / Remaining</th>
                  <th className="py-3 px-3">Usage</th>
                  <th className="py-3 px-3">Modules</th>
                  <th className="py-3 pr-4 pl-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredShops.map((shop) => {
                  const badge = getStatusBadge(shop);
                  const endIso =
                    shop.subscription_status === 'TRIAL'
                      ? shop.trial_ends_at
                      : shop.subscription_ends_at;
                  return (
                    <tr key={shop.id} className="hover:bg-slate-50/70">
                      <td className="py-3 pl-4 pr-3">
                        <div className="font-bold text-slate-900">{shop.name}</div>
                        <div className="text-[11px] text-slate-500">{shop.phone || 'No phone'}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-800">
                          {shop.owner_name || '—'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {shop.owner_email || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-800">
                          {getPlanLabel(shop.plan_tier)}
                          {shop.billing_cycle && shop.plan_tier !== 'TRIAL' && (
                            <span className="ml-1 text-[10px] font-medium text-slate-500">
                              ({shop.billing_cycle === 'ANNUAL' ? 'Annual' : 'Monthly'})
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          {shop.applied_coupon && (
                            <span
                              title={
                                shop.discount_ends_at
                                  ? `Discount ends ${formatShortDate(shop.discount_ends_at)}`
                                  : undefined
                              }
                              className="inline-flex items-center gap-0.5 rounded-full bg-purple-100 border border-purple-200 px-2 py-0.5 text-[10px] font-bold text-purple-800"
                            >
                              <Sparkles className="h-2.5 w-2.5" />
                              <span>
                                {shop.applied_coupon} (-{shop.discount_percent}%)
                              </span>
                            </span>
                          )}
                        </div>
                        {(shop.requested_plan || shop.payment_reference) && (
                          <div className="mt-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2 py-1 text-[10px] text-amber-900 space-y-0.5">
                            {shop.requested_plan && (
                              <div>
                                Requested: <strong>{getPlanLabel(shop.requested_plan as PlanTier)}</strong>{' '}
                                ({shop.billing_cycle === 'ANNUAL' ? 'Annual' : 'Monthly'})
                              </div>
                            )}
                            {shop.payment_reference && (
                              <div className="font-mono">Ref: {shop.payment_reference}</div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                        <div className="font-semibold">{formatShortDate(endIso)}</div>
                        <div className="text-[11px] text-slate-500">
                          {shop.days_remaining != null
                            ? `${shop.days_remaining} day${shop.days_remaining === 1 ? '' : 's'} left`
                            : 'No expiry set'}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1 font-semibold">
                          <Users className="h-3.5 w-3.5 text-slate-400" />
                          <span>
                            {shop.staff_count} / {shop.max_staff}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {shop.invoice_count} invoice{shop.invoice_count === 1 ? '' : 's'}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-wrap gap-1">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              shop.has_credit_module
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            Credit {shop.has_credit_module ? 'ON' : 'OFF'}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              shop.require_pos_shift
                                ? 'bg-teal-50 text-teal-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            Shifts {shop.require_pos_shift ? 'ON' : 'OFF'}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 pr-4 pl-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {(shop.requested_plan || shop.payment_reference) && (
                            <button
                              type="button"
                              onClick={() => handleOneClickActivateRequested(shop)}
                              disabled={updateMutation.isPending}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                            >
                              <Zap className="h-3.5 w-3.5" />
                              <span>Activate</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openManageModal(shop)}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                            <span>Manage Plan</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Manage Plan Modal */}
      </>
      )}
      {selectedShop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="manage-plan-title"
            className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h2 id="manage-plan-title" className="text-base font-bold text-slate-900">
                  Manage Subscription: {selectedShop.name}
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedShop.owner_name || 'Owner'} • {selectedShop.owner_email || 'No email'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedShop(null)}
                aria-label="Close modal"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSavePlan} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-700 font-semibold flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              {/* Quick Renewal Presets */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleApplyTrial14}
                  className={`min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border px-3 py-2 font-bold transition-colors cursor-pointer ${
                    quickPreset === 'trial_14'
                      ? 'border-amber-500 bg-amber-50 text-amber-800'
                      : 'border-amber-200 bg-amber-50/50 text-amber-700 hover:bg-amber-50'
                  }`}
                >
                  <CalendarPlus className="h-4 w-4" />
                  <span>+14 Days Trial</span>
                </button>
                <button
                  type="button"
                  onClick={handleApplyActive30}
                  className={`min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border px-3 py-2 font-bold transition-colors cursor-pointer ${
                    quickPreset === 'active_30'
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                      : 'border-emerald-200 bg-emerald-50/50 text-emerald-700 hover:bg-emerald-50'
                  }`}
                >
                  <CalendarPlus className="h-4 w-4" />
                  <span>+30 Days Active</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                    Plan Tier
                  </label>
                  <select
                    value={planTier}
                    onChange={(e) => setPlanTier(e.target.value as PlanTier)}
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  >
                    <option value="TRIAL">14-Day Free Trial (TRIAL)</option>
                    <option value="STARTER">Starter Plan (STARTER — Rs. 1,490/mo)</option>
                    <option value="GROWTH">Growth Plan (GROWTH — Rs. 3,490/mo)</option>
                    <option value="BUSINESS_PRO">Business Pro (BUSINESS_PRO — Rs. 7,990/mo)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                    Billing Cycle
                  </label>
                  <select
                    value={billingCycle}
                    onChange={(e) => setBillingCycle(e.target.value as BillingCycle)}
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  >
                    <option value="MONTHLY">Monthly</option>
                    <option value="ANNUAL">Annual (2 Months Free)</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                    Subscription Status
                  </label>
                  <select
                    value={subStatus}
                    onChange={(e) => {
                      setSubStatus(e.target.value as SubscriptionStatus);
                      setQuickPreset(null);
                    }}
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  >
                    <option value="TRIAL">Trial</option>
                    <option value="ACTIVE">Active</option>
                    <option value="EXPIRED">Expired (Read-Only)</option>
                    <option value="SUSPENDED">Suspended (Read-Only)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                    Trial Ends Date
                  </label>
                  <input
                    type="date"
                    value={trialEndsDate}
                    onChange={(e) => {
                      setTrialEndsDate(e.target.value);
                      setQuickPreset(null);
                    }}
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                    Paid Subscription Ends Date
                  </label>
                  <input
                    type="date"
                    value={subEndsDate}
                    onChange={(e) => {
                      setSubEndsDate(e.target.value);
                      setQuickPreset(null);
                    }}
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                  Max Active Staff Quota
                </label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={maxStaff}
                  onChange={(e) => setMaxStaff(e.target.value)}
                  className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Currently using {selectedShop.staff_count} active user(s).
                </p>
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 cursor-pointer">
                  <div>
                    <span className="block text-sm font-bold text-slate-900">
                      Credit &amp; PD Cheques Module
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Enables customer credit ledgers and post-dated cheque tracking.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={hasCreditModule}
                    onChange={(e) => setHasCreditModule(e.target.checked)}
                    className="h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                </label>

                <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 cursor-pointer">
                  <div>
                    <span className="block text-sm font-bold text-slate-900">
                      Enforce POS Register Shifts
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Requires cashiers to open a register shift before billing.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={requirePosShift}
                    onChange={(e) => setRequirePosShift(e.target.checked)}
                    className="h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                  />
                </label>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSelectedShop(null)}
                  className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateMutation.isPending}
                  className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
