import React, { useState } from 'react';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, X } from 'lucide-react';
import { getProducts } from '../../api/inventory';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { formatQuantityFixed, parseQuantity } from '../../lib/money';
import type { Product, ProductBatch, StockAdjustmentType } from '../../types/erp';
import { createStockAdjustment, getProductBatches } from './inventory.api';

interface NewAdjustmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

const NEGATIVE_ONLY_TYPES: StockAdjustmentType[] = [
  'DAMAGE',
  'EXPIRED',
  'THEFT_LOSS',
  'RETURN_TO_SUPPLIER',
];

const ADJUSTMENT_OPTIONS: { value: StockAdjustmentType; label: string }[] = [
  { value: 'DAMAGE', label: 'Damage (deducts stock)' },
  { value: 'EXPIRED', label: 'Expired (deducts stock)' },
  { value: 'THEFT_LOSS', label: 'Theft / Loss (deducts stock)' },
  { value: 'RETURN_TO_SUPPLIER', label: 'Return to Supplier (deducts stock)' },
  { value: 'AUDIT_CORRECTION', label: 'Audit Correction (+ or -)' },
];

export const NewAdjustmentModal: React.FC<NewAdjustmentModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const queryClient = useQueryClient();

  const [productId, setProductId] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [batchId, setBatchId] = useState('');
  const [adjustmentType, setAdjustmentType] = useState<StockAdjustmentType>('DAMAGE');
  const [qtyInput, setQtyInput] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: createStockAdjustment,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stock-adjustments'] });
      queryClient.invalidateQueries({ queryKey: ['batches'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      resetForm();
      onSuccess?.();
      onClose();
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as Record<string, string | string[]> | undefined;
        if (resp) {
          const firstKey = Object.keys(resp)[0];
          const val = resp[firstKey];
          setFormError(`${firstKey}: ${Array.isArray(val) ? val[0] : val}`);
        } else {
          setFormError('Failed to record stock adjustment.');
        }
      } else {
        setFormError('An unexpected error occurred.');
      }
    },
  });

  function resetForm() {
    setProductId('');
    setSelectedProduct(null);
    setBatchId('');
    setAdjustmentType('DAMAGE');
    setQtyInput('');
    setReason('');
    setFormError(null);
  }

  if (!isOpen) return null;

  const isNegativeOnly = NEGATIVE_ONLY_TYPES.includes(adjustmentType);

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!selectedProduct) {
      setFormError('Please select a product.');
      return;
    }

    let qtyDec = parseQuantity(qtyInput);
    if (qtyDec.eq(0)) {
      setFormError('Quantity change cannot be zero.');
      return;
    }

    if (isNegativeOnly && qtyDec.gt(0)) {
      qtyDec = qtyDec.negated();
    }

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setFormError('Please enter a reason for this stock adjustment.');
      return;
    }

    const currentStock = parseQuantity(selectedProduct.stock_quantity);
    if (currentStock.plus(qtyDec).lt(new Decimal(0))) {
      setFormError(
        `Adjustment would drop stock below 0 (Current stock: ${formatQuantityFixed(currentStock)}).`
      );
      return;
    }

    createMutation.mutate({
      product: selectedProduct.id,
      batch: batchId ? parseInt(batchId, 10) : null,
      adjustment_type: adjustmentType,
      quantity_change: formatQuantityFixed(qtyDec),
      reason: trimmedReason,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900">New Stock Adjustment</h2>
          <button
            type="button"
            onClick={handleClose}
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
          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Product *
            </label>
            <AsyncSearchableSelect<Product>
              ariaLabel="Select Product"
              value={productId}
              onChange={(nextId, picked) => {
                setProductId(nextId);
                setSelectedProduct(picked);
                setBatchId('');
              }}
              fetchPage={({ page: p, pageSize, search }) =>
                getProducts({ page: p, page_size: pageSize, search: search || undefined })
              }
              queryKeyPrefix={['products', 'async-select']}
              getOptionValue={(p) => String(p.id)}
              getOptionLabel={(p) => p.name}
              getOptionSublabel={(p) =>
                `Stock: ${formatQuantityFixed(p.stock_quantity)} ${p.unit_of_measure || 'pcs'}`
              }
              placeholder="-- Select Product --"
              searchPlaceholder="Search products by name, SKU, barcode..."
            />
          </div>

          {selectedProduct && (
            <div>
              <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                Batch (Optional — In-Stock Lots)
              </label>
              <AsyncSearchableSelect<ProductBatch>
                ariaLabel="Select Batch"
                value={batchId}
                onChange={(nextBatchId) => setBatchId(nextBatchId)}
                fetchPage={({ page: p, pageSize, search }) =>
                  getProductBatches({
                    page: p,
                    page_size: pageSize,
                    search: search || undefined,
                    product: selectedProduct.public_id,
                    has_stock: true,
                  })
                }
                queryKeyPrefix={['batches', 'async-select', { product: selectedProduct.public_id }]}
                getOptionValue={(b) => String(b.id)}
                getOptionLabel={(b) => b.batch_number}
                getOptionSublabel={(b) =>
                  `Rem: ${formatQuantityFixed(b.quantity_remaining)}${
                    b.expiry_date ? ` • Exp: ${b.expiry_date}` : ''
                  }`
                }
                allowClear
                placeholder="-- No Specific Batch --"
                clearLabel="-- No Specific Batch --"
                searchPlaceholder="Search by batch number..."
                emptyMessage="No in-stock batches for this product."
              />
            </div>
          )}

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Adjustment Type *
            </label>
            <select
              value={adjustmentType}
              onChange={(e) => setAdjustmentType(e.target.value as StockAdjustmentType)}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
            >
              {ADJUSTMENT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Quantity Change *
            </label>
            <input
              type="number"
              step="0.001"
              required
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              placeholder={isNegativeOnly ? 'e.g. 2.000 (auto-deducted)' : 'e.g. +5.000 or -2.000'}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              {isNegativeOnly
                ? 'Entered quantity will be deducted from stock (stored as negative).'
                : 'Use positive value to add stock or negative value (e.g. -2.000) to deduct.'}
            </p>
          </div>

          <div>
            <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
              Reason *
            </label>
            <textarea
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain why stock is being adjusted..."
              className="block w-full min-h-[88px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleClose}
              className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {createMutation.isPending ? 'Saving...' : 'Save Adjustment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
