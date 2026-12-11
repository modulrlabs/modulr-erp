import React, { useMemo, useState } from 'react';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, Calendar, CheckSquare, X } from 'lucide-react';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { formatLKR, formatMoneyFixed, parseMoney, sumMoney } from '../../lib/money';
import type {
  Supplier,
  SupplierPayment,
  SupplierPaymentMethod,
} from '../../types/erp';
import {
  createSupplierPayment,
  getSupplierLedger,
  getSuppliers,
} from './purchasing.api';

interface SupplierPaymentModalProps {
  isOpen: boolean;
  initialSupplier?: Supplier | null;
  onClose: () => void;
  onSuccess?: (payment: SupplierPayment) => void;
}

function getLocalTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const SupplierPaymentModal: React.FC<SupplierPaymentModalProps> = ({
  isOpen,
  initialSupplier,
  onClose,
  onSuccess,
}) => {
  const queryClient = useQueryClient();

  const [supplierId, setSupplierId] = useState(() =>
    initialSupplier ? String(initialSupplier.id) : ''
  );
  const [selectedSupplierState, setSelectedSupplierState] = useState<Supplier | null>(
    () => initialSupplier ?? null
  );
  const [amountPaid, setAmountPaid] = useState('');
  const [paymentDate, setPaymentDate] = useState(getLocalTodayStr);
  const [paymentMethod, setPaymentMethod] = useState<SupplierPaymentMethod>('CASH');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [chequeNumber, setChequeNumber] = useState('');
  const [bankName, setBankName] = useState('');
  const [dueDate, setDueDate] = useState(getLocalTodayStr);
  const [notes, setNotes] = useState('');
  const [allocationMode, setAllocationMode] = useState<'FIFO' | 'MANUAL'>('FIFO');
  const [manualAllocations, setManualAllocations] = useState<Record<number, string>>({});
  const [allowAdvance, setAllowAdvance] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const selectedSupplier = useMemo(() => {
    if (initialSupplier && String(initialSupplier.id) === supplierId) {
      return initialSupplier;
    }
    return selectedSupplierState && String(selectedSupplierState.id) === supplierId
      ? selectedSupplierState
      : null;
  }, [initialSupplier, selectedSupplierState, supplierId]);

  const ledgerQuery = useQuery({
    queryKey: ['supplier-ledger', selectedSupplier?.public_id],
    queryFn: () => getSupplierLedger(selectedSupplier!.public_id),
    enabled: isOpen && Boolean(selectedSupplier?.public_id),
  });

  const liveSupplier = ledgerQuery.data?.supplier ?? selectedSupplier;
  const openGrns = useMemo(
    () => ledgerQuery.data?.open_grns ?? [],
    [ledgerQuery.data]
  );

  const openPayableDec = parseMoney(liveSupplier?.total_payable_balance ?? '0.00');
  const priorAdvanceDec = parseMoney(liveSupplier?.advance_credit_balance ?? '0.00');
  const amountPaidDec = parseMoney(amountPaid);

  const manualEntries = useMemo(() => {
    return openGrns
      .filter((g) => manualAllocations[g.id] !== undefined)
      .map((g) => ({
        grn: g,
        amount: parseMoney(manualAllocations[g.id]),
      }));
  }, [openGrns, manualAllocations]);

  const manualTotalDec = useMemo(
    () => sumMoney(manualEntries.map((e) => e.amount)),
    [manualEntries]
  );

  const isOverpayment = amountPaidDec.gt(0) && amountPaidDec.gt(openPayableDec);
  const exceedsWithManualExcess =
    allocationMode === 'MANUAL' &&
    amountPaidDec.gt(0) &&
    amountPaidDec.minus(manualTotalDec).gt(
      openGrns
        .filter((g) => manualAllocations[g.id] === undefined)
        .reduce((acc, g) => acc.plus(parseMoney(g.remaining_unpaid)), new Decimal(0))
    );
  const requiresAdvanceConfirmation = isOverpayment || exceedsWithManualExcess;

  const payMutation = useMutation({
    mutationFn: createSupplierPayment,
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      queryClient.invalidateQueries({ queryKey: ['grns'] });
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger'] });
      queryClient.invalidateQueries({ queryKey: ['payables-aging'] });
      queryClient.invalidateQueries({ queryKey: ['cheques'] });
      queryClient.invalidateQueries({ queryKey: ['cheques', 'upcoming'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setFormError(null);
      onSuccess?.(created);
      onClose();
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as
          | Record<string, string | string[]>
          | string[]
          | undefined;
        if (Array.isArray(resp)) {
          setFormError(resp[0] || 'Failed to record supplier payment.');
        } else if (resp && typeof resp === 'object') {
          const firstKey = Object.keys(resp)[0];
          const val = resp[firstKey];
          const message = Array.isArray(val) ? val[0] : val;
          setFormError(firstKey === 'detail' ? String(message) : `${firstKey}: ${message}`);
        } else {
          setFormError('Failed to record supplier payment.');
        }
      } else {
        setFormError('An unexpected error occurred.');
      }
    },
  });

  if (!isOpen) return null;

  const handleSupplierChange = (nextId: string, picked: Supplier | null) => {
    setSupplierId(nextId);
    setSelectedSupplierState(picked);
    setManualAllocations({});
    setAllowAdvance(false);
    setFormError(null);
  };

  const toggleGrnAllocation = (grnId: number, defaultRemaining: string) => {
    setManualAllocations((prev) => {
      const next = { ...prev };
      if (next[grnId] !== undefined) {
        delete next[grnId];
      } else {
        next[grnId] = defaultRemaining;
      }
      return next;
    });
  };

  const handleFillAmountFromManual = () => {
    if (manualTotalDec.gt(0)) {
      setAmountPaid(formatMoneyFixed(manualTotalDec));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const parsedSupplier = parseInt(supplierId, 10);
    if (!parsedSupplier) {
      setFormError('Please select a supplier.');
      return;
    }

    if (amountPaidDec.lte(0)) {
      setFormError('Payment amount must be greater than Rs. 0.00.');
      return;
    }

    if (paymentMethod === 'CHEQUE') {
      if (!chequeNumber.trim() || !bankName.trim() || !dueDate) {
        setFormError('Cheque number, bank name, and due date are required for cheque payments.');
        return;
      }
    }

    let allocationsPayload: { grn_id: number; amount: string }[] | undefined;
    if (allocationMode === 'MANUAL') {
      const activeRows = manualEntries.filter((entry) => entry.amount.gt(0));
      if (activeRows.length === 0 && !requiresAdvanceConfirmation) {
        setFormError('Select at least one GRN for manual allocation or switch to FIFO Auto-Allocate.');
        return;
      }

      for (const row of activeRows) {
        if (row.amount.gt(parseMoney(row.grn.remaining_unpaid))) {
          setFormError(
            `Allocation for ${row.grn.grn_number} (${formatLKR(row.amount)}) exceeds unpaid balance (${formatLKR(row.grn.remaining_unpaid)}).`
          );
          return;
        }
      }

      if (manualTotalDec.gt(amountPaidDec)) {
        setFormError(
          `Sum of manual GRN allocations (${formatLKR(manualTotalDec)}) cannot exceed Payment Amount (${formatLKR(amountPaidDec)}).`
        );
        return;
      }

      allocationsPayload = activeRows.map((row) => ({
        grn_id: row.grn.id,
        amount: formatMoneyFixed(row.amount),
      }));
    }

    if (requiresAdvanceConfirmation && !allowAdvance) {
      setFormError(
        'Payment exceeds open GRN payables. Tick the Advance Credit confirmation checkbox to continue.'
      );
      return;
    }

    payMutation.mutate({
      supplier: parsedSupplier,
      amount_paid: formatMoneyFixed(amountPaidDec),
      payment_date: paymentDate,
      payment_method: paymentMethod,
      reference_number:
        paymentMethod === 'CHEQUE' ? chequeNumber.trim() : referenceNumber.trim() || undefined,
      cheque_number: paymentMethod === 'CHEQUE' ? chequeNumber.trim() : undefined,
      bank_name: paymentMethod === 'CHEQUE' ? bankName.trim() : undefined,
      due_date: paymentMethod === 'CHEQUE' ? dueDate : undefined,
      allow_advance: requiresAdvanceConfirmation ? allowAdvance : false,
      allocations: allocationsPayload,
      notes: notes.trim() || undefined,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-2xl rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Record Supplier Payment</h2>
            <p className="text-xs text-slate-500">
              Allocates against unpaid GRNs, creates an immutable voucher (SP-XXXXX), and tracks outgoing PD cheques.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {formError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs font-medium">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Supplier *
              </label>
              <AsyncSearchableSelect<Supplier>
                ariaLabel="Select Supplier"
                disabled={Boolean(initialSupplier)}
                value={supplierId}
                onChange={(val, picked) => handleSupplierChange(val, picked)}
                fetchPage={({ page: p, pageSize, search }) =>
                  getSuppliers({ page: p, page_size: pageSize, search: search || undefined })
                }
                queryKeyPrefix={['suppliers', 'async-select']}
                getOptionValue={(s) => String(s.id)}
                getOptionLabel={(s) => s.name}
                getOptionSublabel={(s) =>
                  `Payable: ${formatLKR(s.total_payable_balance)}${
                    s.phone ? ` • ${s.phone}` : ''
                  }`
                }
                selectedLabelFallback={selectedSupplier?.name}
                placeholder="-- Select Supplier --"
                searchPlaceholder="Search suppliers by name or phone..."
              />
            </div>

            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Payment Date *
              </label>
              <div className="relative">
                <input
                  type="date"
                  required
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {liveSupplier && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-2.5 flex items-center justify-between">
                <span className="text-amber-900 font-semibold">Open Payable Balance:</span>
                <span className="text-sm font-black text-amber-800">
                  {formatLKR(openPayableDec)}
                </span>
              </div>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 flex items-center justify-between">
                <span className="text-indigo-900 font-semibold">Existing Advance Credit:</span>
                <span className="text-sm font-black text-indigo-700">
                  {formatLKR(priorAdvanceDec)}
                </span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Payment Amount (LKR) *
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={amountPaid}
                  onChange={(e) => {
                    setAmountPaid(e.target.value);
                    setAllowAdvance(false);
                  }}
                  placeholder="0.00"
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
                {openPayableDec.gt(0) && (
                  <button
                    type="button"
                    onClick={() => setAmountPaid(formatMoneyFixed(openPayableDec))}
                    className="min-h-[44px] shrink-0 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                  >
                    Full Payable
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Payment Method *
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as SupplierPaymentMethod)}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
              >
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CHEQUE">Cheque (Outgoing PD Cheque)</option>
              </select>
            </div>
          </div>

          {/* Conditional Cheque Details */}
          {paymentMethod === 'CHEQUE' ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-indigo-900">
                <Calendar className="h-4 w-4 text-indigo-600" />
                <span>Outgoing Post-Dated Cheque Details (Auto-Tracked in Cheques Module)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Cheque Number *
                  </label>
                  <input
                    type="text"
                    required
                    value={chequeNumber}
                    onChange={(e) => setChequeNumber(e.target.value)}
                    placeholder="e.g. 884210"
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Bank &amp; Branch *
                  </label>
                  <input
                    type="text"
                    required
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    placeholder="e.g. Commercial Bank"
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Cheque Due Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Reference Number (Optional)
              </label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Bank slip ref / voucher #"
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>
          )}

          {/* GRN Allocation Mode */}
          {selectedSupplier && openGrns.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="flex items-center gap-1.5 text-slate-800 font-bold">
                  <CheckSquare className="h-4 w-4 text-indigo-600" />
                  <span>GRN Settlement Allocation ({openGrns.length} unpaid)</span>
                </div>
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setAllocationMode('FIFO')}
                    className={`min-h-[36px] rounded-md px-3 cursor-pointer ${
                      allocationMode === 'FIFO'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    FIFO Auto-Allocate
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllocationMode('MANUAL')}
                    className={`min-h-[36px] rounded-md px-3 cursor-pointer ${
                      allocationMode === 'MANUAL'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Manual Per-GRN
                  </button>
                </div>
              </div>

              {allocationMode === 'FIFO' ? (
                <p className="text-[11px] text-slate-500">
                  Oldest unpaid GRNs will be settled automatically first, in strict date order.
                </p>
              ) : (
                <div className="space-y-2">
                  <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                    {openGrns.map((grn) => {
                      const isChecked = manualAllocations[grn.id] !== undefined;
                      return (
                        <div
                          key={grn.public_id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5"
                        >
                          <label className="flex items-start gap-2.5 cursor-pointer flex-1">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleGrnAllocation(grn.id, grn.remaining_unpaid)}
                              className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                            />
                            <div>
                              <span className="font-mono font-bold text-indigo-700">
                                {grn.grn_number}
                              </span>
                              <span className="ml-2 text-[11px] text-slate-500">
                                {grn.received_date} ({grn.age_days}d)
                              </span>
                              <div className="text-[11px] text-slate-600">
                                Unpaid: <strong className="text-amber-700">{formatLKR(grn.remaining_unpaid)}</strong>
                                {' / '}
                                {formatLKR(grn.total_amount)}
                              </div>
                            </div>
                          </label>

                          {isChecked && (
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              max={grn.remaining_unpaid}
                              value={manualAllocations[grn.id]}
                              onChange={(e) =>
                                setManualAllocations((prev) => ({
                                  ...prev,
                                  [grn.id]: e.target.value,
                                }))
                              }
                              className="w-full sm:w-36 min-h-[40px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-bold text-right text-slate-900 focus:border-indigo-600 focus:outline-none"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span>
                      Manual Allocated Total:{' '}
                      <strong className="text-slate-900">{formatLKR(manualTotalDec)}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={handleFillAmountFromManual}
                      disabled={manualTotalDec.lte(0)}
                      className="rounded-md bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40 cursor-pointer"
                    >
                      Set Payment = Selected Total
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Overpayment / Supplier Advance Credit Guard */}
          {requiresAdvanceConfirmation && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2.5">
              <div className="flex items-start gap-2 text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <div className="text-xs leading-relaxed">
                  <strong>Overpayment / Advance Credit Detected:</strong> Payment amount (
                  <strong>{formatLKR(amountPaidDec)}</strong>) exceeds current open payable (
                  <strong>{formatLKR(openPayableDec)}</strong>) by{' '}
                  <strong>{formatLKR(amountPaidDec.minus(openPayableDec))}</strong>. Confirm below to
                  store the excess as Supplier Advance Credit.
                </div>
              </div>
              <label className="flex min-h-[44px] items-center gap-2.5 rounded-lg border border-amber-200 bg-white px-3 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowAdvance}
                  onChange={(e) => setAllowAdvance(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-600"
                />
                <span className="text-xs font-bold text-slate-900">
                  Confirm excess payment as Supplier Advance Credit
                </span>
              </label>
            </div>
          )}

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Notes (Optional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional settlement notes..."
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={payMutation.isPending}
              className="min-h-[44px] rounded-xl bg-emerald-600 px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              {payMutation.isPending ? 'Recording...' : 'Record Payment Voucher'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
