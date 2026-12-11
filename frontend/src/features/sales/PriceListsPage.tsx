import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  Edit2,
  FileSpreadsheet,
  Plus,
  Search,
  Star,
  Tags,
  Trash2,
  X,
} from 'lucide-react';
import { getProducts } from '../../api/inventory';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { BulkImportModal } from '../../components/BulkImportModal';
import { EmptyState } from '../../components/EmptyState';
import {
  formatLKR,
  formatMoneyFixed,
  formatQuantityFixed,
  parseMoney,
  parseQuantity,
} from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import { useToastStore } from '../../stores/toastStore';
import type {
  PriceList,
  PriceListItem,
  PriceListKind,
  Product,
} from '../../types/erp';
import {
  createPriceList,
  createPriceListItem,
  deletePriceList,
  deletePriceListItem,
  exportPriceListItems,
  getAllPriceLists,
  getPriceListItems,
  setDefaultPriceList,
  updatePriceList,
  updatePriceListItem,
} from './priceLists.api';

function extractApiError(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as Record<string, string | string[]> | string[] | undefined;
    if (Array.isArray(data)) {
      return data[0] || fallback;
    }
    if (data && typeof data === 'object') {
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

function getKindBadgeClass(kind: PriceListKind): string {
  switch (kind) {
    case 'WHOLESALE':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'CUSTOM':
      return 'bg-purple-50 text-purple-700 border-purple-200';
    default:
      return 'bg-sky-50 text-sky-700 border-sky-200';
  }
}

export const PriceListsPage: React.FC = () => {
  const { t } = useTranslation();
  const shop = useAuthStore((s) => s.shop);
  const showToast = useToastStore((s) => s.showToast);
  const queryClient = useQueryClient();
  const multiUnitEnabled = Boolean(shop?.multi_unit_enabled);

  const [selectedListPublicId, setSelectedListPublicId] = useState<string>('');
  const [itemSearch, setItemSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [itemPage, setItemPage] = useState(1);

  const [isImportModalOpen, setIsImportModalOpen] = useState(false);

  // Price List Modal State
  const [isListModalOpen, setIsListModalOpen] = useState(false);
  const [editingList, setEditingList] = useState<PriceList | null>(null);
  const [listForm, setListForm] = useState<{
    name: string;
    kind: PriceListKind;
    is_default: boolean;
    is_active: boolean;
  }>({
    name: '',
    kind: 'WHOLESALE',
    is_default: false,
    is_active: true,
  });
  const [listError, setListError] = useState<string | null>(null);

  // Price List Item Modal State
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [selectedProductForRule, setSelectedProductForRule] = useState<Product | null>(null);
  const [itemForm, setItemForm] = useState<{
    productId: string;
    unitId: string;
    minQty: string;
    price: string;
  }>({
    productId: '',
    unitId: '',
    minQty: '1.000',
    price: '',
  });
  const [itemError, setItemError] = useState<string | null>(null);

  // Inline table edit state
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [inlineMinQty, setInlineMinQty] = useState('1.000');
  const [inlinePrice, setInlinePrice] = useState('0.00');

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(itemSearch.trim());
      setItemPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [itemSearch]);

  const listsQuery = useQuery({
    queryKey: ['price-lists', 'all'],
    queryFn: () => getAllPriceLists(),
  });

  const priceLists = useMemo(() => listsQuery.data?.results ?? [], [listsQuery.data]);

  const effectiveList = useMemo(() => {
    if (priceLists.length === 0) return null;
    const found = priceLists.find((pl) => pl.public_id === selectedListPublicId);
    if (found) return found;
    return priceLists.find((pl) => pl.is_default) || priceLists[0];
  }, [priceLists, selectedListPublicId]);

  const itemsQuery = useQuery({
    queryKey: [
      'price-list-items',
      {
        price_list_public_id: effectiveList?.public_id || '',
        page: itemPage,
        search: debouncedSearch,
      },
    ],
    queryFn: () =>
      getPriceListItems({
        price_list_public_id: effectiveList!.public_id,
        page: itemPage,
        page_size: 25,
        search: debouncedSearch || undefined,
      }),
    enabled: Boolean(effectiveList?.public_id),
  });

  const listItems = itemsQuery.data?.results ?? [];
  const itemTotalCount = itemsQuery.data?.count ?? 0;

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['price-lists'] });
    queryClient.invalidateQueries({ queryKey: ['price-list-items'] });
    queryClient.invalidateQueries({ queryKey: ['offline-catalog'] });
  };

  const createListMutation = useMutation({
    mutationFn: createPriceList,
    onSuccess: (created) => {
      invalidateAll();
      setSelectedListPublicId(created.public_id);
      setIsListModalOpen(false);
      showToast({
        kind: 'success',
        title: 'Price list created',
        message: `'${created.name}' is ready for price rules.`,
      });
    },
    onError: (err) => setListError(extractApiError(err, 'Failed to create price list.')),
  });

  const updateListMutation = useMutation({
    mutationFn: ({ publicId, payload }: { publicId: string; payload: typeof listForm }) =>
      updatePriceList(publicId, payload),
    onSuccess: (updated) => {
      invalidateAll();
      setIsListModalOpen(false);
      showToast({ kind: 'success', title: 'Price list updated', message: `'${updated.name}' updated.` });
    },
    onError: (err) => setListError(extractApiError(err, 'Failed to update price list.')),
  });

  const setDefaultMutation = useMutation({
    mutationFn: setDefaultPriceList,
    onSuccess: (updated) => {
      invalidateAll();
      showToast({
        kind: 'success',
        title: 'Default list updated',
        message: `'${updated.name}' is now the shop default.`,
      });
    },
    onError: (err) =>
      showToast({
        kind: 'error',
        title: 'Failed',
        message: extractApiError(err, 'Could not set default price list.'),
      }),
  });

  const deleteListMutation = useMutation({
    mutationFn: deletePriceList,
    onSuccess: () => {
      invalidateAll();
      setSelectedListPublicId('');
      showToast({
        kind: 'success',
        title: 'Price list removed',
        message: 'Price list was removed or archived.',
      });
    },
    onError: (err) =>
      showToast({
        kind: 'error',
        title: 'Cannot remove list',
        message: extractApiError(err, 'Could not delete price list.'),
      }),
  });

  const createItemMutation = useMutation({
    mutationFn: createPriceListItem,
    onSuccess: () => {
      invalidateAll();
      setIsItemModalOpen(false);
      setSelectedProductForRule(null);
      setItemForm({ productId: '', unitId: '', minQty: '1.000', price: '' });
      setItemError(null);
      showToast({ kind: 'success', title: 'Price rule saved', message: 'Product rule added cleanly.' });
    },
    onError: (err) => setItemError(extractApiError(err, 'Failed to save price rule.')),
  });

  const updateItemMutation = useMutation({
    mutationFn: ({
      publicId,
      min_qty,
      price,
    }: {
      publicId: string;
      min_qty: string;
      price: string;
    }) => updatePriceListItem(publicId, { min_qty, price }),
    onSuccess: () => {
      invalidateAll();
      setInlineEditId(null);
      showToast({ kind: 'success', title: 'Price updated', message: 'Tier rule updated.' });
    },
    onError: (err) =>
      showToast({
        kind: 'error',
        title: 'Update failed',
        message: extractApiError(err, 'Could not update price rule.'),
      }),
  });

  const deleteItemMutation = useMutation({
    mutationFn: deletePriceListItem,
    onSuccess: () => {
      invalidateAll();
      showToast({ kind: 'success', title: 'Rule deleted', message: 'Price rule removed from list.' });
    },
    onError: (err) =>
      showToast({
        kind: 'error',
        title: 'Delete failed',
        message: extractApiError(err, 'Could not delete price rule.'),
      }),
  });

  const openCreateListModal = () => {
    setEditingList(null);
    setListForm({
      name: '',
      kind: 'WHOLESALE',
      is_default: priceLists.length === 0,
      is_active: true,
    });
    setListError(null);
    setIsListModalOpen(true);
  };

  const openEditListModal = (pl: PriceList) => {
    setEditingList(pl);
    setListForm({
      name: pl.name,
      kind: pl.kind,
      is_default: pl.is_default,
      is_active: pl.is_active,
    });
    setListError(null);
    setIsListModalOpen(true);
  };

  const handleSaveList = (e: React.FormEvent) => {
    e.preventDefault();
    setListError(null);
    if (!listForm.name.trim()) {
      setListError('Price list name is required.');
      return;
    }
    if (editingList) {
      updateListMutation.mutate({
        publicId: editingList.public_id,
        payload: { ...listForm, name: listForm.name.trim() },
      });
    } else {
      createListMutation.mutate({
        ...listForm,
        name: listForm.name.trim(),
      });
    }
  };

  const handleSaveRule = (e: React.FormEvent) => {
    e.preventDefault();
    setItemError(null);
    if (!effectiveList) return;
    if (!itemForm.productId) {
      setItemError('Please select a product.');
      return;
    }
    const minQtyDec = parseQuantity(itemForm.minQty);
    if (minQtyDec.lte(0)) {
      setItemError('Minimum quantity must be greater than zero.');
      return;
    }
    const priceDec = parseMoney(itemForm.price);
    if (itemForm.price.trim() === '' || priceDec.isNegative()) {
      setItemError('Enter a valid non-negative price.');
      return;
    }

    createItemMutation.mutate({
      price_list: effectiveList.id,
      product: parseInt(itemForm.productId, 10),
      unit: itemForm.unitId ? parseInt(itemForm.unitId, 10) : null,
      min_qty: formatQuantityFixed(minQtyDec),
      price: formatMoneyFixed(priceDec),
    });
  };

  const handleStartInlineEdit = (row: PriceListItem) => {
    setInlineEditId(row.public_id);
    setInlineMinQty(formatQuantityFixed(row.min_qty));
    setInlinePrice(formatMoneyFixed(row.price));
  };

  const handleSaveInlineEdit = (publicId: string) => {
    const qtyDec = parseQuantity(inlineMinQty);
    const priceDec = parseMoney(inlinePrice);
    if (qtyDec.lte(0) || priceDec.isNegative()) {
      showToast({
        kind: 'error',
        title: 'Invalid values',
        message: 'Enter positive min qty and valid price.',
      });
      return;
    }
    updateItemMutation.mutate({
      publicId,
      min_qty: formatQuantityFixed(qtyDec),
      price: formatMoneyFixed(priceDec),
    });
  };

  const handleExport = async (fmt: 'xlsx' | 'csv') => {
    if (!effectiveList) return;
    try {
      const blob = await exportPriceListItems(effectiveList.public_id, fmt);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `pricelist_${effectiveList.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.${fmt}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast({
        kind: 'error',
        title: 'Export failed',
        message: extractApiError(err, 'Failed to export price list.'),
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            {t('priceLists.title')}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">{t('priceLists.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsImportModalOpen(true)}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs sm:text-sm font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <span>{t('priceLists.importItems')}</span>
          </button>

          <button
            type="button"
            onClick={openCreateListModal}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>{t('priceLists.createList')}</span>
          </button>
        </div>
      </div>

      {listsQuery.isLoading ? (
        <div className="py-12 text-center text-sm text-slate-500">Loading price lists...</div>
      ) : priceLists.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <EmptyState
            icon={Tags}
            title={t('priceLists.emptyListsTitle')}
            description={t('priceLists.emptyListsDesc')}
            ctaLabel={t('priceLists.createList')}
            ctaIcon={Plus}
            onCtaClick={openCreateListModal}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Price Lists Selector Column */}
          <div className="lg:col-span-4 space-y-2.5">
            {priceLists.map((pl) => {
              const selected = effectiveList?.public_id === pl.public_id;
              return (
                <div
                  key={pl.public_id}
                  onClick={() => {
                    setSelectedListPublicId(pl.public_id);
                    setItemPage(1);
                    setInlineEditId(null);
                  }}
                  className={`rounded-xl border p-4 transition-all cursor-pointer space-y-2.5 ${
                    selected
                      ? 'border-indigo-600 bg-indigo-50/40 ring-2 ring-indigo-600/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-sm text-slate-900 truncate">{pl.name}</span>
                        {pl.is_default && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            {t('priceLists.defaultBadge')}
                          </span>
                        )}
                        {!pl.is_active && (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                            Inactive
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <span
                          className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-bold ${getKindBadgeClass(
                            pl.kind
                          )}`}
                        >
                          {pl.kind_display || pl.kind}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {pl.item_count ?? 0} rule{(pl.item_count ?? 0) === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {!pl.is_default && pl.is_active && (
                      <button
                        type="button"
                        disabled={setDefaultMutation.isPending}
                        onClick={() => setDefaultMutation.mutate(pl.public_id)}
                        className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                      >
                        <Star className="h-3 w-3" />
                        <span>{t('priceLists.setDefault')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditListModal(pl)}
                      className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Edit2 className="h-3 w-3" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      disabled={deleteListMutation.isPending}
                      onClick={() => deleteListMutation.mutate(pl.public_id)}
                      className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-[11px] font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Active Price List Items Panel */}
          <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            {effectiveList && (
              <>
                <div className="border-b border-slate-200 bg-slate-50/70 p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      {effectiveList.name} — Price Rules
                    </h2>
                    <p className="text-xs text-slate-500">
                      {itemTotalCount} pricing rule{itemTotalCount === 1 ? '' : 's'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleExport('xlsx')}
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t('priceLists.exportXlsx')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExport('csv')}
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t('priceLists.exportCsv')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setItemError(null);
                        setIsItemModalOpen(true);
                      }}
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t('priceLists.addItem')}</span>
                    </button>
                  </div>
                </div>

                {/* Search */}
                <div className="p-4 border-b border-slate-100">
                  <div className="relative">
                    <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                      <Search className="h-4 w-4" />
                    </div>
                    <input
                      type="text"
                      value={itemSearch}
                      onChange={(e) => setItemSearch(e.target.value)}
                      placeholder="Filter rules by product name, barcode, or SKU..."
                      className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs sm:text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                </div>

                {itemsQuery.isLoading ? (
                  <div className="p-10 text-center text-xs text-slate-500">
                    Loading price rules...
                  </div>
                ) : listItems.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      icon={Tags}
                      title={t('priceLists.emptyItemsTitle')}
                      description={t('priceLists.emptyItemsDesc')}
                      ctaLabel={t('priceLists.addItem')}
                      ctaIcon={Plus}
                      onCtaClick={() => {
                        setItemError(null);
                        setIsItemModalOpen(true);
                      }}
                    />
                  </div>
                ) : (
                  <>
                    {/* Desktop/Tablet Table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left text-xs divide-y divide-slate-100">
                        <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                          <tr>
                            <th className="py-3 pl-4 pr-3">Product</th>
                            <th className="py-3 px-3">Unit</th>
                            <th className="py-3 px-3 text-right">{t('priceLists.minQtyLabel')}</th>
                            <th className="py-3 px-3 text-right">{t('priceLists.priceLabel')}</th>
                            <th className="py-3 pr-4 pl-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-medium">
                          {listItems.map((row) => {
                            const isInline = inlineEditId === row.public_id;
                            return (
                              <tr key={row.public_id} className="hover:bg-slate-50/70">
                                <td className="py-3 pl-4 pr-3 font-bold text-slate-900">
                                  {row.product_name}
                                </td>
                                <td className="py-3 px-3">
                                  <span className="inline-flex rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                                    {row.unit_name || 'Base Unit'}
                                  </span>
                                </td>
                                <td className="py-3 px-3 text-right">
                                  {isInline ? (
                                    <input
                                      type="number"
                                      step="0.001"
                                      min="0.001"
                                      value={inlineMinQty}
                                      onChange={(e) => setInlineMinQty(e.target.value)}
                                      className="w-24 rounded-md border border-indigo-400 px-2 py-1 text-right text-xs font-semibold text-slate-900"
                                    />
                                  ) : (
                                    formatQuantityFixed(row.min_qty)
                                  )}
                                </td>
                                <td className="py-3 px-3 text-right font-bold text-slate-900">
                                  {isInline ? (
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={inlinePrice}
                                      onChange={(e) => setInlinePrice(e.target.value)}
                                      className="w-28 rounded-md border border-indigo-400 px-2 py-1 text-right text-xs font-bold text-slate-900"
                                    />
                                  ) : (
                                    formatLKR(row.price)
                                  )}
                                </td>
                                <td className="py-3 pr-4 pl-3 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    {isInline ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={updateItemMutation.isPending}
                                          onClick={() => handleSaveInlineEdit(row.public_id)}
                                          className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-700 cursor-pointer"
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                          <span>Save</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setInlineEditId(null)}
                                          className="min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </>
                                    ) : (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => handleStartInlineEdit(row)}
                                          className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                                        >
                                          <Edit2 className="h-3 w-3" />
                                          <span>Edit</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={deleteItemMutation.isPending}
                                          onClick={() => deleteItemMutation.mutate(row.public_id)}
                                          aria-label={`Delete rule for ${row.product_name}`}
                                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 cursor-pointer"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Cards */}
                    <div className="md:hidden divide-y divide-slate-100">
                      {listItems.map((row) => (
                        <div key={row.public_id} className="p-4 space-y-2 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-bold text-slate-900 text-sm">
                                {row.product_name}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                Unit: {row.unit_name || 'Base Unit'} • Min Qty:{' '}
                                {formatQuantityFixed(row.min_qty)}
                              </p>
                            </div>
                            <span className="font-extrabold text-sm text-indigo-700">
                              {formatLKR(row.price)}
                            </span>
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              disabled={deleteItemMutation.isPending}
                              onClick={() => deleteItemMutation.mutate(row.public_id)}
                              className="min-h-[40px] inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-bold text-red-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Create / Edit Price List Modal */}
      {isListModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                {editingList ? 'Edit Price List' : t('priceLists.createList')}
              </h2>
              <button
                type="button"
                onClick={() => setIsListModalOpen(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {listError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{listError}</span>
              </div>
            )}

            <form onSubmit={handleSaveList} className="space-y-4 text-xs font-medium">
              <div>
                <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Price List Name *
                </label>
                <input
                  type="text"
                  required
                  value={listForm.name}
                  onChange={(e) => setListForm({ ...listForm, name: e.target.value })}
                  placeholder="e.g. Wholesale Tier A, VIP Restaurants"
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                  List Type *
                </label>
                <select
                  value={listForm.kind}
                  onChange={(e) =>
                    setListForm({ ...listForm, kind: e.target.value as PriceListKind })
                  }
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                >
                  <option value="RETAIL">Retail</option>
                  <option value="WHOLESALE">Wholesale</option>
                  <option value="CUSTOM">Custom / VIP</option>
                </select>
              </div>

              <label className="flex min-h-[44px] items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={listForm.is_default}
                  onChange={(e) => setListForm({ ...listForm, is_default: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
                <span className="text-xs font-bold text-slate-800">
                  Set as Shop Default Price List (for walk-in customers)
                </span>
              </label>

              <label className="flex min-h-[44px] items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={listForm.is_active}
                  onChange={(e) => setListForm({ ...listForm, is_active: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
                <span className="text-xs font-bold text-slate-800">Active</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsListModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createListMutation.isPending || updateListMutation.isPending}
                  className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {createListMutation.isPending || updateListMutation.isPending
                    ? 'Saving...'
                    : 'Save Price List'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Price List Item Rule Modal */}
      {isItemModalOpen && effectiveList && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                Add Rule to {effectiveList.name}
              </h2>
              <button
                type="button"
                onClick={() => setIsItemModalOpen(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {itemError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{itemError}</span>
              </div>
            )}

            <form onSubmit={handleSaveRule} className="space-y-4 text-xs font-medium">
              <div>
                <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                  Product *
                </label>
                <AsyncSearchableSelect<Product>
                  ariaLabel="Select Product for Price Rule"
                  value={itemForm.productId}
                  onChange={(nextId, nextProd) => {
                    setSelectedProductForRule(nextProd);
                    setItemForm({
                      ...itemForm,
                      productId: nextId,
                      unitId: '',
                      price: nextProd ? formatMoneyFixed(nextProd.selling_price) : itemForm.price,
                    });
                  }}
                  fetchPage={({ page: p, pageSize, search }) =>
                    getProducts({
                      page: p,
                      page_size: pageSize,
                      search: search || undefined,
                      include_units: true,
                    })
                  }
                  queryKeyPrefix={['products', 'async-select', { include_units: true }]}
                  getOptionValue={(p) => String(p.id)}
                  getOptionLabel={(p) => p.name}
                  getOptionSublabel={(p) => `Base: ${formatLKR(p.selling_price)}`}
                  selectedLabelFallback={selectedProductForRule?.name}
                  placeholder="-- Select Product --"
                  searchPlaceholder="Search products by name, SKU, barcode..."
                />
              </div>

              {multiUnitEnabled &&
                selectedProductForRule?.units &&
                selectedProductForRule.units.length > 0 && (
                  <div>
                    <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                      Packaging Unit
                    </label>
                    <select
                      value={itemForm.unitId}
                      onChange={(e) => {
                        const matchedUnit = selectedProductForRule.units?.find(
                          (u) => String(u.id) === e.target.value
                        );
                        setItemForm({
                          ...itemForm,
                          unitId: e.target.value,
                          price: matchedUnit
                            ? formatMoneyFixed(matchedUnit.effective_selling_price)
                            : formatMoneyFixed(selectedProductForRule.selling_price),
                        });
                      }}
                      className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                    >
                      <option value="">
                        Base Unit ({selectedProductForRule.unit_of_measure || 'pcs'})
                      </option>
                      {selectedProductForRule.units.map((u) => (
                        <option key={u.public_id} value={u.id}>
                          {u.name} (x{parseQuantity(u.conversion_factor).toString()})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                    {t('priceLists.minQtyLabel')} *
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    required
                    value={itemForm.minQty}
                    onChange={(e) => setItemForm({ ...itemForm, minQty: e.target.value })}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-semibold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold uppercase tracking-wider text-slate-700 mb-1">
                    {t('priceLists.priceLabel')} *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={itemForm.price}
                    onChange={(e) => setItemForm({ ...itemForm, price: e.target.value })}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-right text-sm font-bold text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsItemModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createItemMutation.isPending}
                  className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {createItemMutation.isPending ? 'Saving...' : 'Save Rule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BulkImportModal
        isOpen={isImportModalOpen}
        moduleType="price_list_items"
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={invalidateAll}
      />
    </div>
  );
};
