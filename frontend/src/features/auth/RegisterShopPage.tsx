import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Sparkles,
  Store,
  Tag,
  User,
} from 'lucide-react';
import { apiClient, syncAuthMe } from '../../api/client';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
import { extractFriendlyApiError } from '../../lib/errors';
import {
  FOUNDER_COUPON_CODE,
  PRICING_PLANS,
  buildModulrWhatsAppUrl,
  calculatePlanTotals,
  formatPlanLkr,
  getPlanDisplayName,
} from '../../lib/pricing';
import { getDefaultHomeRoute, normalizeShopProfile, useAuthStore } from '../../stores/authStore';
import type {
  BillingCycle,
  PlanTier,
  PromoStatusResponse,
  RegisterShopPayload,
  ShopProfile,
  UserProfile,
} from '../../types/erp';
import { getPromoStatus } from '../marketing/promo.api';
import { createOwnerPayment, getBankDetails } from '../../api/billing';

function parsePlanParam(raw: string | null): PlanTier {
  const upper = (raw || '').toUpperCase();
  if (upper === 'STARTER' || upper === 'GROWTH' || upper === 'BUSINESS_PRO' || upper === 'TRIAL') {
    return upper;
  }
  return 'GROWTH';
}

function parseCycleParam(raw: string | null): BillingCycle {
  return (raw || '').toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
}

