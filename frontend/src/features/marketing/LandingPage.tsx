import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  Layers,
  Menu,
  MessageCircle,
  PackageCheck,
  Printer,
  ShieldCheck,
  Sparkles,
  Store,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { getBankDetails } from '../../api/billing';
import {
  FOUNDER_COUPON_CODE,
  PAYG_ADDONS,
  PRICING_PLANS,
  buildModulrWhatsAppUrl,
  calculatePlanTotals,
  formatPlanLkr,
} from '../../lib/pricing';
import { getDefaultHomeRoute, useAuthStore } from '../../stores/authStore';
import type { BillingCycle, PlanTier } from '../../types/erp';
import { getPromoStatus } from './promo.api';

const FEATURES = [
  {
    icon: Printer,
    title: 'Barcode POS & 58mm/80mm Thermal Print',
    description:
      'Plug in any USB or Bluetooth barcode scanner and print clean black-on-white thermal bills in under a second.',
    accent: 'bg-indigo-50 text-indigo-600',
  },
  {
    icon: MessageCircle,
    title: 'Direct WhatsApp Digital Receipts',
    description:
      'Enter an optional 07X mobile number at checkout and send itemized LKR receipts straight to customer WhatsApp for free.',
    accent: 'bg-emerald-50 text-emerald-600',
  },
  {
    icon: Clock,
    title: '24/7 Multi-Cashier Register Shifts',
    description:
      'Back-to-back shift handovers with opening float, cash drawer payout deductions, variance checks, and printable Z-Reports.',
    accent: 'bg-amber-50 text-amber-700',
  },
  {
    icon: CreditCard,
    title: 'Customer Credit & PD Cheque Ledger',
    description:
      'Track customer credit balances, partial settlements, and 7-day post-dated cheque alerts with 1-tap WhatsApp reminders.',
    accent: 'bg-purple-50 text-purple-700',
  },
  {
    icon: PackageCheck,
    title: 'FEFO Batch & Expiry Tracking',
    description:
      'Log batch numbers and expiry dates on GRNs, catch expiring stock early, and auto-deduct earliest-expiring items first at POS.',
    accent: 'bg-teal-50 text-teal-700',
  },
  {
    icon: TrendingUp,
    title: 'Operating Expenses & True Net Profit',
    description:
      'Log shop rent, CEB bills, salaries, and till petty cash to see true Net Profit alongside Gross Profit and COGS.',
    accent: 'bg-rose-50 text-rose-600',
  },
];

const FAQS = [
  {
    q: 'Do I need a credit or debit card to start the 14-day free trial?',
    a: 'No card is required. Sign up in 60 seconds with your shop name and phone number, start billing immediately, and pay via Sri Lankan bank transfer or WhatsApp verification only when you decide to activate.',
  },
  {
    q: 'How does the FOUNDER50 50% OFF offer work?',
    a: 'The first 50 Sri Lankan businesses to claim FOUNDER50 lock in 50% OFF their monthly rate for the first 6 months after their 14-day free trial. After 6 months, standard published LKR pricing applies.',
  },
  {
    q: 'What happens when my 14-day trial ends if I have not paid yet?',
    a: 'We never delete your products, customers, or invoices. Your account simply switches to non-destructive read-only mode so you can still view reports and export CSVs until you confirm bank transfer activation.',
  },
  {
    q: 'Will it work with my existing thermal printer and barcode scanner?',
    a: 'Yes! Any standard 80mm or 58mm thermal printer and USB/Bluetooth HID keyboard-wedge barcode scanner works directly from Chrome or Edge on Windows, Android tablets, and laptops.',
  },
  {
    q: 'Can I add extra cashiers or get catalog import help without jumping plans?',
    a: 'Yes! With our Pay-As-You-Go add-ons, you can add extra staff seats for Rs. 400/mo anytime, or request one-time white-glove Excel catalog import & thermal hardware setup for Rs. 3,500.',
  },
];

