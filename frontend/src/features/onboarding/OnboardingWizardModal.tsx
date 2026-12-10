import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Apple,
  ArrowLeft,
  ArrowRight,
  Baby,
  BookOpen,
  Car,
  CheckCircle2,
  Cpu,
  Croissant,
  Dumbbell,
  FileSpreadsheet,
  Laptop,
  PackagePlus,
  PawPrint,
  Shirt,
  ShoppingBasket,
  ShoppingCart,
  Smartphone,
  Sofa,
  Sparkles,
  Sprout,
  Store,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import { applyOnboardingTemplate, getOnboardingTemplates } from '../../api/onboarding';
import { extractFriendlyApiError } from '../../lib/errors';
import { normalizeShopProfile, useAuthStore } from '../../stores/authStore';
import { useToastStore } from '../../stores/toastStore';
import type { BusinessType, OnboardingTemplate } from '../../types/erp';

const ICON_MAP: Record<string, LucideIcon> = {
  ShoppingBasket,
  Apple,
  Croissant,
  Shirt,
  Sparkles,
  Smartphone,
  Cpu,
  Laptop,
  Sofa,
  Wrench,
  Car,
  Sprout,
  PawPrint,
  Baby,
  Dumbbell,
  BookOpen,
  Store,
};

interface OnboardingWizardModalProps {
  isOpen: boolean;
  onDismiss: () => void;
}

