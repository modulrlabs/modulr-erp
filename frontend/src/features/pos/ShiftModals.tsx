import React, { useState } from 'react';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  DollarSign,
  Printer,
  X,
} from 'lucide-react';
import {
  formatLKR,
  formatMoneyFixed,
  parseMoney,
  subtractMoney,
} from '../../lib/money';
import { getStoredReceiptWidth, type ReceiptWidth } from '../../lib/receipt';
import { useAuthStore } from '../../stores/authStore';
import type { RegisterShift } from '../../types/erp';
import { closeRegisterShift, openRegisterShift } from './shifts.api';

function extractShiftError(err: unknown, fallback: string): string {
  if (!axios.isAxiosError(err)) return fallback;
  const data = err.response?.data as unknown;
  if (typeof data === 'string' && data.trim()) return data.trim();
  if (Array.isArray(data) && typeof data[0] === 'string') return data[0];
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (typeof rec.detail === 'string') return rec.detail;
    for (const val of Object.values(rec)) {
      if (typeof val === 'string') return val;
      if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
    }
  }
  return fallback;
}

export interface OpenShiftModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpened?: (shift: RegisterShift) => void;
  requireBlockingNotice?: boolean;
}

export const OpenShiftModal: React.FC<OpenShiftModalProps> = ({
  isOpen,
  onClose,
  onOpened,
  requireBlockingNotice = false,
}) => {
  const { user } = useAuthStore();
  const queryClient = useQueryClient();

  const defaultCashierName =
    `${user?.first_name || ''} ${user?.last_name || ''}`.trim() ||
    user?.username ||
    '';

  const [counterName, setCounterName] = useState('Counter #1');
  const [cashierName, setCashierName] = useState(defaultCashierName);
  const [openingFloat, setOpeningFloat] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const openMutation = useMutation({
    mutationFn: openRegisterShift,
    onSuccess: (opened) => {
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      setFormError(null);
      setNotes('');
      onOpened?.(opened);
      onClose();
    },
    onError: (err: unknown) => {
      setFormError(extractShiftError(err, 'Failed to open register shift.'));
    },
  });

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedCounter = counterName.trim() || 'Counter #1';
    const trimmedCashier = cashierName.trim() || defaultCashierName || 'Cashier';
    const floatDec = parseMoney(openingFloat);

    if (floatDec.isNegative()) {
      setFormError('Opening float cannot be negative.');
      return;
    }

    openMutation.mutate({
      counter_name: trimmedCounter,
      cashier_name: trimmedCashier,
      opening_float: formatMoneyFixed(floatDec),
      notes: notes.trim(),
    });
  };

  return (
    <div className="print:hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-indigo-600" />
            <h2 className="text-lg font-bold text-slate-900">Open Cash Register Shift</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close open shift modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {requireBlockingNotice && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-800">
            This store requires an open cash register shift before POS checkout can be completed.
          </div>
        )}

        {formError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs font-medium">
          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Counter / Register Name *
            </label>
            <input
              type="text"
              required
              maxLength={64}
              value={counterName}
              onChange={(e) => setCounterName(e.target.value)}
              placeholder="e.g. Counter #1"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Cashier Name *
            </label>
            <input
              type="text"
              required
              maxLength={120}
              value={cashierName}
              onChange={(e) => setCashierName(e.target.value)}
              placeholder="e.g. Kasun Perera"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Opening Float (LKR) *
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={openingFloat}
              onChange={(e) => setOpeningFloat(e.target.value)}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Opening Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Morning float verified"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={openMutation.isPending}
              className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {openMutation.isPending ? 'Opening...' : 'Open Shift'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export interface CloseShiftModalProps {
  shift: RegisterShift | null;
  onClose: () => void;
  onClosed?: (closedShift: RegisterShift) => void;
}

export const CloseShiftModal: React.FC<CloseShiftModalProps> = ({
  shift,
  onClose,
  onClosed,
}) => {
  const { shop } = useAuthStore();
  const queryClient = useQueryClient();

  const [actualCash, setActualCash] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [closedReport, setClosedReport] = useState<RegisterShift | null>(null);
  const receiptWidth: ReceiptWidth = getStoredReceiptWidth();

  const closeMutation = useMutation({
    mutationFn: (payload: { publicId: string; closing_cash_actual: string; notes?: string }) =>
      closeRegisterShift(payload.publicId, {
        closing_cash_actual: payload.closing_cash_actual,
        notes: payload.notes,
      }),
    onSuccess: (closed) => {
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      setFormError(null);
      setClosedReport(closed);
      onClosed?.(closed);
    },
    onError: (err: unknown) => {
      setFormError(extractShiftError(err, 'Failed to close register shift.'));
    },
  });

  const displayShift = closedReport ?? (shift?.status === 'CLOSED' ? shift : null);

  if (!shift) return null;

  const expectedDec = parseMoney(shift.expected_cash);
  const hasTypedActual = actualCash.trim() !== '';
  const actualDec = hasTypedActual ? parseMoney(actualCash) : new Decimal(0);
  const varianceDec = subtractMoney(actualDec, expectedDec);

  const varianceColorClass = varianceDec.isZero()
    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
    : varianceDec.isNegative()
      ? 'border-red-200 bg-red-50 text-red-700'
      : 'border-amber-200 bg-amber-50 text-amber-800';

  const handleCloseSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!hasTypedActual) {
      setFormError('Please enter the actual counted cash amount in drawer.');
      return;
    }

    if (actualDec.isNegative()) {
      setFormError('Actual closing cash cannot be negative.');
      return;
    }

    closeMutation.mutate({
      publicId: shift.public_id,
      closing_cash_actual: formatMoneyFixed(actualDec),
      notes: notes.trim() || undefined,
    });
  };

  const handleDismiss = () => {
    setClosedReport(null);
    setActualCash('');
    setNotes('');
    setFormError(null);
    onClose();
  };

  // Closed Z-Report view (printable thermal Z-Report)
  if (displayShift) {
    const finalVariance = parseMoney(displayShift.variance);
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 print:static print:inset-auto print:block print:bg-transparent print:backdrop-blur-none print:p-0">
        <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-100 max-h-[92vh] flex flex-col print:static print:max-w-none print:max-h-none print:rounded-none print:border-0 print:p-0 print:shadow-none print:block">
          <div className="print:hidden flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              <h2 className="text-base font-bold text-slate-900">Shift Closed — Z-Report</h2>
            </div>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Close Z-Report modal"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto py-3 bg-slate-100/80 rounded-xl my-3 border border-slate-200/80 print:overflow-visible print:py-0 print:my-0 print:bg-white print:border-0 print:rounded-none">
            <div
              id="printable-receipt"
              data-width={receiptWidth}
              className={`mx-auto bg-white text-black font-mono leading-snug ${
                receiptWidth === '58mm'
                  ? 'w-[58mm] max-w-full text-[11px] px-2.5 py-3'
                  : 'w-[80mm] max-w-full text-[12px] px-3.5 py-4'
              }`}
            >
              <div className="text-center pb-2.5 border-b border-dashed border-black">
                <div className="font-bold uppercase text-sm">{shop?.name || 'Modulr Store'}</div>
                <div className="font-bold mt-0.5">SHIFT CLOSING Z-REPORT</div>
              </div>

              <div className="py-2 border-b border-dashed border-black space-y-0.5">
                <div className="flex justify-between">
                  <span>Counter:</span>
                  <span className="font-bold">{displayShift.counter_name}</span>
                </div>
                <div className="flex justify-between">
                  <span>Cashier:</span>
                  <span className="font-bold">{displayShift.cashier_name}</span>
                </div>
                <div className="flex justify-between">
                  <span>Opened:</span>
                  <span>{new Date(displayShift.opened_at).toLocaleString()}</span>
                </div>
                {displayShift.closed_at && (
                  <div className="flex justify-between">
                    <span>Closed:</span>
                    <span>{new Date(displayShift.closed_at).toLocaleString()}</span>
                  </div>
                )}
              </div>

              <div className="py-2 border-b border-dashed border-black space-y-1">
                <div className="flex justify-between">
                  <span>Invoices Issued</span>
                  <span className="font-bold">{displayShift.invoice_count}</span>
                </div>
                <div className="flex justify-between">
                  <span>Opening Float</span>
                  <span>{formatLKR(displayShift.opening_float)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Cash Sales</span>
                  <span>{formatLKR(displayShift.cash_sales_total)}</span>
                </div>
                {parseMoney(displayShift.cash_expenses_total).gt(0) && (
                  <div className="flex justify-between">
                    <span>Cash Payouts (-)</span>
                    <span>- {formatLKR(displayShift.cash_expenses_total)}</span>
                  </div>
                )}
                {parseMoney(displayShift.cash_refunds_total).gt(0) && (
                  <div className="flex justify-between">
                    <span>Cash Refunds (-)</span>
                    <span>- {formatLKR(displayShift.cash_refunds_total)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Card Sales</span>
                  <span>{formatLKR(displayShift.card_sales_total)}</span>
                </div>
                <div className="flex justify-between">
                  <span>QR / Digital Sales</span>
                  <span>{formatLKR(displayShift.qr_sales_total ?? '0.00')}</span>
                </div>
                {parseMoney(displayShift.qr_refunds_total).gt(0) && (
                  <div className="flex justify-between">
                    <span>QR Refunds (-)</span>
                    <span>- {formatLKR(displayShift.qr_refunds_total)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Credit Issued</span>
                  <span>{formatLKR(displayShift.credit_sales_total)}</span>
                </div>
              </div>

              <div className="py-2 border-b border-dashed border-black space-y-1">
                <div className="flex justify-between font-bold">
                  <span>Expected Cash</span>
                  <span>{formatLKR(displayShift.expected_cash)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Actual Cash</span>
                  <span>{formatLKR(displayShift.closing_cash_actual)}</span>
                </div>
                <div className="flex justify-between font-bold pt-1 border-t border-dashed border-black text-sm">
                  <span>Variance</span>
                  <span>
                    {finalVariance.gt(0) ? '+' : ''}
                    {formatLKR(finalVariance)}
                  </span>
                </div>
              </div>

              {displayShift.notes && (
                <div className="pt-2 text-[11px] break-words">Notes: {displayShift.notes}</div>
              )}

              <div className="pt-3 text-center text-[10px]">Powered by Modulr ERP</div>
            </div>
          </div>

          <div className="print:hidden flex gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-slate-800 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              <span>Print Z-Report</span>
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              className="min-h-[44px] flex-1 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-indigo-700 cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="print:hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <DollarSign className="h-5 w-5 text-indigo-600" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Close Shift — {shift.counter_name}
              </h2>
              <p className="text-xs text-slate-500">Cashier: {shift.cashier_name}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Cancel close shift"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Drawer Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
          <div className="flex justify-between text-slate-600">
            <span>Invoices Processed</span>
            <span className="font-bold text-slate-900">{shift.invoice_count}</span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Opening Float</span>
            <span className="font-semibold text-slate-900">{formatLKR(shift.opening_float)}</span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Cash Sales</span>
            <span className="font-semibold text-slate-900">{formatLKR(shift.cash_sales_total)}</span>
          </div>
          {parseMoney(shift.cash_expenses_total).gt(0) && (
            <div className="flex justify-between text-rose-700">
              <span>Cash Drawer Payouts (-)</span>
              <span className="font-semibold">- {formatLKR(shift.cash_expenses_total)}</span>
            </div>
          )}
          {parseMoney(shift.cash_refunds_total).gt(0) && (
            <div className="flex justify-between text-rose-700">
              <span>Cash Refunds Issued (-)</span>
              <span className="font-semibold">- {formatLKR(shift.cash_refunds_total)}</span>
            </div>
          )}
          <div className="flex justify-between text-slate-600">
            <span>Card Sales (Non-Cash)</span>
            <span className="font-semibold text-slate-700">{formatLKR(shift.card_sales_total)}</span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Store Credit Issued</span>
            <span className="font-semibold text-slate-700">
              {formatLKR(shift.credit_sales_total)}
            </span>
          </div>
          <div className="pt-2 border-t border-slate-200 flex justify-between items-baseline text-sm font-extrabold text-indigo-700">
            <span>Expected Cash in Drawer</span>
            <span>{formatLKR(expectedDec)}</span>
          </div>
        </div>

        {formError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleCloseSubmit} className="space-y-4 text-xs font-medium">
          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Actual Closing Cash Counted (LKR) *
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              autoFocus
              value={actualCash}
              onChange={(e) => setActualCash(e.target.value)}
              placeholder={formatMoneyFixed(expectedDec)}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-right text-base font-bold text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          {hasTypedActual && (
            <div className={`rounded-xl border p-3 flex justify-between items-center ${varianceColorClass}`}>
              <span className="font-bold">
                Variance ({varianceDec.isZero() ? 'Exact' : varianceDec.isNegative() ? 'Short' : 'Over'})
              </span>
              <span className="text-sm font-black">
                {varianceDec.gt(0) ? '+' : ''}
                {formatLKR(varianceDec)}
              </span>
            </div>
          )}

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Closing Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Shift handover verified"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleDismiss}
              className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={closeMutation.isPending}
              className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {closeMutation.isPending ? 'Closing Shift...' : 'Confirm & Close Shift'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
