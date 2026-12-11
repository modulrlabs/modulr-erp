import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Layers,
  RefreshCw,
} from 'lucide-react';
import { getProducts } from '../../api/inventory';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { usePermission } from '../../hooks/usePermission';
import { formatLKR, formatQuantityFixed } from '../../lib/money';
import type { Product, ProductBatch } from '../../types/erp';
import { getProductBatches } from './inventory.api';

function getLocalDatePlusDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getExpiryBadge(batch: ProductBatch, cutoff30: string): {
  label: string;
  className: string;
} {
  if (!batch.expiry_date) {
    return {
      label: 'No Expiry',
      className: 'bg-slate-100 text-slate-600 border-slate-200',
    };
  }
  if (batch.is_expired) {
    return {
      label: 'Expired',
      className: 'bg-red-50 text-red-700 border-red-200',
    };
  }
  if (batch.expiry_date <= cutoff30) {
    return {
      label: 'Expiring ≤ 30d',
      className: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  return {
    label: 'OK',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  };
}

export const BatchesTab: React.FC = () => {
  const canViewCostPrice = usePermission('inventory.view_cost_price');

  const [page, setPage] = useState(1);
  const [productUuid, setProductUuid] = useState('');
  const [hasStockOnly, setHasStockOnly] = useState(true);
  const [expiringDays, setExpiringDays] = useState<string>('');

  const cutoff30 = useMemo(() => getLocalDatePlusDays(30), []);

  const batchesQuery = useQuery({
    queryKey: ['batches', { page, productUuid, hasStockOnly, expiringDays }],
    queryFn: () =>
      getProductBatches({
        page,
        product: productUuid || undefined,
        has_stock: hasStockOnly ? true : undefined,
        expiring_within_days: expiringDays ? parseInt(expiringDays, 10) : undefined,
      }),
  });

  const batches = batchesQuery.data?.results ?? [];
  const totalCount = batchesQuery.data?.count ?? 0;
  const hasNext = Boolean(batchesQuery.data?.next);
  const hasPrev = Boolean(batchesQuery.data?.previous);

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col lg:flex-row gap-3">
        <div className="flex-1 min-w-0">
          <AsyncSearchableSelect<Product>
            ariaLabel="Filter batches by product"
            value={productUuid}
            onChange={(nextUuid) => {
              setProductUuid(nextUuid);
              setPage(1);
            }}
            fetchPage={({ page: p, pageSize, search }) =>
              getProducts({ page: p, page_size: pageSize, search: search || undefined })
            }
            queryKeyPrefix={['products', 'async-select']}
            getOptionValue={(p) => p.public_id}
            getOptionLabel={(p) => p.name}
            getOptionSublabel={(p) =>
              `Stock: ${formatQuantityFixed(p.stock_quantity)} ${p.unit_of_measure || 'pcs'}`
            }
            allowClear
            placeholder="All Products"
            clearLabel="All Products"
            searchPlaceholder="Search products by name, SKU, barcode..."
          />
        </div>

        <div className="sm:w-52">
          <select
            aria-label="Expiring within preset"
            value={expiringDays}
            onChange={(e) => {
              setExpiringDays(e.target.value);
              setPage(1);
            }}
            className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-700 bg-white focus:border-indigo-600 focus:outline-none"
          >
            <option value="">Expiring Within: All</option>
            <option value="7">Expiring ≤ 7 Days</option>
            <option value="30">Expiring ≤ 30 Days</option>
            <option value="60">Expiring ≤ 60 Days</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => {
            setHasStockOnly((prev) => !prev);
            setPage(1);
          }}
          className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-4 py-2 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
            hasStockOnly
              ? 'border-indigo-400 bg-indigo-50 text-indigo-800'
              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Layers className="h-4 w-4" />
          <span>Has Stock Only</span>
        </button>

        <button
          type="button"
          onClick={() => batchesQuery.refetch()}
          disabled={batchesQuery.isFetching}
          title="Reload Batches"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
        >
          <RefreshCw className={`h-4 w-4 ${batchesQuery.isFetching ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {batchesQuery.isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load product batches.</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {batchesQuery.isLoading && batches.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">Loading batches...</div>
        ) : batches.length === 0 ? (
          <div className="py-12 text-center text-slate-400">
            <CalendarClock className="h-8 w-8 mx-auto text-slate-300 stroke-[1.5]" />
            <p className="mt-2 text-sm font-semibold text-slate-700">No batches found</p>
            <p className="text-xs text-slate-400">
              Record a GRN with batch numbers or expiry dates to track FEFO lots
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs divide-y divide-slate-100">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="py-3 pl-4 pr-3">Product Name</th>
                    <th className="py-3 px-3">Batch #</th>
                    <th className="py-3 px-3">Expiry Date</th>
                    <th className="py-3 px-3 text-center">Status</th>
                    <th className="py-3 px-3 text-right">Remaining / Received</th>
                    {canViewCostPrice && <th className="py-3 pr-4 pl-3 text-right">Unit Cost</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {batches.map((batch) => {
                    const badge = getExpiryBadge(batch, cutoff30);
                    return (
                      <tr key={batch.public_id} className="hover:bg-slate-50/70">
                        <td className="py-3 pl-4 pr-3 font-bold text-slate-900">
                          {batch.product_name}
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-700">{batch.batch_number}</td>
                        <td className="py-3 px-3 text-slate-600">
                          {batch.expiry_date || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span className="font-bold text-slate-900">
                            {formatQuantityFixed(batch.quantity_remaining)}
                          </span>
                          <span className="text-slate-400 ml-1">
                            / {formatQuantityFixed(batch.quantity_received)}
                          </span>
                        </td>
                        {canViewCostPrice && (
                          <td className="py-3 pr-4 pl-3 text-right font-semibold text-purple-700">
                            {batch.unit_cost !== undefined ? formatLKR(batch.unit_cost) : '—'}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {batches.map((batch) => {
                const badge = getExpiryBadge(batch, cutoff30);
                return (
                  <div key={batch.public_id} className="p-4 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{batch.product_name}</p>
                        <p className="font-mono text-slate-600">Batch: {batch.batch_number}</p>
                      </div>
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-600">
                      <span>Expiry: {batch.expiry_date || 'None'}</span>
                      <span>
                        Rem: <strong className="text-slate-900">{formatQuantityFixed(batch.quantity_remaining)}</strong> /{' '}
                        {formatQuantityFixed(batch.quantity_received)}
                      </span>
                    </div>
                    {canViewCostPrice && batch.unit_cost !== undefined && (
                      <p className="text-[11px] font-semibold text-purple-700">
                        Unit Cost: {formatLKR(batch.unit_cost)}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Pagination Footer */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
          <span>
            Showing <span className="font-semibold text-slate-800">{batches.length}</span> of{' '}
            <span className="font-semibold text-slate-800">{totalCount}</span> batches (Page {page})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev || batchesQuery.isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || batchesQuery.isLoading}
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
