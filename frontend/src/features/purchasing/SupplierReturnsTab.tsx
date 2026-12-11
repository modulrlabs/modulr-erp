import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  PackageMinus,
  Plus,
  Printer,
  Search,
} from 'lucide-react';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { Can } from '../../components/Can';
import { formatLKR, parseQuantity } from '../../lib/money';
import type { Supplier, SupplierReturn } from '../../types/erp';
import { getSupplierReturns, getSuppliers } from './purchasing.api';

interface SupplierReturnsTabProps {
  onOpenNewReturn: () => void;
  onPrintDebitNote: (supplierReturn: SupplierReturn) => void;
}

export const SupplierReturnsTab: React.FC<SupplierReturnsTabProps> = ({
  onOpenNewReturn,
  onPrintDebitNote,
}) => {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [supplierUuid, setSupplierUuid] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const returnsQuery = useQuery({
    queryKey: [
      'supplier-returns',
      { page, search: debouncedSearch, supplier: supplierUuid, date_from: dateFrom, date_to: dateTo },
    ],
    queryFn: () =>
      getSupplierReturns({
        page,
        search: debouncedSearch || undefined,
        supplier: supplierUuid || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      }),
  });

  const returnsList = returnsQuery.data?.results ?? [];
  const totalCount = returnsQuery.data?.count ?? 0;
  const hasPrev = Boolean(returnsQuery.data?.previous);
  const hasNext = Boolean(returnsQuery.data?.next);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="relative flex-1">
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">
            <Search className="h-4 w-4" />
          </div>
          <input
            type="text"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(1);
            }}
            placeholder="Search DN #, supplier, or reason..."
            className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-10 pr-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <AsyncSearchableSelect<Supplier>
            ariaLabel="Filter returns by supplier"
            value={supplierUuid}
            onChange={(nextUuid) => {
              setSupplierUuid(nextUuid);
              setPage(1);
            }}
            fetchPage={({ page: p, pageSize, search }) =>
              getSuppliers({ page: p, page_size: pageSize, search: search || undefined })
            }
            queryKeyPrefix={['suppliers', 'async-select']}
            getOptionValue={(s) => s.public_id}
            getOptionLabel={(s) => s.name}
            getOptionSublabel={(s) => s.phone || s.contact_person || undefined}
            allowClear
            placeholder="All Suppliers"
            clearLabel="All Suppliers"
            searchPlaceholder="Search suppliers..."
          />

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            aria-label="Date from"
            className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
          />

          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            aria-label="Date to"
            className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <Can permission="purchasing.manage">
          <button
            type="button"
            onClick={onOpenNewReturn}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-amber-700 cursor-pointer shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>New Debit Note</span>
          </button>
        </Can>
      </div>

      {returnsQuery.isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load supplier returns.</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {returnsQuery.isLoading ? (
          <div className="p-8 text-center text-xs sm:text-sm text-slate-500">
            Loading supplier returns...
          </div>
        ) : returnsList.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <PackageMinus className="h-8 w-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">No supplier returns found</p>
            <p className="text-xs text-slate-500">
              Debit notes issued for damaged or recalled stock returned to suppliers will appear here.
            </p>
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3 pl-4 pr-3">Debit Note #</th>
                    <th className="py-3 px-3">Date</th>
                    <th className="py-3 px-3">Supplier</th>
                    <th className="py-3 px-3">Linked GRN</th>
                    <th className="py-3 px-3">Returned Items</th>
                    <th className="py-3 px-3">Reason</th>
                    <th className="py-3 px-3 text-right">Total Credit</th>
                    <th className="py-3 pr-4 pl-3 text-right">Document</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {returnsList.map((ret) => (
                    <tr key={ret.public_id} className="hover:bg-slate-50/60">
                      <td className="py-3 pl-4 pr-3 font-mono font-bold text-amber-800">
                        {ret.debit_note_number}
                      </td>
                      <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                        {new Date(ret.created_at).toLocaleDateString()}
                      </td>
                      <td className="py-3 px-3 font-semibold text-slate-900">
                        {ret.supplier_name}
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-600">
                        {ret.grn_number || '—'}
                      </td>
                      <td className="py-3 px-3 text-slate-700">
                        {ret.items.map((it) => (
                          <div key={it.public_id} className="text-[11px]">
                            <span className="font-semibold">{it.product_name}</span>{' '}
                            <span className="text-slate-500">
                              × {parseQuantity(it.return_qty).toString()}
                            </span>
                          </div>
                        ))}
                      </td>
                      <td className="py-3 px-3 text-slate-600 max-w-xs truncate">
                        {ret.reason || '—'}
                      </td>
                      <td className="py-3 px-3 text-right font-black text-indigo-700 whitespace-nowrap">
                        {formatLKR(ret.total_amount)}
                      </td>
                      <td className="py-3 pr-4 pl-3 text-right">
                        <button
                          type="button"
                          onClick={() => onPrintDebitNote(ret)}
                          className="min-h-[40px] inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          <span>Debit Note</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="md:hidden divide-y divide-slate-100">
              {returnsList.map((ret) => (
                <div key={ret.public_id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-mono font-bold text-amber-800">
                        {ret.debit_note_number}
                      </p>
                      <p className="text-xs font-bold text-slate-900">{ret.supplier_name}</p>
                    </div>
                    <span className="text-xs text-slate-500">
                      {new Date(ret.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 space-y-0.5">
                    {ret.items.map((it) => (
                      <div key={it.public_id}>
                        {it.product_name} × {parseQuantity(it.return_qty).toString()} (
                        {formatLKR(it.line_total)})
                      </div>
                    ))}
                  </div>
                  {ret.reason && (
                    <p className="text-[11px] text-slate-500">Reason: {ret.reason}</p>
                  )}
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-base font-black text-indigo-700">
                      {formatLKR(ret.total_amount)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onPrintDebitNote(ret)}
                      className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-50 px-4 py-2 text-xs font-bold text-indigo-700"
                    >
                      <Printer className="h-4 w-4" />
                      <span>Debit Note</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
          <span>
            Showing <span className="font-semibold text-slate-800">{returnsList.length}</span> of{' '}
            <span className="font-semibold text-slate-800">{totalCount}</span> debit notes (Page{' '}
            {page})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev || returnsQuery.isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || returnsQuery.isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
