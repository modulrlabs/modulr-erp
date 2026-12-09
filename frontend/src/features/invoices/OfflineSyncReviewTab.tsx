import React, { useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  ShieldAlert,
  WifiOff,
  X,
} from 'lucide-react';
import { getOfflineReviewQueue, resolveOfflineInvoice } from '../../api/offline';
import { formatLKR } from '../../lib/money';
import type { InvoiceResponse, SyncReviewStatus } from '../../types/erp';

interface OfflineSyncReviewTabProps {
  onInspectInvoice: (publicId: string) => void;
}

const FLAG_STYLE: Record<string, string> = {
  PRICE_MISMATCH: 'bg-red-100 text-red-800 border-red-200',
  HASH_CHAIN_BROKEN: 'bg-red-100 text-red-800 border-red-200',
  SEQUENCE_GAP: 'bg-red-100 text-red-800 border-red-200',
  CLOCK_SKEW: 'bg-amber-100 text-amber-900 border-amber-200',
  CREDIT_LIMIT_EXCEEDED: 'bg-red-100 text-red-800 border-red-200',
  OFFLINE_CREDIT_DISABLED: 'bg-red-100 text-red-800 border-red-200',
  REVOKED_OR_EXPIRED_GRANT: 'bg-amber-100 text-amber-900 border-amber-200',
  STOCK_CONFLICT: 'bg-orange-100 text-orange-800 border-orange-200',
};

