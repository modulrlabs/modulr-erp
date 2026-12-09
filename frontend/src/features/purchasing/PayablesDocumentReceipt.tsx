import React, { useState } from 'react';
import { Printer, X } from 'lucide-react';
import { formatLKR, parseQuantity } from '../../lib/money';
import {
  getStoredReceiptWidth,
  setStoredReceiptWidth,
  type ReceiptWidth,
} from '../../lib/receipt';
import type { ShopProfile, SupplierPayment, SupplierReturn } from '../../types/erp';

type PrintablePayablesDocument =
  | { kind: 'payment'; record: SupplierPayment }
  | { kind: 'return'; record: SupplierReturn };

interface PayablesDocumentReceiptModalProps {
  doc: PrintablePayablesDocument | null;
  shop?: ShopProfile | null;
  onClose: () => void;
}

export const PayablesDocumentReceiptModal: React.FC<PayablesDocumentReceiptModalProps> = ({
  doc,
  shop,
  onClose,
}) => {
  const [paperWidth, setPaperWidth] = useState<ReceiptWidth>(getStoredReceiptWidth);

  if (!doc) return null;

  const isNarrow = paperWidth === '58mm';

  const handleWidthChange = (nextWidth: ReceiptWidth) => {
    setPaperWidth(nextWidth);
    setStoredReceiptWidth(nextWidth);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto print:static print:inset-auto print:bg-transparent print:p-0">
      <div className="relative w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden print:border-0 print:shadow-none print:rounded-none print:max-w-none print:w-auto">
        {/* Modal Header (hidden in print) */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3 print:hidden">
          <div className="flex items-center gap-2">
            <Printer className="h-4 w-4 text-indigo-600" />
            <span className="text-sm font-bold text-slate-900">
              {doc.kind === 'payment'
                ? `Payment Voucher ${doc.record.voucher_number}`
                : `Debit Note ${doc.record.debit_note_number}`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => handleWidthChange('58mm')}
                className={`min-h-[36px] rounded-md px-2.5 cursor-pointer ${
                  paperWidth === '58mm'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                58mm
              </button>
              <button
                type="button"
                onClick={() => handleWidthChange('80mm')}
                className={`min-h-[36px] rounded-md px-2.5 cursor-pointer ${
                  paperWidth === '80mm'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                80mm
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200 hover:text-slate-700 cursor-pointer"
              aria-label="Close document preview"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Printable Thermal Sheet */}
        <div className="max-h-[65vh] overflow-y-auto bg-slate-100/80 p-4 print:max-h-none print:overflow-visible print:bg-white print:p-0">
          <div
            id="printable-receipt"
            data-width={paperWidth}
            className={`mx-auto bg-white text-black font-mono leading-snug shadow-sm print:shadow-none ${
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
              <div className="mt-1.5 font-bold tracking-wider uppercase border-y border-black py-0.5">
                {doc.kind === 'payment'
                  ? 'SUPPLIER PAYMENT VOUCHER'
                  : 'SUPPLIER RETURN DEBIT NOTE'}
              </div>
            </div>

            {doc.kind === 'payment' ? (
              <>
                {doc.record.status === 'REVERSED' && (
                  <div className="my-2 border border-black py-0.5 text-center font-bold uppercase">
                    *** REVERSED VOUCHER ***
                  </div>
                )}
                <div className="py-2 border-b border-dashed border-black space-y-0.5">
                  <div className="flex justify-between gap-2">
                    <span>Voucher #:</span>
                    <span className="font-bold">{doc.record.voucher_number}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Pay Date:</span>
                    <span>{doc.record.payment_date}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Supplier:</span>
                    <span className="font-bold text-right">{doc.record.supplier_name}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Method:</span>
                    <span>{doc.record.payment_method}</span>
                  </div>
                  {doc.record.reference_number && (
                    <div className="flex justify-between gap-2">
                      <span>Ref #:</span>
                      <span className="text-right">{doc.record.reference_number}</span>
                    </div>
                  )}
                  {doc.record.payment_method === 'CHEQUE' && doc.record.cheque_bank_name && (
                    <>
                      <div className="flex justify-between gap-2">
                        <span>Bank:</span>
                        <span className="text-right">{doc.record.cheque_bank_name}</span>
                      </div>
                      {doc.record.cheque_due_date && (
                        <div className="flex justify-between gap-2">
                          <span>Chq Due:</span>
                          <span>{doc.record.cheque_due_date}</span>
                        </div>
                      )}
                    </>
                  )}
                  <div className="flex justify-between gap-2">
                    <span>Issued By:</span>
                    <span className="text-right">{doc.record.paid_by_name}</span>
                  </div>
                </div>

                {doc.record.allocations && doc.record.allocations.length > 0 && (
                  <div className="py-2 border-b border-dashed border-black space-y-1">
                    <div className="font-bold uppercase text-[10px]">Allocated GRNs</div>
                    {doc.record.allocations.map((a) => (
                      <div key={a.public_id} className="flex justify-between gap-2">
                        <span>
                          {a.grn_number} ({a.grn_received_date})
                        </span>
                        <span className="font-semibold">{formatLKR(a.allocated_amount)}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="py-2 border-b border-dashed border-black space-y-1">
                  {Number(doc.record.advance_amount || 0) > 0 && (
                    <div className="flex justify-between gap-2">
                      <span>Advance Credit:</span>
                      <span>{formatLKR(doc.record.advance_amount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2 font-bold text-sm">
                    <span>AMOUNT PAID:</span>
                    <span>{formatLKR(doc.record.amount_paid)}</span>
                  </div>
                </div>

                {doc.record.notes && (
                  <div className="py-2 border-b border-dashed border-black break-words">
                    <span className="font-bold">Notes: </span>
                    {doc.record.notes}
                  </div>
                )}

                {doc.record.status === 'REVERSED' && doc.record.reversal_reason && (
                  <div className="py-2 border-b border-dashed border-black break-words">
                    <div className="font-bold">Reversal Reason:</div>
                    <div>{doc.record.reversal_reason}</div>
                    <div className="text-[10px]">
                      By {doc.record.reversed_by_name || 'Authorized Staff'}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="py-2 border-b border-dashed border-black space-y-0.5">
                  <div className="flex justify-between gap-2">
                    <span>Debit Note:</span>
                    <span className="font-bold">{doc.record.debit_note_number}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Date:</span>
                    <span>{new Date(doc.record.created_at).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Supplier:</span>
                    <span className="font-bold text-right">{doc.record.supplier_name}</span>
                  </div>
                  {doc.record.grn_number && (
                    <div className="flex justify-between gap-2">
                      <span>Linked GRN:</span>
                      <span className="font-semibold">{doc.record.grn_number}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span>Issued By:</span>
                    <span className="text-right">{doc.record.created_by_name}</span>
                  </div>
                </div>

                <div className="py-2 border-b border-dashed border-black space-y-1.5">
                  <div className="font-bold uppercase text-[10px]">Returned Items</div>
                  {doc.record.items.map((item) => (
                    <div key={item.public_id} className="space-y-0.5">
                      <div className="font-bold break-words">
                        {item.product_name}
                        {item.batch_number ? ` [Batch: ${item.batch_number}]` : ''}
                      </div>
                      <div className="flex justify-between gap-2 pl-2">
                        <span>
                          {parseQuantity(item.return_qty).toString()} x {formatLKR(item.unit_cost)}
                        </span>
                        <span className="font-semibold">{formatLKR(item.line_total)}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="py-2 border-b border-dashed border-black">
                  <div className="flex justify-between gap-2 font-bold text-sm">
                    <span>DEBIT CREDIT:</span>
                    <span>{formatLKR(doc.record.total_amount)}</span>
                  </div>
                </div>

                {doc.record.reason && (
                  <div className="py-2 border-b border-dashed border-black break-words">
                    <span className="font-bold">Reason: </span>
                    {doc.record.reason}
                  </div>
                )}
              </>
            )}

            <div className="pt-3 text-center space-y-2">
              <div className="pt-4 border-b border-black w-3/4 mx-auto" />
              <div className="text-[10px]">Authorized Signature</div>
              <div className="text-[10px] opacity-75">Powered by Modulr ERP</div>
            </div>
          </div>
        </div>

        {/* Footer Actions (hidden in print) */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-white px-4 py-3 print:hidden">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-indigo-700 cursor-pointer"
          >
            <Printer className="h-4 w-4" />
            <span>Print ({paperWidth})</span>
          </button>
        </div>
      </div>
    </div>
  );
};
