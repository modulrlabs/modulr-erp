import React, { useMemo, useState } from 'react';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, PackageMinus, Plus, Trash2, X } from 'lucide-react';
import { getProducts } from '../../api/inventory';
import {
  formatLKR,
  formatMoneyFixed,
  formatQuantityFixed,
  multiplyMoney,
  parseMoney,
  parseQuantity,
  sumMoney,
} from '../../lib/money';
import type {
  Product,
  ProductBatch,
  Supplier,
  SupplierReturn,
} from '../../types/erp';
import { getProductBatches } from '../inventory/inventory.api';
import {
  createSupplierReturn,
  getSupplierLedger,
  getSuppliers,
} from './purchasing.api';

interface SupplierReturnModalProps {
  isOpen: boolean;
  initialSupplier?: Supplier | null;
  onClose: () => void;
  onSuccess?: (createdReturn: SupplierReturn) => void;
}

interface DraftReturnLine {
  key: string;
  productId: string;
  batchId: string;
  returnQty: string;
  unitCost: string;
}

function makeEmptyReturnLine(index: number): DraftReturnLine {
  return {
    key: `ret-${Date.now()}-${index}`,
    productId: '',
    batchId: '',
    returnQty: '1.000',
    unitCost: '0.00',
  };
}

interface ReturnBatchSelectProps {
  productPublicId: string;
  value: string;
  onSelect: (batch: ProductBatch | null) => void;
}

const ReturnBatchSelect: React.FC<ReturnBatchSelectProps> = ({
  productPublicId,
  value,
  onSelect,
}) => {
  const { data } = useQuery({
    queryKey: ['batches', { product: productPublicId, has_stock: true, page_size: 50 }],
    queryFn: () =>
      getProductBatches({
        product: productPublicId,
        has_stock: true,
        page_size: 50,
      }),
    enabled: Boolean(productPublicId),
  });

  const batches = data?.results ?? [];
  if (batches.length === 0) {
    return null;
  }

  return (
    <div>
      <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
        Batch (Optional)
      </label>
      <select
        value={value}
        onChange={(e) => {
          const picked = batches.find((b) => String(b.id) === e.target.value) ?? null;
          onSelect(picked);
        }}
        className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
      >
        <option value="">-- Any Unsold Stock --</option>
        {batches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.batch_number} {b.expiry_date ? `(Exp: ${b.expiry_date})` : ''} • Rem:{' '}
            {parseQuantity(b.quantity_remaining).toString()}
          </option>
        ))}
      </select>
    </div>
  );
};

