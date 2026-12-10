import React, { useEffect } from 'react';
import { Crown, X } from 'lucide-react';
import type { BillingCycle, PlanTier } from '../../types/erp';
import { BillingUpgradePanel } from '../billing/BillingUpgradePanel';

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
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-modal-title"
        className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <Crown className="h-5 w-5 text-indigo-600" />
            <div>
              <h2 id="upgrade-modal-title" className="text-base font-bold text-slate-900">
                Upgrade or Renew Your Plan
              </h2>
              <p className="text-xs text-slate-500">
                Instant bank transfer request or online checkout
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upgrade modal"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          <BillingUpgradePanel
            initialPlan={initialPlan}
            initialCycle={initialCycle}
            onPaymentCreated={() => onSubmitted?.()}
          />
        </div>
      </div>
    </div>
  );
};
