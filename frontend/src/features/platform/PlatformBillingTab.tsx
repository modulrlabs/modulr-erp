import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  Eye,
  Search,
  Sparkles,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import {
  approveAdminPayment,
  downloadSubscriptionInvoicePdf,
  fetchPaymentSlipBlobUrl,
  getAdminPayments,
  getAdminRevenueMetrics,
  rejectAdminPayment,
} from '../../api/billing';
import { EmptyState } from '../../components/EmptyState';
import { extractFriendlyApiError } from '../../lib/errors';
import { formatLKR } from '../../lib/money';
import type { BillingPaymentStatus, SubscriptionPaymentRecord } from '../../types/erp';

interface PlatformBillingTabProps {
  mode: 'revenue' | 'payments';
}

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

function statusPillClass(st: BillingPaymentStatus): string {
  if (st === 'APPROVED') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (st === 'REJECTED' || st === 'REFUNDED') return 'bg-red-50 text-red-700 border-red-200';
  return 'bg-amber-50 text-amber-800 border-amber-200';
}

export const PlatformBillingTab: React.FC<PlatformBillingTabProps> = ({ mode }) => {
  const queryClient = useQueryClient();

  // Queue filters & review state
  const [statusFilter, setStatusFilter] = useState<BillingPaymentStatus | 'ALL'>('PENDING');
  const [searchTerm, setSearchTerm] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Slip Preview Modal State
  const [slipModalPayment, setSlipModalPayment] = useState<SubscriptionPaymentRecord | null>(null);
  const [slipBlobUrl, setSlipBlobUrl] = useState<string | null>(null);
  const [slipLoading, setSlipLoading] = useState(false);

  // Review Action Modal State
  const [reviewAction, setReviewAction] = useState<{
    type: 'APPROVE' | 'REJECT';
    payment: SubscriptionPaymentRecord;
  } | null>(null);
  const [reviewNote, setReviewNote] = useState('');

  useEffect(() => {
    return () => {
      if (slipBlobUrl) URL.revokeObjectURL(slipBlobUrl);
    };
  }, [slipBlobUrl]);

  const revenueQuery = useQuery({
    queryKey: ['billing', 'admin', 'revenue'],
    queryFn: getAdminRevenueMetrics,
    enabled: mode === 'revenue',
  });

  const paymentsQuery = useQuery({
    queryKey: ['billing', 'admin', 'payments', statusFilter, searchTerm],
    queryFn: () => getAdminPayments({ status: statusFilter, search: searchTerm }),
    enabled: mode === 'payments',
  });

  const approveMutation = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => approveAdminPayment(id, note),
    onSuccess: (res) => {
      setReviewAction(null);
      setReviewNote('');
      setErrorMsg(null);
      const invTag = res.invoice ? ` — Invoice ${res.invoice.invoice_number} issued.` : '.';
      setFeedbackMsg(
        res.already_approved
          ? `Payment ${res.payment.reference_code} was already approved.`
          : `Approved ${res.payment.reference_code} for ${res.payment.shop_name}${invTag}`
      );
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing', 'admin'] }),
        queryClient.invalidateQueries({ queryKey: ['platform', 'shops'] }),
      ]);
    },
    onError: (err) => {
      setErrorMsg(extractFriendlyApiError(err, 'Failed to approve payment.'));
    },
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => rejectAdminPayment(id, note),
    onSuccess: (p) => {
      setReviewAction(null);
      setReviewNote('');
      setErrorMsg(null);
      setFeedbackMsg(`Rejected payment ${p.reference_code} (${p.shop_name}).`);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing', 'admin'] }),
        queryClient.invalidateQueries({ queryKey: ['platform', 'shops'] }),
      ]);
    },
    onError: (err) => {
      setErrorMsg(extractFriendlyApiError(err, 'Failed to reject payment.'));
    },
  });

  const openSlipPreview = async (payment: SubscriptionPaymentRecord) => {
    setSlipModalPayment(payment);
    setSlipLoading(true);
    setErrorMsg(null);
    if (slipBlobUrl) {
      URL.revokeObjectURL(slipBlobUrl);
      setSlipBlobUrl(null);
    }
    try {
      const url = await fetchPaymentSlipBlobUrl(payment.public_id);
      setSlipBlobUrl(url);
    } catch (err) {
      setErrorMsg(extractFriendlyApiError(err, 'Unable to load slip image.'));
      setSlipModalPayment(null);
    } finally {
      setSlipLoading(false);
    }
  };

  const closeSlipPreview = () => {
    if (slipBlobUrl) {
      URL.revokeObjectURL(slipBlobUrl);
      setSlipBlobUrl(null);
    }
    setSlipModalPayment(null);
  };

  if (mode === 'revenue') {
    const m = revenueQuery.data?.metrics;
    const flagged = revenueQuery.data?.flagged_referrals ?? [];
    const monthlySeries = m?.revenue_by_month ?? [];
    const maxMonthRev = Math.max(1, ...monthlySeries.map((pt) => Number(pt.revenue_lkr) || 0));

    return (
      <div className="space-y-6">
        {revenueQuery.isLoading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">
            Loading SaaS revenue metrics...
          </div>
        ) : revenueQuery.isError || !m ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700">
            Failed to load platform revenue metrics.
          </div>
        ) : (
          <>
            {/* Top SaaS Financial KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-sm">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                  Monthly Recurring Revenue (MRR)
                </span>
                <p className="mt-2 text-2xl font-extrabold text-slate-900">
                  {formatLKR(m.mrr_lkr)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  ARR Est: <strong>{formatLKR(m.arr_estimate_lkr)}</strong>
                </p>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-sm">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  Total Collected Revenue
                </span>
                <p className="mt-2 text-2xl font-extrabold text-emerald-700">
                  {formatLKR(m.total_revenue_lkr)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {m.active_paid_shops} active paid shops ({m.pending_payments_count} pending slips)
                </p>
              </div>

              <div className="rounded-xl border border-purple-200 bg-white p-4 shadow-sm">
                <span className="text-[11px] font-bold uppercase tracking-wider text-purple-700">
                  Trial-to-Paid Conversion
                </span>
                <p className="mt-2 text-2xl font-extrabold text-purple-700">
                  {m.conversion_rate_30d_pct}%
                  <span className="text-xs font-semibold text-slate-400 ml-1">(30d)</span>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  90-day cohort: <strong>{m.conversion_rate_90d_pct}%</strong>
                </p>
              </div>

              <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-sm">
                <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
                  30-Day Churn Rate
                </span>
                <p className="mt-2 text-2xl font-extrabold text-rose-700">{m.churn_rate_pct}%</p>
                <p className="mt-1 text-xs text-slate-500">
                  {m.churn_count_30d} churned in 30d • {m.expired_shops} expired
                </p>
              </div>
            </div>

            {/* FOUNDER50 Progress + Referral Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <Sparkles className="h-4 w-4 text-purple-600" />
                    FOUNDER50 Launch Cap Usage
                  </span>
                  <span className="font-mono text-sm font-extrabold text-purple-700">
                    {m.founder50_redeemed} / {m.founder50_max}
                  </span>
                </div>
                <progress
                  value={m.founder50_redeemed}
                  max={m.founder50_max}
                  aria-label="FOUNDER50 coupon spots redeemed"
                  style={{ '--billing-progress-fill': '#9333ea' } as React.CSSProperties}
                  className="billing-progress w-full"
                />
                <p className="text-xs text-slate-500">
                  {Math.max(0, m.founder50_max - m.founder50_redeemed)} launch spots remaining (50%
                  OFF for first 6 months).
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm flex items-center justify-between gap-4">
                <div>
                  <span className="text-sm font-bold text-slate-900">
                    Referral Program &amp; Renewal Engine
                  </span>
                  <p className="mt-1 text-xs text-slate-600">
                    {m.referral_total} referred signups • <strong>{m.referral_rewarded}</strong>{' '}
                    rewarded (+30d each) •{' '}
                    <span
                      className={
                        m.referral_flagged_count > 0 ? 'font-bold text-red-600' : 'text-slate-600'
                      }
                    >
                      {m.referral_flagged_count} flagged for review
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Renewal reminders logged: {revenueQuery.data?.reminders_logged_total ?? 0}
                  </p>
                </div>
                <TrendingUp className="h-8 w-8 text-indigo-500 shrink-0" />
              </div>
            </div>

            {/* 12-Month Collected Revenue Chart */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Collected Revenue by Month (Last 12 Months)
                </h3>
              </div>

              {monthlySeries.length === 0 ? (
                <EmptyState
                  icon={BarChart3}
                  title="No Approved Payments Yet"
                  description="Monthly collected SaaS revenue will appear once subscription payments are approved."
                />
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-12 gap-3 pt-2 items-end">
                  {monthlySeries.map((pt) => {
                    const amt = Number(pt.revenue_lkr) || 0;
                    const heightPct = Math.max(12, Math.round((amt / maxMonthRev) * 100));
                    return (
                      <div key={pt.month} className="flex flex-col items-center gap-1.5 text-center">
                        <span className="text-[10px] font-bold text-slate-700">
                          {formatLKR(pt.revenue_lkr).replace('Rs. ', '')}
                        </span>
                        <div className="w-full h-28 bg-slate-100 rounded-lg flex items-end overflow-hidden p-1">
                          <div
                            style={{ height: `${heightPct}%` }}
                            className="w-full rounded-md bg-indigo-600 transition-all"
                          />
                        </div>
                        <span className="text-[10px] font-semibold text-slate-500">{pt.label}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Flagged Referrals Abuse Warnings */}
            {flagged.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-5 space-y-3">
                <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <span>Flagged Referrals (Abuse Review)</span>
                </div>
                <div className="space-y-2 text-xs">
                  {flagged.map((ref) => (
                    <div
                      key={ref.public_id}
                      className="rounded-lg border border-amber-200 bg-white p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-bold text-slate-900">{ref.referrer_shop_name}</span>{' '}
                        → <span className="font-bold text-slate-900">{ref.referred_shop_name}</span>{' '}
                        <span className="font-mono text-indigo-700">({ref.code})</span>
                        <p className="text-red-700 font-semibold mt-0.5">{ref.flagged_reason}</p>
                      </div>
                      <span className="text-[11px] font-bold text-slate-500">{ref.status}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // mode === 'payments': Pending & Reviewed Payment Submissions Queue
  const payments = paymentsQuery.data ?? [];

  return (
    <div className="space-y-4">
      {feedbackMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs sm:text-sm font-semibold text-red-700 flex items-center gap-2">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by shop name, tracking code, or bank reference..."
            className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-xs sm:text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as BillingPaymentStatus | 'ALL')}
          aria-label="Filter payments by status"
          className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 focus:border-indigo-600 focus:outline-none"
        >
          <option value="PENDING">Pending Verification</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
          <option value="ALL">All Payments</option>
        </select>
      </div>

      {paymentsQuery.isLoading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">
          Loading subscription payments...
        </div>
      ) : payments.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title="No Payments Matching Filters"
          description="Incoming bank transfers and PayHere payment submissions appear here for verification."
        />
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-x-auto">
          <table className="w-full text-left text-xs divide-y divide-slate-100">
            <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
              <tr>
                <th className="py-3 pl-4 pr-3">Shop &amp; Owner</th>
                <th className="py-3 px-3">Plan &amp; Amount</th>
                <th className="py-3 px-3">Tracking / Bank Ref</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Submitted</th>
                <th className="py-3 pr-4 pl-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p) => (
                <tr key={p.public_id} className="hover:bg-slate-50/60">
                  <td className="py-3 pl-4 pr-3">
                    <p className="font-bold text-slate-900">{p.shop_name}</p>
                    <p className="text-[11px] text-slate-500">
                      {p.owner_name} {p.shop_phone ? `• ${p.shop_phone}` : ''}
                    </p>
                  </td>
                  <td className="py-3 px-3">
                    <p className="font-semibold text-slate-900">
                      {p.plan_name} ({p.billing_period === 'ANNUAL' ? 'Annual' : 'Monthly'})
                    </p>
                    <p className="font-extrabold text-indigo-700">{formatLKR(p.amount_lkr)}</p>
                    {p.coupon_code && (
                      <span className="inline-block rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800">
                        {p.coupon_code} (-{formatLKR(p.discount_lkr)})
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-3 font-mono">
                    <p className="font-bold text-slate-900">{p.reference_code}</p>
                    {p.bank_reference && (
                      <p className="text-[11px] text-slate-500">Bank: {p.bank_reference}</p>
                    )}
                    {p.has_slip_image && (
                      <button
                        type="button"
                        onClick={() => void openSlipPreview(p)}
                        className="mt-1 inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 font-sans text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                      >
                        <Eye className="h-3 w-3" />
                        <span>View Slip</span>
                      </button>
                    )}
                  </td>
                  <td className="py-3 px-3">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${statusPillClass(p.status)}`}
                    >
                      {p.status}
                    </span>
                    {p.invoice_number && (
                      <p className="mt-1 font-mono text-[10px] text-emerald-700">
                        {p.invoice_number}
                      </p>
                    )}
                  </td>
                  <td className="py-3 px-3 text-slate-500 whitespace-nowrap">
                    {formatDateShort(p.created_at)}
                  </td>
                  <td className="py-3 pr-4 pl-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {p.status === 'PENDING' && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setReviewNote('');
                              setReviewAction({ type: 'APPROVE', payment: p });
                            }}
                            className="min-h-[40px] inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReviewNote('');
                              setReviewAction({ type: 'REJECT', payment: p });
                            }}
                            className="min-h-[40px] inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 cursor-pointer"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Reject</span>
                          </button>
                        </>
                      )}
                      {p.status === 'APPROVED' && p.invoice_public_id && p.invoice_number && (
                        <button
                          type="button"
                          onClick={() =>
                            void downloadSubscriptionInvoicePdf(
                              p.invoice_public_id as string,
                              p.invoice_number as string
                            )
                          }
                          className="min-h-[40px] inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Invoice PDF</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Slip Image Preview Modal */}
      {slipModalPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Bank Transfer Slip — {slipModalPayment.reference_code}
                </h3>
                <p className="text-xs text-slate-500">
                  {slipModalPayment.shop_name} • {formatLKR(slipModalPayment.amount_lkr)}
                </p>
              </div>
              <button
                type="button"
                onClick={closeSlipPreview}
                aria-label="Close slip preview"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 flex items-center justify-center bg-slate-50 min-h-[260px]">
              {slipLoading ? (
                <span className="text-xs text-slate-500">Loading authenticated slip image...</span>
              ) : slipBlobUrl ? (
                <img
                  src={slipBlobUrl}
                  alt={`Transfer slip ${slipModalPayment.reference_code}`}
                  className="max-h-[65vh] rounded-lg border border-slate-200 object-contain"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Approve / Reject Confirmation Modal */}
      {reviewAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 p-5 space-y-4 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {reviewAction.type === 'APPROVE'
                    ? 'Approve Subscription Payment?'
                    : 'Reject Subscription Payment?'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {reviewAction.payment.shop_name} • {reviewAction.payment.reference_code} (
                  {formatLKR(reviewAction.payment.amount_lkr)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewAction(null)}
                aria-label="Close modal"
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {reviewAction.type === 'APPROVE' && (
              <p className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-emerald-900 leading-relaxed">
                This will atomically activate/extend the shop&apos;s{' '}
                <strong>{reviewAction.payment.plan_name}</strong> plan, issue a sequential{' '}
                <strong>SUB-XXXXXX</strong> invoice, apply referral rewards if eligible, and log
                an AuditLog entry.
              </p>
            )}

            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                Review Note {reviewAction.type === 'REJECT' ? '(Recommended)' : '(Optional)'}
              </label>
              <textarea
                rows={3}
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder={
                  reviewAction.type === 'APPROVE'
                    ? 'e.g. Verified against ComBank statement'
                    : 'e.g. Slip unreadable or amount mismatch'
                }
                className="block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReviewAction(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={approveMutation.isPending || rejectMutation.isPending}
                onClick={() => {
                  if (reviewAction.type === 'APPROVE') {
                    approveMutation.mutate({
                      id: reviewAction.payment.public_id,
                      note: reviewNote,
                    });
                  } else {
                    rejectMutation.mutate({
                      id: reviewAction.payment.public_id,
                      note: reviewNote,
                    });
                  }
                }}
                className={`min-h-[44px] rounded-xl px-5 py-2 font-bold text-white cursor-pointer disabled:opacity-50 ${
                  reviewAction.type === 'APPROVE'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {approveMutation.isPending || rejectMutation.isPending
                  ? 'Processing...'
                  : reviewAction.type === 'APPROVE'
                    ? 'Confirm Approve'
                    : 'Confirm Reject'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
