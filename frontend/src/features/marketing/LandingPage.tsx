import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  Check,
  Menu,
  MessageCircle,
  Phone,
  Mail,
  X,
} from 'lucide-react';
import { getBankDetails } from '../../api/billing';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';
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

const SUPPORT_EMAIL = 'support@nextrolabs.com';

export const LandingPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user, shop, permissions } = useAuthStore();

  const [billingCycle, setBillingCycle] = useState<BillingCycle>('MONTHLY');
  const [applyFounderPromo, setApplyFounderPromo] = useState<boolean>(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  const { data: promoStatus } = useQuery({
    queryKey: ['public-promo-status', FOUNDER_COUPON_CODE],
    queryFn: () => getPromoStatus(FOUNDER_COUPON_CODE),
    staleTime: 60_000,
    retry: 1,
  });

  const { data: bankStatus } = useQuery({
    queryKey: ['public-bank-details'],
    queryFn: getBankDetails,
    staleTime: 300_000,
    retry: 1,
  });

  const isPromoExhausted = promoStatus ? !promoStatus.valid || promoStatus.spots_remaining <= 0 : false;
  const effectiveFounderApplied = applyFounderPromo && !isPromoExhausted;
  const activeDiscountPercent = effectiveFounderApplied ? promoStatus?.discount_percent ?? 50 : 0;

  const whatsappDisplay = bankStatus?.whatsapp_display?.trim() || '074 208 4292';
  const whatsappIntl = bankStatus?.whatsapp_intl?.trim() || '94742084292';

  const loggedInHome = useMemo(() => {
    if (!user) return null;
    return getDefaultHomeRoute(
      user.role,
      Boolean(user.is_superuser),
      permissions.length > 0,
      shop?.ui_mode
    );
  }, [user, shop?.ui_mode, permissions.length]);

  const demoWhatsAppUrl = useMemo(
    () => buildModulrWhatsAppUrl(t('landing.hero.demoMessage'), whatsappIntl),
    [t, whatsappIntl]
  );

  const paygWhatsAppUrl = useMemo(
    () => buildModulrWhatsAppUrl(t('landing.pricing.paygMessage'), whatsappIntl),
    [t, whatsappIntl]
  );

  const handleSelectPlan = (tier: PlanTier) => {
    const params = new URLSearchParams();
    params.set('plan', tier);
    params.set('cycle', billingCycle);
    if (tier !== 'TRIAL' && effectiveFounderApplied) {
      params.set('coupon', FOUNDER_COUPON_CODE);
    }
    navigate(`/register?${params.toString()}`);
  };

  const handleClaimPromo = () => {
    setApplyFounderPromo(true);
    setMobileMenuOpen(false);
    const pricingEl = document.getElementById('pricing');
    pricingEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const storeTypes = [
    t('landing.who.grocery'),
    t('landing.who.hardware'),
    t('landing.who.pharmacy'),
    t('landing.who.textile'),
    t('landing.who.wholesale'),
    t('landing.who.spareParts'),
  ];

  const faqItems = [
    { q: t('landing.faq.q1'), a: t('landing.faq.a1') },
    { q: t('landing.faq.q2'), a: t('landing.faq.a2') },
    { q: t('landing.faq.q3'), a: t('landing.faq.a3') },
    { q: t('landing.faq.q4'), a: t('landing.faq.a4') },
    { q: t('landing.faq.q5'), a: t('landing.faq.a5') },
  ];

  const spotsRemaining = promoStatus?.spots_remaining ?? 50;
  const maxRedemptions = promoStatus?.max_redemptions ?? 50;

  return (
    <div className="min-h-screen bg-white text-slate-900 antialiased overflow-x-hidden">
      {/* Top Announcement Strip (Flat, no gradients) */}
      <div className="bg-slate-900 text-slate-100 border-b border-slate-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
          {isPromoExhausted ? (
            <p className="text-slate-300">{t('landing.promo.claimedOut')}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-white">{t('landing.promo.badge')}:</span>
              <span className="text-slate-200">{t('landing.promo.offerText')}</span>
              <span className="font-medium text-blue-300 tabular-nums">
                ({t('landing.promo.spotsLeft', { count: spotsRemaining, max: maxRedemptions })})
              </span>
            </div>
          )}
          {!isPromoExhausted && (
            <button
              type="button"
              onClick={handleClaimPromo}
              className="text-xs font-semibold text-white underline underline-offset-4 hover:text-blue-200 cursor-pointer py-1"
            >
              {t('landing.promo.claimCta')}
            </button>
          )}
        </div>
      </div>

      {/* Clean Sticky Navbar */}
      <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          {/* Brand */}
          <Link to="/" className="flex items-center gap-2.5 shrink-0 min-h-[44px]">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-blue-700 text-white font-bold text-sm tracking-tight">
              M
            </span>
            <span className="flex flex-col leading-none">
              <span className="text-base font-bold tracking-tight text-slate-900">Modulr ERP</span>
              <span className="text-[11px] font-medium text-slate-500 mt-0.5">
                {t('landing.nav.byCompany')}
              </span>
            </span>
          </Link>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#features" className="hover:text-slate-900 transition-colors py-2">
              {t('landing.nav.features')}
            </a>
            <a href="#pricing" className="hover:text-slate-900 transition-colors py-2">
              {t('landing.nav.pricing')}
            </a>
            <a href="#faq" className="hover:text-slate-900 transition-colors py-2">
              {t('landing.nav.faq')}
            </a>
          </nav>

          {/* Right Controls */}
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="hidden sm:block">
              <LanguageSwitcher compact />
            </div>

            {loggedInHome ? (
              <Link
                to={loggedInHome}
                className="inline-flex items-center justify-center min-h-[44px] rounded-md bg-blue-700 hover:bg-blue-800 px-4 text-sm font-semibold text-white transition-colors"
              >
                {user?.is_superuser && !shop
                  ? t('landing.nav.goToAdmin')
                  : t('landing.nav.goToDashboard')}
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="hidden sm:inline-flex items-center justify-center min-h-[44px] px-3 text-sm font-medium text-slate-700 hover:text-slate-900 transition-colors"
                >
                  {t('landing.nav.login')}
                </Link>
                <Link
                  to="/register?plan=TRIAL"
                  className="hidden sm:inline-flex items-center justify-center min-h-[44px] rounded-md bg-blue-700 hover:bg-blue-800 px-4 text-sm font-semibold text-white transition-colors"
                >
                  {t('landing.nav.startTrial')}
                </Link>
              </>
            )}

            {/* Mobile Drawer Trigger */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={t('landing.nav.menuLabel')}
              aria-expanded={mobileMenuOpen}
              className="md:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200 bg-white px-4 py-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <LanguageSwitcher compact />
            </div>
            <div className="flex flex-col space-y-1">
              <a
                href="#features"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] flex items-center text-sm font-medium text-slate-700 hover:text-slate-900"
              >
                {t('landing.nav.features')}
              </a>
              <a
                href="#pricing"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] flex items-center text-sm font-medium text-slate-700 hover:text-slate-900"
              >
                {t('landing.nav.pricing')}
              </a>
              <a
                href="#faq"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] flex items-center text-sm font-medium text-slate-700 hover:text-slate-900"
              >
                {t('landing.nav.faq')}
              </a>
            </div>
            {!loggedInHome && (
              <div className="pt-2 flex flex-col gap-2 border-t border-slate-100">
                <Link
                  to="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex items-center justify-center min-h-[44px] rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-900"
                >
                  {t('landing.nav.login')}
                </Link>
                <Link
                  to="/register?plan=TRIAL"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex items-center justify-center min-h-[44px] rounded-md bg-blue-700 hover:bg-blue-800 px-4 text-sm font-semibold text-white"
                >
                  {t('landing.nav.startTrial')}
                </Link>
              </div>
            )}
          </div>
        )}
      </header>

      <main>
        {/* Hero Section */}
        <section className="bg-white py-12 sm:py-16 lg:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Left Copy */}
            <div className="lg:col-span-6 min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                {t('landing.hero.eyebrow')}
              </p>
              <h1 className="mt-3 text-[clamp(1.85rem,3.6vw,3rem)] font-bold leading-[1.2] [&:where(:lang(si))]:leading-[1.38] [&:where(:lang(ta))]:leading-[1.32] tracking-tight text-slate-900 text-balance">
                {t('landing.hero.headline')}
              </h1>
              <p className="mt-4 text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                {t('landing.hero.subtitle')}
              </p>

              <div className="mt-7 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <Link
                  to={loggedInHome || '/register?plan=TRIAL'}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-md bg-blue-700 hover:bg-blue-800 px-5 py-3 text-sm font-semibold text-white transition-colors"
                >
                  <span>
                    {loggedInHome ? t('landing.nav.goToDashboard') : t('landing.hero.primaryCta')}
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </Link>
                <a
                  href={demoWhatsAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-5 py-3 text-sm font-semibold text-slate-900 transition-colors"
                >
                  <MessageCircle className="h-4 w-4 text-emerald-700 shrink-0" />
                  <span>{t('landing.hero.secondaryCta')}</span>
                </a>
              </div>

              <p className="mt-4 text-xs text-slate-500">{t('landing.hero.footnote')}</p>
            </div>

            {/* Right Framed Product Preview Mockup */}
            <div className="lg:col-span-6 min-w-0">
              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                {/* Browser Chrome */}
                <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-200">
                  <div className="flex items-center gap-1.5" aria-hidden="true">
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                  </div>
                  <span className="text-xs font-medium text-slate-500 tabular-nums">
                    app.modulrerp.lk/pos
                  </span>
                  <span className="text-[11px] font-medium text-emerald-700">
                    {t('landing.hero.previewSyncStatus')}
                  </span>
                </div>

                {/* Inner Counter Header */}
                <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-white">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {t('landing.hero.previewCounter')}
                    </span>
                    <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      {t('landing.hero.previewShiftOpen')}
                    </span>
                  </div>
                  <span className="text-xs font-medium text-slate-500 tabular-nums">
                    {t('landing.hero.previewBillCode')}
                  </span>
                </div>

                {/* 3 KPI Strip */}
                <div className="grid grid-cols-3 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/70">
                  <div className="p-3 sm:p-4 min-w-0">
                    <p className="text-[11px] font-medium text-slate-500 truncate">
                      {t('landing.hero.previewSalesLabel')}
                    </p>
                    <p className="mt-1 text-sm sm:text-base font-bold text-slate-900 tabular-nums">
                      Rs. 84,250.00
                    </p>
                  </div>
                  <div className="p-3 sm:p-4 min-w-0">
                    <p className="text-[11px] font-medium text-slate-500 truncate">
                      {t('landing.hero.previewProfitLabel')}
                    </p>
                    <p className="mt-1 text-sm sm:text-base font-bold text-emerald-700 tabular-nums">
                      Rs. 16,420.00
                    </p>
                  </div>
                  <div className="p-3 sm:p-4 min-w-0">
                    <p className="text-[11px] font-medium text-slate-500 truncate">
                      {t('landing.hero.previewCreditLabel')}
                    </p>
                    <p className="mt-1 text-sm sm:text-base font-bold text-slate-900 tabular-nums">
                      Rs. 12,500.00
                    </p>
                  </div>
                </div>

                {/* Active Bill Lines */}
                <div className="p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2.5">
                    {t('landing.hero.previewBillTitle')}
                  </p>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-2 font-medium">{t('landing.hero.previewColItem')}</th>
                          <th className="py-2 px-2 font-medium text-right whitespace-nowrap">
                            {t('landing.hero.previewColQty')}
                          </th>
                          <th className="py-2 pl-2 font-medium text-right whitespace-nowrap">
                            {t('landing.hero.previewColAmount')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-800">
                        <tr>
                          <td className="py-2.5 pr-2 font-medium">
                            {t('landing.hero.previewItem1Name')}
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-600 tabular-nums whitespace-nowrap">
                            {t('landing.hero.previewItem1Qty')}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-semibold tabular-nums whitespace-nowrap">
                            Rs. 2,300.00
                          </td>
                        </tr>
                        <tr>
                          <td className="py-2.5 pr-2 font-medium">
                            {t('landing.hero.previewItem2Name')}
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-600 tabular-nums whitespace-nowrap">
                            {t('landing.hero.previewItem2Qty')}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-semibold tabular-nums whitespace-nowrap">
                            Rs. 3,150.00
                          </td>
                        </tr>
                        <tr>
                          <td className="py-2.5 pr-2 font-medium">
                            {t('landing.hero.previewItem3Name')}
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-600 tabular-nums whitespace-nowrap">
                            {t('landing.hero.previewItem3Qty')}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-semibold tabular-nums whitespace-nowrap">
                            Rs. 5,450.00
                          </td>
                        </tr>
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-slate-200">
                          <td colSpan={2} className="pt-3 pr-2 font-semibold text-slate-900">
                            {t('landing.hero.previewTotalLabel')}
                          </td>
                          <td className="pt-3 pl-2 text-right text-base font-bold text-blue-700 tabular-nums whitespace-nowrap">
                            Rs. 10,900.00
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>

                {/* Quiet Footer Bar */}
                <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 text-xs text-slate-600">
                  {t('landing.hero.previewFooterNote')}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Who It's For Strip */}
        <section className="bg-slate-50 border-y border-slate-200 py-6">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 shrink-0">
              {t('landing.who.label')}
            </p>
            <ul className="grid grid-cols-2 sm:grid-cols-3 md:flex md:flex-wrap items-center gap-x-6 gap-y-2 text-sm font-medium text-slate-700">
              {storeTypes.map((store) => (
                <li key={store} className="flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-slate-400 shrink-0" aria-hidden="true" />
                  <span>{store}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Features Section (Alternating 2-Column Editorial Rows) */}
        <section id="features" className="bg-white py-14 sm:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="max-w-2xl mb-12 sm:mb-16">
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                {t('landing.features.eyebrow')}
              </p>
              <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                {t('landing.features.title')}
              </h2>
              <p className="mt-3 text-base text-slate-600 leading-relaxed">
                {t('landing.features.subtitle')}
              </p>
            </div>

            <div className="space-y-14 sm:space-y-20">
              {/* Row 1: Fast Billing & Offline POS */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
                <div className="lg:col-span-6 min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {t('landing.features.posTag')}
                  </p>
                  <h3 className="mt-2 text-xl sm:text-2xl font-bold text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                    {t('landing.features.posTitle')}
                  </h3>
                  <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                    {t('landing.features.posDesc')}
                  </p>
                  <ul className="mt-5 space-y-2.5 text-sm text-slate-700">
                    {[
                      t('landing.features.posBullet1'),
                      t('landing.features.posBullet2'),
                      t('landing.features.posBullet3'),
                    ].map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <Check className="h-4 w-4 text-blue-700 shrink-0 mt-1" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="lg:col-span-6 min-w-0">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                      <span className="text-sm font-semibold text-slate-900">
                        {t('landing.features.posMockTitle')}
                      </span>
                      <span className="text-xs text-slate-500">{t('landing.features.posMockSub')}</span>
                    </div>
                    <div className="mt-3 overflow-x-auto bg-white border border-slate-200 rounded-md">
                      <table className="w-full text-left text-xs sm:text-sm border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                            <th className="py-2 px-3 font-medium">
                              {t('landing.features.posMockHeaderBill')}
                            </th>
                            <th className="py-2 px-3 font-medium">
                              {t('landing.features.posMockHeaderMode')}
                            </th>
                            <th className="py-2 px-3 font-medium text-right">
                              {t('landing.hero.previewColAmount')}
                            </th>
                            <th className="py-2 px-3 font-medium text-right">
                              {t('landing.features.posMockHeaderStatus')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          <tr>
                            <td className="py-2.5 px-3 font-medium tabular-nums">INV-10482</td>
                            <td className="py-2.5 px-3 text-slate-600">Cash (80mm)</td>
                            <td className="py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                              Rs. 4,850.00
                            </td>
                            <td className="py-2.5 px-3 text-right text-emerald-700 font-medium whitespace-nowrap">
                              {t('landing.features.posMockStatusSynced')}
                            </td>
                          </tr>
                          <tr>
                            <td className="py-2.5 px-3 font-medium tabular-nums">INV-10483</td>
                            <td className="py-2.5 px-3 text-slate-600">LankaQR</td>
                            <td className="py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                              Rs. 1,920.00
                            </td>
                            <td className="py-2.5 px-3 text-right text-emerald-700 font-medium whitespace-nowrap">
                              {t('landing.features.posMockStatusSynced')}
                            </td>
                          </tr>
                          <tr>
                            <td className="py-2.5 px-3 font-medium tabular-nums">DEV01-0004</td>
                            <td className="py-2.5 px-3 text-slate-600">Cash</td>
                            <td className="py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                              Rs. 3,100.00
                            </td>
                            <td className="py-2.5 px-3 text-right text-blue-700 font-medium whitespace-nowrap">
                              {t('landing.features.posMockStatusQueued')}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>

              {/* Row 2: Stock, Batch & Expiry Control */}
              <div className="pt-12 border-t border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
                <div className="lg:col-span-6 order-2 lg:order-1 min-w-0">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                      <span className="text-sm font-semibold text-slate-900">
                        {t('landing.features.stockMockTitle')}
                      </span>
                      <span className="text-xs text-slate-500">{t('landing.features.stockMockSub')}</span>
                    </div>
                    <div className="mt-3 space-y-2.5">
                      <div className="rounded-md border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            Fresh Yoghurt Cup · <span className="tabular-nums">BATCH-26A</span>
                          </p>
                          <p className="text-xs text-amber-700 font-medium mt-0.5">
                            {t('landing.features.stockMockWarn')}
                          </p>
                        </div>
                        <span className="text-xs font-semibold text-slate-700 tabular-nums">
                          18 / 50 pcs
                        </span>
                      </div>

                      <div className="rounded-md border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            Fresh Yoghurt Cup · <span className="tabular-nums">BATCH-26B</span>
                          </p>
                          <p className="text-xs text-emerald-700 font-medium mt-0.5">
                            {t('landing.features.stockMockOk')}
                          </p>
                        </div>
                        <span className="text-xs font-semibold text-slate-700 tabular-nums">
                          48 / 48 pcs
                        </span>
                      </div>

                      <div className="rounded-md border border-amber-200 bg-amber-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-amber-900">
                            {t('landing.features.stockMockTag')} · EAN-13 <span className="tabular-nums">2000104002819</span>
                          </p>
                          <p className="text-xs text-amber-800 mt-0.5 tabular-nums">Rs. 450.00 → Rs. 480.00</p>
                        </div>
                        <span className="text-xs font-semibold text-amber-900 underline underline-offset-2">
                          {t('landing.features.stockMockReprint')}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-6 order-1 lg:order-2 min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {t('landing.features.stockTag')}
                  </p>
                  <h3 className="mt-2 text-xl sm:text-2xl font-bold text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                    {t('landing.features.stockTitle')}
                  </h3>
                  <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                    {t('landing.features.stockDesc')}
                  </p>
                  <ul className="mt-5 space-y-2.5 text-sm text-slate-700">
                    {[
                      t('landing.features.stockBullet1'),
                      t('landing.features.stockBullet2'),
                      t('landing.features.stockBullet3'),
                    ].map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <Check className="h-4 w-4 text-blue-700 shrink-0 mt-1" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Row 3: Customer Credit (ණය) & PD Cheques */}
              <div className="pt-12 border-t border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
                <div className="lg:col-span-6 min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {t('landing.features.creditTag')}
                  </p>
                  <h3 className="mt-2 text-xl sm:text-2xl font-bold text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                    {t('landing.features.creditTitle')}
                  </h3>
                  <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                    {t('landing.features.creditDesc')}
                  </p>
                  <ul className="mt-5 space-y-2.5 text-sm text-slate-700">
                    {[
                      t('landing.features.creditBullet1'),
                      t('landing.features.creditBullet2'),
                      t('landing.features.creditBullet3'),
                    ].map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <Check className="h-4 w-4 text-blue-700 shrink-0 mt-1" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="lg:col-span-6 min-w-0">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                      <span className="text-sm font-semibold text-slate-900">
                        {t('landing.features.creditMockTitle')}
                      </span>
                      <span className="text-xs text-slate-500">{t('landing.features.creditMockSub')}</span>
                    </div>
                    <div className="mt-3 divide-y divide-slate-200 rounded-md border border-slate-200 bg-white">
                      <div className="p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            K. Perera Hardware
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {t('landing.features.creditMockDueCustomer')}
                          </p>
                        </div>
                        <span className="text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          Rs. 18,400.00
                        </span>
                      </div>
                      <div className="p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            BOC Cheque <span className="tabular-nums">#441920</span>
                          </p>
                          <p className="text-xs text-amber-700 font-medium mt-0.5">
                            {t('landing.features.creditMockChequeDue')}
                          </p>
                        </div>
                        <span className="text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          Rs. 25,000.00
                        </span>
                      </div>
                      <div className="p-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            Lanka Distributors · <span className="tabular-nums">SP-0014</span>
                          </p>
                          <p className="text-xs text-emerald-700 font-medium mt-0.5">
                            {t('landing.features.creditMockSupplierPay')}
                          </p>
                        </div>
                        <span className="text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          Rs. 64,000.00
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Row 4: Daily Profit & Expenses */}
              <div className="pt-12 border-t border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
                <div className="lg:col-span-6 order-2 lg:order-1 min-w-0">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                      <span className="text-sm font-semibold text-slate-900">
                        {t('landing.features.profitMockTitle')}
                      </span>
                      <span className="text-xs text-slate-500">{t('landing.features.profitMockSub')}</span>
                    </div>
                    <div className="mt-3 rounded-md border border-slate-200 bg-white divide-y divide-slate-100 text-sm">
                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <span className="text-slate-600">{t('landing.features.profitMockSales')}</span>
                        <span className="font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          Rs. 142,800.00
                        </span>
                      </div>
                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <span className="text-slate-600">{t('landing.features.profitMockCogs')}</span>
                        <span className="font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                          - Rs. 109,450.00
                        </span>
                      </div>
                      <div className="px-4 py-3 flex items-center justify-between gap-2">
                        <span className="text-slate-600">{t('landing.features.profitMockExpenses')}</span>
                        <span className="font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                          - Rs. 6,200.00
                        </span>
                      </div>
                      <div className="px-4 py-3.5 bg-slate-50 flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900">
                          {t('landing.features.profitMockNet')}
                        </span>
                        <span className="text-base font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                          Rs. 27,150.00
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-6 order-1 lg:order-2 min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {t('landing.features.profitTag')}
                  </p>
                  <h3 className="mt-2 text-xl sm:text-2xl font-bold text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                    {t('landing.features.profitTitle')}
                  </h3>
                  <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                    {t('landing.features.profitDesc')}
                  </p>
                  <ul className="mt-5 space-y-2.5 text-sm text-slate-700">
                    {[
                      t('landing.features.profitBullet1'),
                      t('landing.features.profitBullet2'),
                      t('landing.features.profitBullet3'),
                    ].map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <Check className="h-4 w-4 text-blue-700 shrink-0 mt-1" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Pricing Section */}
        <section id="pricing" className="bg-slate-50 border-t border-slate-200 py-14 sm:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                {t('landing.pricing.eyebrow')}
              </p>
              <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                {t('landing.pricing.title')}
              </h2>
              <p className="mt-3 text-base text-slate-600">{t('landing.pricing.subtitle')}</p>
            </div>

            {/* Clean Cycle & FOUNDER50 Controls */}
            <div className="mt-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-8 border-b border-slate-200">
              <div className="inline-flex self-start rounded-md border border-slate-300 bg-white p-1">
                <button
                  type="button"
                  onClick={() => setBillingCycle('MONTHLY')}
                  className={`min-h-[40px] px-4 rounded text-sm font-semibold transition-colors cursor-pointer ${
                    billingCycle === 'MONTHLY'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t('landing.pricing.monthly')}
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('ANNUAL')}
                  className={`min-h-[40px] inline-flex items-center gap-2 px-4 rounded text-sm font-semibold transition-colors cursor-pointer ${
                    billingCycle === 'ANNUAL'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>{t('landing.pricing.annual')}</span>
                  <span
                    className={`text-xs font-medium ${
                      billingCycle === 'ANNUAL' ? 'text-blue-200' : 'text-blue-700'
                    }`}
                  >
                    ({t('landing.pricing.annualBadge')})
                  </span>
                </button>
              </div>

              {!isPromoExhausted ? (
                <label className="inline-flex items-center gap-3 min-h-[44px] px-3.5 py-2 rounded-md border border-slate-300 bg-white cursor-pointer self-start sm:self-auto">
                  <input
                    type="checkbox"
                    checked={applyFounderPromo}
                    onChange={(e) => setApplyFounderPromo(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span className="text-sm text-slate-800">
                    <strong className="font-semibold">{t('landing.pricing.founderToggleTitle')}</strong>{' '}
                    <span className="text-slate-500">
                      — {t('landing.pricing.founderToggleHint')} (
                      <span className="tabular-nums">
                        {t('landing.promo.spotsLeft', {
                          count: spotsRemaining,
                          max: maxRedemptions,
                        })}
                      </span>
                      )
                    </span>
                  </span>
                </label>
              ) : (
                <p className="text-xs font-medium text-slate-500">
                  {t('landing.pricing.founderExhausted')}
                </p>
              )}
            </div>

            {/* 4 Side-by-Side Pricing Cards */}
            <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 items-stretch">
              {PRICING_PLANS.map((plan) => {
                const isTrial = plan.tier === 'TRIAL';
                const isRecommended = Boolean(plan.isPopular);
                const totals = calculatePlanTotals(
                  plan.tier,
                  billingCycle,
                  isTrial ? 0 : activeDiscountPercent
                );

                const displayMonthly =
                  !isTrial && effectiveFounderApplied
                    ? totals.monthlyEquivalentDiscounted
                    : plan.monthlyPrice;

                const regularMonthlyEquivalent =
                  billingCycle === 'ANNUAL' ? Math.round(plan.annualPrice / 12) : plan.monthlyPrice;

                return (
                  <div
                    key={plan.tier}
                    className={`flex flex-col rounded-lg bg-white p-6 ${
                      isRecommended
                        ? 'border-2 border-blue-700'
                        : 'border border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-h-[20px]">
                      <h3 className="text-lg font-bold text-slate-900">{plan.name}</h3>
                      {isRecommended && (
                        <span className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                          {t('landing.pricing.recommended')}
                        </span>
                      )}
                    </div>

                    <p className="mt-1.5 text-sm text-slate-600">{plan.tagline}</p>

                    <div className="mt-5 pb-5 border-b border-slate-200">
                      {isTrial ? (
                        <div>
                          <p className="text-3xl font-bold text-slate-900 tabular-nums">
                            {t('landing.pricing.freeLabel')}
                          </p>
                          <p className="mt-1 text-xs text-slate-500">{plan.dailyNote}</p>
                        </div>
                      ) : (
                        <div>
                          <div className="flex items-baseline gap-1.5 flex-wrap">
                            <span className="text-3xl font-bold text-slate-900 tabular-nums">
                              {formatPlanLkr(displayMonthly)}
                            </span>
                            <span className="text-sm text-slate-500">
                              {t('landing.pricing.perMonth')}
                            </span>
                          </div>

                          {(effectiveFounderApplied || billingCycle === 'ANNUAL') && (
                            <p className="mt-1 text-xs text-slate-500 tabular-nums">
                              <span className="line-through text-slate-400 mr-1.5">
                                {formatPlanLkr(regularMonthlyEquivalent)}
                              </span>
                              {effectiveFounderApplied
                                ? t('landing.pricing.founderRateNote')
                                : `${t('landing.pricing.billedAnnually')}: ${formatPlanLkr(totals.discountedTotal)}`}
                            </p>
                          )}

                          {billingCycle === 'ANNUAL' && (
                            <p className="mt-1 text-xs font-medium text-emerald-700 tabular-nums">
                              {t('landing.pricing.billedAnnually')}: {formatPlanLkr(totals.discountedTotal)}{' '}
                              ({t('landing.pricing.savePrefix')} {formatPlanLkr(totals.savingsAmount)})
                            </p>
                          )}

                          {plan.dailyNote && !effectiveFounderApplied && billingCycle === 'MONTHLY' && (
                            <p className="mt-1 text-xs text-slate-500 tabular-nums">{plan.dailyNote}</p>
                          )}
                        </div>
                      )}
                    </div>

                    <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500 tabular-nums">
                      {t('landing.pricing.staffLimit', { count: plan.staffLimit })}
                    </p>

                    <ul className="mt-3 space-y-2.5 text-sm text-slate-700 flex-1">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <Check className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>

                    <button
                      type="button"
                      onClick={() => handleSelectPlan(plan.tier)}
                      className={`mt-6 w-full min-h-[44px] rounded-md px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                        isRecommended
                          ? 'bg-blue-700 hover:bg-blue-800 text-white'
                          : 'border border-slate-300 bg-white hover:bg-slate-50 text-slate-900'
                      }`}
                    >
                      {isTrial ? t('landing.pricing.startTrialCta') : t('landing.pricing.selectPlanCta')}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Optional Add-Ons Bar (PAYG_ADDONS) */}
            <div className="mt-8 rounded-lg border border-slate-200 bg-white p-5 sm:p-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-base font-bold text-slate-900">{t('landing.pricing.paygTitle')}</h3>
                  <p className="text-sm text-slate-600 mt-0.5">{t('landing.pricing.paygSubtitle')}</p>
                </div>
                <a
                  href={paygWhatsAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-4 text-sm font-semibold text-slate-900 transition-colors self-start md:self-auto"
                >
                  <MessageCircle className="h-4 w-4 text-emerald-700" />
                  <span>{t('landing.pricing.paygCta')}</span>
                </a>
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                {PAYG_ADDONS.map((addon) => (
                  <div
                    key={addon.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 p-4"
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{addon.name}</p>
                      <p className="text-xs text-slate-600 mt-0.5">{addon.description}</p>
                    </div>
                    <div className="sm:text-right shrink-0">
                      <p className="text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        {addon.priceLabel}
                      </p>
                      <p className="text-[11px] text-slate-500">{addon.cadence}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Native Accessible FAQ Accordion */}
        <section id="faq" className="bg-white border-t border-slate-200 py-14 sm:py-20">
          <div className="max-w-3xl mx-auto px-4 sm:px-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                {t('landing.faq.eyebrow')}
              </p>
              <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 [&:where(:lang(si))]:leading-[1.4]">
                {t('landing.faq.title')}
              </h2>
              <p className="mt-2 text-base text-slate-600">{t('landing.faq.subtitle')}</p>
            </div>

            <div className="mt-8 border-t border-slate-200 divide-y divide-slate-200 landing-faq">
              {faqItems.map((item) => (
                <details key={item.q} className="group py-4">
                  <summary className="min-h-[44px] flex items-center justify-between gap-4 text-left text-sm sm:text-base font-semibold text-slate-900 hover:text-blue-700 transition-colors">
                    <span>{item.q}</span>
                  </summary>
                  <p className="pt-2 pb-1 text-sm text-slate-600 leading-relaxed">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Quiet Closing CTA */}
        <section className="bg-slate-50 border-t border-slate-200 py-12 sm:py-16">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="max-w-xl">
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 text-balance [&:where(:lang(si))]:leading-[1.4]">
                {t('landing.cta.title')}
              </h2>
              <p className="mt-2 text-sm sm:text-base text-slate-600">{t('landing.cta.subtitle')}</p>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
              <Link
                to={loggedInHome || '/register?plan=TRIAL'}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-md bg-blue-700 hover:bg-blue-800 px-5 text-sm font-semibold text-white transition-colors"
              >
                <span>{t('landing.cta.primary')}</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <a
                href={demoWhatsAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-5 text-sm font-semibold text-slate-900 transition-colors"
              >
                <MessageCircle className="h-4 w-4 text-emerald-700" />
                <span>{t('landing.cta.secondary')}</span>
              </a>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 py-10 sm:py-12">
        <div className="max-w-6xl mx-auto px-4 sm:px-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-12 gap-8 pb-8 border-b border-slate-200">
            <div className="md:col-span-5">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-blue-700 text-white font-bold text-xs">
                  M
                </span>
                <span className="text-base font-bold text-slate-900">Modulr ERP</span>
              </div>
              <p className="mt-3 text-sm text-slate-600 max-w-sm leading-relaxed">
                {t('landing.footer.tagline')}
              </p>
            </div>

            <div className="md:col-span-4 space-y-2.5 text-sm">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {t('landing.footer.contactHeading')}
              </p>
              <div>
                <a
                  href={`https://wa.me/${whatsappIntl}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 text-slate-700 hover:text-blue-700 py-1"
                >
                  <Phone className="h-4 w-4 text-slate-400 shrink-0" />
                  <span>
                    {t('landing.footer.whatsappLabel')}:{' '}
                    <span className="font-medium tabular-nums">{whatsappDisplay}</span>
                  </span>
                </a>
              </div>
              <div>
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="inline-flex items-center gap-2 text-slate-700 hover:text-blue-700 py-1"
                >
                  <Mail className="h-4 w-4 text-slate-400 shrink-0" />
                  <span>
                    {t('landing.footer.emailLabel')}:{' '}
                    <span className="font-medium">{SUPPORT_EMAIL}</span>
                  </span>
                </a>
              </div>
            </div>

            <div className="md:col-span-3 space-y-2.5 text-sm">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {t('landing.footer.legalHeading')}
              </p>
              <ul className="space-y-1.5 text-slate-700">
                <li>
                  <Link to="/terms" className="hover:text-blue-700 py-1 inline-block">
                    {t('landing.footer.terms')}
                  </Link>
                </li>
                <li>
                  <Link to="/privacy" className="hover:text-blue-700 py-1 inline-block">
                    {t('landing.footer.privacy')}
                  </Link>
                </li>
                <li>
                  <Link to="/login" className="hover:text-blue-700 py-1 inline-block">
                    {t('landing.footer.login')}
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-slate-500">
            <p>{t('landing.footer.copyright')}</p>
            <LanguageSwitcher compact />
          </div>
        </div>
      </footer>
    </div>
  );
};
