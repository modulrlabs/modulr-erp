import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Plus, Trash2, X } from 'lucide-react';
import { getProducts } from '../../api/inventory';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import {
  formatLKR,
  formatMoneyFixed,
  formatQuantityFixed,
  multiplyMoney,
  parseMoney,
  parseQuantity,
  subtractMoney,
  sumMoney,
} from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import type {
  CreateGRNItemPayload,
  GRNPaymentMethod,
  Product,
  Supplier,
} from '../../types/erp';
import { createGRN, getSuppliers } from './purchasing.api';

interface NewGRNModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (grnNumber: string) => void;
}

interface DraftLineItem {
  key: string;
  productId: string;
  unitId: string;
  quantity: string;
  unitCost: string;
  batchNumber: string;
  expiryDate: string;
}

function getLocalTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function makeEmptyLine(index: number): DraftLineItem {
  return {
    key: `line-${Date.now()}-${index}`,
    productId: '',
    unitId: '',
    quantity: '1.000',
    unitCost: '0.00',
    batchNumber: '',
    expiryDate: '',
  };
}

export const NewGRNModal: React.FC<NewGRNModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const shop = useAuthStore((s) => s.shop);
  const multiUnitEnabled = Boolean(shop?.multi_unit_enabled);
  const queryClient = useQueryClient();

  const [supplierId, setSupplierId] = useState('');
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState('');
  const [receivedDate, setReceivedDate] = useState(getLocalTodayStr);
  const [paymentMethod, setPaymentMethod] = useState<GRNPaymentMethod>('CASH');
  const [amountPaidInput, setAmountPaidInput] = useState('');
  const [amountPaidTouched, setAmountPaidTouched] = useState(false);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLineItem[]>(() => [makeEmptyLine(0)]);
  const [selectedProductsById, setSelectedProductsById] = useState<Record<string, Product>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const [key, prod] of Object.entries(selectedProductsById)) {
      map.set(key, prod);
    }
    return map;
  }, [selectedProductsById]);

  const lineTotals = useMemo(
    () => lines.map((line) => multiplyMoney(line.quantity, line.unitCost)),
    [lines]
  );
  const totalAmountDec = useMemo(() => sumMoney(lineTotals), [lineTotals]);

  const effectiveAmountPaidDec = useMemo(() => {
    if (!amountPaidTouched) {
      return paymentMethod === 'CREDIT' ? new Decimal(0) : totalAmountDec;
    }
    return parseMoney(amountPaidInput);
  }, [amountPaidTouched, amountPaidInput, paymentMethod, totalAmountDec]);

  const creditAddedDec = useMemo(() => {
    const diff = subtractMoney(totalAmountDec, effectiveAmountPaidDec);
    return diff.isNegative() ? new Decimal(0) : diff;
  }, [totalAmountDec, effectiveAmountPaidDec]);

  const createMutation = useMutation({
    mutationFn: createGRN,
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['grns'] });
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger'] });
      queryClient.invalidateQueries({ queryKey: ['payables-aging'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['batches'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      resetForm();
      onSuccess?.(created.grn_number);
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
          setFormError('Failed to record GRN.');
        }
      } else {
        setFormError('An unexpected error occurred while creating GRN.');
      }
    },
  });

  function resetForm() {
    setSupplierId('');
    setSupplierInvoiceNumber('');
    setReceivedDate(getLocalTodayStr());
    setPaymentMethod('CASH');
    setAmountPaidInput('');
    setAmountPaidTouched(false);
    setNotes('');
    setLines([makeEmptyLine(0)]);
    setSelectedProductsById({});
    setFormError(null);
  }

  if (!isOpen) return null;

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleProductChange = (
    idx: number,
    nextProductId: string,
    pickedProduct: Product | null
  ) => {
    if (pickedProduct) {
      setSelectedProductsById((prev) => ({
        ...prev,
        [String(pickedProduct.id)]: pickedProduct,
      }));
    }
    const product = pickedProduct ?? productMap.get(nextProductId);
    setLines((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        return {
          ...row,
          productId: nextProductId,
          unitId: '',
          unitCost:
            product?.cost_price !== undefined ? formatMoneyFixed(product.cost_price) : row.unitCost,
        };
      })
    );
  };

  const handleUnitChange = (idx: number, nextUnitId: string) => {
    setLines((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const product = productMap.get(row.productId);
        const matchedUnit = product?.units?.find((u) => String(u.id) === nextUnitId);
        let suggestedCost = row.unitCost;
        if (product?.cost_price !== undefined) {
          if (matchedUnit) {
            suggestedCost = multiplyMoney(product.cost_price, matchedUnit.conversion_factor)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
              .toFixed(2);
          } else {
            suggestedCost = formatMoneyFixed(product.cost_price);
          }
        }
        return {
          ...row,
          unitId: nextUnitId,
          unitCost: suggestedCost,
        };
      })
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!supplierId) {
      setFormError('Please select a supplier.');
      return;
    }

    if (lines.length === 0) {
      setFormError('Add at least one line item.');
      return;
    }

    const itemsPayload: CreateGRNItemPayload[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const row = lines[i];
      if (!row.productId) {
        setFormError(`Line ${i + 1}: Please select a product.`);
        return;
      }
      const qtyDec = parseQuantity(row.quantity);
      if (qtyDec.lte(0)) {
        setFormError(`Line ${i + 1}: Quantity must be greater than 0.`);
        return;
      }
      const costDec = parseMoney(row.unitCost);
      if (costDec.isNegative()) {
        setFormError(`Line ${i + 1}: Unit cost cannot be negative.`);
        return;
      }
      const itemPayload: CreateGRNItemPayload = {
        product_id: parseInt(row.productId, 10),
        quantity: formatQuantityFixed(qtyDec),
        unit_cost: formatMoneyFixed(costDec),
      };
      if (row.unitId) {
        itemPayload.unit_id = parseInt(row.unitId, 10);
      }
      const trimmedBatch = row.batchNumber.trim();
      if (trimmedBatch) {
        itemPayload.batch_number = trimmedBatch;
      }
      const trimmedExpiry = row.expiryDate.trim();
      if (trimmedExpiry) {
        itemPayload.expiry_date = trimmedExpiry;
      }
      itemsPayload.push(itemPayload);
    }

    if (effectiveAmountPaidDec.isNegative() || effectiveAmountPaidDec.gt(totalAmountDec)) {
      setFormError(
        `Amount paid must be between Rs. 0.00 and ${formatLKR(totalAmountDec)}.`
      );
      return;
    }

    createMutation.mutate({
      supplier: parseInt(supplierId, 10),
      supplier_invoice_number: supplierInvoiceNumber.trim(),
      received_date: receivedDate || getLocalTodayStr(),
      payment_method: paymentMethod,
      amount_paid: formatMoneyFixed(effectiveAmountPaidDec),
      notes: notes.trim(),
      items: itemsPayload,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-3xl rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-100 max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Record Goods Received Note (GRN)</h2>
            <p className="text-xs text-slate-500">
              Updates product stock, weighted average cost price, and supplier payable balance
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto pt-4 space-y-5 text-xs">
          {formError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 font-semibold text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Header Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                Supplier *
              </label>
              <AsyncSearchableSelect<Supplier>
                ariaLabel="Select Supplier"
                value={supplierId}
                onChange={(val) => setSupplierId(val)}
                fetchPage={({ page: p, pageSize, search }) =>
                  getSuppliers({ page: p, page_size: pageSize, search: search || undefined })
                }
                queryKeyPrefix={['suppliers', 'async-select']}
                getOptionValue={(s) => String(s.id)}
                getOptionLabel={(s) => s.name}
                getOptionSublabel={(s) => s.phone || s.contact_person || undefined}
                placeholder="-- Select Supplier --"
                searchPlaceholder="Search suppliers by name or phone..."
              />
            </div>

            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                Supplier Invoice # (Optional)
              </label>
              <input
                type="text"
                value={supplierInvoiceNumber}
                onChange={(e) => setSupplierInvoiceNumber(e.target.value)}
                placeholder="e.g. SUP-INV-2041"
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                Received Date
              </label>
              <input
                type="date"
                value={receivedDate}
                onChange={(e) => setReceivedDate(e.target.value)}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => {
                  const nextMethod = e.target.value as GRNPaymentMethod;
                  setPaymentMethod(nextMethod);
                  setAmountPaidTouched(false);
                }}
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
              >
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CHEQUE">Cheque</option>
                <option value="CREDIT">Credit (Pay Later)</option>
              </select>
            </div>
          </div>

          {/* Line Items Builder */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold uppercase tracking-wider text-slate-700">
                Received Line Items
              </h3>
              <button
                type="button"
                onClick={() => setLines((prev) => [...prev, makeEmptyLine(prev.length)])}
                className="min-h-[44px] inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Add Row</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {lines.map((row, idx) => {
                const selectedProduct = productMap.get(row.productId);
                const rowUnits = selectedProduct?.units ?? [];
                const activeUnit = rowUnits.find((u) => String(u.id) === row.unitId);
                const baseUom = selectedProduct?.unit_of_measure || 'pcs';
                const currentUnitLabel = activeUnit ? activeUnit.name : baseUom;
                const factorDec = activeUnit
                  ? parseQuantity(activeUnit.conversion_factor)
                  : new Decimal(1);
                const baseQtyPreview = parseQuantity(row.quantity).times(factorDec);
                const unitCostDec = parseMoney(row.unitCost);
                const costPerBasePreview = factorDec.gt(0)
                  ? unitCostDec.dividedBy(factorDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
                  : new Decimal(0);

                return (
                <div
                  key={row.key}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
                >
                  <div className={multiUnitEnabled && rowUnits.length > 0 ? 'sm:col-span-3' : 'sm:col-span-5'}>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Product *
                    </label>
                    <AsyncSearchableSelect<Product>
                      ariaLabel={`Select product for line ${idx + 1}`}
                      value={row.productId}
                      onChange={(val, prod) => handleProductChange(idx, val, prod)}
                      fetchPage={({ page: p, pageSize, search }) =>
                        getProducts({
                          page: p,
                          page_size: pageSize,
                          search: search || undefined,
                          include_units: multiUnitEnabled || undefined,
                        })
                      }
                      queryKeyPrefix={['products', 'async-select', { include_units: multiUnitEnabled }]}
                      getOptionValue={(p) => String(p.id)}
                      getOptionLabel={(p) => p.name}
                      getOptionSublabel={(p) =>
                        `Stk: ${formatQuantityFixed(p.stock_quantity)} ${p.unit_of_measure || 'pcs'}`
                      }
                      selectedLabelFallback={selectedProduct?.name}
                      placeholder="-- Select Product --"
                      searchPlaceholder="Search products by name, SKU, barcode..."
                    />
                  </div>

                  {multiUnitEnabled && rowUnits.length > 0 && (
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        {t('purchasing.receivingUnitLabel')}
                      </label>
                      <select
                        value={row.unitId}
                        onChange={(e) => handleUnitChange(idx, e.target.value)}
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2 py-2 text-xs text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                      >
                        <option value="">{baseUom}</option>
                        {rowUnits.map((u) => (
                          <option key={u.public_id} value={u.id}>
                            {u.name} (x{parseQuantity(u.conversion_factor).toString()})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:contents gap-2">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        Quantity *
                      </label>
                      <input
                        type="number"
                        step="0.001"
                        min="0.001"
                        value={row.quantity}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, quantity: e.target.value } : item
                            )
                          )
                        }
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2.5 py-2 text-right text-xs sm:text-sm font-semibold text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        {t('purchasing.costPerUnitLabel', { unit: currentUnitLabel })} *
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.unitCost}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, unitCost: e.target.value } : item
                            )
                          )
                        }
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2.5 py-2 text-right text-xs sm:text-sm font-semibold text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2 flex sm:block items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-500 sm:block">Line Total</span>
                    <span className="text-sm font-bold text-slate-900">
                      {formatLKR(lineTotals[idx])}
                    </span>
                  </div>

                  <div className="sm:col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={lines.length <= 1}
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="Remove line item"
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  {activeUnit && baseQtyPreview.gt(0) && (
                    <div className="sm:col-span-12 text-[11px] font-medium text-indigo-700 bg-indigo-50/70 rounded-lg px-2.5 py-1.5">
                      {t('purchasing.baseImpactHint', {
                        qty: formatQuantityFixed(baseQtyPreview),
                        base: baseUom,
                        cost: formatLKR(costPerBasePreview),
                      })}
                    </div>
                  )}

                  <div className="sm:col-span-12 grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-200/70">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">
                        Batch # (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={64}
                        placeholder="e.g. BATCH-2026-01"
                        value={row.batchNumber}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, batchNumber: e.target.value } : r
                            )
                          )
                        }
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2.5 py-2 text-xs sm:text-sm font-medium text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">
                        Expiry Date (Optional)
                      </label>
                      <input
                        type="date"
                        value={row.expiryDate}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, expiryDate: e.target.value } : r
                            )
                          )
                        }
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2.5 py-2 text-xs sm:text-sm font-medium text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          </div>

          {/* Summary & Payment */}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
            <div className="flex items-center justify-between text-sm font-bold text-slate-900">
              <span>Total GRN Amount</span>
              <span className="text-xl font-black text-indigo-700">{formatLKR(totalAmountDec)}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Amount Paid Now (LKR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max={formatMoneyFixed(totalAmountDec)}
                  value={
                    amountPaidTouched
                      ? amountPaidInput
                      : formatMoneyFixed(effectiveAmountPaidDec)
                  }
                  onChange={(e) => {
                    setAmountPaidTouched(true);
                    setAmountPaidInput(e.target.value);
                  }}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-bold text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 flex items-center justify-between">
                <span className="text-xs font-bold text-amber-900">Credit Added to Payable</span>
                <span className="text-base font-black text-amber-800">
                  {formatLKR(creditAddedDec)}
                </span>
              </div>
            </div>
          </div>

          <div>
            <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Monthly dry rations delivery"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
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
              className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {createMutation.isPending ? 'Saving GRN...' : 'Confirm & Receive Stock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
