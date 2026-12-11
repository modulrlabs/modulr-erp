import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  MessageCircle,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  createOwnerPayment,
  getBankDetails,
  getBillingPlans,
  getBillingQuote,
} from '../../api/billing';
import { syncAuthMe } from '../../api/client';
import { extractFriendlyApiError } from '../../lib/errors';
import { formatLKR } from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import type {
  BillingCycle,
  PlanTier,
  SubscriptionPaymentCreateResponse,
  SubscriptionPlanItem,
} from '../../types/erp';

interface BillingUpgradePanelProps {
  initialPlan?: Exclude<PlanTier, 'TRIAL'>;
  initialCycle?: BillingCycle;
  onPaymentCreated?: (result: SubscriptionPaymentCreateResponse) => void;
}

const MAX_SLIP_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export const BillingUpgradePanel: React.FC<BillingUpgradePanelProps> = ({
  initialPlan,
  initialCycle,
  onPaymentCreated,
}) => {
  const shop = useAuthStore((s) => s.shop);
  const queryClient = useQueryClient();

  const defaultPlan: Exclude<PlanTier, 'TRIAL'> =
    initialPlan ??
    (shop?.plan_tier && shop.plan_tier !== 'TRIAL' ? shop.plan_tier : 'GROWTH');

  const [selectedPlan, setSelectedPlan] = useState<Exclude<PlanTier, 'TRIAL'>>(defaultPlan);
  const [billingPeriod, setBillingPeriod] = useState<BillingCycle>(
    initialCycle ?? shop?.billing_cycle ?? 'MONTHLY'
  );
  const [couponInput, setCouponInput] = useState(shop?.applied_coupon ?? '');
  const [appliedCouponQuery, setAppliedCouponQuery] = useState(shop?.applied_coupon ?? '');
  const [bankRef, setBankRef] = useState('');
  const [slipFile, setSlipFile] = useState<File | null>(null);
  const [slipError, setSlipError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [createdResult, setCreatedResult] =
    useState<SubscriptionPaymentCreateResponse | null>(null);

  const plansQuery = useQuery({
    queryKey: ['billing', 'plans'],
    queryFn: getBillingPlans,
  });

  const bankDetailsQuery = useQuery({
    queryKey: ['public', 'bank-details'],
    queryFn: getBankDetails,
    staleTime: 60_000,
  });

  const paidPlans = useMemo(
    () => (plansQuery.data?.plans ?? []).filter((p) => !p.is_trial && p.is_active),
    [plansQuery.data?.plans]
  );

  const quoteQuery = useQuery({
    queryKey: ['billing', 'quote', selectedPlan, billingPeriod, appliedCouponQuery],
    queryFn: () =>
      getBillingQuote({
        plan_code: selectedPlan,
        billing_period: billingPeriod,
        coupon_code: appliedCouponQuery || undefined,
      }),
    retry: false,
  });

  const activePlanObj: SubscriptionPlanItem | undefined = paidPlans.find(
    (p) => p.code === selectedPlan
  );

  const fallbackSubtotal = activePlanObj
    ? billingPeriod === 'ANNUAL'
      ? activePlanObj.annual_price_lkr
      : activePlanObj.monthly_price_lkr
    : '0.00';

  const displayedSubtotal = quoteQuery.data?.subtotal_lkr ?? fallbackSubtotal;
  const displayedDiscount = quoteQuery.data?.discount_lkr ?? '0.00';
  const displayedTotal = quoteQuery.data?.amount_lkr ?? fallbackSubtotal;
  const displayedDiscountPct = quoteQuery.data?.discount_percent ?? 0;

  const couponErrorMsg = quoteQuery.isError
    ? extractFriendlyApiError(quoteQuery.error, 'Invalid or unavailable promo code.')
    : null;

  const bankStatus = bankDetailsQuery.data;
  const isBankConfigured = Boolean(
    bankStatus ? bankStatus.configured && bankStatus.bank_details : plansQuery.data?.configured && plansQuery.data?.bank_details
  );
  const bankDetails = isBankConfigured
    ? (bankStatus?.bank_details ?? plansQuery.data?.bank_details ?? null)
    : null;
  const whatsappDisplay =
    bankStatus?.whatsapp_display || plansQuery.data?.bank_details?.whatsapp_display || '';
  const payHereEnabled = Boolean(plansQuery.data?.payhere_enabled);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSlipError(null);
    const file = e.target.files?.[0] ?? null;
    if (!file) {
      setSlipFile(null);
      return;
    }
    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      setSlipError('Please upload a PNG, JPG, or WEBP transfer slip image.');
      setSlipFile(null);
      return;
    }
    if (file.size > MAX_SLIP_SIZE_BYTES) {
      setSlipError('Slip image must be smaller than 5 MB.');
      setSlipFile(null);
      return;
    }
    setSlipFile(file);
  };

  const createMutation = useMutation({
    mutationFn: (method: 'BANK_TRANSFER' | 'PAYHERE') =>
      createOwnerPayment({
        plan_code: selectedPlan,
        billing_period: billingPeriod,
        method,
        coupon_code: appliedCouponQuery || undefined,
        bank_reference: bankRef.trim() || undefined,
        slip_image: slipFile,
      }),
    onSuccess: async (res) => {
      setSubmitError(null);
      setCreatedResult(res);
      setBankRef('');
      setSlipFile(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing', 'payments'] }),
        syncAuthMe(),
      ]);
      onPaymentCreated?.(res);

      // If PayHere gateway form returned cleanly, post hidden form to PayHere checkout
      if (res.checkout.mode === 'GATEWAY_FORM' && res.checkout.redirect_url && res.checkout.form_fields) {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = res.checkout.redirect_url;
        Object.entries(res.checkout.form_fields).forEach(([k, v]) => {
          const input = document.createElement('input');
          input.type = 'hidden';
          input.name = k;
          input.value = v;
          form.appendChild(input);
        });
        document.body.appendChild(form);
        form.submit();
      }
    },
    onError: (err) => {
      setSubmitError(extractFriendlyApiError(err, 'Unable to create payment submission.'));
    },
  });

  if (createdResult) {
    const payment = createdResult.payment;
    const waUrl = createdResult.checkout.instructions.whatsapp_url;
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-xs sm:text-sm text-emerald-950">
          <div className="flex items-center gap-2 font-bold text-emerald-800">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <span>Payment Request Submitted — Pending Verification</span>
          </div>
          <p className="text-xs text-emerald-800 leading-relaxed">
            Include this exact tracking code in your bank transfer remark so our team activates your{' '}
            <strong>{payment.plan_name}</strong> plan cleanly:
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-white px-3.5 py-2.5">
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Bank Transfer Remark / Reference Code
              </span>
              <span className="font-mono text-base font-extrabold text-indigo-700">
                {payment.reference_code}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void copyText('created_ref', payment.reference_code)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              {copiedKey === 'created_ref' ? (
                <Check className="h-4 w-4 text-emerald-600" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              <span>{copiedKey === 'created_ref' ? 'Copied' : 'Copy Code'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
            <span>
              Amount Payable: <strong>{formatLKR(payment.amount_lkr)}</strong>
            </span>
            {payment.has_slip_image && (
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" /> Slip attached
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          {waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-emerald-700"
            >
              <MessageCircle className="h-4 w-4" />
              <span>
                {whatsappDisplay
                  ? `Send Slip on WhatsApp (${whatsappDisplay})`
                  : 'Send Slip on WhatsApp'}
              </span>
            </a>
          )}
          <button
            type="button"
            onClick={() => setCreatedResult(null)}
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Submit Another Payment
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-xs">
      {/* Billing Cycle Toggle */}
      <div className="flex justify-center">
        <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setBillingPeriod('MONTHLY')}
            className={`min-h-[44px] rounded-lg px-4 py-2 font-bold transition-colors cursor-pointer ${
              billingPeriod === 'MONTHLY'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setBillingPeriod('ANNUAL')}
            className={`min-h-[44px] inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-bold transition-colors cursor-pointer ${
              billingPeriod === 'ANNUAL'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>Annual</span>
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
              2 Months Free
            </span>
          </button>
        </div>
      </div>

      {/* Plan Cards */}
      {plansQuery.isLoading ? (
        <div className="py-6 text-center text-slate-400">Loading subscription plans...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {paidPlans.map((plan) => {
            const isSelected = selectedPlan === plan.code;
            const cyclePrice =
              billingPeriod === 'ANNUAL' ? plan.annual_price_lkr : plan.monthly_price_lkr;
            return (
              <button
                key={plan.code}
                type="button"
                onClick={() => setSelectedPlan(plan.code as Exclude<PlanTier, 'TRIAL'>)}
                className={`flex flex-col items-start text-left rounded-xl border p-4 transition-all cursor-pointer ${
                  isSelected
                    ? 'border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/20'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-sm font-extrabold text-slate-900">{plan.name}</span>
                  {isSelected && (
                    <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                      Selected
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{plan.tagline}</p>
                <p className="mt-3 text-base font-extrabold text-indigo-700">
                  {formatLKR(cyclePrice)}
                  <span className="text-[11px] font-medium text-slate-500">
                    /{billingPeriod === 'ANNUAL' ? 'year' : 'mo'}
                  </span>
                </p>
                <ul className="mt-3 space-y-1 text-[11px] text-slate-600">
                  {(plan.features_json?.highlights ?? []).slice(0, 3).map((hl) => (
                    <li key={hl} className="flex items-start gap-1.5">
                      <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{hl}</span>
                    </li>
                  ))}
                </ul>
              </button>
            );
          })}
        </div>
      )}

      {/* Promo Coupon Box */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={couponInput}
            onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
            placeholder="Promo code (e.g. FOUNDER50)"
            className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-mono uppercase text-slate-900 focus:border-indigo-600 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setAppliedCouponQuery(couponInput.trim().toUpperCase())}
            className="min-h-[44px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
          >
            Apply Code
          </button>
        </div>
        {couponErrorMsg && <p className="text-[11px] font-semibold text-red-600">{couponErrorMsg}</p>}
        {displayedDiscountPct > 0 && (
          <p className="inline-flex items-center gap-1 text-[11px] font-bold text-purple-700">
            <Sparkles className="h-3.5 w-3.5" />
            <span>
              {quoteQuery.data?.coupon_code} applied ({displayedDiscountPct}% OFF — saves{' '}
              {formatLKR(displayedDiscount)})
            </span>
          </p>
        )}
      </div>

      {/* Bank Transfer Account Box & Totals */}
      {bankDetails ? (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-indigo-900 inline-flex items-center gap-1.5">
              <Building2 className="h-4 w-4 text-indigo-600" />
              Bank Transfer Settlement Account
            </span>
            <span className="text-sm font-extrabold text-indigo-800">
              Total Due: {formatLKR(displayedTotal)}
            </span>
          </div>
          {Number(displayedDiscount) > 0 && (
            <div className="text-[11px] text-slate-500 flex justify-between">
              <span>Standard {billingPeriod === 'ANNUAL' ? 'Annual' : 'Monthly'} Price:</span>
              <span className="line-through">{formatLKR(displayedSubtotal)}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-lg bg-white border border-indigo-100 p-3">
            <div>
              <span className="block text-[10px] font-bold uppercase text-slate-400">Bank</span>
              <span className="font-semibold text-slate-900">{bankDetails.bank_name}</span>
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase text-slate-400">Branch</span>
              <span className="font-semibold text-slate-900">{bankDetails.branch}</span>
            </div>
            <div>
              <span className="block text-[10px] font-bold uppercase text-slate-400">
                Account Name
              </span>
              <span className="font-semibold text-slate-900">{bankDetails.account_name}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="block text-[10px] font-bold uppercase text-slate-400">
                  Account Number
                </span>
                <span className="font-mono font-extrabold text-slate-900">
                  {bankDetails.account_number}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void copyText('acct', bankDetails.account_number)}
                className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiedKey === 'acct' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedKey === 'acct' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-amber-950 inline-flex items-center gap-1.5">
              <Building2 className="h-4 w-4 text-amber-700" />
              Contact us to complete payment
            </span>
            <span className="text-sm font-extrabold text-amber-900">
              Total Due: {formatLKR(displayedTotal)}
            </span>
          </div>
          <p className="text-[11px] text-amber-900">
            Settlement bank transfer details are not yet configured for direct display. Submit your
            request below or contact support
            {whatsappDisplay ? ` via WhatsApp (${whatsappDisplay})` : ''} to complete payment.
          </p>
        </div>
      )}

      {/* Optional Reference & Transfer Slip Upload */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
            Bank Transfer Reference (Optional)
          </label>
          <input
            type="text"
            value={bankRef}
            onChange={(e) => setBankRef(e.target.value)}
            placeholder="e.g. COMB-883421 (or attach slip)"
            className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <div>
          <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
            Upload Transfer Slip (PNG/JPG/WEBP, max 5MB)
          </label>
          <label className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:border-indigo-400 cursor-pointer">
            <span className="truncate">
              {slipFile ? slipFile.name : 'Choose bank slip screenshot...'}
            </span>
            <Upload className="h-4 w-4 text-slate-500 shrink-0" />
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>
          {slipError && <p className="mt-1 text-[11px] font-semibold text-red-600">{slipError}</p>}
        </div>
      </div>

      {submitError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-700 font-semibold flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{submitError}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
        <button
          type="button"
          disabled={createMutation.isPending}
          onClick={() => createMutation.mutate('BANK_TRANSFER')}
          className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
        >
          <Building2 className="h-4 w-4" />
          <span>
            {createMutation.isPending
              ? 'Generating Payment Code...'
              : 'Submit Bank Transfer Request'}
          </span>
        </button>

        {payHereEnabled && (
          <button
            type="button"
            disabled={createMutation.isPending}
            onClick={() => createMutation.mutate('PAYHERE')}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
          >
            <CreditCard className="h-4 w-4" />
            <span>Pay Online (PayHere)</span>
          </button>
        )}
      </div>
    </div>
  );
};
