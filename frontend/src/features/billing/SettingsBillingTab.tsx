import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Clock,
  Copy,
  CreditCard,
  Download,
  FileText,
  Gift,
  MessageCircle,
  Printer,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  attachOwnerPaymentSlip,
  downloadSubscriptionInvoicePdf,
  getOwnerInvoices,
  getOwnerPayments,
  getOwnerReferralSummary,
} from '../../api/billing';
import { EmptyState } from '../../components/EmptyState';
import { extractFriendlyApiError } from '../../lib/errors';
import { formatLKR } from '../../lib/money';
import { getPlanDisplayName } from '../../lib/pricing';
import { useAuthStore } from '../../stores/authStore';
import type { SubscriptionInvoiceRecord, SubscriptionPaymentRecord } from '../../types/erp';
import { BillingUpgradePanel } from './BillingUpgradePanel';
import { SubscriptionReceiptModal } from './SubscriptionReceiptModal';

function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function getPaymentStatusBadge(status: SubscriptionPaymentRecord['status']): string {
  if (status === 'APPROVED') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'REJECTED' || status === 'REFUNDED') {
    return 'bg-red-50 text-red-700 border-red-200';
  }
  return 'bg-amber-50 text-amber-800 border-amber-200';
}

export const SettingsBillingTab: React.FC = () => {
  const { t } = useTranslation();
  const shop = useAuthStore((s) => s.shop);
  const queryClient = useQueryClient();

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<SubscriptionInvoiceRecord | null>(null);
  const [slipUploadError, setSlipUploadError] = useState<string | null>(null);

  const paymentsQuery = useQuery({
    queryKey: ['billing', 'payments'],
    queryFn: getOwnerPayments,
  });

  const invoicesQuery = useQuery({
    queryKey: ['billing', 'invoices'],
    queryFn: getOwnerInvoices,
  });

  const referralQuery = useQuery({
    queryKey: ['billing', 'referral'],
    queryFn: getOwnerReferralSummary,
  });

  const attachSlipMutation = useMutation({
    mutationFn: ({ paymentId, file }: { paymentId: string; file: File }) =>
      attachOwnerPaymentSlip(paymentId, { slip_image: file }),
    onSuccess: () => {
      setSlipUploadError(null);
      void queryClient.invalidateQueries({ queryKey: ['billing', 'payments'] });
    },
    onError: (err) => {
      setSlipUploadError(extractFriendlyApiError(err, 'Failed to attach slip image.'));
    },
  });

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard API failure
    }
  };

  const daysLeft = shop?.days_until_expiry ?? shop?.days_remaining ?? null;
  const maxDaysWindow =
    shop?.subscription_status === 'TRIAL'
      ? 14
      : shop?.billing_cycle === 'ANNUAL'
        ? 365
        : 30;
  const progressValue = daysLeft != null ? Math.min(Math.max(daysLeft, 0), maxDaysWindow) : 0;
  const expiryIso =
    shop?.subscription_status === 'TRIAL' ? shop?.trial_ends_at : shop?.subscription_ends_at;

  const progressColor =
    shop?.is_subscription_valid === false
      ? '#dc2626'
      : daysLeft != null && daysLeft <= 3
        ? '#ea580c'
        : daysLeft != null && daysLeft <= 7
          ? '#d97706'
          : '#4f46e5';

  return (
    <div className="space-y-6 max-w-5xl">
      {/* 1. Current Subscription Overview + Native Accessible Progress */}
      {shop && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                {t('billing.currentPlanTitle')}
              </span>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-extrabold text-slate-900">
                  {getPlanDisplayName(shop.plan_tier)}
                </h2>
                <span
                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                    shop.is_subscription_valid === false
                      ? 'bg-red-50 text-red-700 border-red-200'
                      : shop.subscription_status === 'TRIAL'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  }`}
                >
                  {shop.is_subscription_valid === false
                    ? 'Expired (Read-Only)'
                    : shop.subscription_status === 'TRIAL'
                      ? '14-Day Free Trial'
                      : 'Active Paid'}
                </span>
                {shop.applied_coupon && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 border border-purple-200 px-2.5 py-0.5 text-[11px] font-bold text-purple-800">
                    <Sparkles className="h-3 w-3" />
                    <span>
                      {shop.applied_coupon} (-{shop.discount_percent ?? 0}%)
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div className="text-xs text-slate-600 sm:text-right">
              <div>
                Staff Quota:{' '}
                <strong className="text-slate-900">
                  {shop.staff_count ?? 1} / {shop.max_staff ?? 5}
                </strong>
              </div>
              <div>
                Ends: <strong className="text-slate-900">{formatDateShort(expiryIso)}</strong>
              </div>
            </div>
          </div>

          {daysLeft != null && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="sub-days-progress" className="font-semibold text-slate-600">
                  {t('billing.daysRemainingProgress', { days: daysLeft })}
                </label>
                <span className="font-mono font-bold text-slate-800">
                  {progressValue} / {maxDaysWindow}d
                </span>
              </div>
              <progress
                id="sub-days-progress"
                value={progressValue}
                max={maxDaysWindow}
                style={{ '--billing-progress-fill': progressColor } as React.CSSProperties}
                className="billing-progress w-full"
              />
            </div>
          )}
        </div>
      )}

      {/* 2. Upgrade / Renew Checkout Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <CreditCard className="h-5 w-5 text-indigo-600" />
          <h3 className="text-sm sm:text-base font-bold text-slate-900">
            {t('billing.upgradeTitle')}
          </h3>
        </div>
        <BillingUpgradePanel />
      </div>

      {/* 3. Referral Program Card */}
      <div className="rounded-xl border border-indigo-200 bg-linear-to-br from-indigo-50/70 to-white p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-bold text-indigo-800">
              <Gift className="h-3.5 w-3.5" />
              <span>Referral Rewards</span>
            </div>
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
              {t('billing.referralTitle')}
            </h3>
            <p className="text-xs text-slate-600">{t('billing.referralSubtitle')}</p>
          </div>
        </div>

        {referralQuery.isLoading ? (
          <div className="text-xs text-slate-400 py-3">Loading referral details...</div>
        ) : referralQuery.data ? (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 rounded-xl border border-indigo-200 bg-white p-3.5">
              <div className="flex-1 min-w-0">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {t('billing.yourReferralCode')}
                </span>
                <span className="font-mono text-lg font-extrabold text-indigo-700 tracking-wider">
                  {referralQuery.data.referral_code}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy('ref_code', referralQuery.data.referral_code)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  {copiedKey === 'ref_code' ? (
                    <Check className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                  <span>
                    {copiedKey === 'ref_code' ? t('billing.copied') : t('billing.copyCode')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy('ref_link', referralQuery.data.share_url)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  {copiedKey === 'ref_link' ? (
                    <Check className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                  <span>
                    {copiedKey === 'ref_link' ? t('billing.copied') : t('billing.copyLink')}
                  </span>
                </button>
                <a
                  href={referralQuery.data.whatsapp_share_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>{t('billing.shareWhatsApp')}</span>
                </a>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="block text-[10px] font-bold uppercase text-slate-400">
                  {t('billing.totalReferred')}
                </span>
                <span className="mt-1 block text-lg font-extrabold text-slate-900">
                  {referralQuery.data.stats.total_referred}
                </span>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="block text-[10px] font-bold uppercase text-slate-400">
                  {t('billing.rewardedCount')}
                </span>
                <span className="mt-1 block text-lg font-extrabold text-emerald-700">
                  {referralQuery.data.stats.rewarded_count}
                </span>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <span className="block text-[10px] font-bold uppercase text-slate-400">
                  {t('billing.bonusDaysEarned')}
                </span>
                <span className="mt-1 block text-lg font-extrabold text-indigo-700">
                  +{referralQuery.data.stats.total_reward_days_earned}d
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* 4. Payment Submissions & Invoices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Payment History */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-bold text-slate-900">{t('billing.paymentHistoryTitle')}</h3>
          </div>

          {slipUploadError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-semibold text-red-700">
              {slipUploadError}
            </div>
          )}

          {paymentsQuery.isLoading ? (
            <div className="py-6 text-center text-xs text-slate-400">Loading payments...</div>
          ) : (paymentsQuery.data ?? []).length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title={t('billing.paymentHistoryTitle')}
              description={t('billing.noPaymentsYet')}
            />
          ) : (
            <div className="space-y-3">
              {(paymentsQuery.data ?? []).map((p) => (
                <div
                  key={p.public_id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-indigo-700">{p.reference_code}</span>
                      <p className="font-bold text-slate-900 mt-0.5">
                        {p.plan_name} ({p.billing_period === 'ANNUAL' ? 'Annual' : 'Monthly'})
                      </p>
                    </div>
                    <div className="text-right">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${getPaymentStatusBadge(p.status)}`}
                      >
                        {p.status}
                      </span>
                      <p className="font-extrabold text-slate-900 mt-1">{formatLKR(p.amount_lkr)}</p>
                    </div>
                  </div>
                  {p.review_note && (
                    <p className="text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                      Note: {p.review_note}
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-slate-500">
                    <span>{formatDateShort(p.created_at)}</span>
                    {p.status === 'PENDING' && (
                      <label className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer">
                        <Upload className="h-3 w-3" />
                        <span>{p.has_slip_image ? 'Replace Slip' : 'Upload Slip'}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) {
                              attachSlipMutation.mutate({ paymentId: p.public_id, file: f });
                            }
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Subscription Invoices */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-bold text-slate-900">{t('billing.invoicesTitle')}</h3>
          </div>

          {invoicesQuery.isLoading ? (
            <div className="py-6 text-center text-xs text-slate-400">Loading invoices...</div>
          ) : (invoicesQuery.data ?? []).length === 0 ? (
            <EmptyState
              icon={FileText}
              title={t('billing.invoicesTitle')}
              description={t('billing.noInvoicesYet')}
            />
          ) : (
            <div className="space-y-3">
              {(invoicesQuery.data ?? []).map((inv) => (
                <div
                  key={inv.public_id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <p className="font-mono font-extrabold text-slate-900">{inv.invoice_number}</p>
                    <p className="text-slate-700 font-semibold">
                      {inv.plan_name} • {formatLKR(inv.total_lkr)}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {formatDateShort(inv.period_start)} – {formatDateShort(inv.period_end)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedInvoice(inv)}
                      className="min-h-[44px] inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      <span>{t('billing.printReceipt')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void downloadSubscriptionInvoicePdf(inv.public_id, inv.invoice_number)
                      }
                      className="min-h-[44px] inline-flex items-center gap-1 rounded-xl bg-indigo-600 px-3 py-2 font-bold text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>PDF</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <SubscriptionReceiptModal
        invoice={selectedInvoice}
        onClose={() => setSelectedInvoice(null)}
      />
    </div>
  );
};
