import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  CreditCard,
  KeyRound,
  Lock,
  Minus,
  Plus,
  Printer,
  QrCode,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { getProducts } from '../../api/inventory';
import { CreditNoteReceipt } from '../../components/CreditNoteReceipt';
import { ReceiptWidthToggle } from '../../components/ThermalReceipt';
import {
  formatLKR,
  formatMoneyFixed,
  formatQuantityFixed,
  multiplyMoney,
  parseMoney,
  parseQuantity,
} from '../../lib/money';
import { getStoredReceiptWidth, type ReceiptWidth } from '../../lib/receipt';
import { useAuthStore } from '../../stores/authStore';
import type {
  InvoiceResponse,
  Product,
  QrProvider,
  ReturnItemCondition,
  ReturnMethod,
  SalesReturnResponse,
  Stage9SalesReturnPayload,
} from '../../types/erp';
import { createSalesReturn } from './invoices.api';

interface ReturnExchangeModalProps {
  invoice: InvoiceResponse;
  initialCreditNote?: SalesReturnResponse | null;
  onClose: () => void;
}

interface ExchangeCartLine {
  product: Product;
  quantity: string;
}

function extractApiError(err: unknown, fallback: string): string {
  if (!axios.isAxiosError(err)) return fallback;
  const data = err.response?.data as Record<string, unknown> | string[] | undefined;
  if (!data) return fallback;
  if (Array.isArray(data)) {
    return typeof data[0] === 'string' ? data[0] : fallback;
  }
  if (typeof data === 'object') {
    if (typeof data.detail === 'string') return data.detail;
    for (const val of Object.values(data)) {
      if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
      if (typeof val === 'string') return val;
    }
  }
  return fallback;
}

function computeDaysSinceDate(isoDateStr: string): number {
  const created = new Date(isoDateStr);
  const now = new Date();
  const createdDay = new Date(created.getFullYear(), created.getMonth(), created.getDate());
  const todayDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((todayDay.getTime() - createdDay.getTime()) / 86400000));
}

