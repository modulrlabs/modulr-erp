import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Download, Printer, X } from 'lucide-react';
import { downloadSubscriptionInvoicePdf } from '../../api/billing';
import { formatLKR } from '../../lib/money';
import type { SubscriptionInvoiceRecord } from '../../types/erp';

interface SubscriptionReceiptModalProps {
  invoice: SubscriptionInvoiceRecord | null;
  onClose: () => void;
}

function formatDateShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export const SubscriptionReceiptModal: React.FC<SubscriptionReceiptModalProps> = ({
  invoice,
  onClose,
}) => {
  const { t } = useTranslation();
  const [isDownloading, setIsDownloading] = useState(false);

  useEffect(() => {
    if (!invoice) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [invoice, onClose]);

  if (!invoice) return null;

  const handleDownloadPdf = async () => {
    setIsDownloading(true);
    try {
      await downloadSubscriptionInvoicePdf(invoice.public_id, invoice.invoice_number);
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sub-receipt-title"
        className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col"
      >
        <div className="print:hidden flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <h2 id="sub-receipt-title" className="text-sm sm:text-base font-bold text-slate-900">
            Subscription Receipt — {invoice.invoice_number}
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isDownloading}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <Download className="h-4 w-4" />
              <span>{t('billing.downloadPdf')}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              <span>{t('billing.printReceipt')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto p-5 sm:p-8">
          <div
            id="printable-subscription-invoice"
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-6 text-xs sm:text-sm text-slate-800"
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <p className="text-lg font-extrabold tracking-tight text-slate-900">
                  MODULRLABS (PVT) LTD
                </p>
                <p className="text-xs text-slate-500">
                  Modulr ERP + POS Cloud Platform • Subscription Tax Receipt
                </p>
              </div>
              <div className="sm:text-right">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Invoice #
                </p>
                <p className="font-mono text-base font-extrabold text-indigo-700">
                  {invoice.invoice_number}
                </p>
                <p className="text-xs text-slate-500">Issued {formatDateShort(invoice.issued_at)}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-lg bg-slate-50 p-3.5 space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Billed To
                </p>
                <p className="font-bold text-slate-900">{invoice.shop_name}</p>
                {invoice.shop_phone && <p className="text-xs text-slate-600">{invoice.shop_phone}</p>}
                {invoice.shop_address && (
                  <p className="text-xs text-slate-600">{invoice.shop_address}</p>
                )}
              </div>

              <div className="rounded-lg bg-slate-50 p-3.5 space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Payment Reference
                </p>
                <p className="font-mono font-bold text-slate-900">{invoice.reference_code || '—'}</p>
                <p className="text-xs text-slate-600">Method: {invoice.payment_method}</p>
                <div className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 mt-1">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>PAID &amp; VERIFIED</span>
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3">Plan &amp; Billing Cycle</th>
                    <th className="py-2.5 px-3">Coverage Period</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-3 px-3">
                      <p className="font-bold text-slate-900">{invoice.plan_name}</p>
                      <p className="text-xs text-slate-500">
                        {invoice.billing_period === 'ANNUAL'
                          ? 'Annual Plan (12 Months)'
                          : 'Monthly Plan (1 Month)'}
                      </p>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600">
                      {formatDateShort(invoice.period_start)} – {formatDateShort(invoice.period_end)}
                    </td>
                    <td className="py-3 px-3 text-right font-semibold text-slate-900">
                      {formatLKR(invoice.subtotal_lkr)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="flex flex-col items-end space-y-1.5 border-t border-slate-200 pt-4">
              <div className="flex w-full max-w-xs justify-between text-xs text-slate-600">
                <span>Subtotal</span>
                <span className="font-semibold">{formatLKR(invoice.subtotal_lkr)}</span>
              </div>
              {Number(invoice.discount_lkr) > 0 && (
                <div className="flex w-full max-w-xs justify-between text-xs text-emerald-700">
                  <span>
                    Promo Discount {invoice.coupon_code ? `(${invoice.coupon_code})` : ''}
                  </span>
                  <span className="font-semibold">- {formatLKR(invoice.discount_lkr)}</span>
                </div>
              )}
              <div className="flex w-full max-w-xs justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-slate-900">
                <span>Total Paid</span>
                <span>{formatLKR(invoice.total_lkr)}</span>
              </div>
            </div>

            <p className="text-center text-[11px] text-slate-400 pt-2">
              Thank you for growing your business with Modulr ERP!
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