export const SupplierReturnModal: React.FC<SupplierReturnModalProps> = ({
  isOpen,
  initialSupplier,
  onClose,
  onSuccess,
}) => {
  const queryClient = useQueryClient();

  const [supplierId, setSupplierId] = useState(() =>
    initialSupplier ? String(initialSupplier.id) : ''
  );
  const [grnId, setGrnId] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<DraftReturnLine[]>(() => [makeEmptyReturnLine(0)]);
  const [formError, setFormError] = useState<string | null>(null);

  const { data: suppliersData } = useQuery({
    queryKey: ['suppliers', { page_size: 100 }],
    queryFn: () => getSuppliers({ page_size: 100 }),
    enabled: isOpen,
  });

  const { data: productsData } = useQuery({
    queryKey: ['products', { page_size: 100 }],
    queryFn: () => getProducts({ page_size: 100 }),
    enabled: isOpen,
  });

  const suppliers = useMemo(() => suppliersData?.results ?? [], [suppliersData]);
  const products = useMemo(() => productsData?.results ?? [], [productsData]);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) {
      map.set(String(p.id), p);
    }
    return map;
  }, [products]);

  const selectedSupplier = useMemo(() => {
    if (initialSupplier && String(initialSupplier.id) === supplierId) {
      return initialSupplier;
    }
    return suppliers.find((s) => String(s.id) === supplierId) ?? null;
  }, [initialSupplier, suppliers, supplierId]);

  const ledgerQuery = useQuery({
    queryKey: ['supplier-ledger', selectedSupplier?.public_id],
    queryFn: () => getSupplierLedger(selectedSupplier!.public_id),
    enabled: isOpen && Boolean(selectedSupplier?.public_id),
  });

  const openGrns = ledgerQuery.data?.open_grns ?? [];

  const lineTotals = useMemo(
    () => lines.map((l) => multiplyMoney(l.returnQty, l.unitCost)),
    [lines]
  );
  const totalReturnCredit = useMemo(() => sumMoney(lineTotals), [lineTotals]);

  const returnMutation = useMutation({
    mutationFn: createSupplierReturn,
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['supplier-returns'] });
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger'] });
      queryClient.invalidateQueries({ queryKey: ['grns'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['batches'] });
      queryClient.invalidateQueries({ queryKey: ['payables-aging'] });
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
          setFormError(resp[0] || 'Failed to record supplier return.');
        } else if (resp && typeof resp === 'object') {
          const firstKey = Object.keys(resp)[0];
          const val = resp[firstKey];
          const message = Array.isArray(val) ? val[0] : val;
          setFormError(firstKey === 'detail' ? String(message) : `${firstKey}: ${message}`);
        } else {
          setFormError('Failed to record supplier return.');
        }
      } else {
        setFormError('An unexpected error occurred.');
      }
    },
  });

  if (!isOpen) return null;

  const updateLine = (key: string, patch: Partial<DraftReturnLine>) => {
    setLines((prev) =>
      prev.map((line) => (line.key === key ? { ...line, ...patch } : line))
    );
  };

  const handleProductPick = (key: string, nextProductId: string) => {
    const product = productMap.get(nextProductId);
    updateLine(key, {
      productId: nextProductId,
      batchId: '',
      unitCost: product?.cost_price ?? '0.00',
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const parsedSupplier = parseInt(supplierId, 10);
    if (!parsedSupplier) {
      setFormError('Please select a supplier.');
      return;
    }

    const itemsPayload: {
      product_id: number;
      batch_id?: number | null;
      return_qty: string;
      unit_cost?: string;
    }[] = [];

    for (const line of lines) {
      const pid = parseInt(line.productId, 10);
      if (!pid) {
        setFormError('Please select a product on every return row.');
        return;
      }

      const product = productMap.get(line.productId);
      const qtyDec = parseQuantity(line.returnQty);
      const costDec = parseMoney(line.unitCost);

      if (qtyDec.lte(0)) {
        setFormError(`Return quantity for ${product?.name ?? 'product'} must be greater than 0.`);
        return;
      }

      if (product && qtyDec.gt(parseQuantity(product.stock_quantity))) {
        setFormError(
          `Cannot return ${qtyDec.toString()} of ${product.name}; only ${parseQuantity(product.stock_quantity).toString()} unsold units are in stock.`
        );
        return;
      }

      if (costDec.lt(0)) {
        setFormError('Unit cost cannot be negative.');
        return;
      }

      itemsPayload.push({
        product_id: pid,
        batch_id: line.batchId ? parseInt(line.batchId, 10) : null,
        return_qty: formatQuantityFixed(qtyDec),
        unit_cost: formatMoneyFixed(costDec),
      });
    }

    if (itemsPayload.length === 0) {
      setFormError('Add at least one item to return.');
      return;
    }

    returnMutation.mutate({
      supplier: parsedSupplier,
      grn: grnId ? parseInt(grnId, 10) : null,
      reason: reason.trim() || undefined,
      items: itemsPayload,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-2xl rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
              <PackageMinus className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Return to Supplier (Debit Note)
              </h2>
              <p className="text-xs text-slate-500">
                Deducts unsold store stock and reduces supplier payable via an immutable DN-XXXXX record.
              </p>
            </div>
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
              <select
                required
                disabled={Boolean(initialSupplier)}
                value={supplierId}
                onChange={(e) => {
                  setSupplierId(e.target.value);
                  setGrnId('');
                }}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none disabled:bg-slate-100"
              >
                <option value="">-- Select Supplier --</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} (Payable: {formatLKR(s.total_payable_balance)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Offset Against GRN (Optional)
              </label>
              <select
                value={grnId}
                onChange={(e) => setGrnId(e.target.value)}
                disabled={!selectedSupplier}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none disabled:bg-slate-100"
              >
                <option value="">-- General Supplier Credit --</option>
                {openGrns.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.grn_number} ({g.received_date}) — Unpaid: {formatLKR(g.remaining_unpaid)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-bold uppercase tracking-wider text-slate-700">
                Items Being Returned
              </span>
              <button
                type="button"
                onClick={() => setLines((prev) => [...prev, makeEmptyReturnLine(prev.length)])}
                className="min-h-[38px] inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Item</span>
              </button>
            </div>

            {lines.map((line, idx) => {
              const prod = productMap.get(line.productId);
              const lineTotal = lineTotals[idx] ?? new Decimal(0);

              return (
                <div
                  key={line.key}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-500 uppercase">
                      Item #{idx + 1}
                    </span>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                        Product *
                      </label>
                      <select
                        required
                        value={line.productId}
                        onChange={(e) => handleProductPick(line.key, e.target.value)}
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                      >
                        <option value="">-- Select Product --</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} (In stock: {parseQuantity(p.stock_quantity).toString()})
                          </option>
                        ))}
                      </select>
                    </div>

                    {prod ? (
                      <ReturnBatchSelect
                        productPublicId={prod.public_id}
                        value={line.batchId}
                        onSelect={(batch) => {
                          updateLine(line.key, {
                            batchId: batch ? String(batch.id) : '',
                            unitCost:
                              batch?.unit_cost && parseMoney(batch.unit_cost).gt(0)
                                ? batch.unit_cost
                                : line.unitCost,
                          });
                        }}
                      />
                    ) : (
                      <div />
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                        Return Qty *
                      </label>
                      <input
                        type="number"
                        step="0.001"
                        min="0.001"
                        required
                        value={line.returnQty}
                        onChange={(e) => updateLine(line.key, { returnQty: e.target.value })}
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                        Unit Cost (LKR)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={line.unitCost}
                        onChange={(e) => updateLine(line.key, { unitCost: e.target.value })}
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                      />
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 min-h-[44px] flex items-center justify-between">
                      <span className="text-[11px] text-slate-500">Line Credit:</span>
                      <span className="text-sm font-black text-slate-900">
                        {formatLKR(lineTotal)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Return Reason / Remarks
            </label>
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Expired batch, damaged packaging, supplier recall..."
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5">
            <div>
              <span className="block text-[11px] font-bold uppercase text-amber-800">
                Total Debit Note Reduction
              </span>
              <span className="text-lg font-black text-amber-900">
                {formatLKR(totalReturnCredit)}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={returnMutation.isPending}
                className="min-h-[44px] rounded-xl bg-amber-600 px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
              >
                {returnMutation.isPending ? 'Creating Debit Note...' : 'Issue Debit Note'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
