import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Can } from '../../components/Can';
import { formatLKR, parseMoney } from '../../lib/money';
import type { RegisterShift, RegisterShiftStatus } from '../../types/erp';
import { CloseShiftModal } from '../pos/ShiftModals';
import { getRegisterShifts } from '../pos/shifts.api';

function getVarianceBadge(varianceStr: string | null): { label: string; className: string } {
  if (varianceStr === null) {
    return { label: '—', className: 'text-slate-400' };
  }
  const val = parseMoney(varianceStr);
  if (val.isZero()) {
    return {
      label: formatLKR(val),
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    };
  }
  if (val.isNegative()) {
    return {
      label: formatLKR(val),
      className: 'bg-red-50 text-red-700 border-red-200',
    };
  }
  return {
    label: `+${formatLKR(val)}`,
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  };
}

export const RegisterShiftsTab: React.FC = () => {
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<RegisterShiftStatus | ''>('');
  const [counterInput, setCounterInput] = useState('');
  const [debouncedCounter, setDebouncedCounter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedShift, setSelectedShift] = useState<RegisterShift | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedCounter(counterInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [counterInput]);

  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: [
      'shifts',
      'list',
      { page, status: statusFilter, counter: debouncedCounter, dateFrom, dateTo },
    ],
    queryFn: () =>
      getRegisterShifts({
        page,
        status: statusFilter || undefined,
        counter_name: debouncedCounter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      }),
  });

  const shifts = data?.results ?? [];
  const totalCount = data?.count ?? 0;
  const hasNext = Boolean(data?.next);
  const hasPrevious = Boolean(data?.previous);

  return (
    <>
      <div className="print:hidden space-y-4">
        {/* Filter Toolbar */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative lg:col-span-2">
            <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">
              <Search className="h-4 w-4" />
            </div>
            <input
              type="text"
              value={counterInput}
              onChange={(e) => {
                setCounterInput(e.target.value);
                setPage(1);
              }}
              placeholder="Filter by counter name (e.g. Counter #1)..."
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-10 pr-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <select
            aria-label="Filter by shift status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as RegisterShiftStatus | '');
              setPage(1);
            }}
            className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-700 bg-white focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
          >
            <option value="">All Shift Statuses</option>
            <option value="OPEN">Open</option>
            <option value="CLOSED">Closed</option>
          </select>

          <div className="grid grid-cols-2 gap-2">
            <input
              type="date"
              aria-label="Shift opened from"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
            <input
              type="date"
              aria-label="Shift opened to"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {isError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm font-medium text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Failed to load cash register shifts. Please try again.</span>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          {isLoading && shifts.length === 0 ? (
            <div className="py-12 flex flex-col items-center gap-2 text-slate-400">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
              <span className="text-xs">Loading register shifts...</span>
            </div>
          ) : shifts.length === 0 ? (
            <div className="py-12 text-center text-slate-400">
              <Clock className="h-8 w-8 mx-auto text-slate-300 stroke-[1.5]" />
              <p className="mt-2 text-sm font-semibold text-slate-700">No register shifts found</p>
              <p className="text-xs text-slate-400">
                Open a register shift from POS Billing or adjust filters above
              </p>
            </div>
          ) : (
            <>
              {/* Tablet / Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs divide-y divide-slate-100">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    <tr>
                      <th className="py-3 pl-4 pr-3">Counter / Cashier</th>
                      <th className="py-3 px-3">Opened / Closed</th>
                      <th className="py-3 px-3 text-center">Status</th>
                      <th className="py-3 px-3 text-right">Float</th>
                      <th className="py-3 px-3 text-right">Expected Cash</th>
                      <th className="py-3 px-3 text-right">Actual Cash</th>
                      <th className="py-3 px-3 text-right">Variance</th>
                      <th className="py-3 pr-4 pl-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium">
                    {shifts.map((shift) => {
                      const varBadge = getVarianceBadge(shift.variance);
                      const isOpen = shift.status === 'OPEN';
                      return (
                        <tr key={shift.public_id} className="hover:bg-slate-50/70">
                          <td className="py-3 pl-4 pr-3">
                            <div className="font-bold text-slate-900">{shift.counter_name}</div>
                            <div className="text-[11px] text-slate-500">
                              {shift.cashier_name} ({shift.invoice_count} bills)
                              {parseMoney(shift.qr_sales_total).gt(0) && (
                                <span className="ml-1.5 font-semibold text-indigo-700">
                                  • QR: {formatLKR(shift.qr_sales_total)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-slate-600 space-y-0.5">
                            <div>In: {new Date(shift.opened_at).toLocaleString()}</div>
                            {shift.closed_at && (
                              <div className="text-[11px] text-slate-400">
                                Out: {new Date(shift.closed_at).toLocaleString()}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center">
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                                isOpen
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : 'border-slate-200 bg-slate-100 text-slate-700'
                              }`}
                            >
                              {shift.status_display || shift.status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right text-slate-700">
                            {formatLKR(shift.opening_float)}
                          </td>
                          <td className="py-3 px-3 text-right font-bold text-slate-900">
                            {formatLKR(shift.expected_cash)}
                          </td>
                          <td className="py-3 px-3 text-right font-bold text-slate-900">
                            {shift.closing_cash_actual !== null
                              ? formatLKR(shift.closing_cash_actual)
                              : '—'}
                          </td>
                          <td className="py-3 px-3 text-right">
                            {shift.variance !== null ? (
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold ${varBadge.className}`}
                              >
                                {varBadge.label}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 pr-4 pl-3 text-right">
                            {isOpen ? (
                              <Can anyOf={['shifts.manage_own', 'shifts.manage_all']}>
                                <button
                                  type="button"
                                  onClick={() => setSelectedShift(shift)}
                                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700 cursor-pointer"
                                >
                                  <span>Close Shift</span>
                                </button>
                              </Can>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setSelectedShift(shift)}
                                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 cursor-pointer"
                              >
                                <FileText className="h-3.5 w-3.5" />
                                <span>Z-Report</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Stacked Cards */}
              <div className="md:hidden divide-y divide-slate-100">
                {shifts.map((shift) => {
                  const varBadge = getVarianceBadge(shift.variance);
                  const isOpen = shift.status === 'OPEN';
                  return (
                    <div key={shift.public_id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-slate-900">{shift.counter_name}</p>
                          <p className="text-xs text-slate-500">
                            {shift.cashier_name} • {shift.invoice_count} bills
                            {parseMoney(shift.qr_sales_total).gt(0) && (
                              <span className="ml-1.5 font-semibold text-indigo-700">
                                • QR: {formatLKR(shift.qr_sales_total)}
                              </span>
                            )}
                          </p>
                        </div>
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                            isOpen
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-slate-200 bg-slate-100 text-slate-700'
                          }`}
                        >
                          {shift.status_display || shift.status}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5 text-xs">
                        <div>
                          <span className="block text-[10px] font-bold uppercase text-slate-400">
                            Expected Cash
                          </span>
                          <span className="font-bold text-slate-900">
                            {formatLKR(shift.expected_cash)}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="block text-[10px] font-bold uppercase text-slate-400">
                            Actual / Variance
                          </span>
                          {shift.variance !== null ? (
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-bold ${varBadge.className}`}
                            >
                              {varBadge.label}
                            </span>
                          ) : (
                            <span className="text-slate-500">Active Drawer</span>
                          )}
                        </div>
                      </div>

                      {isOpen ? (
                        <Can anyOf={['shifts.manage_own', 'shifts.manage_all']}>
                          <button
                            type="button"
                            onClick={() => setSelectedShift(shift)}
                            className="w-full min-h-[44px] rounded-xl bg-amber-600 px-3 py-2 text-xs font-bold text-white hover:bg-amber-700 cursor-pointer"
                          >
                            Close Shift
                          </button>
                        </Can>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSelectedShift(shift)}
                          className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <FileText className="h-4 w-4" />
                          <span>View / Print Z-Report</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* Pagination */}
          <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
            <span>
              Showing <span className="font-semibold text-slate-800">{shifts.length}</span> of{' '}
              <span className="font-semibold text-slate-800">{totalCount}</span> shifts (Page {page})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!hasPrevious || isLoading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={!hasNext || isLoading}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <CloseShiftModal
        key={selectedShift?.public_id || 'shift-modal-closed'}
        shift={selectedShift}
        onClose={() => setSelectedShift(null)}
      />
    </>
  );
};
