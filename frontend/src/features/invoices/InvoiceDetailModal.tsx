import React, { useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Ban,
  MessageCircle,
  Printer,
  RotateCcw,
  X,
} from 'lucide-react';
import { Can } from '../../components/Can';
import {
  ReceiptWidthToggle,
  ThermalReceipt,
} from '../../components/ThermalReceipt';
import { getStoredReceiptWidth, type ReceiptWidth } from '../../lib/receipt';
import {
  buildReceiptWhatsAppText,
  formatWhatsAppDisplayPhone,
  openWhatsAppShare,
} from '../../lib/whatsapp';
import { formatLKR } from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import type { InvoiceResponse, InvoiceStatus, SalesReturnResponse } from '../../types/erp';
import { getInvoiceDetail, voidInvoice } from './invoices.api';
import { ReturnExchangeModal } from './ReturnExchangeModal';

interface InvoiceDetailModalProps {
  publicId: string | null;
  onClose: () => void;
}

function getStatusBadgeClass(status: InvoiceStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'VOIDED':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'PARTIALLY_RETURNED':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'RETURNED':
      return 'bg-slate-100 text-slate-700 border-slate-300';
  }
}

export const InvoiceDetailModal: React.FC<InvoiceDetailModalProps> = ({
  publicId,
  onClose,
}) => {
  const { shop } = useAuthStore();
  const queryClient = useQueryClient();

  const [isVoidModalOpen, setIsVoidModalOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState<string | null>(null);

  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [selectedCreditNote, setSelectedCreditNote] = useState<SalesReturnResponse | null>(null);
  const [receiptWidth, setReceiptWidth] = useState<ReceiptWidth>(getStoredReceiptWidth);

  const { data: invoice, isLoading, isError } = useQuery<InvoiceResponse>({
    queryKey: ['invoices', 'detail', publicId],
    queryFn: () => getInvoiceDetail(publicId!),
    enabled: Boolean(publicId),
  });

  const voidMutation = useMutation({
    mutationFn: (reason: string) => voidInvoice(publicId!, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setIsVoidModalOpen(false);
      setVoidReason('');
      setVoidError(null);
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const data = err.response?.data as { detail?: string; reason?: string[] } | undefined;
        setVoidError(data?.detail || data?.reason?.[0] || 'Failed to void invoice.');
      } else {
        setVoidError('An unexpected error occurred while voiding.');
      }
    },
  });

  if (!publicId) return null;

  const handleOpenReturnModal = () => {
    setSelectedCreditNote(null);
    setIsReturnModalOpen(true);
  };

  const handleVoidSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setVoidError(null);
    const trimmed = voidReason.trim();
    if (trimmed.length < 3) {
      setVoidError('Please enter a void reason (at least 3 characters).');
      return;
    }
    voidMutation.mutate(trimmed);
  };

  const canVoidOrReturn = invoice && invoice.status !== 'VOIDED';
  const hideOuterOnPrint = isReturnModalOpen || Boolean(selectedCreditNote);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 print:static print:inset-auto print:block print:bg-transparent print:backdrop-blur-none print:p-0">
      <div className="relative w-full max-w-lg rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-100 max-h-[92vh] flex flex-col print:static print:max-w-none print:max-h-none print:rounded-none print:border-0 print:p-0 print:shadow-none print:block">
        {isLoading && (
          <div className="print:hidden py-16 flex flex-col items-center gap-3 text-slate-500">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
            <span className="text-sm font-medium">Loading invoice details...</span>
          </div>
        )}

        {isError && (
          <div className="print:hidden py-10 text-center space-y-3">
            <AlertCircle className="h-8 w-8 mx-auto text-red-500" />
            <p className="text-sm font-semibold text-red-700">Failed to load invoice details.</p>
          </div>
        )}

        {invoice && (
          <>
            {/* Header Bar with Status Badge, Width Toggle, and Close (Hidden on Print) */}
            <div className="print:hidden flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2 min-w-0">
                <span className="rounded bg-indigo-50 px-2.5 py-0.5 text-xs font-bold text-indigo-700">
                  {invoice.invoice_number}
                </span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${getStatusBadgeClass(
                    invoice.status
                  )}`}
                >
                  {invoice.status_display || invoice.status}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <ReceiptWidthToggle width={receiptWidth} onChange={setReceiptWidth} />
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close invoice detail"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Body: Thermal Receipt Preview + Non-Printable Metadata */}
            <div className="flex-1 overflow-y-auto py-3 space-y-3 print:overflow-visible print:py-0">
              {invoice.status === 'VOIDED' && invoice.void_reason && (
                <div className="print:hidden rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
                  <span className="font-bold">Void Reason:</span> {invoice.void_reason}
                </div>
              )}

              {invoice.below_cost_warning && (
                <div className="print:hidden rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <span className="font-bold">Below-Cost Notice:</span> At least one item on this invoice was sold below cost price
                  {invoice.price_override_approved_by_name
                    ? ` (Approved by ${invoice.price_override_approved_by_name}).`
                    : '.'}
                </div>
              )}

              {invoice.sync_flags?.includes('QR_REFERENCE_REUSED') && (
                <div className="print:hidden rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
                  <span className="font-bold">QR Reference Alert:</span>{' '}
                  {invoice.sync_flag_details || 'QR reference was reused within 48 hours.'}
                </div>
              )}

              <div className={hideOuterOnPrint ? 'print:hidden' : ''}>
                <div className="bg-slate-100/80 rounded-xl py-3 border border-slate-200/80 print:bg-white print:py-0 print:border-0 print:rounded-none">
                  <div className="shadow-sm print:shadow-none">
                    {!hideOuterOnPrint && (
                      <ThermalReceipt invoice={invoice} shop={shop} width={receiptWidth} />
                    )}
                  </div>
                </div>
              </div>

              {/* Returns / Credit Notes History (Hidden on Thermal Print) */}
              {invoice.returns && invoice.returns.length > 0 && (
                <div className="print:hidden border-t border-slate-200 pt-3 space-y-2">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Credit Notes / Returns
                  </h4>
                  {invoice.returns.map((ret) => (
                    <div
                      key={ret.public_id}
                      className="rounded-lg border border-amber-200 bg-amber-50/50 p-2.5 text-[11px] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 font-bold text-amber-900">
                        <span>
                          {ret.credit_note_number || ret.return_number} •{' '}
                          <span className="font-semibold text-amber-700">
                            {ret.refund_method_display || ret.refund_method || 'Cash'}
                          </span>
                        </span>
                        <div className="flex items-center gap-2">
                          <span>Refund: {formatLKR(ret.total_refund_amount)}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCreditNote(ret);
                              setIsReturnModalOpen(true);
                            }}
                            className="min-h-[32px] inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                          >
                            <Printer className="h-3 w-3" />
                            <span>Print CN</span>
                          </button>
                        </div>
                      </div>
                      {ret.approved_by_name && (
                        <p className="text-[10px] text-slate-500">
                          Processed by {ret.processed_by_name || 'Staff'} • Approved by{' '}
                          <span className="font-semibold text-slate-700">
                            {ret.approved_by_name}
                          </span>
                        </p>
                      )}
                      {ret.exchange_invoice_number && (
                        <p className="text-[10px] font-semibold text-indigo-700">
                          Replacement Invoice: {ret.exchange_invoice_number}
                        </p>
                      )}
                      {ret.reason && <p className="text-slate-600">Reason: {ret.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Action Buttons (Hidden when printing) */}
            <div className="print:hidden mt-3 pt-3 border-t border-slate-100 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[44px] flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Printer className="h-4 w-4" />
                  <span>Print Receipt</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    openWhatsAppShare(
                      buildReceiptWhatsAppText(invoice, shop?.name),
                      invoice.customer_phone
                    )
                  }
                  className="min-h-[44px] flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>
                    {(() => {
                      const displayPhone = formatWhatsAppDisplayPhone(invoice.customer_phone);
                      return displayPhone
                        ? `Share via WhatsApp (${displayPhone})`
                        : 'Share via WhatsApp';
                    })()}
                  </span>
                </button>
              </div>

              {canVoidOrReturn && (
                <div className="grid grid-cols-2 gap-2">
                  <Can anyOf={['sales.return_invoice', 'sales.pos_checkout']}>
                    <button
                      type="button"
                      onClick={handleOpenReturnModal}
                      disabled={invoice.status === 'RETURNED'}
                      className="min-h-[44px] flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100 disabled:opacity-40 cursor-pointer"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>Return / Exchange Items</span>
                    </button>
                  </Can>

                  <Can permission="sales.void_invoice">
                    <button
                      type="button"
                      onClick={() => {
                        setVoidReason('');
                        setVoidError(null);
                        setIsVoidModalOpen(true);
                      }}
                      className="min-h-[44px] flex items-center justify-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 cursor-pointer"
                    >
                      <Ban className="h-4 w-4" />
                      <span>Void Invoice</span>
                    </button>
                  </Can>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Void Invoice Confirmation Modal */}
      {isVoidModalOpen && invoice && (
        <div className="print:hidden fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-slate-900">
                Void Invoice {invoice.invoice_number}
              </h4>
              <button
                type="button"
                onClick={() => setIsVoidModalOpen(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Voiding restores all product stock and reverses any customer credit issued on this
              invoice. This action cannot be undone.
            </p>

            {voidError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{voidError}</span>
              </div>
            )}

            <form onSubmit={handleVoidSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Void Reason *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Duplicate checkout or customer cancelled"
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsVoidModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={voidMutation.isPending}
                  className="min-h-[44px] rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                >
                  {voidMutation.isPending ? 'Voiding...' : 'Confirm Void'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stage 9 Sales Return, Exchange & Credit Note Modal */}
      {isReturnModalOpen && invoice && (
        <ReturnExchangeModal
          invoice={invoice}
          initialCreditNote={selectedCreditNote}
          onClose={() => {
            setIsReturnModalOpen(false);
            setSelectedCreditNote(null);
          }}
        />
      )}
    </div>
  );
};
