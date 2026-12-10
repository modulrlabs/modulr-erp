import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Check, X } from 'lucide-react';
import { useAuthStore } from '../stores/authStore';

export interface TourStep {
  title: string;
  body: string;
}

interface ProductTourProps {
  tourKey: 'pos' | 'inventory';
  forceOpenCount?: number;
}

function getTourStorageKey(tourKey: string, userId?: number, shopId?: number): string {
  return `modulr_tour_seen_v1_${tourKey}_${shopId ?? 'global'}_${userId ?? 'anon'}`;
}

export const ProductTour: React.FC<ProductTourProps> = ({ tourKey, forceOpenCount = 0 }) => {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const storageKey = getTourStorageKey(tourKey, user?.id, shop?.id);

  const [stepIndex, setStepIndex] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const steps: TourStep[] =
    tourKey === 'pos'
      ? [
          { title: t('pos.tour.step1Title'), body: t('pos.tour.step1Body') },
          { title: t('pos.tour.step2Title'), body: t('pos.tour.step2Body') },
          { title: t('pos.tour.step3Title'), body: t('pos.tour.step3Body') },
        ]
      : [
          { title: t('inventory.tour.step1Title'), body: t('inventory.tour.step1Body') },
          { title: t('inventory.tour.step2Title'), body: t('inventory.tour.step2Body') },
        ];

  // Trigger once cleanly on first visit to POS or Inventory (only after onboarding completed)
  useEffect(() => {
    if (!user || !shop) return;
    if (shop.onboarding_completed === false && user.role === 'OWNER') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      if (!localStorage.getItem(storageKey)) {
        timer = setTimeout(() => {
          setStepIndex(0);
          setIsOpen(true);
        }, 450);
      }
    } catch {
      // Ignore storage error
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [storageKey, user, shop]);

  // Trigger replay when requested from the ? Help drawer
  useEffect(() => {
    if (forceOpenCount > 0) {
      const timer = setTimeout(() => {
        setStepIndex(0);
        setIsOpen(true);
      }, 60);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [forceOpenCount]);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const htmlEl = el as HTMLDivElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    };

    if (isOpen) {
      try {
        if (typeof htmlEl.showPopover === 'function') {
          htmlEl.showPopover();
        }
      } catch {
        // Fallback positioned container still renders cleanly
      }
      el.focus({ preventScroll: true });
    } else {
      try {
        if (typeof htmlEl.hidePopover === 'function') {
          htmlEl.hidePopover();
        }
      } catch {
        // Ignore
      }
    }
  }, [isOpen, stepIndex]);

  const dismiss = () => {
    try {
      localStorage.setItem(storageKey, '1');
    } catch {
      // Ignore
    }
    setIsOpen(false);
  };

  if (!isOpen) return null;

  const current = steps[stepIndex] ?? steps[0];
  const isLast = stepIndex >= steps.length - 1;

  return (
    <div
      ref={popoverRef}
      popover="manual"
      role="dialog"
      aria-labelledby="product-tour-title"
      tabIndex={-1}
      className="fixed bottom-4 right-4 left-4 sm:left-auto z-50 sm:w-96 rounded-2xl border border-indigo-200 bg-white p-4 shadow-2xl outline-none"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
            {t('onboarding.stepOf', { current: stepIndex + 1, total: steps.length })}
          </p>
          <h3 id="product-tour-title" className="mt-0.5 text-sm font-bold text-slate-900">
            {current.title}
          </h3>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('common.close')}
          className="inline-flex h-11 w-11 -mr-2 -mt-2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <p className="mt-2 text-xs sm:text-sm leading-relaxed text-slate-600">{current.body}</p>

      <div className="mt-4 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={dismiss}
          className="min-h-11 rounded-lg px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          {t('common.skip')}
        </button>
        <button
          type="button"
          onClick={() => {
            if (isLast) {
              dismiss();
            } else {
              setStepIndex((prev) => prev + 1);
            }
          }}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
        >
          {isLast ? (
            <>
              <Check className="h-4 w-4" />
              {t(`${tourKey}.tour.done`)}
            </>
          ) : (
            <>
              {t(`${tourKey}.tour.next`)}
              <ArrowRight className="h-4 w-4" />
            </>
          )}
        </button>
      </div>
    </div>
  );
};

export default ProductTour;
