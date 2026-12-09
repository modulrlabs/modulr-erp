import React, { useEffect, useRef } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { type AppToast, useToastStore } from '../stores/toastStore';

const AUTO_DISMISS_MS = 7000;

const ToastItem: React.FC<{
  toast: AppToast;
  onDismiss: (id: string) => void;
}> = ({ toast, onDismiss }) => {
  const elRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);

  // Feature-detect native Popover API ("popover" attribute in HTMLElement)
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    if (Object.hasOwn(HTMLElement.prototype, 'popover') && typeof el.showPopover === 'function') {
      try {
        if (!el.matches(':popover-open')) {
          el.showPopover();
        }
      } catch {
        // Ignore if already open or top-layer transition inactive
      }
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!pausedRef.current && Date.now() - toast.createdAt >= AUTO_DISMISS_MS) {
        onDismiss(toast.id);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [toast.createdAt, toast.id, onDismiss]);

  const styles =
    toast.kind === 'error'
      ? 'border-red-300 bg-red-50 text-red-900'
      : toast.kind === 'warning'
        ? 'border-amber-300 bg-amber-50 text-amber-950'
        : toast.kind === 'success'
          ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
          : 'border-indigo-200 bg-white text-slate-900';

  const Icon =
    toast.kind === 'error'
      ? AlertCircle
      : toast.kind === 'warning'
        ? AlertTriangle
        : toast.kind === 'success'
          ? CheckCircle2
          : Info;

  return (
    <div
      ref={elRef}
      popover="manual"
      onMouseEnter={() => {
        pausedRef.current = true;
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
      }}
      onFocus={() => {
        pausedRef.current = true;
      }}
      onBlur={() => {
        pausedRef.current = false;
      }}
      className={`pointer-events-auto m-0 inset-auto static w-full rounded-xl border p-3.5 shadow-lg transition-all ${styles}`}
    >
      <div className="flex items-start gap-2.5">
        <Icon className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold leading-snug">{toast.title}</p>
          <p className="mt-0.5 text-xs opacity-90 leading-relaxed">{toast.message}</p>
        </div>
        <button
          type="button"
          aria-label="Close notification"
          onClick={() => onDismiss(toast.id)}
          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useToastStore();

  const latestAnnouncement =
    toasts.length > 0 ? `${toasts[toasts.length - 1].title}. ${toasts[toasts.length - 1].message}` : '';

  return (
    <>
      <div aria-live="polite" className="sr-only">
        {latestAnnouncement}
      </div>
      <div
        role="region"
        aria-label="Notifications"
        className="print:hidden fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 w-full max-w-sm px-4 sm:px-0 pointer-events-none"
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismissToast} />
        ))}
      </div>
    </>
  );
};
