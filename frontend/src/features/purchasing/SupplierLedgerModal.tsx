import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, BookOpen, PackageMinus, X } from 'lucide-react';
import { Can } from '../../components/Can';
import { formatLKR, parseMoney } from '../../lib/money';
import type { Supplier, SupplierLedgerEntryType } from '../../types/erp';
import { getSupplierLedger } from './purchasing.api';

interface SupplierLedgerModalProps {
  supplier: Supplier | null;
  onClose: () => void;
  onRecordPayment: (supplier: Supplier) => void;
  onRecordReturn: (supplier: Supplier) => void;
}

const ENTRY_BADGE: Record<SupplierLedgerEntryType, string> = {
  GRN_PURCHASE: 'bg-amber-50 text-amber-800 border-amber-200',
  PAYMENT: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  PAYMENT_REVERSAL: 'bg-red-50 text-red-700 border-red-200',
  SUPPLIER_RETURN: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  ADVANCE_ADJUSTMENT: 'bg-slate-100 text-slate-700 border-slate-200',
};

export const SupplierLedgerModal: React.FC<SupplierLedgerModalProps> = ({
  supplier,
  onClose,
  onRecordPayment,
  onRecordReturn,
}) => {
  const ledgerQuery = useQuery({
    queryKey: ['supplier-ledger', supplier?.public_id],
    queryFn: () => getSupplierLedger(supplier!.public_id),
    enabled: Boolean(supplier?.public_id),
  });

  if (!supplier) return null;

  const liveSupplier = ledgerQuery.data?.supplier ?? supplier;
  const openGrns = ledgerQuery.data?.open_grns ?? [];
  const entries = ledgerQuery.data?.entries ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-3 sm:p-4">
      <div className="relative w-full max-w-4xl rounded-2xl bg-white shadow-2xl border border-slate-100 max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 shrink-0">
              <BookOpen className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                {liveSupplier.name} — Supplier Statement
              </h2>
              <p className="text-xs text-slate-500">
                {liveSupplier.contact_person || 'No primary contact'} •{' '}
                {liveSupplier.phone || 'No phone recorded'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Can permission="purchasing.manage">
              <button
                type="button"
                onClick={() => onRecordReturn(liveSupplier)}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
              >
                <PackageMinus className="h-4 w-4" />
                <span>Return (DN)</span>
              </button>
              <button
                type="button"
                onClick={() => onRecordPayment(liveSupplier)}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
              >
                <Banknote className="h-4 w-4" />
                <span>Record Payment</span>
              </button>
            </Can>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200 cursor-pointer"
              aria-label="Close statement"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Derived KPI Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                Outstanding Payable
              </span>
              <div className="text-xl font-black text-amber-900 mt-1">
                {formatLKR(liveSupplier.total_payable_balance)}
              </div>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-800">
                Advance Credit
              </span>
              <div className="text-xl font-black text-indigo-900 mt-1">
                {formatLKR(liveSupplier.advance_credit_balance ?? '0.00')}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                Open Unpaid GRNs
              </span>
              <div className="text-xl font-black text-slate-900 mt-1">
                {openGrns.length}
              </div>
            </div>
          </div>

          {ledgerQuery.isLoading ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Loading immutable supplier ledger...
            </div>
          ) : ledgerQuery.isError ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700">
              Failed to load supplier ledger entries.
            </div>
          ) : (
            <>
              {/* Open Unpaid GRNs */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Open Unpaid GRNs ({openGrns.length})
                </h3>
                {openGrns.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-xs text-slate-500">
                    No unpaid GRNs for this supplier.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                          <th className="py-2.5 px-3">GRN #</th>
                          <th className="py-2.5 px-3">Date / Age</th>
                          <th className="py-2.5 px-3 text-right">GRN Total</th>
                          <th className="py-2.5 px-3 text-right">Allocated / Paid</th>
                          <th className="py-2.5 px-3 text-right">Returned</th>
                          <th className="py-2.5 px-3 text-right">Remaining Unpaid</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {openGrns.map((g) => {
                          const totalSettled = parseMoney(g.amount_paid).plus(
                            parseMoney(g.allocated_paid_amount)
                          );
                          return (
                            <tr key={g.public_id} className="hover:bg-slate-50/60">
                              <td className="py-2.5 px-3 font-mono font-bold text-indigo-700">
                                {g.grn_number}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600">
                                {g.received_date}{' '}
                                <span
                                  className={`ml-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    g.age_days > 60
                                      ? 'bg-red-100 text-red-700'
                                      : g.age_days > 30
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  {g.age_days}d
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-700">
                                {formatLKR(g.total_amount)}
                              </td>
                              <td className="py-2.5 px-3 text-right text-emerald-700 font-semibold">
                                {formatLKR(totalSettled)}
                              </td>
                              <td className="py-2.5 px-3 text-right text-indigo-700">
                                {formatLKR(g.returned_credit_amount)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-black text-amber-700">
                                {formatLKR(g.remaining_unpaid)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Immutable Ledger History */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Chronological Ledger History ({entries.length})
                </h3>
                {entries.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-xs text-slate-500">
                    No ledger entries posted yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                          <th className="py-2.5 px-3">Timestamp</th>
                          <th className="py-2.5 px-3">Type</th>
                          <th className="py-2.5 px-3">Reference</th>
                          <th className="py-2.5 px-3">Notes / User</th>
                          <th className="py-2.5 px-3 text-right">Debit (+)</th>
                          <th className="py-2.5 px-3 text-right">Credit (-)</th>
                          <th className="py-2.5 px-3 text-right">Running Bal.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {entries.map((entry) => {
                          const debit = parseMoney(entry.debit_amount);
                          const credit = parseMoney(entry.credit_amount);
                          return (
                            <tr key={entry.public_id} className="hover:bg-slate-50/60">
                              <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">
                                {new Date(entry.created_at).toLocaleDateString()}{' '}
                                <span className="text-[10px]">
                                  {new Date(entry.created_at).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                    ENTRY_BADGE[entry.entry_type] || ENTRY_BADGE.ADVANCE_ADJUSTMENT
                                  }`}
                                >
                                  {entry.entry_type_display}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold text-slate-800">
                                {entry.reference_number || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 max-w-xs">
                                <div className="truncate">{entry.notes || '—'}</div>
                                <div className="text-[10px] text-slate-400">
                                  by {entry.created_by_name}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right font-semibold text-amber-700">
                                {debit.gt(0) ? formatLKR(debit) : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-semibold text-emerald-700">
                                {credit.gt(0) ? formatLKR(credit) : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-black text-slate-900">
                                {entry.running_balance !== undefined
                                  ? formatLKR(entry.running_balance)
                                  : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
