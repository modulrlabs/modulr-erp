import React, { useState } from 'react';
import axios from 'axios';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  MessageCircle,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { syncAuthMe } from '../../api/client';
import {
  FOUNDER_COUPON_CODE,
  MODULR_BANK_DETAILS,
  MODULR_WHATSAPP_DISPLAY,
  PRICING_PLANS,
  buildModulrWhatsAppUrl,
  calculatePlanTotals,
  formatPlanLkr,
  getPlanDisplayName,
} from '../../lib/pricing';
import { useAuthStore } from '../../stores/authStore';
import type { BillingCycle, PlanTier, PromoStatusResponse } from '../../types/erp';
import { getPromoStatus, submitSubscriptionPayment } from '../marketing/promo.api';

interface UpgradePlanModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialPlan?: Exclude<PlanTier, 'TRIAL'>;
  initialCycle?: BillingCycle;
  onSubmitted?: () => void;
}

export const UpgradePlanModal: React.FC<UpgradePlanModalProps> = ({
  isOpen,
  onClose,
  initialPlan,
  initialCycle,
  onSubmitted,
}) => {
  const shop = useAuthStore((s) => s.shop);

  const paidPlans = PRICING_PLANS.filter((p) => p.tier !== 'TRIAL');
  const defaultPlan: Exclude<PlanTier, 'TRIAL'> =
    initialPlan ||
    (shop?.requested_plan && shop.requested_plan !== 'TRIAL'
      ? (shop.requested_plan as Exclude<PlanTier, 'TRIAL'>)
      : shop?.plan_tier && shop.plan_tier !== 'TRIAL'
      ? (shop.plan_tier as Exclude<PlanTier, 'TRIAL'>)
      : 'GROWTH');

  const [selectedPlan, setSelectedPlan] = useState<Exclude<PlanTier, 'TRIAL'>>(defaultPlan);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(
    initialCycle || shop?.billing_cycle || 'MONTHLY'
  );
  const [couponInput, setCouponInput] = useState(shop?.applied_coupon || '');
  const [promoCheck, setPromoCheck] = useState<PromoStatusResponse | null>(null);
  const [paymentRef, setPaymentRef] = useState(shop?.payment_reference || '');
  const [isCheckingPromo, setIsCheckingPromo] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!isOpen || !shop) return null;

  const activeDiscountPct =
    shop.applied_coupon && (shop.discount_percent ?? 0) > 0
      ? shop.discount_percent ?? 0
      : promoCheck?.valid
      ? promoCheck.discount_percent
      : 0;
  const activeCouponCode = shop.applied_coupon || (promoCheck?.valid ? promoCheck.code : '');

  const totals = calculatePlanTotals(selectedPlan, billingCycle, activeDiscountPct);

  const handleCheckCoupon = async () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    setErrorMsg(null);
    try {
      setIsCheckingPromo(true);
      const res = await getPromoStatus(code);
      setPromoCheck(res);
      if (!res.valid) {
        setErrorMsg(res.message);
      }
    } catch {
      setErrorMsg('Unable to verify promo code right now.');
    } finally {
      setIsCheckingPromo(false);
    }
  };

  const handleConfirmAndWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!paymentRef.trim()) {
      setErrorMsg('Please enter your bank slip or transfer reference number.');
      return;
    }

    try {
      setIsSubmitting(true);
      await submitSubscriptionPayment({
        requested_plan: selectedPlan,
        billing_cycle: billingCycle,
        payment_reference: paymentRef.trim(),
        coupon_code: activeCouponCode || undefined,
      });
      await syncAuthMe();
      setSuccessMsg(
        'Payment reference recorded! Opening WhatsApp so our team can verify and activate your plan.'
      );
      onSubmitted?.();

      const waMessage = [
        `Hi Modulrlabs, I've transferred payment for BiznezzERP:`,
        `Shop: ${shop.name}`,
        `Plan: ${getPlanDisplayName(selectedPlan)} (${billingCycle === 'ANNUAL' ? 'Annual - 2 Months Free' : 'Monthly'})`,
        activeCouponCode ? `Coupon: ${activeCouponCode} (${activeDiscountPct}% OFF first 6 months)` : null,
        `Amount Transferred: ${formatPlanLkr(totals.discountedTotal)}`,
        `Bank Reference: ${paymentRef.trim()}`,
      ]
        .filter(Boolean)
        .join('\n');

      window.open(buildModulrWhatsAppUrl(waMessage), '_blank', 'noopener,noreferrer');
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as Record<string, string | string[]> | undefined;
        if (resp) {
          const firstKey = Object.keys(resp)[0];
          const val = resp[firstKey];
          setErrorMsg(Array.isArray(val) ? val[0] : String(val));
          return;
        }
      }
      setErrorMsg('Failed to record payment reference. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-plan-modal-title"
        className="w-full max-w-xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 id="upgrade-plan-modal-title" className="text-base font-bold text-slate-900">
              Activate / Upgrade Plan via Bank Transfer
            </h2>
            <p className="text-xs text-slate-500">
              Instant manual activation via Bank Transfer + WhatsApp ({MODULR_WHATSAPP_DISPLAY})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleConfirmAndWhatsApp} className="p-5 space-y-4 text-xs">
          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-700 font-semibold flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 font-semibold flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Plan & Cycle Selection */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                Select Plan
              </label>
              <select
                value={selectedPlan}
                onChange={(e) => setSelectedPlan(e.target.value as Exclude<PlanTier, 'TRIAL'>)}
                className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
              >
                {paidPlans.map((p) => (
                  <option key={p.tier} value={p.tier}>
                    {p.name} ({formatPlanLkr(p.monthlyPrice)}/mo)
                  </option>
                ))}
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
                <option value="ANNUAL">Annual (2 Months FREE)</option>
              </select>
            </div>
          </div>

          {/* Coupon Input (if not already locked in on the shop) */}
          {!shop.applied_coupon ? (
            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                Promo Coupon (Optional)
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Tag className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    placeholder={`Try ${FOUNDER_COUPON_CODE}`}
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm font-mono uppercase text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleCheckCoupon()}
                  disabled={isCheckingPromo}
                  className="min-h-[44px] rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  {isCheckingPromo ? 'Checking...' : 'Apply'}
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-purple-200 bg-purple-50 px-3.5 py-2.5 flex items-center justify-between text-purple-900">
              <span className="inline-flex items-center gap-1.5 font-bold">
                <Sparkles className="h-4 w-4 text-purple-600" />
                <span>
                  Founder Offer Locked: <code>{shop.applied_coupon}</code> ({shop.discount_percent}%
                  OFF for 6 months)
                </span>
              </span>
            </div>
          )}

          {/* Bank Details & Calculated Payable */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <span className="inline-flex items-center gap-1.5 font-bold text-slate-700">
                <Building2 className="h-4 w-4 text-indigo-600" />
                <span>Bank Transfer Account Details</span>
              </span>
              <span className="text-sm font-extrabold text-indigo-700">
                Payable: {formatPlanLkr(totals.discountedTotal)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
              <div>
                <span className="block font-bold text-slate-500">Bank</span>
                <span>{MODULR_BANK_DETAILS.bankName}</span>
              </div>
              <div>
                <span className="block font-bold text-slate-500">Branch</span>
                <span>{MODULR_BANK_DETAILS.branch}</span>
              </div>
              <div>
                <span className="block font-bold text-slate-500">Account Name</span>
                <span>{MODULR_BANK_DETAILS.accountName}</span>
              </div>
              <div>
                <span className="block font-bold text-slate-500">Account No</span>
                <span className="font-mono font-bold text-slate-800">
                  {MODULR_BANK_DETAILS.accountNumber}
                </span>
              </div>
            </div>
          </div>

          {/* Bank Slip Reference */}
          <div>
            <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
              Bank Slip / Transfer Reference *
            </label>
            <input
              type="text"
              required
              value={paymentRef}
              onChange={(e) => setPaymentRef(e.target.value)}
              placeholder="e.g. COMBANK-2026-88412 or CEFT Reference"
              className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2 font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              <MessageCircle className="h-4 w-4" />
              <span>
                {isSubmitting
                  ? 'Saving Reference...'
                  : `Confirm & Send Slip on WhatsApp (${MODULR_WHATSAPP_DISPLAY})`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
