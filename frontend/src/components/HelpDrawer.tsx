import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Compass, ExternalLink, HelpCircle, PlayCircle, X } from 'lucide-react';
import { resolveHelpTopic } from '../config/helpConfig';

interface HelpDrawerProps {
  open: boolean;
  pathname: string;
  onClose: () => void;
  onReplayTour?: (tourKey: 'pos' | 'inventory') => void;
}

export const HelpDrawer: React.FC<HelpDrawerProps> = ({
  open,
  pathname,
  onClose,
  onReplayTour,
}) => {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const topic = resolveHelpTopic(pathname);
  const tips = t(`help.pages.${topic.i18nKey}.tips`, { returnObjects: true }) as unknown;
  const tipList = Array.isArray(tips) ? tips.map(String) : [];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialogRef.current) {
      onClose();
    }
  };

  return (
    <dialog
      id="help-drawer"
      ref={dialogRef}
      onClose={onClose}
      onClick={handleBackdropClick}
      aria-labelledby="help-drawer-title"
      className="help-dialog m-0 ml-auto h-full max-h-none w-full max-w-md border-l border-slate-200 bg-white p-0 text-slate-900 shadow-2xl"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <HelpCircle className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                {t('help.drawerTitle')}
              </p>
              <h2 id="help-drawer-title" className="text-base font-bold text-slate-900">
                {t(`help.pages.${topic.i18nKey}.title`)}
              </h2>
            </div>
          </div>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            aria-label={t('common.close')}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          <ul className="space-y-3">
            {tipList.map((tip, index) => (
              <li
                key={index}
                className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-sm leading-relaxed text-slate-700"
              >
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                  {index + 1}
                </span>
                <span>{tip}</span>
              </li>
            ))}
          </ul>

          <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-3">
            <a
              href={topic.videoUrl}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-11 items-center justify-between rounded-lg bg-white px-3.5 py-2.5 text-sm font-semibold text-indigo-700 shadow-sm ring-1 ring-indigo-200 hover:bg-indigo-50"
            >
              <span className="flex items-center gap-2">
                <PlayCircle className="h-4 w-4 shrink-0" />
                {t('help.videoLinkLabel')}
              </span>
              <ExternalLink className="h-4 w-4 shrink-0 text-indigo-500" />
            </a>

            {topic.tourTargetKey && onReplayTour && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onReplayTour(topic.tourTargetKey!);
                }}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Compass className="h-4 w-4 text-indigo-600" />
                {t('help.replayTour')}
              </button>
            )}
          </div>
        </div>

        <div className="border-t border-slate-200 p-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
          >
            {t('common.close')}
          </button>
        </div>
      </div>
    </dialog>
  );
};
