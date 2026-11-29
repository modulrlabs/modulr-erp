import React, { useMemo, useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, X } from 'lucide-react';
import { formatLKR, formatMoneyFixed, parseMoney } from '../../lib/money';
import type { Supplier, SupplierPaymentMethod } from '../../types/erp';
import { createSupplierPayment, getSuppliers } from './purchasing.api';

interface SupplierPaymentModalProps {
  isOpen: boolean;
  initialSupplier?: Supplier | null;
  onClose: () => void;
  onSuccess?: () => void;
}

export const SupplierPaymentModal: React.FC<SupplierPaymentModalProps> = ({
  isOpen,
  initialSupplier,
  onClose,
  onSuccess,
}) => {
  const queryClient = useQueryClient();

  const [selectedSupplierId, setSelectedSupplierId] = useState<string>(() =>
    initialSupplier ? String(initialSupplier.id) : ''
  );
  const [amountPaid, setAmountPaid] = useState<string>(() =>
    initialSupplier ? formatMoneyFixed(initialSupplier.total_payable_balance) : ''
  );
  const [paymentMethod, setPaymentMethod] = useState<SupplierPaymentMethod>('CASH');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const { data: suppliersData } = useQuery({
    queryKey: ['suppliers', { page_size: 100, has_payable: true }],
    queryFn: () => getSuppliers({ page_size: 100, has_payable: true }),
    enabled: isOpen && !initialSupplier,
  });

  const suppliers = useMemo(() => {
    if (initialSupplier) return [initialSupplier];
    return suppliersData?.results ?? [];
  }, [initialSupplier, suppliersData]);

  const activeSupplier = useMemo(() => {
    if (initialSupplier) return initialSupplier;
    return suppliers.find((s) => String(s.id) === selectedSupplierId) ?? null;
  }, [initialSupplier, suppliers, selectedSupplierId]);

  const paymentMutation = useMutation({
    mutationFn: createSupplierPayment,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      onSuccess?.();
      onClose();
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as
          | { detail?: string; amount_paid?: string[]; supplier?: string[] }
          | undefined;
        setFormError(
          resp?.detail ||
            resp?.amount_paid?.[0] ||
            resp?.supplier?.[0] ||
            'Failed to record supplier payment.'
        );
      } else {
        setFormError('An unexpected error occurred.');
      }
    },
  });

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!activeSupplier) {
      setFormError('Please select a supplier.');
      return;
    }

    const amountDec = parseMoney(amountPaid);
    const balanceDec = parseMoney(activeSupplier.total_payable_balance);

    if (amountDec.lte(0)) {
      setFormError('Payment amount must be greater than Rs. 0.00.');
      return;
    }

    if (amountDec.gt(balanceDec)) {
      setFormError(
        `Payment cannot exceed outstanding payable balance (${formatLKR(balanceDec)}).`
      );
      return;
    }

    paymentMutation.mutate({
      supplier: activeSupplier.id,
      amount_paid: formatMoneyFixed(amountDec),
      payment_method: paymentMethod,
      reference_number: referenceNumber.trim(),
      notes: notes.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900">Record Supplier Payment</h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {formError && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs font-medium">
          {!initialSupplier ? (
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Supplier *
              </label>
              <select
                required
                value={selectedSupplierId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedSupplierId(nextId);
                  const found = suppliers.find((s) => String(s.id) === nextId);
                  if (found) {
                    setAmountPaid(formatMoneyFixed(found.total_payable_balance));
                  }
                }}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-emerald-600 focus:outline-none"
              >
                <option value="">-- Select Supplier with Payable --</option>
                {suppliers.map((s) => (
                  <option key={s.public_id} value={s.id}>
                    {s.name} ({formatLKR(s.total_payable_balance)})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {activeSupplier && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs space-y-1">
              <p className="font-bold text-slate-900">{activeSupplier.name}</p>
              <p className="text-amber-800">
                Outstanding Payable:{' '}
                <span className="font-black">
                  {formatLKR(activeSupplier.total_payable_balance)}
                </span>
              </p>
            </div>
          )}

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Amount Paid (LKR) *
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={
                activeSupplier
                  ? formatMoneyFixed(activeSupplier.total_payable_balance)
                  : undefined
              }
              required
              value={amountPaid}
              onChange={(e) => setAmountPaid(e.target.value)}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Payment Method
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as SupplierPaymentMethod)}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-emerald-600 focus:outline-none"
            >
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CHEQUE">Cheque</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Reference # (Optional)
            </label>
            <input
              type="text"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
              placeholder="e.g. CHQ-4521 or Bank Slip #"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Settlement for GRN-00001"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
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
              disabled={paymentMutation.isPending}
              className="min-h-[44px] rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              {paymentMutation.isPending ? 'Recording...' : 'Record Payment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