export const RegisterShopPage: React.FC = () => {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const initialPlan = parsePlanParam(searchParams.get('plan'));
  const initialCycle = parseCycleParam(searchParams.get('cycle'));
  const initialCoupon = (searchParams.get('coupon') || '').trim().toUpperCase();
  const initialReferral = (searchParams.get('ref') || '').trim().toUpperCase();

  const { user, shop, permissions, setAuth } = useAuthStore();
  const navigate = useNavigate();

  const [selectedPlan, setSelectedPlan] = useState<PlanTier>(initialPlan);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(initialCycle);
  const [couponCode, setCouponCode] = useState(initialCoupon);
  const [promoStatus, setPromoStatus] = useState<PromoStatusResponse | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [isCheckingPromo, setIsCheckingPromo] = useState(false);

  const [formData, setFormData] = useState<RegisterShopPayload>({
    shop_name: '',
    address: '',
    phone: '',
    username: '',
    email: '',
    password: '',
    first_name: '',
    last_name: '',
    referral_code: initialReferral,
  });

  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [agreedToLegal, setAgreedToLegal] = useState(false);
  const [legalTouched, setLegalTouched] = useState(false);

  // Step 2: Post-signup Instant Trial + Optional Bank Transfer Activation
  const [registeredShop, setRegisteredShop] = useState<ShopProfile | null>(null);
  const [registeredUserRole, setRegisteredUserRole] = useState<UserProfile['role']>('OWNER');
  const [activationPlan, setActivationPlan] = useState<Exclude<PlanTier, 'TRIAL'>>(
    initialPlan === 'TRIAL' ? 'GROWTH' : initialPlan
  );
  const [paymentRef, setPaymentRef] = useState('');
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentSavedMsg, setPaymentSavedMsg] = useState<string | null>(null);

  const { data: bankStatus } = useQuery({
    queryKey: ['public', 'bank-details'],
    queryFn: getBankDetails,
    staleTime: 60_000,
    retry: 1,
  });

  useEffect(() => {
    const codeToCheck = initialCoupon || FOUNDER_COUPON_CODE;
    let active = true;
    getPromoStatus(codeToCheck)
      .then((res) => {
        if (!active) return;
        if (initialCoupon) {
          setPromoStatus(res);
          if (!res.valid) setPromoError(res.message);
        } else if (res.valid) {
          setPromoStatus(res);
        }
      })
      .catch(() => {
        // Silent failure; manual apply still works
      });
    return () => {
      active = false;
    };
  }, [initialCoupon]);

  // If user is already logged in BEFORE registering (not in Step 2), redirect to their home
  if (user && !registeredShop) {
    const target =
      user.is_superuser && !shop
        ? '/platform-admin'
        : getDefaultHomeRoute(
            user.role,
            Boolean(user.is_superuser),
            permissions.length > 0,
            shop?.ui_mode ?? 'SIMPLE'
          );
    return <Navigate to={target} replace />;
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({
      ...prev,
      [e.target.name]: e.target.value,
    }));
  };

  const handleApplyCoupon = async (overrideCode?: string) => {
    const code = (overrideCode ?? couponCode).trim().toUpperCase();
    setPromoError(null);
    if (!code) {
      setPromoStatus(null);
      return;
    }
    setCouponCode(code);
    try {
      setIsCheckingPromo(true);
      const res = await getPromoStatus(code);
      setPromoStatus(res);
      if (!res.valid) {
        setPromoError(res.message);
      }
    } catch {
      setPromoError('Could not validate promo code.');
    } finally {
      setIsCheckingPromo(false);
    }
  };

  const appliedDiscountPct =
    couponCode.trim().toUpperCase() === promoStatus?.code && promoStatus?.valid
      ? promoStatus.discount_percent
      : 0;

  const summaryPlan: PlanTier = selectedPlan;
  const totals = calculatePlanTotals(summaryPlan, billingCycle, appliedDiscountPct);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!formData.shop_name.trim() || !formData.username.trim() || !formData.password) {
      setErrorMessage('Shop name, username, and password are required.');
      return;
    }

    if (formData.password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }

    if (!agreedToLegal) {
      setLegalTouched(true);
      setErrorMessage('Please agree to the Terms of Service and Privacy Policy to continue.');
      return;
    }

    try {
      setIsLoading(true);
      const payload: RegisterShopPayload = {
        ...formData,
        selected_plan: selectedPlan,
        billing_cycle: billingCycle,
        coupon_code: appliedDiscountPct > 0 ? couponCode.trim().toUpperCase() : '',
        referral_code: (formData.referral_code || '').trim().toUpperCase() || undefined,
      };

      const response = await apiClient.post<{
        message: string;
        tokens: { access: string };
        user: UserProfile;
        shop: ShopProfile & {
          enable_credit_module?: boolean;
          enable_whatsapp_alerts?: boolean;
        };
      }>('/auth/register/', payload);

      const { tokens, user: createdUser, shop: createdShop } = response.data;
      const normalizedShop = normalizeShopProfile({
        ...createdShop,
        enable_credit_module: createdShop.enable_credit_module ?? true,
        enable_whatsapp_alerts: createdShop.enable_whatsapp_alerts ?? false,
      });

      setRegisteredShop(normalizedShop);
      setRegisteredUserRole(createdUser.role);
      setActivationPlan(selectedPlan === 'TRIAL' ? 'GROWTH' : selectedPlan);

      setAuth(createdUser, normalizedShop, tokens.access, [], false);
      await syncAuthMe();
    } catch (err: unknown) {
      setErrorMessage(
        extractFriendlyApiError(err, 'Registration failed. Please check the provided information.')
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmPaymentAndWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registeredShop) return;
    setPaymentError(null);
    setPaymentSavedMsg(null);

    const activeCoupon = registeredShop.applied_coupon || '';
    const activeDiscount = registeredShop.discount_percent ?? 0;
    const activationTotals = calculatePlanTotals(activationPlan, billingCycle, activeDiscount);

    let trackingCode = '';
    if (paymentRef.trim()) {
      try {
        setIsSubmittingPayment(true);
        const created = await createOwnerPayment({
          plan_code: activationPlan,
          billing_period: billingCycle,
          bank_reference: paymentRef.trim(),
          coupon_code: activeCoupon || undefined,
        });
        trackingCode = created.payment.reference_code;
        await syncAuthMe();
        setPaymentSavedMsg(
          `Payment request ${trackingCode} saved! Opening WhatsApp so our team can activate your paid plan.`
        );
      } catch (err: unknown) {
        setPaymentError(extractFriendlyApiError(err, 'Failed to save payment reference.'));
        setIsSubmittingPayment(false);
        return;
      } finally {
        setIsSubmittingPayment(false);
      }
    }

    const msg = [
      `Hi Modulrlabs, I just registered on BiznezzERP and want to activate my plan:`,
      `Shop: ${registeredShop.name}`,
      trackingCode ? `Tracking Ref: ${trackingCode}` : null,
      `Requested Plan: ${getPlanDisplayName(activationPlan)} (${billingCycle === 'ANNUAL' ? 'Annual' : 'Monthly'})`,
      activeCoupon ? `Coupon: ${activeCoupon} (${activeDiscount}% OFF first 6 months)` : null,
      `Amount Payable: ${formatPlanLkr(activationTotals.discountedTotal)}`,
      paymentRef.trim() ? `Bank Reference: ${paymentRef.trim()}` : 'Bank Transfer Slip: (attaching slip here)',
    ]
      .filter(Boolean)
      .join('\n');

    window.open(
      buildModulrWhatsAppUrl(msg, bankStatus?.whatsapp_intl),
      '_blank',
      'noopener,noreferrer'
    );
  };

  const handleEnterAppNow = () => {
    const latestPerms = useAuthStore.getState().permissions;
    navigate(
      getDefaultHomeRoute(
        registeredUserRole,
        Boolean(user?.is_superuser),
        latestPerms.length > 0,
        registeredShop?.ui_mode ?? 'SIMPLE'
      ),
      { replace: true }
    );
  };

  // =========================================================================
  // STEP 2: POST-SIGNUP INSTANT TRIAL + BANK TRANSFER / WHATSAPP ACTIVATION
  // =========================================================================
  if (registeredShop) {
    const activeDiscount = registeredShop.discount_percent ?? 0;
    const activationTotals = calculatePlanTotals(activationPlan, billingCycle, activeDiscount);
    const paidPlans = PRICING_PLANS.filter((p) => p.tier !== 'TRIAL');

    return (
      <div className="min-h-screen bg-slate-50 py-10 px-4 sm:px-6 lg:px-8 flex flex-col justify-center">
        <div className="max-w-2xl w-full mx-auto space-y-6">
          <div className="rounded-2xl border border-emerald-200 bg-white p-6 sm:p-8 shadow-lg space-y-6">
            <div className="text-center space-y-2">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
                {registeredShop.applied_coupon
                  ? 'Your 14-Day Free Trial & 50% Founder Discount Are Locked In!'
                  : 'Your 14-Day Free Trial Is Active!'}
              </h1>
              <p className="text-sm text-slate-600">
                Welcome, <strong>{registeredShop.name}</strong>! Full Growth features are unlocked
                for 14 days with zero payment required today.
              </p>
              {registeredShop.applied_coupon && (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-purple-100 border border-purple-200 px-3.5 py-1 text-xs font-bold text-purple-800">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    Coupon {registeredShop.applied_coupon} locked ({registeredShop.discount_percent}%
                    OFF for your first 6 months)
                  </span>
                </div>
              )}
            </div>

            {/* Option 2 Primary CTA: Start Immediately */}
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-indigo-950">
                  Ready to start billing right away?
                </p>
                <p className="text-xs text-indigo-800">
                  Jump straight into your POS &amp; Inventory dashboard on your 14-day free trial.
                </p>
              </div>
              <button
                type="button"
                onClick={handleEnterAppNow}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 shrink-0 cursor-pointer"
              >
                <span>Start Using POS Now (14-Day Free Trial)</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>

            {/* Option 1: Optional Immediate Bank Transfer Activation */}
            <form
              onSubmit={handleConfirmPaymentAndWhatsApp}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 space-y-4 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Or Activate Paid Plan Now via Bank Transfer / WhatsApp
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {bankStatus?.configured
                      ? `Transfer below and send your slip${
                          bankStatus.whatsapp_display ? ` to ${bankStatus.whatsapp_display}` : ''
                        } for same-day activation.`
                      : 'Contact us to complete payment and activate your paid plan.'}
                  </p>
                </div>
                <span className="text-sm font-extrabold text-indigo-700 shrink-0">
                  {formatPlanLkr(activationTotals.discountedTotal)}
                </span>
              </div>

              {paymentError && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-700 font-semibold">
                  {paymentError}
                </div>
              )}
              {paymentSavedMsg && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 font-semibold">
                  {paymentSavedMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                    Plan to Activate
                  </label>
                  <select
                    value={activationPlan}
                    onChange={(e) =>
                      setActivationPlan(e.target.value as Exclude<PlanTier, 'TRIAL'>)
                    }
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
                  >
                    {paidPlans.map((p) => (
                      <option key={p.tier} value={p.tier}>
                        {p.name}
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
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
                  >
                    <option value="MONTHLY">Monthly</option>
                    <option value="ANNUAL">Annual (2 Months Free)</option>
                  </select>
                </div>
              </div>

              {bankStatus?.configured && bankStatus.bank_details ? (
                <div className="rounded-lg border border-slate-200 bg-white p-3.5 grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                  <div>
                    <span className="block font-bold text-slate-400">Bank</span>
                    <span className="font-semibold text-slate-800">
                      <Building2 className="inline h-3.5 w-3.5 mr-1 text-indigo-600" />
                      {bankStatus.bank_details.bank_name}
                    </span>
                  </div>
                  <div>
                    <span className="block font-bold text-slate-400">Branch</span>
                    <span className="font-semibold text-slate-800">
                      {bankStatus.bank_details.branch}
                    </span>
                  </div>
                  <div>
                    <span className="block font-bold text-slate-400">Account Name</span>
                    <span className="font-semibold text-slate-800">
                      {bankStatus.bank_details.account_name}
                    </span>
                  </div>
                  <div>
                    <span className="block font-bold text-slate-400">Account Number</span>
                    <span className="font-mono font-bold text-slate-900">
                      {bankStatus.bank_details.account_number}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs font-semibold text-amber-900">
                  Contact us to complete payment
                  {bankStatus?.whatsapp_display ? ` via WhatsApp (${bankStatus.whatsapp_display})` : ''}.
                </div>
              )}

              <div>
                <label className="block font-bold uppercase tracking-wider text-slate-600 mb-1">
                  Bank Slip / Transfer Reference (Optional)
                </label>
                <input
                  type="text"
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder="e.g. COMBANK-2026-4412 (or leave blank & send photo on WhatsApp)"
                  className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmittingPayment}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                <MessageCircle className="h-4 w-4" />
                <span>
                  {isSubmittingPayment
                    ? 'Saving...'
                    : bankStatus?.whatsapp_display
                    ? `Confirm & Send Slip on WhatsApp (${bankStatus.whatsapp_display})`
                    : 'Confirm & Contact Us on WhatsApp'}
                </span>
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // STEP 1: SPLIT-SCREEN PLAN CHECKOUT & STORE REGISTRATION
  // =========================================================================
  return (
    <div className="min-h-screen bg-slate-50 py-8 sm:py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center gap-1.5 text-xs sm:text-sm font-bold text-slate-600 hover:text-indigo-600"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Pricing</span>
          </Link>

          <div className="flex items-center gap-2.5">
            <LanguageSwitcher compact />
            <Link
              to="/login"
              className="inline-flex min-h-[44px] items-center text-xs sm:text-sm font-bold text-indigo-600 hover:text-indigo-700"
            >
              {t('auth.signInLink')}
            </Link>
          </div>
        </div>

        <div className="text-center max-w-2xl mx-auto">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-200">
            <Store className="h-7 w-7" />
          </div>
          <h1 className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
            {t('auth.registerTitle')}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            {t('auth.registerSubtitle')}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT: Store & Owner Account Form */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-200/90 bg-white p-6 sm:p-8 shadow-sm">
            {errorMessage && (
              <div className="mb-6 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50/90 p-4 text-sm text-red-700">
                <AlertCircle className="h-5 w-5 shrink-0 text-red-500 mt-0.5" />
                <div className="leading-relaxed">{errorMessage}</div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-6">
              {/* Plan Selection */}
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-700 border-b border-indigo-100 pb-1.5 mb-3">
                  1. Plan &amp; Billing Preference
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Selected Plan
                    </label>
                    <select
                      value={selectedPlan}
                      onChange={(e) => setSelectedPlan(e.target.value as PlanTier)}
                      className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                    >
                      <option value="TRIAL">Free Trial Only (Rs. 0 / 14 Days)</option>
                      <option value="STARTER">Starter Plan (Rs. 1,490/mo)</option>
                      <option value="GROWTH">Growth Plan (Rs. 3,490/mo — Popular)</option>
                      <option value="BUSINESS_PRO">Business Pro (Rs. 7,990/mo)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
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
                </div>
              </div>

              {/* Store Information Section */}
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-700 border-b border-indigo-100 pb-1.5 mb-3">
                  2. Store Information
                </h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Store / Shop Name *
                    </label>
                    <div className="relative rounded-xl shadow-2xs">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                        <Store className="h-4 w-4" />
                      </div>
                      <input
                        name="shop_name"
                        type="text"
                        required
                        value={formData.shop_name}
                        onChange={handleChange}
                        placeholder="e.g. City Supermarket"
                        className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-10 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      WhatsApp / Phone Number
                    </label>
                    <div className="relative rounded-xl shadow-2xs">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                        <Phone className="h-4 w-4" />
                      </div>
                      <input
                        name="phone"
                        type="text"
                        value={formData.phone}
                        onChange={handleChange}
                        placeholder="e.g. 0771234567"
                        className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-10 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Store Address
                    </label>
                    <div className="relative rounded-xl shadow-2xs">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                        <MapPin className="h-4 w-4" />
                      </div>
                      <input
                        name="address"
                        type="text"
                        value={formData.address}
                        onChange={handleChange}
                        placeholder="e.g. 123 Galle Road, Colombo"
                        className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-10 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Referral Code (Optional — Both Shops Earn +30 Free Days)
                    </label>
                    <input
                      name="referral_code"
                      type="text"
                      maxLength={16}
                      value={formData.referral_code || ''}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          referral_code: e.target.value.toUpperCase(),
                        }))
                      }
                      placeholder="e.g. ML8K4P2Q"
                      className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                    />
                  </div>
                </div>
              </div>

              {/* Owner Credentials Section */}
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-700 border-b border-indigo-100 pb-1.5 mb-3">
                  3. Owner Account Details
                </h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      First Name
                    </label>
                    <input
                      name="first_name"
                      type="text"
                      value={formData.first_name}
                      onChange={handleChange}
                      placeholder="Amal"
                      className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Last Name
                    </label>
                    <input
                      name="last_name"
                      type="text"
                      value={formData.last_name}
                      onChange={handleChange}
                      placeholder="Perera"
                      className="block w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Username *
                    </label>
                    <div className="relative rounded-xl shadow-2xs">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                        <User className="h-4 w-4" />
                      </div>
                      <input
                        name="username"
                        type="text"
                        required
                        value={formData.username}
                        onChange={handleChange}
                        placeholder="e.g. amal_owner"
                        className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-10 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Email Address
                    </label>
                    <div className="relative rounded-xl shadow-2xs">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                        <Mail className="h-4 w-4" />
                      </div>
                      <input
                        name="email"
                        type="email"
                        value={formData.email}
                        onChange={handleChange}
                        placeholder="amal@example.lk"
                        className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-10 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Password * (Min. 8 characters)
                    </label>
                    <div className="relative rounded-xl shadow-2xs">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                        <Lock className="h-4 w-4" />
                      </div>
                      <input
                        name="password"
                        type="password"
                        required
                        minLength={8}
                        value={formData.password}
                        onChange={handleChange}
                        placeholder="••••••••"
                        className="block w-full min-h-[44px] rounded-xl border border-slate-300 pl-10 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="agree-legal"
                  className="inline-flex min-h-[44px] items-start gap-2.5 text-xs sm:text-sm text-slate-700 cursor-pointer py-1"
                >
                  <input
                    id="agree-legal"
                    type="checkbox"
                    required
                    checked={agreedToLegal}
                    aria-invalid={legalTouched && !agreedToLegal ? 'true' : 'false'}
                    aria-describedby={legalTouched && !agreedToLegal ? 'legal-agree-error' : undefined}
                    onChange={(e) => {
                      setAgreedToLegal(e.target.checked);
                      setLegalTouched(true);
                    }}
                    onInvalid={() => setLegalTouched(true)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-indigo-600 focus-visible:outline-2 focus-visible:outline-indigo-600 focus-visible:outline-offset-2 cursor-pointer"
                  />
                  <span className="leading-relaxed">
                    I agree to the{' '}
                    <Link
                      to="/terms"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-bold text-indigo-600 hover:underline"
                    >
                      Terms
                    </Link>{' '}
                    and{' '}
                    <Link
                      to="/privacy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-bold text-indigo-600 hover:underline"
                    >
                      Privacy Policy
                    </Link>
                    <span aria-hidden="true" className="text-red-600 font-bold">
                      {' '}
                      *
                    </span>
                  </span>
                </label>

                {legalTouched && !agreedToLegal && (
                  <p
                    id="legal-agree-error"
                    className="flex items-center gap-1.5 text-xs font-semibold text-red-600 pl-6"
                  >
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>You must agree to the Terms and Privacy Policy to continue.</span>
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm sm:text-base font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <span>
                  {isLoading
                    ? 'Creating Store & Locking Trial...'
                    : 'Activate 14-Day Free Trial Now'}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </div>

          {/* RIGHT: Order Summary & Promo Coupon Box */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5 lg:sticky lg:top-6">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">Plan &amp; Trial Summary</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Zero payment gateway required — full access starts immediately.
              </p>
            </div>

            {/* Coupon Code Input */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Promo / Founder Code
                </label>
                {promoStatus?.valid && !appliedDiscountPct && (
                  <button
                    type="button"
                    onClick={() => void handleApplyCoupon(FOUNDER_COUPON_CODE)}
                    className="text-[11px] font-bold text-purple-700 hover:text-purple-900 underline cursor-pointer"
                  >
                    Apply {FOUNDER_COUPON_CODE} (50% Off)
                  </button>
                )}
              </div>

              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Tag className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                    placeholder="FOUNDER50"
                    className="block w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs sm:text-sm font-mono uppercase font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleApplyCoupon()}
                  disabled={isCheckingPromo}
                  className="min-h-[44px] rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  {isCheckingPromo ? '...' : 'Apply'}
                </button>
              </div>

              {promoError && <p className="text-xs font-semibold text-red-600">{promoError}</p>}
              {appliedDiscountPct > 0 && promoStatus && (
                <div className="flex items-center gap-1.5 text-xs font-bold text-purple-800">
                  <Sparkles className="h-4 w-4 text-purple-600 shrink-0" />
                  <span>
                    {promoStatus.code}: {promoStatus.discount_percent}% OFF first{' '}
                    {promoStatus.duration_months} months ({promoStatus.spots_remaining} spots left!)
                  </span>
                </div>
              )}
            </div>

            {/* Line Item Breakdown */}
            <div className="space-y-3 text-xs sm:text-sm border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between text-slate-600">
                <span>Selected Plan</span>
                <span className="font-bold text-slate-900">
                  {getPlanDisplayName(selectedPlan)} (
                  {billingCycle === 'ANNUAL' ? 'Annual' : 'Monthly'})
                </span>
              </div>

              {selectedPlan !== 'TRIAL' && (
                <div className="flex items-center justify-between text-slate-600">
                  <span>Regular Price</span>
                  <span className="font-semibold text-slate-800">
                    {formatPlanLkr(totals.regularTotal)}{' '}
                    {billingCycle === 'ANNUAL' ? '/ yr' : '/ mo'}
                  </span>
                </div>
              )}

              {selectedPlan !== 'TRIAL' && appliedDiscountPct > 0 && (
                <div className="flex items-center justify-between text-purple-700 font-semibold">
                  <span>50% OFF (First 6 Months)</span>
                  <span>- {formatPlanLkr(totals.savingsAmount)}</span>
                </div>
              )}

              <div className="border-t border-slate-200 pt-3 flex items-center justify-between">
                <div>
                  <span className="block text-sm font-extrabold text-slate-900">Due Today</span>
                  <span className="block text-[11px] text-emerald-700 font-semibold">
                    14-Day Free Trial Starts Immediately
                  </span>
                </div>
                <span className="text-2xl font-extrabold text-emerald-700">Rs. 0.00</span>
              </div>

              {selectedPlan !== 'TRIAL' && (
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-600">
                    {appliedDiscountPct > 0
                      ? 'Discounted Rate After Trial (6 mos):'
                      : 'Rate After 14-Day Trial:'}
                  </span>
                  <span className="font-extrabold text-slate-900">
                    {formatPlanLkr(totals.discountedTotal)}{' '}
                    {billingCycle === 'ANNUAL' ? '/ yr' : '/ mo'}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
