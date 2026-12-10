import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import {
  commitBulkImport,
  downloadImportTemplate,
  validateBulkImport,
} from '../api/onboarding';
import { extractFriendlyApiError } from '../lib/errors';
import { useToastStore } from '../stores/toastStore';
import type { BulkImportResponse, ImportModuleType } from '../types/erp';

interface BulkImportModalProps {
  isOpen: boolean;
  moduleType: ImportModuleType;
  onClose: () => void;
  onSuccess: () => void;
}

function saveBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const BulkImportModal: React.FC<BulkImportModalProps> = ({
  isOpen,
  moduleType,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const showToast = useToastStore((s) => s.showToast);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [unknownCategoryPolicy, setUnknownCategoryPolicy] = useState<'create' | 'reject'>('create');
  const [unknownUnitPolicy, setUnknownUnitPolicy] = useState<'create' | 'reject'>('create');
  const [skipInvalid, setSkipInvalid] = useState(false);

  const [isDownloadingTpl, setIsDownloadingTpl] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validationResult, setValidationResult] = useState<BulkImportResponse | null>(null);

  if (!isOpen) return null;

  const titleKey =
    moduleType === 'products'
      ? 'importModal.titleProducts'
      : moduleType === 'customers'
      ? 'importModal.titleCustomers'
      : moduleType === 'price_list_items'
      ? 'importModal.titlePriceListItems'
      : 'importModal.titleSuppliers';

  const handleTemplateDownload = async (fmt: 'xlsx' | 'csv') => {
    try {
      setIsDownloadingTpl(true);
      setErrorMsg(null);
      const blob = await downloadImportTemplate(moduleType, fmt);
      saveBlobDownload(blob, `${moduleType}_import_template.${fmt}`);
    } catch (err) {
      setErrorMsg(extractFriendlyApiError(err));
    } finally {
      setIsDownloadingTpl(false);
    }
  };

  const handleValidate = async () => {
    if (!selectedFile) {
      setErrorMsg(t('importModal.missingFile'));
      return;
    }
    try {
      setIsValidating(true);
      setErrorMsg(null);
      const res = await validateBulkImport(moduleType, selectedFile, {
        unknownCategoryPolicy,
        unknownUnitPolicy,
      });
      setValidationResult(res);
    } catch (err) {
      setValidationResult(null);
      setErrorMsg(extractFriendlyApiError(err));
    } finally {
      setIsValidating(false);
    }
  };

  const handleCommit = async () => {
    if (!selectedFile) {
      setErrorMsg(t('importModal.missingFile'));
      return;
    }
    try {
      setIsCommitting(true);
      setErrorMsg(null);
      const res = await commitBulkImport(moduleType, selectedFile, {
        skipInvalid,
        unknownCategoryPolicy,
        unknownUnitPolicy,
      });
      showToast({
        kind: 'success',
        title: t('common.confirm'),
        message: t('importModal.importComplete', { count: res.imported_count }),
      });
      setSelectedFile(null);
      setValidationResult(null);
      onSuccess();
      onClose();
    } catch (err) {
      setErrorMsg(extractFriendlyApiError(err));
    } finally {
      setIsCommitting(false);
    }
  };

  const handleDownloadErrors = () => {
    if (!validationResult?.error_report_csv) return;
    const blob = new Blob([validationResult.error_report_csv], {
      type: 'text/csv;charset=utf-8;',
    });
    saveBlobDownload(blob, `${moduleType}_import_errors.csv`);
  };

  const canCommit =
    Boolean(validationResult) &&
    validationResult!.valid_count > 0 &&
    (validationResult!.error_count === 0 || skipInvalid);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">{t(titleKey)}</h2>
              <p className="text-xs text-slate-500">{t('importModal.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Step 1: Download Template */}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={isDownloadingTpl}
              onClick={() => void handleTemplateDownload('xlsx')}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
            >
              <Download className="h-4 w-4" />
              {t('importModal.downloadXlsx')}
            </button>
            <button
              type="button"
              disabled={isDownloadingTpl}
              onClick={() => void handleTemplateDownload('csv')}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              <Download className="h-4 w-4" />
              {t('importModal.downloadCsv')}
            </button>
          </div>

          {/* Step 2: File Upload + Policy Options */}
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 space-y-3">
            <label className="block text-xs font-bold text-slate-700">
              {t('importModal.selectFile')}
            </label>
            <input
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedFile(file);
                setValidationResult(null);
                setErrorMsg(null);
              }}
              className="block w-full min-h-11 rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-indigo-700"
            />

            {moduleType === 'products' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    {t('importModal.unknownCategoryLabel')}
                  </label>
                  <select
                    value={unknownCategoryPolicy}
                    onChange={(e) => {
                      setUnknownCategoryPolicy(e.target.value === 'reject' ? 'reject' : 'create');
                      setValidationResult(null);
                    }}
                    className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800"
                  >
                    <option value="create">{t('importModal.policyCreate')}</option>
                    <option value="reject">{t('importModal.policyReject')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    {t('importModal.unknownUnitLabel')}
                  </label>
                  <select
                    value={unknownUnitPolicy}
                    onChange={(e) => {
                      setUnknownUnitPolicy(e.target.value === 'reject' ? 'reject' : 'create');
                      setValidationResult(null);
                    }}
                    className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800"
                  >
                    <option value="create">{t('importModal.policyCreate')}</option>
                    <option value="reject">{t('importModal.policyReject')}</option>
                  </select>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={!selectedFile || isValidating}
              onClick={() => void handleValidate()}
              className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              {isValidating ? t('importModal.validating') : t('importModal.validateButton')}
            </button>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Step 3: Dry-Run Summary & Row Table */}
          {validationResult && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <span className="block text-[11px] font-semibold text-slate-500">
                    {t('importModal.totalRows')}
                  </span>
                  <span className="text-lg font-extrabold text-slate-900">
                    {validationResult.total_rows}
                  </span>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <span className="block text-[11px] font-semibold text-emerald-700">
                    {t('importModal.validRows')}
                  </span>
                  <span className="text-lg font-extrabold text-emerald-700">
                    {validationResult.valid_count}
                  </span>
                </div>
                <div className="rounded-xl border border-red-200 bg-red-50 p-3">
                  <span className="block text-[11px] font-semibold text-red-700">
                    {t('importModal.errorRows')}
                  </span>
                  <span className="text-lg font-extrabold text-red-700">
                    {validationResult.error_count}
                  </span>
                </div>
              </div>

              {validationResult.error_count > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <label className="flex items-center gap-2 text-xs font-semibold text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipInvalid}
                      onChange={(e) => setSkipInvalid(e.target.checked)}
                      className="h-4 w-4 rounded border-amber-400 text-indigo-600"
                    />
                    {t('importModal.skipInvalidLabel')}
                  </label>
                  {validationResult.error_report_csv && (
                    <button
                      type="button"
                      onClick={handleDownloadErrors}
                      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t('importModal.downloadErrorReport')}
                    </button>
                  )}
                </div>
              )}

              <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-bold text-slate-600">
                        {t('importModal.rowNumber')}
                      </th>
                      <th className="px-3 py-2 font-bold text-slate-600">
                        {t('importModal.status')}
                      </th>
                      <th className="px-3 py-2 font-bold text-slate-600">
                        {t('importModal.details')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {validationResult.rows.slice(0, 100).map((row) => (
                      <tr key={row.row_number}>
                        <td className="px-3 py-2 font-mono text-slate-500">{row.row_number}</td>
                        <td className="px-3 py-2">
                          {row.status === 'OK' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              OK
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 font-bold text-red-700">
                              <AlertCircle className="h-3 w-3" />
                              ERROR
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          <span className="font-semibold">
                            {row.data.name ? `${row.data.name}: ` : ''}
                          </span>
                          {row.message}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={!canCommit || isCommitting}
            onClick={() => void handleCommit()}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            {isCommitting
              ? t('importModal.importing')
              : t('importModal.confirmImport', {
                  count: validationResult?.valid_count ?? 0,
                })}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BulkImportModal;
