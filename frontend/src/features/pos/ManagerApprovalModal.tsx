import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, KeyRound, Lock, X } from 'lucide-react';

interface ManagerApprovalModalProps {
  isOpen: boolean;
  reasonText: string;
  isSubmitting?: boolean;
  externalError?: string | null;
  onCancel: () => void;
  onConfirm: (creds: {
    approver_username: string;
    approver_pin?: string;
    approver_password?: string;
  }) => void;
}

export const ManagerApprovalModal: React.FC<ManagerApprovalModalProps> = ({
  isOpen,
  reasonText,
  isSubmitting = false,
  externalError = null,
  onCancel,
  onConfirm,
}) => {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'PIN' | 'PASSWORD'>('PIN');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!username.trim() || !secret.trim()) {
      setLocalError('Enter Owner/Manager username and approval PIN or password.');
      return;
    }
    onConfirm({
      approver_username: username.trim(),
      ...(mode === 'PIN'
        ? { approver_pin: secret.trim() }
        : { approver_password: secret }),
    });
  };

  const errMsg = localError || externalError;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-md rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-100 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {t('pos.managerApprovalTitle')}
              </h2>
              <p className="text-xs text-slate-500">{reasonText}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel manager approval"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {errMsg && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs font-medium">
          <div className="flex rounded-xl border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('PIN');
                setSecret('');
              }}
              className={`min-h-[40px] flex-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                mode === 'PIN' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              Manager PIN
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('PASSWORD');
                setSecret('');
              }}
              className={`min-h-[40px] flex-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                mode === 'PASSWORD' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              Password
            </button>
          </div>

          <div>
            <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
              {t('pos.approverUsername')} *
            </label>
            <input
              type="text"
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Owner or Manager username"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
              {mode === 'PIN' ? '4–8 Digit Approval PIN *' : `${t('pos.approverPinOrPass')} *`}
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
              <input
                type="password"
                inputMode={mode === 'PIN' ? 'numeric' : undefined}
                required
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={mode === 'PIN' ? 'Enter PIN' : 'Enter password'}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] rounded-xl bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? t('pos.charging') : t('pos.approveAndCharge')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
