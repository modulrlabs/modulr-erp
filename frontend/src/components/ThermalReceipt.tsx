import React, { useEffect, useRef } from 'react';
import Decimal from 'decimal.js';
import { CheckCircle2, MessageCircle, Printer, X } from 'lucide-react';
import {
  formatLKR,
  formatMoneyFixed,
  parseMoney,
  parseQuantity,
  subtractMoney,
} from '../lib/money';
import {
  setStoredReceiptWidth,
  type ReceiptWidth,
} from '../lib/receipt';
import {
  buildReceiptWhatsAppText,
  formatWhatsAppDisplayPhone,
  openWhatsAppShare,
} from '../lib/whatsapp';
import type { InvoiceResponse, ShopProfile } from '../types/erp';

function formatReceiptQty(qty: string): string {
  return parseQuantity(qty).toString();
}

function isWalkInCustomer(name?: string | null): boolean {
  if (!name) return true;
  const normalized = name.trim().toLowerCase();
  return normalized === '' || normalized === 'walk-in' || normalized === 'walk-in customer';
}

export interface ThermalReceiptProps {
  invoice: InvoiceResponse;
  shop?: ShopProfile | null;
  width?: ReceiptWidth;
  cashierFallback?: string;
}

export const ThermalReceipt: React.FC<ThermalReceiptProps> = ({
  invoice,
  shop,
  width = '80mm',
  cashierFallback,
}) => {
  const isNarrow = width === '58mm';
  const cashierDisplay = invoice.cashier_name || cashierFallback;
  const showCustomer = !isWalkInCustomer(invoice.customer_name);

  const discountDec = parseMoney(invoice.discount);
  const taxDec = parseMoney(invoice.tax_amount);
  const creditDec = parseMoney(invoice.credit_amount);
  const rawChangeDec = subtractMoney(invoice.amount_paid, invoice.total_amount);
  const changeDec = rawChangeDec.isNegative() ? new Decimal(0) : rawChangeDec;

  return (
    <div
      id="printable-receipt"
      data-width={width}
      className={`mx-auto bg-white text-black font-mono leading-snug select-text ${
        isNarrow
          ? 'w-[58mm] max-w-full text-[11px] px-2.5 py-3'
          : 'w-[80mm] max-w-full text-[12px] px-3.5 py-4'
      }`}
    >
      {/* Header: Shop Info */}
      <div className="text-center pb-2.5 border-b border-dashed border-black">
        <div
          className={`font-bold uppercase tracking-tight ${
            isNarrow ? 'text-sm' : 'text-base'
          }`}
        >
          {shop?.name || 'Modulr Store'}
        </div>
        {shop?.address && <div className="mt-0.5 break-words">{shop.address}</div>}
        {shop?.phone && <div>Tel: {shop.phone}</div>}
      </div>

      {/* Void Banner if Voided */}
      {invoice.status === 'VOIDED' && (
        <div className="my-2 border border-black py-0.5 text-center font-bold uppercase tracking-wider">
          *** VOIDED RECEIPT ***
        </div>
      )}

      {/* Offline Provisional Banner */}
      {invoice.is_provisional_offline && (
        <div className="my-2 border-2 border-black py-1 px-1 text-center font-bold uppercase tracking-wider">
          OFFLINE / PROVISIONAL — {invoice.offline_bill_number || invoice.invoice_number}
        </div>
      )}

      {/* Invoice Meta */}
      <div className="py-2 border-b border-dashed border-black space-y-0.5">
        <div className="flex justify-between gap-2">
          <span>{invoice.is_provisional_offline ? 'Offline Bill:' : 'Invoice:'}</span>
          <span className="font-bold">{invoice.invoice_number}</span>
        </div>
        {!invoice.is_provisional_offline && invoice.offline_bill_number && (
          <div className="flex justify-between gap-2">
            <span>Offline Ref:</span>
            <span>{invoice.offline_bill_number}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span>Date:</span>
          <span className="text-right">
            {new Date(invoice.created_at).toLocaleString()}
          </span>
        </div>
        {cashierDisplay && (
          <div className="flex justify-between gap-2">
            <span>Cashier:</span>
            <span className="truncate">{cashierDisplay}</span>
          </div>
        )}
        {showCustomer && (
          <div className="flex justify-between gap-2">
            <span>Customer:</span>
            <span className="text-right font-bold break-words">
              {invoice.customer_name}
              {invoice.customer_phone ? ` (${invoice.customer_phone})` : ''}
            </span>
          </div>
        )}
        {invoice.price_list_used_name && (
          <div className="flex justify-between gap-2">
            <span>Price List:</span>
            <span className="text-right font-bold">{invoice.price_list_used_name}</span>
          </div>
        )}
      </div>

      {/* Line Items */}
      <div className="py-2 border-b border-dashed border-black">
        <div className="flex justify-between font-bold pb-1 mb-1 border-b border-dashed border-black">
          <span>Item</span>
          <span>Total</span>
        </div>
        <div className="space-y-1.5">
          {invoice.items.map((item) => {
            const qtyDisplay = formatReceiptQty(item.qty_in_unit || item.quantity);
            const unitDisplay = item.unit_name_snapshot ? ` ${item.unit_name_snapshot}` : '';
            return (
              <div key={item.id}>
                <div className="font-bold break-words">{item.product_name}</div>
                <div className="flex justify-between gap-2">
                  <span>
                    {qtyDisplay}
                    {unitDisplay} @ {formatMoneyFixed(item.unit_price)}
                  </span>
                  <span className="font-bold whitespace-nowrap">
                    {formatLKR(item.line_total)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Totals */}
      <div className="py-2 border-b border-dashed border-black space-y-1">
        <div className="flex justify-between">
          <span>Subtotal</span>
          <span>{formatLKR(invoice.subtotal)}</span>
        </div>

        {discountDec.gt(0) && (
          <div className="flex justify-between">
            <span>Discount</span>
            <span>- {formatLKR(discountDec)}</span>
          </div>
        )}

        {invoice.tax_mode !== 'NONE' && taxDec.gt(0) && (
          <div className="flex justify-between gap-2">
            <span>
              {invoice.tax_label || 'Tax'} ({invoice.tax_rate_pct}%
              {invoice.tax_mode === 'INCLUSIVE' ? ' incl.' : ''})
            </span>
            <span>{formatLKR(taxDec)}</span>
          </div>
        )}

        <div
          className={`flex justify-between items-baseline font-bold pt-1.5 mt-1 border-t border-dashed border-black ${
            isNarrow ? 'text-sm' : 'text-base'
          }`}
        >
          <span>GRAND TOTAL</span>
          <span className="whitespace-nowrap">{formatLKR(invoice.total_amount)}</span>
        </div>

        <div className="pt-1 border-t border-dashed border-black space-y-0.5">
          <div className="flex justify-between">
            <span>Amount Paid</span>
            <span>{formatLKR(invoice.amount_paid)}</span>
          </div>
          {changeDec.gt(0) && (
            <div className="flex justify-between font-bold">
              <span>Change</span>
              <span>{formatLKR(changeDec)}</span>
            </div>
          )}
          {creditDec.gt(0) && (
            <div className="flex justify-between font-bold">
              <span>Credit Balance</span>
              <span>{formatLKR(creditDec)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>Payment Method</span>
            <span className="font-bold">{invoice.payment_method_display || invoice.payment_method}</span>
          </div>
          {invoice.payment_method === 'MIXED' && (
            <>
              {parseMoney(invoice.cash_paid_amount).gt(0) && (
                <div className="flex justify-between text-[11px]">
                  <span>- Cash</span>
                  <span>{formatLKR(invoice.cash_paid_amount)}</span>
                </div>
              )}
              {parseMoney(invoice.card_paid_amount).gt(0) && (
                <div className="flex justify-between text-[11px]">
                  <span>- Card</span>
                  <span>{formatLKR(invoice.card_paid_amount)}</span>
                </div>
              )}
              {parseMoney(invoice.qr_paid_amount).gt(0) && (
                <div className="flex justify-between text-[11px]">
                  <span>- QR / Digital</span>
                  <span>{formatLKR(invoice.qr_paid_amount)}</span>
                </div>
              )}
            </>
          )}
          {(invoice.payment_method === 'QR' || parseMoney(invoice.qr_paid_amount).gt(0)) && (
            <div className="pt-0.5 font-bold break-words">
              {invoice.payment_reference
                ? `Paid by QR (ref ${invoice.payment_reference})`
                : 'Paid by QR (confirmed by cashier)'}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="pt-2.5 text-center space-y-0.5">
        <div className="font-bold">
          {shop?.receipt_footer?.trim() || 'Thank you for shopping with us!'}
        </div>
        <div className="text-[10px] tracking-wide">Powered by Modulr ERP</div>
      </div>
    </div>
  );
};

export interface ReceiptWidthToggleProps {
  width: ReceiptWidth;
  onChange: (next: ReceiptWidth) => void;
}

export const ReceiptWidthToggle: React.FC<ReceiptWidthToggleProps> = ({
  width,
  onChange,
}) => (
  <div
    role="group"
    aria-label="Receipt paper width"
    className="inline-flex rounded-xl border border-slate-300 bg-slate-100 p-0.5"
  >
    {(['80mm', '58mm'] as ReceiptWidth[]).map((option) => (
      <button
        key={option}
        type="button"
        onClick={() => {
          setStoredReceiptWidth(option);
          onChange(option);
        }}
        className={`min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
          width === option
            ? 'bg-white text-indigo-700 shadow-xs'
            : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        {option}
      </button>
    ))}
  </div>
);

export interface PrintReceiptModalProps {
  invoice: InvoiceResponse | null;
  shop?: ShopProfile | null;
  cashierFallback?: string;
  customerPhoneFallback?: string | null;
  width: ReceiptWidth;
  onWidthChange: (width: ReceiptWidth) => void;
  onClose: () => void;
  /** POS Checkout Success enhancements */
  isCheckoutSuccess?: boolean;
  autoPrintEnabled?: boolean;
  onToggleAutoPrint?: (enabled: boolean) => void;
  primaryActionLabel?: string;
}

export const PrintReceiptModal: React.FC<PrintReceiptModalProps> = ({
  invoice,
  shop,
  cashierFallback,
  customerPhoneFallback,
  width,
  onWidthChange,
  onClose,
  isCheckoutSuccess = false,
  autoPrintEnabled = false,
  onToggleAutoPrint,
  primaryActionLabel = 'Close',
}) => {
  const autoPrintedInvoiceRef = useRef<string | null>(null);

  // Trigger auto-print once per newly completed invoice if enabled
  useEffect(() => {
    if (!invoice || !isCheckoutSuccess || !autoPrintEnabled) return;
    if (autoPrintedInvoiceRef.current === invoice.public_id) return;
    autoPrintedInvoiceRef.current = invoice.public_id;

    const timer = window.setTimeout(() => {
      window.print();
    }, 150);

    return () => window.clearTimeout(timer);
  }, [invoice, isCheckoutSuccess, autoPrintEnabled]);

  // Keyboard shortcuts when modal is open: Enter or P -> Print, Escape -> Close/New Sale
  useEffect(() => {
    if (!invoice) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        window.print();
        return;
      }

      if (e.key === 'Enter') {
        const active = document.activeElement;
        const isOnInteractiveControl =
          active instanceof HTMLButtonElement ||
          active instanceof HTMLAnchorElement ||
          active instanceof HTMLInputElement;
        if (!isOnInteractiveControl) {
          e.preventDefault();
          window.print();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [invoice, onClose]);

  if (!invoice) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 print:static print:inset-auto print:block print:bg-transparent print:backdrop-blur-none print:p-0">
      <div className="relative w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-100 max-h-[92vh] flex flex-col print:static print:max-w-none print:max-h-none print:rounded-none print:border-0 print:p-0 print:shadow-none print:block">
        {/* Modal Header (Hidden on Print) */}
        <div className="print:hidden flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2 min-w-0">
            {isCheckoutSuccess ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            ) : (
              <Printer className="h-5 w-5 text-indigo-600 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900 truncate">
                  {isCheckoutSuccess
                    ? invoice.is_provisional_offline
                      ? 'Queued Offline (Provisional Receipt)'
                      : 'Sale Completed'
                    : `Receipt — ${invoice.invoice_number}`}
                </h3>
                {invoice.is_provisional_offline && (
                  <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                    Offline Queue
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Press <kbd className="rounded bg-slate-100 px-1 font-mono font-bold">P</kbd> or{' '}
                <kbd className="rounded bg-slate-100 px-1 font-mono font-bold">Enter</kbd> to print
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ReceiptWidthToggle width={width} onChange={onWidthChange} />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close receipt modal"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Receipt Paper Preview */}
        <div className="flex-1 overflow-y-auto py-3 bg-slate-100/80 rounded-xl my-3 border border-slate-200/80 print:overflow-visible print:py-0 print:my-0 print:bg-white print:border-0 print:rounded-none">
          <div className="shadow-sm print:shadow-none">
            <ThermalReceipt
              invoice={invoice}
              shop={shop}
              width={width}
              cashierFallback={cashierFallback}
            />
          </div>
        </div>

        {/* Modal Footer Actions (Hidden on Print) */}
        <div className="print:hidden space-y-2.5 pt-2 border-t border-slate-100">
          {isCheckoutSuccess && onToggleAutoPrint && (
            <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 cursor-pointer">
              <span>Auto-print receipt after sale</span>
              <input
                type="checkbox"
                checked={autoPrintEnabled}
                onChange={(e) => onToggleAutoPrint(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
              />
            </label>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[44px] flex-1 flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              <span>Print Receipt</span>
            </button>

            <button
              type="button"
              onClick={() =>
                openWhatsAppShare(
                  buildReceiptWhatsAppText(invoice, shop?.name),
                  invoice.customer_phone || customerPhoneFallback
                )
              }
              className="min-h-[44px] flex-1 flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-emerald-700 transition-colors cursor-pointer"
            >
              <MessageCircle className="h-4 w-4" />
              <span>
                {(() => {
                  const displayPhone = formatWhatsAppDisplayPhone(
                    invoice.customer_phone || customerPhoneFallback
                  );
                  return displayPhone
                    ? `Share via WhatsApp (${displayPhone})`
                    : 'Share via WhatsApp';
                })()}
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 transition-colors cursor-pointer"
          >
            {primaryActionLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