const REVIEW_STATUS_BADGE: Record<SyncReviewStatus, string> = {
  NONE: 'bg-slate-100 text-slate-700 border-slate-200',
  FLAGGED: 'bg-red-50 text-red-700 border-red-200',
  PENDING_REVIEW: 'bg-amber-50 text-amber-800 border-amber-200',
  STOCK_CONFLICT: 'bg-orange-50 text-orange-800 border-orange-200',
  RESOLVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

export const OfflineSyncReviewTab: React.FC<OfflineSyncReviewTabProps> = ({
  onInspectInvoice,
}) => {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<SyncReviewStatus | ''>('');
  const [resolveTarget, setResolveTarget] = useState<InvoiceResponse | null>(null);
  const [resolveNotes, setResolveNotes] = useState('');
  const [resolveError, setResolveError] = useState<string | null>(null);

  const queueQuery = useQuery({
    queryKey: ['offline-review-queue', { page, status: statusFilter }],
    queryFn: () =>
      getOfflineReviewQueue({
        page,
        status: statusFilter || undefined,
      }),
  });

  const resolveMutation = useMutation({
    mutationFn: ({ publicId, notes }: { publicId: string; notes: string }) =>
      resolveOfflineInvoice(publicId, notes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['offline-review-queue'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      setResolveTarget(null);
      setResolveNotes('');
      setResolveError(null);
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { detail?: string } | undefined;
        setResolveError(resp?.detail || 'Failed to mark offline bill resolved.');
      } else {
        setResolveError('An unexpected error occurred.');
      }
    },
  });

  const rows = queueQuery.data?.results ?? [];
  const totalCount = queueQuery.data?.count ?? 0;
  const hasPrev = Boolean(queueQuery.data?.previous);
  const hasNext = Boolean(queueQuery.data?.next);

  return (
    <div className="space-y-4">
      {/* Filter Pills */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {(
            [
              { label: 'Action Required', value: '' },
              { label: 'Flagged (Tamper/Policy)', value: 'FLAGGED' },
              { label: 'Pending Review', value: 'PENDING_REVIEW' },
              { label: 'Stock Conflicts', value: 'STOCK_CONFLICT' },
              { label: 'Resolved', value: 'RESOLVED' },
            ] as { label: string; value: SyncReviewStatus | '' }[]
          ).map((tab) => (
            <button
              key={tab.label}
              type="button"
              onClick={() => {
                setStatusFilter(tab.value);
                setPage(1);
              }}
              className={`min-h-[44px] rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer transition-colors ${
                statusFilter === tab.value
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <span className="text-xs font-semibold text-slate-500">
          {totalCount} record{totalCount === 1 ? '' : 's'}
        </span>
      </div>

      {queueQuery.isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load offline sync review queue.</span>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {queueQuery.isLoading ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Loading offline reconciliation queue...
          </div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <CheckCircle2 className="h-9 w-9 text-emerald-500 mx-auto" />
            <p className="text-sm font-bold text-slate-800">
              {statusFilter === 'RESOLVED'
                ? 'No resolved offline bills yet'
                : 'No flagged or conflicted offline bills!'}
            </p>
            <p className="text-xs text-slate-500">
              Any offline sync discrepancies (price mismatch, negative stock, sequence gaps, or clock skew) appear here for Owner/Manager reconciliation.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {rows.map((inv) => {
              const revStatus = inv.sync_review_status || 'NONE';
              return (
                <div key={inv.public_id} className="p-4 sm:p-5 space-y-3 hover:bg-slate-50/60">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-black text-indigo-700">
                          {inv.invoice_number}
                        </span>
                        {inv.offline_bill_number && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-700">
                            <WifiOff className="h-3 w-3" />
                            <span>{inv.offline_bill_number}</span>
                          </span>
                        )}
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                            REVIEW_STATUS_BADGE[revStatus]
                          }`}
                        >
                          {inv.sync_review_status_display || revStatus}
                        </span>
                      </div>

                      <div className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                        <span>
                          Cashier: <strong>{inv.cashier_name || '—'}</strong>
                        </span>
                        {inv.offline_device_code && (
                          <span>
                            Terminal: <strong>{inv.offline_device_code}</strong> (#
                            {inv.offline_sequence_no})
                          </span>
                        )}
                        {inv.client_created_at && (
                          <span>
                            Offline Time:{' '}
                            <strong>{new Date(inv.client_created_at).toLocaleString()}</strong>
                          </span>
                        )}
                        <span>
                          Synced At: <strong>{new Date(inv.created_at).toLocaleString()}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="text-left sm:text-right shrink-0">
                      <div className="text-base font-black text-slate-900">
                        {formatLKR(inv.total_amount)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {inv.payment_method} • Paid: {formatLKR(inv.amount_paid)}
                      </div>
                    </div>
                  </div>

                  {/* Anomaly Flag Badges */}
                  {inv.sync_flags && inv.sync_flags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {inv.sync_flags.map((flag) => (
                        <span
                          key={flag}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${
                            FLAG_STYLE[flag] || 'bg-slate-100 text-slate-800 border-slate-200'
                          }`}
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>{flag.replace(/_/g, ' ')}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {inv.sync_flag_details && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-950 whitespace-pre-line">
                      {inv.sync_flag_details}
                    </div>
                  )}

                  {revStatus === 'RESOLVED' && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 text-xs text-emerald-900">
                      <strong>Resolved by {inv.sync_resolved_by_name || 'Owner/Manager'}</strong>
                      {inv.sync_resolved_at
                        ? ` on ${new Date(inv.sync_resolved_at).toLocaleString()}`
                        : ''}
                      {inv.sync_resolution_notes ? `: ${inv.sync_resolution_notes}` : ''}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onInspectInvoice(inv.public_id)}
                      className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Eye className="h-4 w-4" />
                      <span>View Invoice</span>
                    </button>

                    {revStatus !== 'RESOLVED' && (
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
                        <span>Mark Reconciled / Resolve</span>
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
            Page <strong>{page}</strong> ({totalCount} total)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrev || queueQuery.isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || queueQuery.isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Resolve Confirmation Modal */}
      {resolveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
                <h2 className="text-base font-bold text-slate-900">
                  Resolve {resolveTarget.invoice_number}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Confirm you have reviewed the flagged discrepancy or stock conflict for offline bill{' '}
              <strong className="font-mono">{resolveTarget.offline_bill_number}</strong> and reconciled physical inventory/cash.
            </p>

            {resolveError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                {resolveError}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                Reconciliation Notes (Optional)
              </label>
              <textarea
                rows={3}
                value={resolveNotes}
                onChange={(e) => setResolveNotes(e.target.value)}
                placeholder="e.g. Stock count adjusted, difference verified with drawer cash..."
                className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resolveMutation.isPending}
                onClick={() =>
                  resolveMutation.mutate({
                    publicId: resolveTarget.public_id,
                    notes: resolveNotes.trim(),
                  })
                }
                className="min-h-[44px] rounded-xl bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {resolveMutation.isPending ? 'Saving...' : 'Confirm Resolved'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