export const OnboardingWizardModal: React.FC<OnboardingWizardModalProps> = ({
  isOpen,
  onDismiss,
}) => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const showToast = useToastStore((s) => s.showToast);
  const { shop, setShop } = useAuthStore();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [selectedType, setSelectedType] = useState<BusinessType>(
    shop?.business_type || 'GROCERIES'
  );
  const [includeSamples, setIncludeSamples] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data: templates = [], isLoading } = useQuery({
    queryKey: ['onboarding', 'templates'],
    queryFn: getOnboardingTemplates,
    enabled: isOpen,
    staleTime: 300_000,
  });

  if (!isOpen) return null;

  const currentTemplate: OnboardingTemplate | undefined =
    templates.find((tpl) => tpl.key === selectedType) || templates[0];

  const handleSkipAll = async () => {
    try {
      setIsSkipping(true);
      await apiClient.patch('/core/shop-settings/', { onboarding_completed: true });
      if (shop) {
        setShop({ ...shop, onboarding_completed: true });
      }
      onDismiss();
    } catch {
      onDismiss();
    } finally {
      setIsSkipping(false);
    }
  };

  const handleApplyAndContinue = async () => {
    try {
      setIsApplying(true);
      setErrorMsg(null);
      const res = await applyOnboardingTemplate({
        business_type: selectedType,
        include_samples: includeSamples,
        apply_recommended_flags: true,
        mark_completed: true,
      });
      const updatedShop = normalizeShopProfile(res.shop);
      if (updatedShop) {
        setShop(updatedShop);
      }
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['shop-settings'] });
      setStep(3);
    } catch (err) {
      setErrorMsg(extractFriendlyApiError(err));
    } finally {
      setIsApplying(false);
    }
  };

  const renderPrimaryLabel = (tpl: OnboardingTemplate): string => {
    if (i18n.language === 'ta') return tpl.label_ta;
    if (i18n.language === 'si') return tpl.label_si;
    return tpl.label_en;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-wizard-title"
        className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                {t('onboarding.badge')}
              </span>
              <span className="text-xs font-semibold text-slate-400">
                {t('onboarding.stepOf', { current: step, total: 4 })}
              </span>
            </div>
            <h2
              id="onboarding-wizard-title"
              className="mt-1 text-base sm:text-lg font-extrabold text-slate-900"
            >
              {step === 1 && t('onboarding.step1Title')}
              {step === 2 && t('onboarding.step2Title')}
              {step === 3 && t('onboarding.step3Title')}
              {step === 4 && t('onboarding.step4Title')}
            </h2>
          </div>
          <button
            type="button"
            disabled={isSkipping}
            onClick={() => void handleSkipAll()}
            aria-label={t('onboarding.skipSetup')}
            className="inline-flex min-h-11 items-center gap-1 rounded-xl px-3 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
            <span className="hidden sm:inline">{t('onboarding.skipSetup')}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {step === 1 && (
            <div className="space-y-4">
              <p className="text-xs sm:text-sm text-slate-600">{t('onboarding.step1Subtitle')}</p>
              {isLoading ? (
                <div className="py-12 text-center text-sm text-slate-500">{t('common.loading')}</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {templates.map((tpl) => {
                    const Icon = ICON_MAP[tpl.icon] || Store;
                    const active = selectedType === tpl.key;
                    return (
                      <button
                        key={tpl.key}
                        type="button"
                        onClick={() => setSelectedType(tpl.key)}
                        className={`flex min-h-16 items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
                          active
                            ? 'border-indigo-600 bg-indigo-50/80 ring-2 ring-indigo-600/20'
                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                            active ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          <Icon className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <span className="block truncate text-sm font-bold text-slate-900">
                            {renderPrimaryLabel(tpl)}
                          </span>
                          <span className="block truncate text-[11px] font-medium text-slate-500">
                            {i18n.language === 'si' ? tpl.label_en : tpl.label_si}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {step === 2 && currentTemplate && (
            <div className="space-y-4">
              <p className="text-xs sm:text-sm text-slate-600">{t('onboarding.step2Subtitle')}</p>

              {errorMsg && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                  {errorMsg}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    {t('onboarding.categoriesHeading', {
                      count: currentTemplate.categories.length,
                    })}
                  </h3>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {currentTemplate.categories.map((c) => (
                      <span
                        key={c.name}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                      >
                        {c.name}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      {t('onboarding.unitsHeading', { count: currentTemplate.units.length })}
                    </h3>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {currentTemplate.units.map((u) => (
                        <span
                          key={u.symbol}
                          className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700"
                        >
                          {u.symbol} ({u.name})
                        </span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      {t('onboarding.receiptFooterHeading')}
                    </h3>
                    <p className="mt-1 text-xs font-medium text-slate-700">
                      {currentTemplate.receipt_footer}
                    </p>
                  </div>
                </div>
              </div>

              <label className="flex min-h-14 cursor-pointer items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                <input
                  type="checkbox"
                  checked={includeSamples}
                  onChange={(e) => setIncludeSamples(e.target.checked)}
                  className="mt-1 h-5 w-5 rounded border-emerald-400 text-emerald-600"
                />
                <div>
                  <span className="block text-sm font-bold text-emerald-950">
                    {t('onboarding.includeSamplesTitle', {
                      count: currentTemplate.sample_products.length,
                    })}
                  </span>
                  <span className="mt-0.5 block text-xs text-emerald-800">
                    {t('onboarding.includeSamplesDesc')}
                  </span>
                </div>
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <p className="text-xs sm:text-sm text-slate-600">{t('onboarding.step3Subtitle')}</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    showToast({
                      kind: 'success',
                      title: t('onboarding.badge'),
                      message: t('onboarding.step4Title'),
                    });
                    onDismiss();
                    navigate('/inventory?import=1');
                  }}
                  className="flex flex-col items-start rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4 text-left hover:bg-indigo-100/70"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-white">
                    <FileSpreadsheet className="h-5 w-5" />
                  </div>
                  <h3 className="mt-3 text-sm font-bold text-slate-900">
                    {t('onboarding.choiceImportTitle')}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">{t('onboarding.choiceImportDesc')}</p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onDismiss();
                    navigate('/inventory?new=1');
                  }}
                  className="flex flex-col items-start rounded-2xl border border-slate-200 bg-white p-4 text-left hover:bg-slate-50"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-800 text-white">
                    <PackagePlus className="h-5 w-5" />
                  </div>
                  <h3 className="mt-3 text-sm font-bold text-slate-900">
                    {t('onboarding.choiceManualTitle')}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">{t('onboarding.choiceManualDesc')}</p>
                </button>

                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className="flex flex-col items-start rounded-2xl border border-slate-200 bg-white p-4 text-left hover:bg-slate-50"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-white">
                    <ShoppingCart className="h-5 w-5" />
                  </div>
                  <h3 className="mt-3 text-sm font-bold text-slate-900">
                    {t('onboarding.choiceSkipTitle')}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">{t('onboarding.choiceSkipDesc')}</p>
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="py-6 text-center space-y-4">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-9 w-9" />
              </div>
              <h3 className="text-xl font-extrabold text-slate-900">{t('onboarding.step4Title')}</h3>
              <p className="mx-auto max-w-md text-sm text-slate-600">
                {t('onboarding.step4Subtitle')}
              </p>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    onDismiss();
                    navigate('/pos');
                  }}
                  className="inline-flex min-h-12 w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-bold text-white shadow-lg shadow-indigo-200 hover:bg-indigo-700"
                >
                  <ShoppingCart className="h-5 w-5" />
                  {t('onboarding.makeFirstBill')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDismiss();
                    navigate('/inventory');
                  }}
                  className="inline-flex min-h-12 w-full sm:w-auto items-center justify-center rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {t('onboarding.goToInventory')}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <div>
            {step === 2 && (
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                <ArrowLeft className="h-4 w-4" />
                {t('common.back')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {step < 4 && (
              <button
                type="button"
                disabled={isSkipping}
                onClick={() => void handleSkipAll()}
                className="min-h-11 rounded-xl px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200/60"
              >
                {t('common.skip')}
              </button>
            )}

            {step === 1 && (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700"
              >
                {t('common.continue')}
                <ArrowRight className="h-4 w-4" />
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                disabled={isApplying}
                onClick={() => void handleApplyAndContinue()}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
              >
                {isApplying ? t('onboarding.applying') : t('onboarding.applyAndContinue')}
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default OnboardingWizardModal;