export const LandingPage: React.FC = () => {
  const { user, shop, permissions } = useAuthStore();
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('MONTHLY');
  const [founderToggleManual, setFounderToggleManual] = useState<boolean | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  const { data: promo } = useQuery({
    queryKey: ['public', 'promo-status', FOUNDER_COUPON_CODE],
    queryFn: () => getPromoStatus(FOUNDER_COUPON_CODE),
    staleTime: 60_000,
    retry: 1,
  });

  const { data: bankStatus } = useQuery({
    queryKey: ['public', 'bank-details'],
    queryFn: getBankDetails,
    staleTime: 60_000,
    retry: 1,
  });

  const promoAvailable = promo ? promo.valid : true;
  const spotsRemaining = promo?.spots_remaining ?? 50;
  const maxRedemptions = promo?.max_redemptions ?? 50;
  const showFounderPrice = founderToggleManual ?? promoAvailable;
  const activeDiscountPct = showFounderPrice && promoAvailable ? 50 : 0;

  const isLoggedIn = Boolean(user);
  const dashboardRoute =
    user?.is_superuser && !shop
      ? '/platform-admin'
      : getDefaultHomeRoute(user?.role, Boolean(user?.is_superuser), permissions.length > 0);
  const dashboardLabel =
    user?.is_superuser && !shop ? 'Platform Control' : 'Go to Dashboard';

  const buildPlanRegisterUrl = (tier: PlanTier): string => {
    const params = new URLSearchParams();
    params.set('plan', tier);
    params.set('cycle', billingCycle);
    if (showFounderPrice && promoAvailable) {
      params.set('coupon', FOUNDER_COUPON_CODE);
    }
    return `/register?${params.toString()}`;
  };

  const heroWhatsAppUrl = buildModulrWhatsAppUrl(
    "Hi Modulrlabs, I'd like to claim the FOUNDER50 offer for BiznezzERP.",
    bankStatus?.whatsapp_intl
  );
  const paygWhatsAppUrl = buildModulrWhatsAppUrl(
    'Hi Modulrlabs, I want to ask about Pay-As-You-Go add-ons (extra staff / catalog import / hardware setup) for BiznezzERP.',
    bankStatus?.whatsapp_intl
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
      {/* 1. Top Founders Launch Urgency Bar */}
      <div className="bg-gradient-to-r from-indigo-700 via-indigo-600 to-purple-700 text-white px-4 py-2.5 text-center text-xs sm:text-sm font-medium">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5">
          {promoAvailable ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <span>
                  🚀 <strong>FOUNDERS LAUNCH OFFER:</strong> 50% OFF for your first 6 months with
                  code{' '}
                  <code className="rounded bg-white/20 px-1.5 py-0.5 font-mono font-bold">
                    FOUNDER50
                  </code>{' '}
                  — Only <strong>{spotsRemaining}</strong> of {maxRedemptions} spots left!
                </span>
              </span>
              <Link
                to={`/register?plan=GROWTH&cycle=${billingCycle}&coupon=${FOUNDER_COUPON_CODE}`}
                className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-xs font-bold text-indigo-700 shadow-xs hover:bg-indigo-50 transition-colors"
              >
                <span>Claim 50% Off</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </>
          ) : (
            <span>
              🎉 All {maxRedemptions} Founders Launch Offer spots have been claimed — Start your
              14-day free trial anytime!
            </span>
          )}
        </div>
      </div>

      {/* 2. Sticky Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-200">
              <Store className="h-5 w-5" />
            </div>
            <div>
              <span className="block text-sm font-extrabold tracking-tight text-slate-900">
                Modulr ERP
              </span>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-indigo-600">
                BiznezzERP Cloud POS
              </span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-semibold text-slate-600">
            <a href="#features" className="hover:text-indigo-600 transition-colors">
              Features
            </a>
            <a href="#pricing" className="hover:text-indigo-600 transition-colors">
              Pricing
            </a>
            <a href="#payg" className="hover:text-indigo-600 transition-colors">
              Pay-As-You-Go
            </a>
            <a href="#faq" className="hover:text-indigo-600 transition-colors">
              FAQ
            </a>
          </nav>

          <div className="hidden md:flex items-center gap-2.5">
            {isLoggedIn ? (
              <Link
                to={dashboardRoute}
                className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 transition-colors"
              >
                <span>{dashboardLabel}</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="min-h-[44px] inline-flex items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  Login
                </Link>
                <Link
                  to={buildPlanRegisterUrl('GROWTH')}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 transition-colors"
                >
                  <span>Start Free Trial</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            className="md:hidden inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-100 bg-white px-4 py-4 space-y-2 shadow-lg">
            <a
              href="#features"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Features
            </a>
            <a
              href="#pricing"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Pricing
            </a>
            <a
              href="#payg"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Pay-As-You-Go Add-ons
            </a>
            <a
              href="#faq"
              onClick={() => setMobileMenuOpen(false)}
              className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              FAQ
            </a>
            <div className="pt-2 border-t border-slate-100 flex flex-col gap-2">
              {isLoggedIn ? (
                <Link
                  to={dashboardRoute}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white"
                >
                  <span>{dashboardLabel}</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <>
                  <Link
                    to="/login"
                    className="min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700"
                  >
                    Login
                  </Link>
                  <Link
                    to={buildPlanRegisterUrl('GROWTH')}
                    className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white"
                  >
                    <span>Start 14-Day Free Trial</span>
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      {/* 3. Hero Section */}
      <section className="relative overflow-hidden bg-gradient-to-b from-white via-indigo-50/30 to-slate-50 pt-12 pb-16 sm:pt-16 sm:pb-24">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-6 space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3.5 py-1.5 text-xs font-bold text-indigo-700">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Built for Sri Lankan Retail, Pharmacies, Hardware &amp; Groceries</span>
            </div>

            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-900 leading-tight">
              Cloud POS &amp; True Net Profit ERP from{' '}
              <span className="text-indigo-600">Rs. 25 / day</span>
            </h1>

            <p className="text-base sm:text-lg text-slate-600 leading-relaxed">
              Stop guessing your daily cash drawer balance or real profit. Bill customers fast
              with barcode scanners, send instant WhatsApp receipts, track FEFO expiry dates, and
              watch every rupee of Gross &amp; Net Profit live.
            </p>

            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              <Link
                to={buildPlanRegisterUrl('GROWTH')}
                className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm sm:text-base font-bold text-white shadow-lg shadow-indigo-200 hover:bg-indigo-700 transition-all"
              >
                <span>Start 14-Day Free Trial + Lock 50% Off</span>
                <ArrowRight className="h-4 w-4 shrink-0" />
              </Link>

              <a
                href={heroWhatsAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-3 text-sm sm:text-base font-bold text-emerald-800 hover:bg-emerald-100 transition-colors"
              >
                <MessageCircle className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Chat on WhatsApp</span>
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-2 text-xs font-semibold text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                No credit card required
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                58mm / 80mm thermal ready
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                LKR &amp; Colombo TZ native
              </span>
            </div>
          </div>

          {/* Right: Interactive ERP / POS Preview Card */}
          <div className="lg:col-span-6">
            <div className="rounded-2xl border border-slate-200/90 bg-white p-5 sm:p-6 shadow-xl shadow-slate-200/60 space-y-5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center">
                    <BarChart3 className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      Live Store Snapshot
                    </p>
                    <p className="text-sm font-bold text-slate-900">
                      Colombo Super Mart • Counter #1
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  Shift Open (Kasun)
                </span>
              </div>

              {/* Mini KPI Row */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl bg-slate-50 p-3 border border-slate-100">
                  <span className="block text-[10px] font-bold uppercase text-slate-500">
                    Today Sales
                  </span>
                  <span className="mt-1 block text-sm sm:text-base font-extrabold text-slate-900">
                    Rs. 142,850
                  </span>
                </div>
                <div className="rounded-xl bg-emerald-50/70 p-3 border border-emerald-100">
                  <span className="block text-[10px] font-bold uppercase text-emerald-700">
                    True Net Profit
                  </span>
                  <span className="mt-1 block text-sm sm:text-base font-extrabold text-emerald-700">
                    Rs. 28,420
                  </span>
                </div>
                <div className="rounded-xl bg-indigo-50/70 p-3 border border-indigo-100">
                  <span className="block text-[10px] font-bold uppercase text-indigo-700">
                    Z-Report Variance
                  </span>
                  <span className="mt-1 block text-sm sm:text-base font-extrabold text-indigo-700">
                    Rs. 0.00
                  </span>
                </div>
              </div>

              {/* Feature Highlights inside preview */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-slate-200/80 p-3.5 flex items-start gap-3">
                  <div className="rounded-lg bg-emerald-100 p-2 text-emerald-700 shrink-0">
                    <MessageCircle className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="font-bold text-slate-900">WhatsApp Receipt Sent</p>
                    <p className="text-slate-500 mt-0.5">
                      INV-0482 sent directly to 077 451 2290 (Rs. 4,250.00)
                    </p>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200/80 p-3.5 flex items-start gap-3">
                  <div className="rounded-lg bg-amber-100 p-2 text-amber-800 shrink-0">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="font-bold text-slate-900">FEFO Batch Protection</p>
                    <p className="text-slate-500 mt-0.5">
                      Auto-deducted earliest batch expiring in 18 days first
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Core Features Grid (6 Cards) */}
      <section id="features" className="py-16 sm:py-20 bg-white border-y border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mx-auto text-center mb-12">
            <span className="text-xs font-bold uppercase tracking-wider text-indigo-600">
              Everything Your Shop Needs
            </span>
            <h2 className="mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              Built for Real Counter Speed &amp; Financial Control
            </h2>
            <p className="mt-3 text-sm sm:text-base text-slate-600">
              Every module is engineered around how Sri Lankan retail stores, pharmacies, and
              distributors actually run day to day.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
            {FEATURES.map((feat) => {
              const Icon = feat.icon;
              return (
                <div
                  key={feat.title}
                  className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs hover:shadow-md transition-shadow"
                >
                  <div
                    className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${feat.accent}`}
                  >
                    <Icon className="h-5 w-5" />
                  </div>
                  <h3 className="mt-4 text-base font-bold text-slate-900">{feat.title}</h3>
                  <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                    {feat.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 5. 4-Tier Pricing Section */}
      <section id="pricing" className="py-16 sm:py-24 bg-slate-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-3xl mx-auto text-center space-y-4 mb-10">
            <span className="text-xs font-bold uppercase tracking-wider text-indigo-600">
              Transparent Sri Lankan LKR Pricing
            </span>
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
              Simple Plans That Scale With Your Store
            </h2>
            <p className="text-sm sm:text-base text-slate-600">
              Start free for 14 days with zero payment gateway friction. Lock in{' '}
              <strong>50% OFF for 6 months</strong> before all 50 Founder spots fill up.
            </p>

            {/* Controls: Billing Cycle + Founder 50% Off Toggle */}
            <div className="pt-3 flex flex-col sm:flex-row items-center justify-center gap-4">
              <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
                <button
                  type="button"
                  onClick={() => setBillingCycle('MONTHLY')}
                  className={`min-h-[44px] rounded-lg px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                    billingCycle === 'MONTHLY'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('ANNUAL')}
                  className={`min-h-[44px] inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                    billingCycle === 'ANNUAL'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Annual</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                      billingCycle === 'ANNUAL'
                        ? 'bg-emerald-400 text-slate-900'
                        : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    2 Months FREE (-17%)
                  </span>
                </button>
              </div>

              {promoAvailable && (
                <label className="min-h-[44px] inline-flex items-center gap-2.5 rounded-xl border border-purple-200 bg-purple-50 px-4 py-2 text-xs sm:text-sm font-bold text-purple-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showFounderPrice}
                    onChange={(e) => setFounderToggleManual(e.target.checked)}
                    className="h-4 w-4 rounded border-purple-300 text-purple-600 focus:ring-purple-600"
                  />
                  <span>
                    Show 50% Off Founder Price (<code className="font-mono">FOUNDER50</code>)
                  </span>
                </label>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6 items-stretch">
            {PRICING_PLANS.map((plan) => {
              const totals = calculatePlanTotals(plan.tier, billingCycle, activeDiscountPct);
              const isTrial = plan.tier === 'TRIAL';
              const isPopular = Boolean(plan.isPopular);
              const displayMonthlyRate =
                activeDiscountPct > 0 ? plan.founderMonthlyPrice : plan.monthlyPrice;

              return (
                <div
                  key={plan.tier}
                  className={`relative flex flex-col rounded-2xl p-6 transition-all ${
                    isPopular
                      ? 'border-2 border-indigo-600 bg-white shadow-xl shadow-indigo-100'
                      : 'border border-slate-200 bg-white shadow-sm'
                  }`}
                >
                  {isPopular && (
                    <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 rounded-full bg-indigo-600 px-3.5 py-1 text-[11px] font-extrabold uppercase tracking-wider text-white shadow-sm">
                      Most Popular
                    </span>
                  )}

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-lg font-extrabold text-slate-900">{plan.name}</h3>
                      {!isTrial && activeDiscountPct > 0 && (
                        <span className="rounded-full bg-purple-100 border border-purple-200 px-2.5 py-0.5 text-[10px] font-extrabold text-purple-800">
                          50% OFF 6 MO
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 min-h-[32px]">{plan.tagline}</p>

                    <div className="mt-5 pb-5 border-b border-slate-100">
                      {isTrial ? (
                        <div>
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-3xl font-extrabold text-slate-900">Rs. 0</span>
                            <span className="text-xs font-semibold text-slate-500">/ 14 Days</span>
                          </div>
                          <p className="mt-1 text-xs font-semibold text-emerald-700">
                            Full Growth features unlocked
                          </p>
                        </div>
                      ) : billingCycle === 'MONTHLY' ? (
                        <div>
                          {activeDiscountPct > 0 && (
                            <span className="block text-xs font-semibold text-slate-400 line-through">
                              {formatPlanLkr(plan.monthlyPrice)} / mo
                            </span>
                          )}
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-3xl font-extrabold text-slate-900">
                              {formatPlanLkr(displayMonthlyRate)}
                            </span>
                            <span className="text-xs font-semibold text-slate-500">/ mo</span>
                          </div>
                          {activeDiscountPct > 0 ? (
                            <p className="mt-1 text-xs font-semibold text-purple-700">
                              First 6 months {plan.dailyNote ? `• ${plan.dailyNote}` : ''}
                            </p>
                          ) : (
                            <p className="mt-1 text-xs text-slate-500">
                              Or {formatPlanLkr(plan.annualPrice)} / yr (2 months free)
                            </p>
                          )}
                        </div>
                      ) : (
                        <div>
                          {activeDiscountPct > 0 && (
                            <span className="block text-xs font-semibold text-slate-400 line-through">
                              {formatPlanLkr(plan.annualPrice)} / yr
                            </span>
                          )}
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-3xl font-extrabold text-slate-900">
                              {formatPlanLkr(totals.discountedTotal)}
                            </span>
                            <span className="text-xs font-semibold text-slate-500">/ yr</span>
                          </div>
                          <p className="mt-1 text-xs font-semibold text-emerald-700">
                            {activeDiscountPct > 0
                              ? `${formatPlanLkr(plan.founderMonthlyPrice)}/mo for first 6 mos + 2 mos free`
                              : '2 months FREE compared to monthly'}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  <ul className="mt-5 flex-1 space-y-2.5 text-xs text-slate-700">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-6 pt-2">
                    <Link
                      to={buildPlanRegisterUrl(plan.tier)}
                      className={`min-h-[44px] w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition-colors ${
                        isPopular
                          ? 'bg-indigo-600 text-white shadow-sm hover:bg-indigo-700'
                          : 'border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                      }`}
                    >
                      <span>{plan.ctaLabel}</span>
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. Pay-As-You-Go (PAYG) & Modular Add-Ons */}
      <section id="payg" className="py-16 sm:py-20 bg-white border-y border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 mb-10">
            <div className="max-w-2xl">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600">
                <Layers className="h-4 w-4" />
                <span>Pay-As-You-Go Add-Ons</span>
              </div>
              <h2 className="mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
                Only Pay for Extra Capacity When You Need It
              </h2>
              <p className="mt-2 text-sm sm:text-base text-slate-600">
                Add extra staff seats or white-glove data import &amp; hardware onboarding to any
                Starter, Growth, or Business Pro plan.
              </p>
            </div>

            <a
              href={paygWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-emerald-700 transition-colors shrink-0"
            >
              <MessageCircle className="h-4 w-4" />
              <span>Ask About Custom / PAYG Add-Ons on WhatsApp</span>
            </a>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 max-w-4xl mx-auto gap-5">
            {PAYG_ADDONS.map((addon) => (
              <div
                key={addon.id}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-5 flex flex-col justify-between"
              >
                <div>
                  <h3 className="text-sm font-bold text-slate-900">{addon.name}</h3>
                  <p className="mt-2 text-2xl font-extrabold text-indigo-700">
                    {addon.priceLabel}
                  </p>
                  <p className="text-xs font-semibold text-slate-500">{addon.cadence}</p>
                  <p className="mt-3 text-xs text-slate-600 leading-relaxed">
                    {addon.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 7. FAQ Section */}
      <section id="faq" className="py-16 sm:py-20 bg-slate-50">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-10">
            <span className="text-xs font-bold uppercase tracking-wider text-indigo-600">
              Frequently Asked Questions
            </span>
            <h2 className="mt-2 text-2xl sm:text-3xl font-extrabold text-slate-900">
              Everything Sri Lankan Merchants Ask Us
            </h2>
          </div>

          <div className="space-y-3">
            {FAQS.map((item, idx) => {
              const isOpen = openFaqIndex === idx;
              return (
                <div
                  key={item.q}
                  className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xs"
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                    className="w-full min-h-[52px] flex items-center justify-between gap-4 px-5 py-4 text-left text-sm font-bold text-slate-900 hover:bg-slate-50/70 cursor-pointer"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`h-4 w-4 text-slate-400 shrink-0 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-sm text-slate-600 leading-relaxed border-t border-slate-100 pt-3">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 8. Footer */}
      <footer className="bg-slate-900 text-slate-300 py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2.5 text-white">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600">
                <Store className="h-4 w-4" />
              </div>
              <span className="text-base font-extrabold tracking-tight">
                Modulr ERP (BiznezzERP)
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Multi-Tenant Cloud POS, Inventory &amp; True Net Profit ERP built by Modulrlabs for Sri
              Lanka.
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
              <Link
                to="/terms"
                className="inline-flex min-h-[44px] items-center text-slate-300 hover:text-white underline underline-offset-4"
              >
                Terms of Service / සේවා කොන්දේසි
              </Link>
              <Link
                to="/privacy"
                className="inline-flex min-h-[44px] items-center text-slate-300 hover:text-white underline underline-offset-4"
              >
                Privacy Policy / පෞද්ගලිකත්ව ප්‍රතිපත්තිය
              </Link>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
            <a
              href={heroWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600/20 border border-emerald-500/40 px-4 py-2 text-emerald-300 hover:bg-emerald-600/30"
            >
              <MessageCircle className="h-4 w-4" />
              <span>
                {bankStatus?.whatsapp_display
                  ? `WhatsApp Support: ${bankStatus.whatsapp_display}`
                  : 'Contact WhatsApp Support'}
              </span>
            </a>
            <Link
              to="/login"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-700 px-4 py-2 text-slate-200 hover:bg-slate-800"
            >
              Store Login
            </Link>
            <Link
              to={buildPlanRegisterUrl('GROWTH')}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-white hover:bg-indigo-500"
            >
              <Users className="h-4 w-4" />
              <span>Start Free Trial</span>
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
};
