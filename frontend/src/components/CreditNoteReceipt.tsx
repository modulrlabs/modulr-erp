import React from 'react';
import Decimal from 'decimal.js';
import { formatLKR, parseMoney, parseQuantity } from '../lib/money';
import type { ReceiptWidth } from '../lib/receipt';
import type { SalesReturnResponse, ShopProfile } from '../types/erp';

export interface CreditNoteReceiptProps {
  salesReturn: SalesReturnResponse;
  shop?: ShopProfile | null;
  width?: ReceiptWidth;
}

export const CreditNoteReceipt: React.FC<CreditNoteReceiptProps> = ({
  salesReturn,
  shop,
  width = '80mm',
}) => {
  const isNarrow = width === '58mm';
  const cnNumber = salesReturn.credit_note_number || salesReturn.return_number;
  const cashRefundedDec = parseMoney(salesReturn.cash_refunded);
  const creditReversedDec = parseMoney(salesReturn.credit_reversed);
  const exchangeTotalDec = parseMoney(salesReturn.exchange_invoice_total ?? '0.00');
  const exchangePaidDec = parseMoney(salesReturn.exchange_invoice_amount_paid ?? '0.00');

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
      {/* Shop Header */}
      <div className="text-center pb-2.5 border-b border-dashed border-black">
        <div className={`font-bold uppercase tracking-tight ${isNarrow ? 'text-sm' : 'text-base'}`}>
          {shop?.name || 'Modulr Store'}
        </div>
        {shop?.address && <div className="mt-0.5 break-words">{shop.address}</div>}
        {shop?.phone && <div>Tel: {shop.phone}</div>}
      </div>

      {/* Document Banner */}
      <div className="my-2 border border-black py-0.5 text-center font-bold uppercase tracking-wider">
        {salesReturn.refund_method === 'EXCHANGE'
          ? '*** EXCHANGE CREDIT NOTE ***'
          : '*** SALES RETURN / CREDIT NOTE ***'}
      </div>

      {/* Metadata */}
      <div className="py-2 border-b border-dashed border-black space-y-0.5">
        <div className="flex justify-between gap-2">
          <span>Credit Note:</span>
          <span className="font-bold">{cnNumber}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Orig Invoice:</span>
          <span className="font-bold">{salesReturn.invoice_number}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Date:</span>
          <span className="text-right">
            {new Date(salesReturn.created_at).toLocaleString()}
          </span>
        </div>
        {salesReturn.processed_by_name && (
          <div className="flex justify-between gap-2">
            <span>Processed By:</span>
            <span className="truncate">{salesReturn.processed_by_name}</span>
          </div>
        )}
        {salesReturn.approved_by_name && (
          <div className="flex justify-between gap-2">
            <span>Approved By:</span>
            <span className="truncate font-bold">{salesReturn.approved_by_name}</span>
          </div>
        )}
      </div>

      {/* Returned Line Items */}
      <div className="py-2 border-b border-dashed border-black space-y-1.5">
        <div className="flex justify-between text-[10px] font-bold uppercase border-b border-dotted border-black pb-1">
          <span>Returned Item</span>
          <span>Refund</span>
        </div>
        {salesReturn.items.map((item) => {
          const qty = parseQuantity(item.qty_in_unit || item.return_qty || item.quantity).toString();
          const unitLabel = item.unit_name_snapshot ? ` ${item.unit_name_snapshot}` : '';
          const unit = item.unit_refund_price || item.unit_price;
          const total = item.line_refund_amount || item.line_total;
          return (
            <div key={item.id} className="space-y-0.5">
              <div className="font-semibold break-words">
                {item.product_name}{' '}
                <span className="text-[10px] font-normal">
                  [{item.condition === 'DAMAGED' ? 'DAMAGED' : 'RESTOCK'}]
                </span>
              </div>
              <div className="flex justify-between text-[11px]">
                <span>
                  {qty}
                  {unitLabel} @ {formatLKR(unit)}
                </span>
                <span className="font-bold">{formatLKR(total)}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Totals */}
      <div className="py-2 border-b border-dashed border-black space-y-1">
        <div className="flex justify-between font-bold text-sm">
          <span>TOTAL CREDIT</span>
          <span>{formatLKR(salesReturn.total_refund_amount)}</span>
        </div>
        <div className="flex justify-between text-[11px]">
          <span>Settlement:</span>
          <span className="font-bold">
            {salesReturn.refund_method_display || salesReturn.refund_method || 'CASH'}
          </span>
        </div>
        {cashRefundedDec.gt(0) && (
          <div className="flex justify-between text-[11px]">
            <span>Cash Refunded:</span>
            <span className="font-bold">{formatLKR(cashRefundedDec)}</span>
          </div>
        )}
        {parseMoney(salesReturn.qr_refunded).gt(0) && (
          <div className="flex justify-between text-[11px]">
            <span>
              QR Refunded{salesReturn.qr_reference ? ` (ref ${salesReturn.qr_reference})` : ''}:
            </span>
            <span className="font-bold">{formatLKR(salesReturn.qr_refunded)}</span>
          </div>
        )}
        {creditReversedDec.gt(0) && (
          <div className="flex justify-between text-[11px]">
            <span>Debt Reduced:</span>
            <span className="font-bold">{formatLKR(creditReversedDec)}</span>
          </div>
        )}
        {salesReturn.exchange_invoice_number && (
          <>
            <div className="flex justify-between text-[11px] pt-1 border-t border-dotted border-black">
              <span>Exchange Inv:</span>
              <span className="font-bold">{salesReturn.exchange_invoice_number}</span>
            </div>
            <div className="flex justify-between text-[11px]">
              <span>Replacement Amt:</span>
              <span>{formatLKR(exchangeTotalDec)}</span>
            </div>
            {exchangePaidDec.gt(new Decimal(0)) && (
              <div className="flex justify-between text-[11px] font-bold">
                <span>Balance Paid:</span>
                <span>{formatLKR(exchangePaidDec)}</span>
              </div>
            )}
          </>
        )}
      </div>

      {salesReturn.reason && (
        <div className="py-1.5 border-b border-dashed border-black text-[11px] break-words">
          <span className="font-bold">Reason: </span>
          {salesReturn.reason}
        </div>
      )}

      <div className="pt-2.5 text-center text-[10px] space-y-0.5">
        <div>Thank you for your business!</div>
        <div>Powered by Modulr ERP</div>
      </div>
    </div>
  );
};
