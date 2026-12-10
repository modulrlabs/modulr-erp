import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  QrCode,
  ShieldAlert,
  X,
} from 'lucide-react';
import { getQrReuseAlerts, resolveQrReuseAlert } from '../../api/offline';
import { formatLKR } from '../../lib/money';
import type { InvoiceResponse } from '../../types/erp';

interface QrReuseAlertsTabProps {
  onInspectInvoice: (publicId: string) => void;
}

export const QrReuseAlertsTab: React.FC<QrReuseAlertsTabProps> = ({
  onInspectInvoice,
}) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<'FLAGGED' | 'RESOLVED' | 'ALL'>('FLAGGED');
  const [resolveTarget, setResolveTarget] = useState<InvoiceResponse | null>(null);
  const [resolveNotes, setResolveNotes] = useState('');
  const [resolveError, setResolveError] = useState<string | null>(null);

  const alertsQuery = useQuery({
    queryKey: ['qr-reuse-alerts', { page, status: statusFilter }],
    queryFn: () =>
      getQrReuseAlerts({
        page,
        page_size: 20,
        status: statusFilter,
      }),
  });

  const resolveMutation = useMutation({
    mutationFn: ({ publicId, notes }: { publicId: string; notes: string }) =>
      resolveQrReuseAlert(publicId, notes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['qr-reuse-alerts'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      setResolveTarget(null);
      setResolveNotes('');
      setResolveError(null);
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { detail?: string } | undefined;
        setResolveError(resp?.detail || 'Failed to mark alert reviewed.');
      } else {
        setResolveError('An unexpected error occurred.');
      }
    },
  });

  const rows = alertsQuery.data?.results ?? [];
  const totalCount = alertsQuery.data?.count ?? 0;
  const hasPrev = Boolean(alertsQuery.data?.previous);
  const hasNext = Boolean(alertsQuery.data?.next);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900">{t('invoices.qrAlertsTitle')}</h3>
          <p className="text-xs text-slate-500">{t('invoices.qrAlertsDesc')}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { label: 'Flagged', value: 'FLAGGED' },
              { label: 'Reviewed', value: 'RESOLVED' },
              { label: 'All', value: 'ALL' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                setStatusFilter(opt.value);
                setPage(1);
              }}
              className={`min-h-[44px] rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer transition-colors ${
                statusFilter === opt.value
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {alertsQuery.isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load QR reference alerts.</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {alertsQuery.isLoading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading QR alerts...</div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <CheckCircle2 className="h-9 w-9 text-emerald-500 mx-auto" />
            <p className="text-sm font-bold text-slate-800">
              No {statusFilter === 'FLAGGED' ? 'unresolved ' : ''}QR reuse alerts
            </p>
            <p className="text-xs text-slate-500">
              If a cashier reuses a QR reference code within 48 hours, it appears here for Owner or Manager review.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {rows.map((inv) => {
              const isResolved = inv.sync_review_status === 'RESOLVED';
              return (
                <div key={inv.public_id} className="p-4 sm:p-5 space-y-3 hover:bg-slate-50/60">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-black text-indigo-700">
                          {inv.invoice_number}
                        </span>
                        {inv.payment_reference && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-900">
                            <QrCode className="h-3 w-3" />
                            <span>Ref: {inv.payment_reference}</span>
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                            isResolved
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-red-50 text-red-700 border-red-200'
                          }`}
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>{isResolved ? 'Reviewed' : 'QR Reference Reused'}</span>
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                        <span>
                          Cashier: <strong>{inv.cashier_name || '—'}</strong>
                        </span>
                        <span>
                          Date: <strong>{new Date(inv.created_at).toLocaleString()}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="text-left sm:text-right shrink-0">
                      <div className="text-base font-black text-slate-900">
                        {formatLKR(inv.total_amount)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        QR Amount: {formatLKR(inv.qr_paid_amount || inv.amount_paid)}
                      </div>
                    </div>
                  </div>

                  {inv.sync_flag_details && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-950">
                      {inv.sync_flag_details}
                    </div>
                  )}

                  {isResolved && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 text-xs text-emerald-900">
                      <strong>Reviewed by {inv.sync_resolved_by_name || 'Owner/Manager'}</strong>
                      {inv.sync_resolution_notes ? `: ${inv.sync_resolution_notes}` : ''}
                    </div>
                  )}

                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onInspectInvoice(inv.public_id)}
                      className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Eye className="h-4 w-4" />
                      <span>View Invoice</span>
                    </button>

                    {!isResolved && (
                      <button
                        type="button"
                        onClick={() => {
                          setResolveTarget(inv);
                          setResolveNotes('');
                          setResolveError(null);
                        }}
                        className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>{t('invoices.qrMarkResolved')}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
          <span>
            {totalCount} alert{totalCount === 1 ? '' : 's'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev || alertsQuery.isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="min-h-[44px] inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || alertsQuery.isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="min-h-[44px] inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {resolveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                Resolve QR Alert — {resolveTarget.invoice_number}
              </h2>
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {resolveError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                {resolveError}
              </div>
            )}

            <textarea
              rows={3}
              value={resolveNotes}
              onChange={(e) => setResolveNotes(e.target.value)}
              placeholder="e.g. Checked bank statement — customer accidentally entered same receipt ref twice."
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resolveMutation.isPending}
                onClick={() =>
                  resolveMutation.mutate({
                    publicId: resolveTarget.public_id,
                    notes: resolveNotes.trim() || 'Reviewed and cleared by Owner/Manager',
                  })
                }
                className="min-h-[44px] rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {resolveMutation.isPending ? 'Saving...' : 'Confirm Reviewed'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
