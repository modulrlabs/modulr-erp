import React, { useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Receipt, X } from 'lucide-react';
import { formatMoneyFixed, parseMoney } from '../../lib/money';
import type {
  ExpenseCategory,
  ExpensePaymentMethod,
  StoreExpense,
  StoreExpensePayload,
} from '../../types/erp';
import { getActiveShift } from '../pos/shifts.api';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_PAYMENT_METHODS,
  createStoreExpense,
  updateStoreExpense,
} from './expenses.api';

function getLocalTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function extractExpenseError(err: unknown): string {
  if (!axios.isAxiosError(err)) return 'Failed to save expense.';
  const data = err.response?.data as unknown;
  if (typeof data === 'string' && data.trim()) return data.trim();
  if (Array.isArray(data) && typeof data[0] === 'string') return data[0];
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (typeof rec.detail === 'string') return rec.detail;
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === 'string') return `${k}: ${v}`;
      if (Array.isArray(v) && typeof v[0] === 'string') return `${k}: ${v[0]}`;
    }
  }
  return 'Failed to save expense.';
}

export interface ExpenseModalProps {
  isOpen: boolean;
  editingExpense: StoreExpense | null;
  onClose: () => void;
}

export const ExpenseModal: React.FC<ExpenseModalProps> = ({
  isOpen,
  editingExpense,
  onClose,
}) => {
  const queryClient = useQueryClient();

  const [category, setCategory] = useState<ExpenseCategory>(
    editingExpense?.category ?? 'UTILITIES'
  );
  const [title, setTitle] = useState(editingExpense?.title ?? '');
  const [amount, setAmount] = useState(editingExpense?.amount ?? '');
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>(
    editingExpense?.payment_method ?? 'CASH'
  );
  const [expenseDate, setExpenseDate] = useState(
    editingExpense?.expense_date ?? getLocalTodayStr()
  );
  const [paidFromDrawer, setPaidFromDrawer] = useState(
    Boolean(editingExpense?.paid_from_drawer)
  );
  const [referenceNo, setReferenceNo] = useState(editingExpense?.reference_no ?? '');
  const [notes, setNotes] = useState(editingExpense?.notes ?? '');
  const [formError, setFormError] = useState<string | null>(null);

  const { data: activeShift } = useQuery({
    queryKey: ['shifts', 'active'],
    queryFn: () => getActiveShift(),
    enabled: isOpen,
  });

  const saveMutation = useMutation({
    mutationFn: (payload: StoreExpensePayload) =>
      editingExpense
        ? updateStoreExpense(editingExpense.public_id, payload)
        : createStoreExpense(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      onClose();
    },
    onError: (err: unknown) => {
      setFormError(extractExpenseError(err));
    },
  });

  if (!isOpen) return null;

  const canLinkDrawer =
    paymentMethod === 'CASH' && (Boolean(activeShift) || Boolean(editingExpense?.paid_from_drawer));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!title.trim()) {
      setFormError('Expense title is required.');
      return;
    }

    const amountDec = parseMoney(amount);
    if (amountDec.lte(0)) {
      setFormError('Expense amount must be greater than Rs. 0.00.');
      return;
    }

    saveMutation.mutate({
      category,
      title: title.trim(),
      amount: formatMoneyFixed(amountDec),
      payment_method: paymentMethod,
      expense_date: expenseDate,
      paid_from_drawer: paymentMethod === 'CASH' ? paidFromDrawer : false,
      reference_no: referenceNo.trim(),
      notes: notes.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-indigo-600" />
            <h2 className="text-lg font-bold text-slate-900">
              {editingExpense ? 'Edit Operating Expense' : 'Record Operating Expense'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close expense modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {formError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs font-medium">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Category *
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Expense Date *
              </label>
              <input
                type="date"
                required
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Title / Description *
            </label>
            <input
              type="text"
              required
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. CEB Electricity Bill - Nov"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Amount (LKR) *
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Payment Method *
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => {
                  const next = e.target.value as ExpensePaymentMethod;
                  setPaymentMethod(next);
                  if (next !== 'CASH') {
                    setPaidFromDrawer(false);
                  }
                }}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
              >
                {EXPENSE_PAYMENT_METHODS.map((pm) => (
                  <option key={pm.value} value={pm.value}>
                    {pm.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {canLinkDrawer && (
            <label className="flex min-h-[44px] items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 cursor-pointer hover:bg-amber-50">
              <input
                type="checkbox"
                checked={paidFromDrawer}
                onChange={(e) => setPaidFromDrawer(e.target.checked)}
                className="mt-0.5 h-5 w-5 rounded border-slate-300 text-amber-600 focus:ring-amber-600"
              />
              <div className="space-y-0.5">
                <span className="block text-sm font-bold text-slate-900">
                  Paid from open POS Cash Drawer
                </span>
                <span className="block text-[11px] text-amber-800">
                  {activeShift
                    ? `Links payout to ${activeShift.counter_name} (${activeShift.cashier_name}) and reduces expected closing cash.`
                    : 'Linked to open register shift for drawer reconciliation.'}
                </span>
              </div>
            </label>
          )}

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Reference / Bill No (Optional)
            </label>
            <input
              type="text"
              maxLength={80}
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              placeholder="e.g. INV-CEB-1024 or Voucher #12"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Notes (Optional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional remarks..."
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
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
              disabled={saveMutation.isPending}
              className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {saveMutation.isPending
                ? 'Saving...'
                : editingExpense
                  ? 'Save Changes'
                  : 'Record Expense'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
