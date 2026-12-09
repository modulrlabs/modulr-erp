import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Banknote,
  BookOpen,
  CalendarClock,
  Clock,
  MessageCircle,
  Wallet,
} from 'lucide-react';
import { Can } from '../../components/Can';
import { formatLKR, parseMoney } from '../../lib/money';
import {
  buildSupplierChequeAlertWhatsAppText,
  openWhatsAppShare,
} from '../../lib/whatsapp';
import type { PayablesAgingSupplierRow, Supplier } from '../../types/erp';
import { getPayablesAgingReport } from './purchasing.api';

interface PayablesAgingTabProps {
  shopName?: string | null;
  onOpenLedger: (supplier: Supplier) => void;
  onRecordPayment: (supplier: Supplier) => void;
}

function rowToSupplierStub(row: PayablesAgingSupplierRow): Supplier {
  return {
    id: row.supplier_id,
    public_id: row.supplier_public_id,
    name: row.supplier_name,
    contact_person: '',
    phone: row.phone,
    email: '',
    address: '',
    total_payable_balance: row.total_payable,
    advance_credit_balance: row.advance_credit,
  };
}

export const PayablesAgingTab: React.FC<PayablesAgingTabProps> = ({
  shopName,
  onOpenLedger,
  onRecordPayment,
}) => {
  const agingQuery = useQuery({
    queryKey: ['payables-aging'],
    queryFn: getPayablesAgingReport,
  });

  if (agingQuery.isLoading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs sm:text-sm text-slate-500">
        Computing payables aging buckets &amp; upcoming outgoing cheques...
      </div>
    );
  }

  if (agingQuery.isError || !agingQuery.data) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>Failed to load payables aging report.</span>
      </div>
    );
  }

  const { summary, suppliers, upcoming_outgoing_cheques, whatsapp_supplier_alerts_enabled, as_of_date } =
    agingQuery.data;

  return (
    <div className="space-y-5">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-amber-800">
            <span>Total Outstanding Payables</span>
            <Wallet className="h-4 w-4 text-amber-600" />
          </div>
          <div className="text-2xl font-black text-amber-900 mt-1.5">
            {formatLKR(summary.total_payable)}
          </div>
          <p className="text-[11px] text-amber-700 mt-1">
            As of {as_of_date} • {summary.supplier_count} active account(s)
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-3 gap-2">
          <div>
            <span className="text-[10px] font-bold uppercase text-slate-500">0–30 Days</span>
            <div className="text-sm font-black text-slate-900 mt-1">
              {formatLKR(summary.bucket_0_30)}
            </div>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-amber-600">31–60 Days</span>
            <div className="text-sm font-black text-amber-700 mt-1">
              {formatLKR(summary.bucket_31_60)}
            </div>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-red-600">60+ Days</span>
            <div className="text-sm font-black text-red-700 mt-1">
              {formatLKR(summary.bucket_60_plus)}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-800">
              Supplier Advance Credits
            </span>
            <div className="text-xl font-black text-indigo-900 mt-1">
              {formatLKR(summary.total_advance_credit)}
            </div>
            <p className="text-[11px] text-indigo-700 mt-1">
              Upcoming cheques (7d): <strong>{summary.upcoming_cheques_count}</strong> (
              {formatLKR(summary.upcoming_cheques_total)})
            </p>
          </div>
          <CalendarClock className="h-6 w-6 text-indigo-500 shrink-0" />
        </div>
      </div>

      {/* Upcoming Outgoing PD Cheques (Next 7 Days) */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-bold text-slate-900">
              Upcoming Outgoing Supplier Cheques (Next 7 Days)
            </h3>
          </div>
          <span className="text-[11px] text-slate-500">
            {whatsapp_supplier_alerts_enabled
              ? 'WhatsApp cheque reminders enabled'
              : 'Enable WhatsApp supplier alerts in Settings for 1-click links'}
          </span>
        </div>

        {upcoming_outgoing_cheques.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No outgoing supplier PD cheques maturing in the next 7 days.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {upcoming_outgoing_cheques.map((chq) => (
              <div
                key={chq.public_id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 hover:bg-slate-50/60"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm font-bold text-slate-900">
                      #{chq.cheque_number}
                    </span>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                      {chq.days_until_due === 0
                        ? 'Due Today'
                        : `Due in ${chq.days_until_due} day(s)`}
                    </span>
                    <span className="text-xs font-semibold text-indigo-700">
                      {chq.supplier_name}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    {chq.bank_name} • Due: <strong>{chq.due_date}</strong>
                  </p>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  <span className="text-base font-black text-slate-900">
                    {formatLKR(chq.amount)}
                  </span>
                  {whatsapp_supplier_alerts_enabled && (
                    <button
                      type="button"
                      onClick={() =>
                        openWhatsAppShare(
                          buildSupplierChequeAlertWhatsAppText(chq, shopName),
                          chq.supplier_phone
                        )
                      }
                      className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                    >
                      <MessageCircle className="h-4 w-4" />
                      <span>WhatsApp</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Aging Breakdown by Supplier */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-100 bg-slate-50/80 px-4 py-3">
          <h3 className="text-sm font-bold text-slate-900">
            Supplier Aging Breakdown
          </h3>
        </div>

        {suppliers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            All supplier accounts have zero payable and zero advance balances.
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3 pl-4 pr-3">Supplier</th>
                    <th className="py-3 px-3 text-center">Open GRNs</th>
                    <th className="py-3 px-3 text-right">0–30 Days</th>
                    <th className="py-3 px-3 text-right">31–60 Days</th>
                    <th className="py-3 px-3 text-right">60+ Days</th>
                    <th className="py-3 px-3 text-right">Total Payable</th>
                    <th className="py-3 px-3 text-right">Advance</th>
                    <th className="py-3 pr-4 pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {suppliers.map((row) => {
                    const stub = rowToSupplierStub(row);
                    const hasOver60 = parseMoney(row.bucket_60_plus).gt(0);
                    return (
                      <tr key={row.supplier_public_id} className="hover:bg-slate-50/60">
                        <td className="py-3 pl-4 pr-3">
                          <div className="font-bold text-slate-900">{row.supplier_name}</div>
                          <div className="text-[11px] text-slate-500">{row.phone || '—'}</div>
                        </td>
                        <td className="py-3 px-3 text-center font-semibold text-slate-700">
                          {row.open_grn_count}
                        </td>
                        <td className="py-3 px-3 text-right text-slate-700">
                          {formatLKR(row.bucket_0_30)}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-amber-700">
                          {formatLKR(row.bucket_31_60)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-bold ${
                            hasOver60 ? 'text-red-600' : 'text-slate-400'
                          }`}
                        >
                          {formatLKR(row.bucket_60_plus)}
                        </td>
                        <td className="py-3 px-3 text-right font-black text-amber-800">
                          {formatLKR(row.total_payable)}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-indigo-700">
                          {formatLKR(row.advance_credit)}
                        </td>
                        <td className="py-3 pr-4 pl-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenLedger(stub)}
                              className="min-h-[40px] inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              <BookOpen className="h-3.5 w-3.5" />
                              <span>Ledger</span>
                            </button>
                            <Can permission="purchasing.manage">
                              {parseMoney(row.total_payable).gt(0) && (
                                <button
                                  type="button"
                                  onClick={() => onRecordPayment(stub)}
                                  className="min-h-[40px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                                >
                                  <Banknote className="h-3.5 w-3.5" />
                                  <span>Pay</span>
                                </button>
                              )}
                            </Can>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="md:hidden divide-y divide-slate-100">
              {suppliers.map((row) => {
                const stub = rowToSupplierStub(row);
                return (
                  <div key={row.supplier_public_id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-slate-900">{row.supplier_name}</div>
                        <div className="text-xs text-slate-500">
                          {row.open_grn_count} open GRN(s)
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-black text-amber-800">
                          {formatLKR(row.total_payable)}
                        </div>
                        {parseMoney(row.advance_credit).gt(0) && (
                          <div className="text-[11px] font-semibold text-indigo-700">
                            Adv: {formatLKR(row.advance_credit)}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2 text-[11px]">
                      <div>
                        <span className="text-slate-500 block">0–30d</span>
                        <strong>{formatLKR(row.bucket_0_30)}</strong>
                      </div>
                      <div>
                        <span className="text-amber-700 block">31–60d</span>
                        <strong className="text-amber-800">{formatLKR(row.bucket_31_60)}</strong>
                      </div>
                      <div>
                        <span className="text-red-600 block">60+d</span>
                        <strong className="text-red-700">{formatLKR(row.bucket_60_plus)}</strong>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenLedger(stub)}
                        className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700"
                      >
                        <BookOpen className="h-4 w-4" />
                        <span>Ledger</span>
                      </button>
                      <Can permission="purchasing.manage">
                        {parseMoney(row.total_payable).gt(0) && (
                          <button
                            type="button"
                            onClick={() => onRecordPayment(stub)}
                            className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white"
                          >
                            <Banknote className="h-4 w-4" />
                            <span>Pay</span>
                          </button>
                        )}
                      </Can>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
