import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Edit2,
  Layers,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  createProductUnit,
  deleteProductUnit,
  getProductUnits,
  updateProductUnit,
} from '../../api/inventory';
import { formatLKR, formatMoneyFixed, formatQuantityFixed, multiplyMoney, parseQuantity } from '../../lib/money';
import type { ProductUnit } from '../../types/erp';

export interface DraftProductUnit {
  tempId: string;
  name: string;
  conversion_factor: string;
  barcode: string;
  selling_price: string;
  is_active: boolean;
}

interface ProductUnitsManagerProps {
  productPublicId?: string;
  baseSellingPrice: string;
  baseUnitOfMeasure: string;
  draftUnits?: DraftProductUnit[];
  onDraftUnitsChange?: (next: DraftProductUnit[]) => void;
  onUnitsUpdated?: (units: ProductUnit[]) => void;
}

function extractApiError(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as Record<string, string | string[]> | undefined;
    if (data) {
      if (typeof data.detail === 'string') return data.detail;
      const firstKey = Object.keys(data)[0];
      if (firstKey) {
        const val = data[firstKey];
        return `${firstKey}: ${Array.isArray(val) ? val[0] : val}`;
      }
    }
  }
  return fallback;
}

export const ProductUnitsManager: React.FC<ProductUnitsManagerProps> = ({
  productPublicId,
  baseSellingPrice,
  baseUnitOfMeasure,
  draftUnits = [],
  onDraftUnitsChange,
  onUnitsUpdated,
}) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [isExpanded, setIsExpanded] = useState(false);
  const [unitName, setUnitName] = useState('');
  const [conversionFactor, setConversionFactor] = useState('12.000');
  const [unitBarcode, setUnitBarcode] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [editingPublicId, setEditingPublicId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const isPersistedMode = Boolean(productPublicId);

  const unitsQuery = useQuery({
    queryKey: ['product-units', productPublicId],
    queryFn: () => getProductUnits(productPublicId!),
    enabled: Boolean(productPublicId),
  });

  const persistedUnits = useMemo(() => unitsQuery.data ?? [], [unitsQuery.data]);
  const unitCount = isPersistedMode ? persistedUnits.length : draftUnits.length;

  const derivedPreviewDec = useMemo(() => {
    const factorDec = parseQuantity(conversionFactor);
    if (factorDec.lte(0)) return null;
    return multiplyMoney(baseSellingPrice || '0', factorDec);
  }, [baseSellingPrice, conversionFactor]);

  const resetUnitForm = () => {
    setUnitName('');
    setConversionFactor('12.000');
    setUnitBarcode('');
    setUnitPrice('');
    setEditingPublicId(null);
    setFormError(null);
  };

  const refreshUnits = async () => {
    if (!productPublicId) return;
    await queryClient.invalidateQueries({ queryKey: ['product-units', productPublicId] });
    const latest = await queryClient.fetchQuery({
      queryKey: ['product-units', productPublicId],
      queryFn: () => getProductUnits(productPublicId),
    });
    onUnitsUpdated?.(latest);
  };

  const createMutation = useMutation({
    mutationFn: (payload: {
      name: string;
      conversion_factor: string;
      barcode: string | null;
      selling_price: string | null;
      is_active: boolean;
    }) => createProductUnit(productPublicId!, payload),
    onSuccess: async () => {
      resetUnitForm();
      await refreshUnits();
    },
    onError: (err) => setFormError(extractApiError(err, 'Failed to add packaging unit.')),
  });

  const updateMutation = useMutation({
    mutationFn: ({
      unitPublicId,
      payload,
    }: {
      unitPublicId: string;
      payload: {
        name: string;
        conversion_factor: string;
        barcode: string | null;
        selling_price: string | null;
      };
    }) => updateProductUnit(productPublicId!, unitPublicId, payload),
    onSuccess: async () => {
      resetUnitForm();
      await refreshUnits();
    },
    onError: (err) => setFormError(extractApiError(err, 'Failed to update packaging unit.')),
  });

  const deleteMutation = useMutation({
    mutationFn: (unitPublicId: string) => deleteProductUnit(productPublicId!, unitPublicId),
    onSuccess: async () => {
      resetUnitForm();
      await refreshUnits();
    },
    onError: (err) => setFormError(extractApiError(err, 'Failed to remove packaging unit.')),
  });

  const handleSaveUnit = () => {
    setFormError(null);
    const trimmedName = unitName.trim();
    if (!trimmedName) {
      setFormError('Unit name is required (e.g. Box, Dozen, Bag).');
      return;
    }
    const factorDec = parseQuantity(conversionFactor);
    if (factorDec.lte(0)) {
      setFormError('Conversion factor must be greater than zero.');
      return;
    }

    const cleanBarcode = unitBarcode.trim() || null;
    const cleanPrice = unitPrice.trim() ? formatMoneyFixed(unitPrice) : null;

    if (!isPersistedMode) {
      if (draftUnits.some((u) => u.name.toLowerCase() === trimmedName.toLowerCase())) {
        setFormError(`Unit '${trimmedName}' is already listed.`);
        return;
      }
      if (
        cleanBarcode &&
        draftUnits.some((u) => u.barcode.trim() && u.barcode.trim() === cleanBarcode)
      ) {
        setFormError(`Barcode '${cleanBarcode}' is already assigned to another pack unit.`);
        return;
      }
      const next: DraftProductUnit[] = [
        ...draftUnits,
        {
          tempId: `draft-unit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: trimmedName,
          conversion_factor: formatQuantityFixed(factorDec),
          barcode: cleanBarcode ?? '',
          selling_price: cleanPrice ?? '',
          is_active: true,
        },
      ];
      onDraftUnitsChange?.(next);
      resetUnitForm();
      return;
    }

    if (editingPublicId) {
      updateMutation.mutate({
        unitPublicId: editingPublicId,
        payload: {
          name: trimmedName,
          conversion_factor: formatQuantityFixed(factorDec),
          barcode: cleanBarcode,
          selling_price: cleanPrice,
        },
      });
    } else {
      createMutation.mutate({
        name: trimmedName,
        conversion_factor: formatQuantityFixed(factorDec),
        barcode: cleanBarcode,
        selling_price: cleanPrice,
        is_active: true,
      });
    }
  };

  const handleEditPersisted = (unit: ProductUnit) => {
    setIsExpanded(true);
    setEditingPublicId(unit.public_id);
    setUnitName(unit.name);
    setConversionFactor(formatQuantityFixed(unit.conversion_factor));
    setUnitBarcode(unit.barcode || '');
    setUnitPrice(unit.selling_price ?? '');
    setFormError(null);
  };

  const isSaving = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/30 overflow-hidden">
      <button
        type="button"
        onClick={() => setIsExpanded((v) => !v)}
        className="w-full min-h-[44px] flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-indigo-50/60 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="h-4 w-4 shrink-0 text-indigo-600" />
          <span className="text-xs font-bold text-indigo-950 truncate">
            {t('inventory.multiUnit.sectionTitle')}
          </span>
          {unitCount > 0 && (
            <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white shrink-0">
              {unitCount}
            </span>
          )}
        </div>
        {isExpanded ? (
          <ChevronUp className="h-4 w-4 text-indigo-600 shrink-0" />
        ) : (
          <ChevronDown className="h-4 w-4 text-indigo-600 shrink-0" />
        )}
      </button>

      {isExpanded && (
        <div className="border-t border-indigo-200/70 bg-white p-3.5 space-y-3">
          {formError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] font-semibold text-red-700 flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Existing units list */}
          {isPersistedMode && unitsQuery.isLoading ? (
            <p className="text-[11px] text-slate-500">Loading packaging units...</p>
          ) : isPersistedMode ? (
            persistedUnits.length === 0 ? (
              <p className="text-[11px] text-slate-500">{t('inventory.multiUnit.emptyHint')}</p>
            ) : (
              <div className="space-y-1.5">
                {persistedUnits.map((u) => (
                  <div
                    key={u.public_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <span className="font-bold text-slate-900">{u.name}</span>
                      <span className="text-slate-500 ml-1.5">
                        (1 {u.name} = {formatQuantityFixed(u.conversion_factor)}{' '}
                        {baseUnitOfMeasure || 'pcs'})
                      </span>
                      <div className="text-[10px] text-slate-500 mt-0.5 flex flex-wrap gap-x-2">
                        <span>
                          Price: <strong>{formatLKR(u.effective_selling_price)}</strong>
                          {u.selling_price === null ? ' (auto)' : ' (custom)'}
                        </span>
                        {u.barcode && <span className="font-mono">Barcode: {u.barcode}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleEditPersisted(u)}
                        className="min-h-[36px] inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        <Edit2 className="h-3 w-3" />
                        <span>{t('inventory.multiUnit.editUnit')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(u.public_id)}
                        className="min-h-[36px] inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 text-[11px] font-bold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t('inventory.multiUnit.deleteUnit')}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : draftUnits.length === 0 ? (
            <p className="text-[11px] text-slate-500">{t('inventory.multiUnit.emptyHint')}</p>
          ) : (
            <div className="space-y-1.5">
              {draftUnits.map((u) => {
                const derived = multiplyMoney(baseSellingPrice || '0', u.conversion_factor);
                return (
                  <div
                    key={u.tempId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <span className="font-bold text-slate-900">{u.name}</span>
                      <span className="text-slate-500 ml-1.5">
                        (= {u.conversion_factor} {baseUnitOfMeasure || 'pcs'})
                      </span>
                      <div className="text-[10px] text-slate-500 mt-0.5 flex flex-wrap gap-x-2">
                        <span>
                          Price: <strong>{formatLKR(u.selling_price || derived)}</strong>
                          {u.selling_price ? ' (custom)' : ' (auto)'}
                        </span>
                        {u.barcode && <span className="font-mono">Barcode: {u.barcode}</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onDraftUnitsChange?.(draftUnits.filter((item) => item.tempId !== u.tempId))
                      }
                      aria-label={`Remove draft unit ${u.name}`}
                      className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Unit Add / Edit sub-form */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                  {t('inventory.multiUnit.addUnitBtn')} *
                </label>
                <input
                  type="text"
                  value={unitName}
                  onChange={(e) => setUnitName(e.target.value)}
                  placeholder={t('inventory.multiUnit.unitNamePlaceholder')}
                  className="block w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                  {t('inventory.multiUnit.conversionFactorLabel')} ({baseUnitOfMeasure || 'pcs'}) *
                </label>
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  value={conversionFactor}
                  onChange={(e) => setConversionFactor(e.target.value)}
                  className="block w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                  {t('inventory.multiUnit.unitBarcodeLabel')}
                </label>
                <input
                  type="text"
                  value={unitBarcode}
                  onChange={(e) => setUnitBarcode(e.target.value)}
                  placeholder="Optional pack barcode"
                  className="block w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                  {t('inventory.multiUnit.unitPriceLabel')}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={unitPrice}
                  onChange={(e) => setUnitPrice(e.target.value)}
                  placeholder={
                    derivedPreviewDec ? formatMoneyFixed(derivedPreviewDec) : 'Auto-calculated'
                  }
                  className="block w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>
            </div>

            {derivedPreviewDec && (
              <p className="text-[11px] font-medium text-indigo-700">
                {t('inventory.multiUnit.derivedPriceHint', {
                  price: formatLKR(derivedPreviewDec),
                  base: formatLKR(baseSellingPrice || '0'),
                  factor: formatQuantityFixed(conversionFactor),
                })}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {editingPublicId && (
                <button
                  type="button"
                  onClick={resetUnitForm}
                  className="min-h-[40px] inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{t('common.cancel')}</span>
                </button>
              )}
              <button
                type="button"
                disabled={isSaving}
                onClick={handleSaveUnit}
                className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {isSaving
                    ? t('settings.saving')
                    : editingPublicId
                      ? t('inventory.multiUnit.saveUnit')
                      : t('inventory.multiUnit.addUnitBtn')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