export const ReturnExchangeModal: React.FC<ReturnExchangeModalProps> = ({
  invoice,
  initialCreditNote = null,
  onClose,
}) => {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const queryClient = useQueryClient();

  const [completedReturn, setCompletedReturn] = useState<SalesReturnResponse | null>(
    initialCreditNote
  );
  const [receiptWidth, setReceiptWidth] = useState<ReceiptWidth>(getStoredReceiptWidth);

  const [quantities, setQuantities] = useState<Record<number, string>>(() => {
    const init: Record<number, string> = {};
    for (const item of invoice.items) init[item.id] = '0.000';
    return init;
  });
  const [conditions, setConditions] = useState<Record<number, ReturnItemCondition>>(() => {
    const init: Record<number, ReturnItemCondition> = {};
    for (const item of invoice.items) init[item.id] = 'RESTOCK';
    return init;
  });
  const [refundMethod, setRefundMethod] = useState<ReturnMethod>('CASH');
  const [qrReference, setQrReference] = useState('');
  const [returnInBaseMode, setReturnInBaseMode] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Cashier Inline Manager/Owner Approval
  const [approverUsername, setApproverUsername] = useState('');
  const [approvalMode, setApprovalMode] = useState<'PIN' | 'PASSWORD'>('PIN');
  const [approverPin, setApproverPin] = useState('');
  const [approverPassword, setApproverPassword] = useState('');

  // Exchange Cart State
  const [exchangeSearch, setExchangeSearch] = useState('');
  const [exchangeResults, setExchangeResults] = useState<Product[]>([]);
  const [isSearchingExchange, setIsSearchingExchange] = useState(false);
  const [exchangeCart, setExchangeCart] = useState<ExchangeCartLine[]>([]);
  const [exchangePayMethod, setExchangePayMethod] = useState<'CASH' | 'CARD' | 'QR'>('CASH');
  const [exchangeQrProvider, setExchangeQrProvider] = useState<QrProvider>('LANKAQR');
  const [exchangeQrReference, setExchangeQrReference] = useState('');

  useEffect(() => {
    if (refundMethod !== 'EXCHANGE' || !exchangeSearch.trim()) {
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        setIsSearchingExchange(true);
        const data = await getProducts({ search: exchangeSearch.trim(), page_size: 8 });
        setExchangeResults(data.results);
      } catch {
        setExchangeResults([]);
      } finally {
        setIsSearchingExchange(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [exchangeSearch, refundMethod]);

  const visibleExchangeResults =
    refundMethod === 'EXCHANGE' && exchangeSearch.trim() ? exchangeResults : [];

  const returnedByItemId = useMemo(() => {
    const map: Record<number, Decimal> = {};
    if (!invoice.returns) return map;
    for (const ret of invoice.returns) {
      for (const retItem of ret.items) {
        const prev = map[retItem.invoice_item] ?? new Decimal(0);
        map[retItem.invoice_item] = prev.plus(parseQuantity(retItem.quantity));
      }
    }
    return map;
  }, [invoice.returns]);

  const discountRatio = useMemo(() => {
    const sub = parseMoney(invoice.subtotal);
    const disc = parseMoney(invoice.discount);
    if (sub.lte(0) || disc.lte(0)) return new Decimal(1);
    const effDisc = Decimal.min(disc, sub);
    return sub.minus(effDisc).div(sub);
  }, [invoice.subtotal, invoice.discount]);

  const estimatedRefundDec = useMemo(() => {
    let total = new Decimal(0);
    for (const item of invoice.items) {
      const reqQty = parseQuantity(quantities[item.id] ?? '0');
      if (reqQty.gt(0)) {
        const useBase = Boolean(returnInBaseMode[item.id]);
        const factor =
          !useBase && item.unit && item.unit_factor_snapshot
            ? parseQuantity(item.unit_factor_snapshot)
            : new Decimal(1);
        const reqBaseQty = reqQty.times(factor);
        const soldBaseQty = parseQuantity(item.quantity);
        if (soldBaseQty.gt(0)) {
          const lineRefund = parseMoney(item.line_total)
            .times(discountRatio)
            .times(reqBaseQty.div(soldBaseQty))
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          total = total.plus(lineRefund);
        }
      }
    }
    return total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }, [invoice.items, quantities, returnInBaseMode, discountRatio]);

  const exchangeTotalDec = useMemo(() => {
    let subtotal = new Decimal(0);
    for (const line of exchangeCart) {
      const qty = parseQuantity(line.quantity);
      if (qty.gt(0)) {
        subtotal = subtotal.plus(multiplyMoney(line.product.selling_price, qty));
      }
    }
    const taxMode = shop?.tax_mode || 'NONE';
    const taxRate = parseMoney(shop?.tax_rate_pct || '0');
    if (taxMode === 'EXCLUSIVE' && taxRate.gt(0)) {
      const taxAmt = subtotal.times(taxRate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      return subtotal.plus(taxAmt);
    }
    return subtotal;
  }, [exchangeCart, shop?.tax_mode, shop?.tax_rate_pct]);

  const netExchangeDiff = exchangeTotalDec.minus(estimatedRefundDec);

  const isCashier = user?.role === 'CASHIER';
  const requireManagerApproval = shop?.require_manager_approval_for_returns ?? true;
  const returnWindowDays = shop?.return_window_days ?? 14;
  const daysSinceSale = computeDaysSinceDate(invoice.created_at);
  const isWindowExceeded = daysSinceSale > returnWindowDays;
  const needsApproval = isCashier && (requireManagerApproval || isWindowExceeded);

  const mutation = useMutation({
    mutationFn: (payload: Stage9SalesReturnPayload) => createSalesReturn(payload),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['sales-returns'] });
      queryClient.invalidateQueries({ queryKey: ['qr-reuse-alerts'] });
      setFormError(null);
      setCompletedReturn(created);
    },
    onError: (err: unknown) => {
      setFormError(extractApiError(err, 'Failed to process sales return.'));
    },
  });

  const handleAddExchangeProduct = (product: Product) => {
    setExchangeCart((prev) => {
      const existing = prev.find((line) => line.product.id === product.id);
      if (existing) {
        const nextQty = parseQuantity(existing.quantity).plus(1);
        return prev.map((line) =>
          line.product.id === product.id
            ? { ...line, quantity: formatQuantityFixed(nextQty) }
            : line
        );
      }
      return [...prev, { product, quantity: '1.000' }];
    });
    setExchangeSearch('');
    setExchangeResults([]);
  };

  const handleExchangeQtyChange = (productId: number, deltaOrValue: string, isDelta = false) => {
    setExchangeCart((prev) =>
      prev
        .map((line) => {
          if (line.product.id !== productId) return line;
          const next = isDelta
            ? parseQuantity(line.quantity).plus(parseQuantity(deltaOrValue))
            : parseQuantity(deltaOrValue);
          return { ...line, quantity: formatQuantityFixed(next) };
        })
        .filter((line) => parseQuantity(line.quantity).gt(0))
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const itemsPayload: Stage9SalesReturnPayload['items'] = [];
    for (const item of invoice.items) {
      const reqQty = parseQuantity(quantities[item.id] ?? '0');
      const returnedSoFar = returnedByItemId[item.id] ?? new Decimal(0);
      const remainingBaseQty = parseQuantity(item.quantity).minus(returnedSoFar);
      const useBase = Boolean(returnInBaseMode[item.id]);
      const factor =
        !useBase && item.unit && item.unit_factor_snapshot
          ? parseQuantity(item.unit_factor_snapshot)
          : new Decimal(1);
      const reqBaseQty = reqQty.times(factor);

      if (reqQty.isNegative()) {
        setFormError(`Return quantity for "${item.product_name}" cannot be negative.`);
        return;
      }
      if (reqBaseQty.gt(remainingBaseQty)) {
        const maxInChosenUnit = factor.gt(0)
          ? remainingBaseQty.div(factor).toDecimalPlaces(3, Decimal.ROUND_DOWN)
          : remainingBaseQty;
        setFormError(
          `Return quantity for "${item.product_name}" exceeds remaining returnable quantity (${formatQuantityFixed(maxInChosenUnit)}).`
        );
        return;
      }
      if (reqQty.gt(0)) {
        itemsPayload.push({
          invoice_item_id: item.id,
          ...(!useBase && item.unit ? { unit_id: item.unit } : {}),
          return_qty: formatQuantityFixed(reqQty),
          condition: conditions[item.id] ?? 'RESTOCK',
        });
      }
    }

    if (itemsPayload.length === 0) {
      setFormError('Select a return quantity greater than 0 for at least one item.');
      return;
    }

    if (refundMethod === 'CUSTOMER_CREDIT' && !invoice.customer) {
      setFormError('Customer Credit refund requires a customer linked to this invoice.');
      return;
    }

    let exchangeItemsPayload: Stage9SalesReturnPayload['exchange_items'];
    if (refundMethod === 'EXCHANGE') {
      exchangeItemsPayload = exchangeCart
        .filter((line) => parseQuantity(line.quantity).gt(0))
        .map((line) => ({
          product_id: line.product.id,
          quantity: formatQuantityFixed(line.quantity),
        }));
      if (exchangeItemsPayload.length === 0) {
        setFormError('Select at least one replacement item for an Item Exchange.');
        return;
      }
    }

    if (needsApproval) {
      if (!approverUsername.trim()) {
        setFormError('Owner / Manager username is required to authorize this return.');
        return;
      }
      if (approvalMode === 'PIN' && !approverPin.trim()) {
        setFormError('Owner / Manager approval PIN is required.');
        return;
      }
      if (approvalMode === 'PASSWORD' && !approverPassword) {
        setFormError('Owner / Manager password is required.');
        return;
      }
    }

    const collectExchangeQr =
      refundMethod === 'EXCHANGE' && netExchangeDiff.gt(0) && exchangePayMethod === 'QR';
    if (
      collectExchangeQr &&
      (shop?.require_qr_reference ?? true) &&
      !exchangeQrReference.trim()
    ) {
      setFormError(t('pos.qrRefRequiredError'));
      return;
    }

    const payload: Stage9SalesReturnPayload = {
      original_invoice: invoice.public_id,
      refund_method: refundMethod,
      ...(refundMethod === 'QR' && qrReference.trim() ? { qr_reference: qrReference.trim() } : {}),
      reason: reason.trim(),
      items: itemsPayload,
      ...(needsApproval
        ? {
            approver_username: approverUsername.trim(),
            ...(approvalMode === 'PIN'
              ? { approver_pin: approverPin.trim() }
              : { approver_password: approverPassword }),
          }
        : {}),
      ...(refundMethod === 'EXCHANGE'
        ? {
            exchange_items: exchangeItemsPayload,
            exchange_payment_method: exchangePayMethod,
            ...(collectExchangeQr
              ? {
                  payment_reference: exchangeQrReference.trim(),
                  qr_provider: exchangeQrProvider,
                }
              : {}),
          }
        : {}),
    };

    mutation.mutate(payload);
  };

  // Completed State: Printable Credit Note Receipt
  if (completedReturn) {
    return (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/65 backdrop-blur-sm p-4 print:static print:inset-auto print:block print:bg-transparent print:backdrop-blur-none print:p-0">
        <div className="relative w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-100 max-h-[92vh] flex flex-col print:static print:max-w-none print:max-h-none print:rounded-none print:border-0 print:p-0 print:shadow-none print:block">
          <div className="print:hidden flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 truncate">
                  Credit Note {completedReturn.credit_note_number || completedReturn.return_number}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Invoice {completedReturn.invoice_number}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <ReceiptWidthToggle width={receiptWidth} onChange={setReceiptWidth} />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close credit note"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto py-3 bg-slate-100/80 rounded-xl my-3 border border-slate-200/80 print:overflow-visible print:py-0 print:my-0 print:bg-white print:border-0 print:rounded-none">
            <CreditNoteReceipt salesReturn={completedReturn} shop={shop} width={receiptWidth} />
          </div>

          <div className="print:hidden flex gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-slate-800 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              <span>Print Credit Note</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] flex-1 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-indigo-700 cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="print:hidden fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/65 backdrop-blur-sm p-3 sm:p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-200 max-h-[94vh] flex flex-col">
        {/* Modal Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2 min-w-0">
            <RotateCcw className="h-5 w-5 text-amber-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 truncate">
                Return / Exchange — {invoice.invoice_number}
              </h3>
              <p className="text-[11px] text-slate-500">
                {invoice.customer_name || 'Walk-in Customer'} • Paid:{' '}
                {formatLKR(invoice.amount_paid)} • Credit: {formatLKR(invoice.credit_amount)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close return modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto py-4 space-y-4">
          {formError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {isWindowExceeded && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">
                  Beyond {returnWindowDays}-day return window ({daysSinceSale} days since sale)
                </p>
                <p className="text-[11px] text-amber-800">
                  {isCashier
                    ? 'Active Owner or Manager credentials/PIN are required to override the return window.'
                    : 'Your Owner/Manager privilege allows overriding the return window.'}
                </p>
              </div>
            </div>
          )}

          {/* 1. Returned Items Builder */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
              1. Select Items &amp; Condition
            </h4>
            {invoice.items.map((item) => {
              const returnedSoFar = returnedByItemId[item.id] ?? new Decimal(0);
              const remainingBaseQty = parseQuantity(item.quantity).minus(returnedSoFar);
              const disabled = remainingBaseQty.lte(0);
              const cond = conditions[item.id] ?? 'RESTOCK';
              const hasPackUnit = Boolean(item.unit && item.unit_factor_snapshot && parseQuantity(item.unit_factor_snapshot).gt(1));
              const useBase = Boolean(returnInBaseMode[item.id]);
              const factor = hasPackUnit && !useBase
                ? parseQuantity(item.unit_factor_snapshot!)
                : new Decimal(1);
              const remainingInUnit = factor.gt(0)
                ? remainingBaseQty.div(factor).toDecimalPlaces(3, Decimal.ROUND_DOWN)
                : remainingBaseQty;
              const soldInUnitDisplay = hasPackUnit && item.qty_in_unit
                ? `${formatQuantityFixed(item.qty_in_unit)} ${item.unit_name_snapshot}`
                : formatQuantityFixed(item.quantity);
              const baseNetUnitRefund = parseMoney(item.line_total)
                .times(discountRatio)
                .div(parseQuantity(item.quantity).gt(0) ? parseQuantity(item.quantity) : 1);
              const unitNetRefund = baseNetUnitRefund.times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 space-y-2.5 text-xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">{item.product_name}</p>
                      <p className="text-[11px] text-slate-500">
                        Sold: {soldInUnitDisplay} • Returnable:{' '}
                        <span className="font-bold text-slate-700">
                          {formatQuantityFixed(remainingInUnit)} {hasPackUnit && !useBase ? item.unit_name_snapshot : 'base'}
                        </span>{' '}
                        • Net Refund Unit:{' '}
                        <span className="font-semibold text-indigo-700">
                          {formatLKR(unitNetRefund)}
                        </span>
                      </p>
                      {hasPackUnit && !disabled && (
                        <div className="mt-1.5 inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[10px] font-bold">
                          <button
                            type="button"
                            onClick={() =>
                              setReturnInBaseMode((prev) => ({ ...prev, [item.id]: false }))
                            }
                            className={`px-2 py-1 rounded-md cursor-pointer ${
                              !useBase ? 'bg-indigo-600 text-white' : 'text-slate-600'
                            }`}
                          >
                            In {item.unit_name_snapshot}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setReturnInBaseMode((prev) => ({ ...prev, [item.id]: true }))
                            }
                            className={`px-2 py-1 rounded-md cursor-pointer ${
                              useBase ? 'bg-indigo-600 text-white' : 'text-slate-600'
                            }`}
                          >
                            Loose Base Units
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() =>
                          setQuantities((prev) => ({
                            ...prev,
                            [item.id]: formatQuantityFixed(remainingInUnit),
                          }))
                        }
                        className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                      >
                        Max
                      </button>
                      <input
                        type="number"
                        step="0.001"
                        min="0"
                        max={formatQuantityFixed(remainingInUnit)}
                        disabled={disabled}
                        aria-label={`Return quantity for ${item.product_name}`}
                        value={quantities[item.id] ?? '0.000'}
                        onChange={(e) =>
                          setQuantities((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        className="w-24 min-h-[44px] rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-right text-xs font-bold text-slate-900 focus:border-indigo-600 focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                  </div>

                  {!disabled && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200/70">
                      <span className="text-[11px] font-semibold text-slate-500">Condition:</span>
                      <button
                        type="button"
                        onClick={() =>
                          setConditions((prev) => ({ ...prev, [item.id]: 'RESTOCK' }))
                        }
                        className={`min-h-[44px] rounded-lg px-3 py-1.5 text-[11px] font-bold border cursor-pointer ${
                          cond === 'RESTOCK'
                            ? 'bg-emerald-50 border-emerald-400 text-emerald-800'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        Restock (Sellable)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConditions((prev) => ({ ...prev, [item.id]: 'DAMAGED' }))
                        }
                        className={`min-h-[44px] rounded-lg px-3 py-1.5 text-[11px] font-bold border cursor-pointer ${
                          cond === 'DAMAGED'
                            ? 'bg-red-50 border-red-400 text-red-800'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        Damaged (Write-off)
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* 2. Refund Method Selector */}
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
              2. Refund / Exchange Method
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => setRefundMethod('CASH')}
                className={`min-h-[44px] flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer ${
                  refundMethod === 'CASH'
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Banknote className="h-4 w-4" />
                <span>Cash Refund</span>
              </button>

              {(shop?.qr_payments_enabled ?? true) && (
                <button
                  type="button"
                  onClick={() => setRefundMethod('QR')}
                  className={`min-h-[44px] flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer ${
                    refundMethod === 'QR'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <QrCode className="h-4 w-4" />
                  <span>QR / Bank</span>
                </button>
              )}

              <button
                type="button"
                disabled={!invoice.customer}
                title={
                  !invoice.customer
                    ? 'Customer Credit requires a registered customer on the invoice'
                    : 'Apply refund toward customer credit ledger'
                }
                onClick={() => setRefundMethod('CUSTOMER_CREDIT')}
                className={`min-h-[44px] flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  refundMethod === 'CUSTOMER_CREDIT'
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <CreditCard className="h-4 w-4" />
                <span>Customer Credit</span>
              </button>

              <button
                type="button"
                onClick={() => setRefundMethod('EXCHANGE')}
                className={`min-h-[44px] flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold cursor-pointer ${
                  refundMethod === 'EXCHANGE'
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <ArrowLeftRight className="h-4 w-4" />
                <span>Item Exchange</span>
              </button>
            </div>
            {refundMethod === 'QR' && (
              <div className="pt-1">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1">
                  QR Refund Transfer Reference (Optional)
                </label>
                <input
                  type="text"
                  maxLength={40}
                  value={qrReference}
                  onChange={(e) => setQrReference(e.target.value)}
                  placeholder="Bank transfer or QR reversal reference"
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* 3. Item Exchange Replacement Picker */}
          {refundMethod === 'EXCHANGE' && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-900">
                Select Replacement Items
              </h4>

              <div className="relative">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                  <Search className="h-4 w-4" />
                </div>
                <input
                  type="text"
                  value={exchangeSearch}
                  onChange={(e) => setExchangeSearch(e.target.value)}
                  placeholder="Search replacement product name or barcode..."
                  className="block w-full min-h-[44px] rounded-lg border border-indigo-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              {isSearchingExchange && (
                <p className="text-[11px] text-indigo-700">Searching inventory...</p>
              )}

              {visibleExchangeResults.length > 0 && (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-indigo-200 bg-white divide-y divide-slate-100">
                  {visibleExchangeResults.map((prod) => {
                    const outOfStock = parseQuantity(prod.stock_quantity).lte(0);
                    return (
                      <button
                        key={prod.id}
                        type="button"
                        disabled={outOfStock}
                        onClick={() => handleAddExchangeProduct(prod)}
                        className="w-full min-h-[44px] px-3 py-2 text-left flex items-center justify-between gap-2 text-xs hover:bg-indigo-50 disabled:opacity-40 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-slate-900 block truncate">
                            {prod.name}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            Stock: {formatQuantityFixed(prod.stock_quantity)}
                          </span>
                        </div>
                        <span className="font-bold text-indigo-700 shrink-0">
                          {formatLKR(prod.selling_price)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {exchangeCart.length > 0 && (
                <div className="space-y-2">
                  {exchangeCart.map((line) => (
                    <div
                      key={line.product.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-slate-900 truncate">{line.product.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatLKR(line.product.selling_price)} each
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleExchangeQtyChange(line.product.id, '-1', true)}
                          aria-label="Decrease replacement qty"
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-12 text-center font-bold text-slate-900">
                          {parseQuantity(line.quantity).toString()}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleExchangeQtyChange(line.product.id, '1', true)}
                          aria-label="Increase replacement qty"
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExchangeQtyChange(line.product.id, '0')}
                          aria-label="Remove replacement item"
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-red-500 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Exchange Balance Calculation Box */}
              <div className="rounded-lg border border-indigo-200 bg-white p-3 text-xs space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Return Credit Value</span>
                  <span className="font-bold text-slate-900">{formatLKR(estimatedRefundDec)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Replacement Items Total</span>
                  <span className="font-bold text-slate-900">{formatLKR(exchangeTotalDec)}</span>
                </div>
                <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between font-bold">
                  {netExchangeDiff.gt(0) ? (
                    <>
                      <span className="text-indigo-800">Net Balance Due (Customer Pays)</span>
                      <span className="text-sm text-indigo-700">{formatLKR(netExchangeDiff)}</span>
                    </>
                  ) : netExchangeDiff.lt(0) ? (
                    <>
                      <span className="text-amber-800">Net Cash Refund to Customer</span>
                      <span className="text-sm text-amber-700">
                        {formatLKR(netExchangeDiff.abs())}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-emerald-700">Even Exchange</span>
                      <span className="text-sm text-emerald-700">Rs. 0.00</span>
                    </>
                  )}
                </div>

                {netExchangeDiff.gt(0) && (
                  <div className="space-y-2.5 pt-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold text-slate-600">Collect via:</span>
                      {(['CASH', 'CARD', 'QR'] as const)
                        .filter((pm) => pm !== 'QR' || (shop?.qr_payments_enabled ?? true))
                        .map((pm) => (
                          <button
                            key={pm}
                            type="button"
                            onClick={() => setExchangePayMethod(pm)}
                            className={`min-h-[44px] px-3 rounded-lg border text-[11px] font-bold cursor-pointer ${
                              exchangePayMethod === pm
                                ? 'bg-indigo-600 border-indigo-600 text-white'
                                : 'bg-slate-50 border-slate-200 text-slate-700'
                            }`}
                          >
                            {pm}
                          </button>
                        ))}
                    </div>

                    {exchangePayMethod === 'QR' && (
                      <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-3 space-y-2">
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              { value: 'LANKAQR', label: 'LankaQR' },
                              { value: 'BANK_APP', label: 'Bank App' },
                              { value: 'WALLET', label: 'Wallet' },
                              { value: 'OTHER', label: 'Other' },
                            ] as { value: QrProvider; label: string }[]
                          ).map((prov) => (
                            <button
                              key={prov.value}
                              type="button"
                              onClick={() => setExchangeQrProvider(prov.value)}
                              className={`min-h-[36px] px-2.5 rounded-md border text-[11px] font-bold cursor-pointer ${
                                exchangeQrProvider === prov.value
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'bg-white border-slate-200 text-slate-700'
                              }`}
                            >
                              {prov.label}
                            </button>
                          ))}
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1">
                            {t('pos.qrReferenceLabel')}
                            {(shop?.require_qr_reference ?? true) ? ' *' : ''}
                          </label>
                          <input
                            type="text"
                            maxLength={40}
                            value={exchangeQrReference}
                            onChange={(e) => setExchangeQrReference(e.target.value)}
                            placeholder={t('pos.qrReferencePlaceholder')}
                            className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                          />
                        </div>
                        <p className="text-[11px] font-medium text-indigo-900">
                          {t('pos.qrNotice')}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. Manager / Owner Approval Box for CASHIER */}
          {needsApproval && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-amber-700" />
                  <h4 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                    Manager / Owner Authorization Required
                  </h4>
                </div>
                <div className="flex rounded-lg border border-amber-300 bg-white overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setApprovalMode('PIN')}
                    className={`min-h-[36px] px-2.5 text-[11px] font-bold cursor-pointer ${
                      approvalMode === 'PIN'
                        ? 'bg-amber-600 text-white'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    PIN
                  </button>
                  <button
                    type="button"
                    onClick={() => setApprovalMode('PASSWORD')}
                    className={`min-h-[36px] px-2.5 text-[11px] font-bold cursor-pointer ${
                      approvalMode === 'PASSWORD'
                        ? 'bg-amber-600 text-white'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Password
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1">
                    Approver Username *
                  </label>
                  <input
                    type="text"
                    required
                    value={approverUsername}
                    onChange={(e) => setApproverUsername(e.target.value)}
                    placeholder="Owner or Manager username"
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1">
                    {approvalMode === 'PIN' ? 'Approval PIN *' : 'Approver Password *'}
                  </label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
                    <input
                      type="password"
                      required
                      value={approvalMode === 'PIN' ? approverPin : approverPassword}
                      onChange={(e) =>
                        approvalMode === 'PIN'
                          ? setApproverPin(e.target.value)
                          : setApproverPassword(e.target.value)
                      }
                      placeholder={approvalMode === 'PIN' ? '4-8 digit PIN' : 'Password'}
                      className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-amber-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Reason & Summary Footer */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
              Return Reason (Optional)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Defective item, wrong size, expired batch"
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex items-center justify-between text-xs">
            <span className="font-bold text-slate-600 uppercase">Estimated Return Value</span>
            <span className="text-lg font-black text-slate-900">
              {formatLKR(formatMoneyFixed(estimatedRefundDec))}
            </span>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              className="min-h-[44px] rounded-xl bg-amber-600 px-5 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
            >
              {mutation.isPending
                ? 'Processing...'
                : refundMethod === 'EXCHANGE'
                  ? 'Confirm Exchange'
                  : 'Issue Credit Note'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
