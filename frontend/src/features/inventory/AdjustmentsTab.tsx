import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardEdit,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { getProducts } from '../../api/inventory';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { Can } from '../../components/Can';
import { formatQuantityFixed, parseQuantity } from '../../lib/money';
import type { Product, StockAdjustmentType } from '../../types/erp';
import { getStockAdjustments } from './inventory.api';
import { NewAdjustmentModal } from './NewAdjustmentModal';

function getTypeBadgeClass(type: StockAdjustmentType): string {
  switch (type) {
    case 'EXPIRED':
    case 'DAMAGE':
    case 'THEFT_LOSS':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'RETURN_TO_SUPPLIER':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'AUDIT_CORRECTION':
    default:
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
  }
}

export const AdjustmentsTab: React.FC<{ onAdjusted?: () => void }> = ({ onAdjusted }) => {
  const [page, setPage] = useState(1);
  const [productUuid, setProductUuid] = useState('');
  const [adjustmentType, setAdjustmentType] = useState<StockAdjustmentType | ''>('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const adjustmentsQuery = useQuery({
    queryKey: ['stock-adjustments', { page, productUuid, adjustmentType }],
    queryFn: () =>
      getStockAdjustments({
        page,
        product: productUuid || undefined,
        adjustment_type: adjustmentType || undefined,
      }),
  });

  const adjustments = adjustmentsQuery.data?.results ?? [];
  const totalCount = adjustmentsQuery.data?.count ?? 0;
  const hasNext = Boolean(adjustmentsQuery.data?.next);
  const hasPrev = Boolean(adjustmentsQuery.data?.previous);

  return (
    <div className="space-y-4">
      {toastMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Filter & Action Toolbar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col lg:flex-row gap-3">
        <div className="flex-1 min-w-0">
          <AsyncSearchableSelect<Product>
            ariaLabel="Filter adjustments by product"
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

        <div className="sm:w-56">
          <select
            aria-label="Filter by adjustment type"
            value={adjustmentType}
            onChange={(e) => {
              setAdjustmentType(e.target.value as StockAdjustmentType | '');
              setPage(1);
            }}
            className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-700 bg-white focus:border-indigo-600 focus:outline-none"
          >
            <option value="">All Types</option>
            <option value="DAMAGE">Damage</option>
            <option value="EXPIRED">Expired</option>
            <option value="THEFT_LOSS">Theft / Loss</option>
            <option value="AUDIT_CORRECTION">Audit Correction</option>
            <option value="RETURN_TO_SUPPLIER">Return to Supplier</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => adjustmentsQuery.refetch()}
            disabled={adjustmentsQuery.isFetching}
            title="Reload Adjustments"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${adjustmentsQuery.isFetching ? 'animate-spin' : ''}`} />
          </button>

          <Can permission="inventory.manage_products">
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>New Stock Adjustment</span>
            </button>
          </Can>
        </div>
      </div>

      {adjustmentsQuery.isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load stock adjustments.</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {adjustmentsQuery.isLoading && adjustments.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            Loading stock adjustments...
          </div>
        ) : adjustments.length === 0 ? (
          <div className="py-12 text-center text-slate-400">
            <ClipboardEdit className="h-8 w-8 mx-auto text-slate-300 stroke-[1.5]" />
            <p className="mt-2 text-sm font-semibold text-slate-700">No adjustments recorded</p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs divide-y divide-slate-100">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="py-3 pl-4 pr-3">Date</th>
                    <th className="py-3 px-3">Product</th>
                    <th className="py-3 px-3">Batch #</th>
                    <th className="py-3 px-3 text-center">Type</th>
                    <th className="py-3 px-3 text-right">Qty Change</th>
                    <th className="py-3 px-3">Reason</th>
                    <th className="py-3 pr-4 pl-3">Adjusted By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {adjustments.map((adj) => {
                    const qtyDec = parseQuantity(adj.quantity_change);
                    const isPositive = qtyDec.gt(0);
                    return (
                      <tr key={adj.public_id} className="hover:bg-slate-50/70">
                        <td className="py-3 pl-4 pr-3 text-slate-500 whitespace-nowrap">
                          {new Date(adj.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-3 font-bold text-slate-900">{adj.product_name}</td>
                        <td className="py-3 px-3 font-mono text-slate-600">
                          {adj.batch_number || '—'}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${getTypeBadgeClass(
                              adj.adjustment_type
                            )}`}
                          >
                            {adj.adjustment_type_display || adj.adjustment_type}
                          </span>
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-black ${
                            isPositive ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {isPositive ? '+' : ''}
                          {formatQuantityFixed(adj.quantity_change)}
                        </td>
                        <td className="py-3 px-3 text-slate-600 max-w-xs truncate">{adj.reason}</td>
                        <td className="py-3 pr-4 pl-3 text-slate-600">{adj.adjusted_by_name}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {adjustments.map((adj) => {
                const qtyDec = parseQuantity(adj.quantity_change);
                const isPositive = qtyDec.gt(0);
                return (
                  <div key={adj.public_id} className="p-4 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{adj.product_name}</p>
                        <p className="text-[11px] text-slate-500">
                          {new Date(adj.created_at).toLocaleString()}
                        </p>
                      </div>
                      <span
                        className={`text-sm font-black ${
                          isPositive ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {isPositive ? '+' : ''}
                        {formatQuantityFixed(adj.quantity_change)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${getTypeBadgeClass(
                          adj.adjustment_type
                        )}`}
                      >
                        {adj.adjustment_type_display || adj.adjustment_type}
                      </span>
                      <span className="text-slate-500">
                        {adj.batch_number ? `Batch: ${adj.batch_number} • ` : ''}
                        By {adj.adjusted_by_name}
                      </span>
                    </div>

                    <p className="text-slate-600">{adj.reason}</p>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Pagination Footer */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
          <span>
            Showing <span className="font-semibold text-slate-800">{adjustments.length}</span> of{' '}
            <span className="font-semibold text-slate-800">{totalCount}</span> adjustments (Page{' '}
            {page})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev || adjustmentsQuery.isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || adjustmentsQuery.isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      <NewAdjustmentModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={() => {
          setToastMsg('Stock adjustment recorded.');
          setTimeout(() => setToastMsg(null), 3500);
          onAdjusted?.();
        }}
      />
    </div>
  );
};
