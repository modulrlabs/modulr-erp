import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Edit2,
  FileSpreadsheet,
  FolderPlus,
  Layers,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Shield,
  Tag,
  Wand2,
  X,
} from 'lucide-react';
import {
  createCategory,
  createProduct,
  createProductUnit,
  generateMissingBarcodes,
  generateProductBarcode,
  getCategories,
  getProducts,
  updateProduct,
  type CreateProductPayload,
  type UpdateProductPayload,
} from '../../api/inventory';
import { BulkImportModal } from '../../components/BulkImportModal';
import { EmptyState } from '../../components/EmptyState';
import { useAnyPermission, usePermission } from '../../hooks/usePermission';
import { formatLKR, formatMoneyFixed, formatQuantityFixed, parseQuantity } from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import type { Category, Product, ProductUnit } from '../../types/erp';
import { AdjustmentsTab } from './AdjustmentsTab';
import { BatchesTab } from './BatchesTab';
import { createStockAdjustment } from './inventory.api';
import { LabelPrintModal } from './LabelPrintModal';
import { ProductUnitsManager, type DraftProductUnit } from './ProductUnitsManager';

const ProductTour = React.lazy(() => import('../../components/ProductTour'));

type InventoryTab = 'products' | 'batches' | 'adjustments';

export const InventoryPage: React.FC = () => {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const isSimpleMode = shop?.ui_mode !== 'ADVANCED';
  const multiUnitEnabled = Boolean(shop?.multi_unit_enabled);
  const canManageProducts = usePermission('inventory.manage_products');
  const canBulkImportProducts =
    user?.role === 'OWNER' ||
    user?.role === 'MANAGER' ||
    user?.role === 'INVENTORY_MANAGER';
  const canViewCostPrice = usePermission('inventory.view_cost_price');
  const canViewBatchesAndAdjustments =
    useAnyPermission(['inventory.manage_products', 'inventory.view_cost_price']) &&
    !isSimpleMode;
  const [activeTab, setActiveTab] = useState<InventoryTab>('products');
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [tourReplayCount, setTourReplayCount] = useState<number>(0);

  // Barcode & Label Printing State
  const [selectedProductIds, setSelectedProductIds] = useState<number[]>([]);
  const [labelPrintProducts, setLabelPrintProducts] = useState<Product[] | null>(null);
  const [generatingProductId, setGeneratingProductId] = useState<number | null>(null);
  const [isBulkGenerating, setIsBulkGenerating] = useState<boolean>(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  // Edit Product Modal State
  const [editTarget, setEditTarget] = useState<Product | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    barcode: '',
    sku: '',
    unit_of_measure: 'pcs',
    category: '',
    cost_price: '0.00',
    selling_price: '',
    reorder_level: '5.000',
  });
  const [isEditSubmitting, setIsEditSubmitting] = useState<boolean>(false);
  const [editError, setEditError] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Data & Pagination State
  // ---------------------------------------------------------------------------
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [page, setPage] = useState<number>(1);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [hasNext, setHasNext] = useState<boolean>(false);
  const [hasPrevious, setHasPrevious] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Filter & Search State
  // ---------------------------------------------------------------------------
  const [search, setSearch] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [lowStockOnly, setLowStockOnly] = useState<boolean>(false);

  // ---------------------------------------------------------------------------
  // Add Product Modal State
  // ---------------------------------------------------------------------------
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [newProduct, setNewProduct] = useState({
    name: '',
    barcode: '',
    sku: '',
    unit_of_measure: 'pcs',
    category: '',
    cost_price: '0.00',
    selling_price: '',
    stock_quantity: '0.000',
    reorder_level: '5.000',
  });
  const [draftUnits, setDraftUnits] = useState<DraftProductUnit[]>([]);

  // ---------------------------------------------------------------------------
  // Inline Category Creation State
  // ---------------------------------------------------------------------------
  const [isCreatingCategory, setIsCreatingCategory] = useState<boolean>(false);
  const [newCategoryName, setNewCategoryName] = useState<string>('');
  const [categoryError, setCategoryError] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Data Fetching
  // ---------------------------------------------------------------------------
  const fetchProducts = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);

      const data = await getProducts({
        page,
        search: search.trim() || undefined,
        category: selectedCategory || undefined,
        low_stock: lowStockOnly ? true : undefined,
        include_units: multiUnitEnabled || undefined,
      });

      setProducts(data.results);
      setTotalCount(data.count);
      setHasNext(Boolean(data.next));
      setHasPrevious(Boolean(data.previous));
    } catch {
      setError('Failed to fetch inventory items. Please check connection.');
    } finally {
      setIsLoading(false);
    }
  }, [page, search, selectedCategory, lowStockOnly, multiUnitEnabled]);

  const fetchCategories = useCallback(async () => {
    try {
      const data = await getCategories();
      setCategories(data.results);
    } catch {
      // Ignore category fetch error silently
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchCategories();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchCategories]);

  useEffect(() => {
    const wantImport = searchParams.get('import') === '1';
    const wantNew = searchParams.get('new') === '1';
    if (!wantImport && !wantNew) return undefined;

    const timer = setTimeout(() => {
      if (wantImport && canBulkImportProducts) {
        setIsImportModalOpen(true);
      } else if (wantNew && canManageProducts) {
        setIsAddModalOpen(true);
      }
      setSearchParams({}, { replace: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [searchParams, setSearchParams, canBulkImportProducts, canManageProducts]);

  useEffect(() => {
    const handler = (evt: Event) => {
      const custom = evt as CustomEvent<{ tourKey?: string }>;
      if (custom.detail?.tourKey === 'inventory') {
        setTourReplayCount((c) => c + 1);
      }
    };
    window.addEventListener('modulr:replay-tour', handler);
    return () => window.removeEventListener('modulr:replay-tour', handler);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchProducts();
    }, 250);
    return () => clearTimeout(timer);
  }, [fetchProducts]);

  // ---------------------------------------------------------------------------
  // Add Product Submit
  // ---------------------------------------------------------------------------
  const handleAddProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);

    if (!newProduct.name.trim() || !newProduct.selling_price) {
      setModalError('Product name and selling price are required.');
      return;
    }

    const openingStockDec = parseQuantity(newProduct.stock_quantity || '0');
    const payload: CreateProductPayload = {
      name: newProduct.name.trim(),
      barcode: newProduct.barcode.trim() || null,
      sku: newProduct.sku.trim() || '',
      unit_of_measure: newProduct.unit_of_measure.trim() || 'pcs',
      category: newProduct.category ? parseInt(newProduct.category, 10) : null,
      selling_price: formatMoneyFixed(newProduct.selling_price),
      stock_quantity: '0.000',
      reorder_level: formatQuantityFixed(newProduct.reorder_level || '5'),
    };

    if (canViewCostPrice) {
      payload.cost_price = formatMoneyFixed(newProduct.cost_price || '0');
    }

    try {
      setIsSubmitting(true);
      const created = await createProduct(payload);
      const warnings: string[] = [];
      if (openingStockDec.gt(0)) {
        try {
          await createStockAdjustment({
            product: created.id,
            adjustment_type: 'AUDIT_CORRECTION',
            quantity_change: formatQuantityFixed(openingStockDec),
            reason: 'Initial stock on product creation',
          });
        } catch (adjErr: unknown) {
          if (axios.isAxiosError(adjErr)) {
            const aData = adjErr.response?.data as Record<string, string | string[]> | undefined;
            const firstKey = aData ? Object.keys(aData)[0] : '';
            const firstVal = firstKey && aData ? aData[firstKey] : 'Opening stock adjustment failed';
            warnings.push(
              `Opening stock: ${Array.isArray(firstVal) ? firstVal[0] : firstVal}`
            );
          } else {
            warnings.push('Opening stock adjustment failed');
          }
        }
      }
      if (multiUnitEnabled && draftUnits.length > 0) {
        for (const du of draftUnits) {
          try {
            await createProductUnit(created.public_id, {
              name: du.name,
              conversion_factor: du.conversion_factor,
              barcode: du.barcode.trim() || null,
              selling_price: du.selling_price.trim() ? formatMoneyFixed(du.selling_price) : null,
              is_active: true,
            });
          } catch (unitErr: unknown) {
            if (axios.isAxiosError(unitErr)) {
              const uData = unitErr.response?.data as Record<string, string | string[]> | undefined;
              const firstKey = uData ? Object.keys(uData)[0] : '';
              const firstVal = firstKey && uData ? uData[firstKey] : 'Invalid unit';
              warnings.push(
                `${du.name}: ${Array.isArray(firstVal) ? firstVal[0] : firstVal}`
              );
            } else {
              warnings.push(`${du.name}: failed to save`);
            }
          }
        }
      }
      setIsAddModalOpen(false);
      setNewProduct({
        name: '',
        barcode: '',
        sku: '',
        unit_of_measure: 'pcs',
        category: '',
        cost_price: '0.00',
        selling_price: '',
        stock_quantity: '0.000',
        reorder_level: '5.000',
      });
      setDraftUnits([]);
      fetchProducts();
      if (warnings.length > 0) {
        setError(
          `Product '${created.name}' was saved, but some follow-up updates failed: ${warnings.join('; ')}`
        );
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const data = err.response?.data as Record<string, string | string[]> | undefined;
        if (data) {
          const firstKey = Object.keys(data)[0];
          const val = data[firstKey];
          setModalError(`${firstKey}: ${Array.isArray(val) ? val[0] : val}`);
        } else {
          setModalError('Failed to create product. Check input values.');
        }
      } else {
        setModalError('An unexpected error occurred.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Inline Category Submit
  // ---------------------------------------------------------------------------
  const handleCreateCategory = async () => {
    setCategoryError(null);
    if (!newCategoryName.trim()) {
      setCategoryError('Category name is required.');
      return;
    }

    try {
      const created = await createCategory({
        name: newCategoryName.trim(),
      });
      setCategories((prev) => [...prev, created]);
      setNewProduct((prev) => ({ ...prev, category: created.id.toString() }));
      setNewCategoryName('');
      setIsCreatingCategory(false);
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const data = err.response?.data as { name?: string[] } | undefined;
        setCategoryError(data?.name?.[0] || 'Category creation failed.');
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Stage 8: Barcode Generation, Selection & Price-Change Edit Handlers
  // ---------------------------------------------------------------------------
  const showBanner = (msg: string) => {
    setActionMessage(msg);
    window.setTimeout(() => setActionMessage(null), 4000);
  };

  const handleGenerateSingleBarcode = async (product: Product) => {
    setError(null);
    try {
      setGeneratingProductId(product.id);
      const updated = await generateProductBarcode(product.public_id);
      setProducts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      showBanner(`Generated internal EAN-13 barcode (${updated.barcode}) for ${updated.name}.`);
    } catch {
      setError(`Failed to generate barcode for ${product.name}.`);
    } finally {
      setGeneratingProductId(null);
    }
  };

  const handleGenerateMissingBarcodes = async () => {
    setError(null);
    try {
      setIsBulkGenerating(true);
      const res = await generateMissingBarcodes();
      if (res.updated_count > 0) {
        showBanner(
          `Generated internal EAN-13 barcodes for ${res.updated_count} product${
            res.updated_count === 1 ? '' : 's'
          }.`
        );
        await fetchProducts();
      } else {
        showBanner('All active products already have barcodes.');
      }
    } catch {
      setError('Failed to bulk generate missing barcodes.');
    } finally {
      setIsBulkGenerating(false);
    }
  };

  const toggleProductSelection = (productId: number) => {
    setSelectedProductIds((prev) =>
      prev.includes(productId) ? prev.filter((id) => id !== productId) : [...prev, productId]
    );
  };

  const allPageSelected =
    products.length > 0 && products.every((p) => selectedProductIds.includes(p.id));

  const toggleSelectAllOnPage = () => {
    if (allPageSelected) {
      const pageIds = new Set(products.map((p) => p.id));
      setSelectedProductIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      const merged = new Set(selectedProductIds);
      for (const p of products) merged.add(p.id);
      setSelectedProductIds(Array.from(merged));
    }
  };

  const selectedProductsList = products.filter((p) => selectedProductIds.includes(p.id));
  const changedTagProducts = products.filter((p) => p.needs_label_reprint);

  const openEditProductModal = (p: Product) => {
    setEditTarget(p);
    setEditError(null);
    setEditForm({
      name: p.name,
      barcode: p.barcode || '',
      sku: p.sku || '',
      unit_of_measure: p.unit_of_measure || 'pcs',
      category: p.category ? String(p.category) : '',
      cost_price: p.cost_price ?? '0.00',
      selling_price: p.selling_price,
      reorder_level: p.reorder_level,
    });
  };

  const handleEditProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);

    if (!editForm.name.trim() || !editForm.selling_price) {
      setEditError('Product name and selling price are required.');
      return;
    }

    const payload: UpdateProductPayload = {
      name: editForm.name.trim(),
      barcode: editForm.barcode.trim() || null,
      sku: editForm.sku.trim() || '',
      unit_of_measure: editForm.unit_of_measure.trim() || 'pcs',
      category: editForm.category ? parseInt(editForm.category, 10) : null,
      selling_price: formatMoneyFixed(editForm.selling_price),
      reorder_level: formatQuantityFixed(editForm.reorder_level || '5'),
    };
    if (canViewCostPrice) {
      payload.cost_price = formatMoneyFixed(editForm.cost_price || '0');
    }

    try {
      setIsEditSubmitting(true);
      const updated = await updateProduct(editTarget.public_id, payload);
      setProducts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setEditTarget(null);
      if (updated.needs_label_reprint) {
        showBanner(`Price updated for ${updated.name} — marked for label reprint.`);
      } else {
        showBanner(`Updated ${updated.name}.`);
      }
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const data = err.response?.data as Record<string, string | string[]> | undefined;
        if (data) {
          const firstKey = Object.keys(data)[0];
          const val = data[firstKey];
          setEditError(`${firstKey}: ${Array.isArray(val) ? val[0] : val}`);
          return;
        }
      }
      setEditError('Failed to update product.');
    } finally {
      setIsEditSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* -------------------------------------------------------------------- */}
      {/* Header Actions & Filter Controls                                    */}
      {/* -------------------------------------------------------------------- */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            {t('inventory.title')}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {t('inventory.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManageProducts && !isSimpleMode && (
            <button
              type="button"
              disabled={isBulkGenerating}
              onClick={() => void handleGenerateMissingBarcodes()}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-bold text-indigo-700 shadow-xs hover:bg-indigo-100 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Wand2 className="h-4 w-4" />
              <span>
                {isBulkGenerating ? 'Generating...' : 'Generate Missing Barcodes'}
              </span>
            </button>
          )}

          {canBulkImportProducts && (
            <button
              type="button"
              onClick={() => setIsImportModalOpen(true)}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-700 shadow-sm hover:bg-emerald-100 transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>{t('inventory.importExcel')}</span>
            </button>
          )}

          {canManageProducts && (
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>{t('inventory.addProduct')}</span>
            </button>
          )}
        </div>
      </div>

      <BulkImportModal
        isOpen={isImportModalOpen}
        moduleType="products"
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={() => {
          fetchProducts();
          fetchCategories();
        }}
      />

      {canViewBatchesAndAdjustments && (
        <div className="border-b border-slate-200">
          <nav
            aria-label="Inventory sections"
            className="flex gap-1 overflow-x-auto pb-px"
          >
            <button
              type="button"
              onClick={() => {
                setActiveTab('products');
                fetchProducts();
              }}
              className={`flex min-h-[44px] shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                activeTab === 'products'
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <Package className="h-4 w-4" />
              <span>Products</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('batches')}
              className={`flex min-h-[44px] shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                activeTab === 'batches'
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <Layers className="h-4 w-4" />
              <span>Batches & Expiry</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('adjustments')}
              className={`flex min-h-[44px] shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                activeTab === 'adjustments'
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <ClipboardList className="h-4 w-4" />
              <span>Stock Adjustments</span>
            </button>
          </nav>
        </div>
      )}

      {activeTab === 'batches' && canViewBatchesAndAdjustments && <BatchesTab />}

      {activeTab === 'adjustments' && canViewBatchesAndAdjustments && (
        <AdjustmentsTab />
      )}

      {(activeTab === 'products' || !canViewBatchesAndAdjustments) && (
        <>
      {/* Filter Toolbar */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-sm flex flex-col sm:flex-row gap-3">
        {/* Search Input */}
        <div className="relative flex-1">
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">
            <Search className="h-4 w-4" />
          </div>
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by product name or barcode..."
            className="block w-full rounded-lg border border-slate-300 pl-10 pr-4 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
          />
        </div>

        {/* Category Filter */}
        <div className="sm:w-56">
          <select
            value={selectedCategory}
            onChange={(e) => {
              setSelectedCategory(e.target.value);
              setPage(1);
            }}
            className="block w-full rounded-lg border border-slate-300 py-2 px-3 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 bg-white"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.public_id} value={c.public_id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {/* Low Stock Toggle Button */}
        <button
          type="button"
          onClick={() => {
            setLowStockOnly((prev) => !prev);
            setPage(1);
          }}
          className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 px-3.5 text-xs font-semibold transition-colors shrink-0 ${
            lowStockOnly
              ? 'border-amber-400 bg-amber-50 text-amber-800'
              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
          <span>Low Stock Only</span>
        </button>

        {/* Refresh Button */}
        <button
          onClick={fetchProducts}
          title="Reload Inventory"
          className="rounded-lg border border-slate-300 bg-white p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-700 shrink-0"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {actionMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{actionMessage}</span>
        </div>
      )}

      {/* Bulk Label Print Toolbar (Advanced Mode Barcode Studio) */}
      {!isSimpleMode && (selectedProductIds.length > 0 || changedTagProducts.length > 0) && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {selectedProductIds.length > 0 ? (
              <span className="font-bold text-indigo-900">
                {selectedProductIds.length} product{selectedProductIds.length === 1 ? '' : 's'} selected
              </span>
            ) : (
              <span className="font-bold text-amber-900">
                {changedTagProducts.length} product{changedTagProducts.length === 1 ? '' : 's'} need price tag reprinting
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {changedTagProducts.length > 0 && (
              <button
                type="button"
                onClick={() => setLabelPrintProducts(changedTagProducts)}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
              >
                <Printer className="h-4 w-4 text-amber-700" />
                <span>Reprint Changed Tags ({changedTagProducts.length})</span>
              </button>
            )}

            {selectedProductIds.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setLabelPrintProducts(selectedProductsList)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer"
                >
                  <Printer className="h-4 w-4" />
                  <span>Bulk Print Labels ({selectedProductIds.length} selected)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedProductIds([])}
                  className="min-h-[44px] inline-flex items-center rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------------- */}
      {/* Products Mobile Cards (< md)                                         */}
      {/* -------------------------------------------------------------------- */}
      <div className="md:hidden space-y-3">
        {error && (
          <div className="rounded-xl p-4 bg-red-50 text-red-700 text-xs font-medium flex items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            <span>{error}</span>
          </div>
        )}

        {isLoading && products.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
            {t('common.loading')}
          </div>
        ) : products.length === 0 ? (
          <EmptyState
            icon={Package}
            title={t('inventory.emptyTitle')}
            description={t('inventory.emptyDesc')}
            ctaLabel={canManageProducts ? t('inventory.emptyCta') : undefined}
            onCtaClick={() => setIsAddModalOpen(true)}
            ctaIcon={Plus}
          />
        ) : (
          products.map((p) => {
            const isSelected = selectedProductIds.includes(p.id);
            return (
              <div
                key={p.id}
                className={`rounded-xl border bg-white p-4 shadow-sm space-y-3 ${
                  isSelected ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <label className="flex items-start gap-2.5 min-w-0 cursor-pointer">
                    {!isSimpleMode && (
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleProductSelection(p.id)}
                        aria-label={`Select ${p.name}`}
                        className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900">{p.name}</div>
                      <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                        {p.barcode || 'No barcode'}
                      </div>
                    </div>
                  </label>
                  <span className="font-extrabold text-sm text-slate-900 shrink-0">
                    {formatLKR(p.selling_price)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {p.category_name && (
                    <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 font-semibold">
                      <Tag className="h-2.5 w-2.5" />
                      {p.category_name}
                    </span>
                  )}
                  <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    Stock: {p.stock_quantity} {p.unit_of_measure || 'pcs'}
                  </span>
                  {multiUnitEnabled && p.units && p.units.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                      <Layers className="h-2.5 w-2.5" />
                      +{p.units.length} pack unit{p.units.length === 1 ? '' : 's'}
                    </span>
                  )}
                  {!isSimpleMode && p.needs_label_reprint && (
                    <button
                      type="button"
                      onClick={() => setLabelPrintProducts([p])}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[10px] font-bold text-amber-800 cursor-pointer"
                    >
                      <Printer className="h-3 w-3" />
                      <span>Price Changed — Reprint Tag</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2 pt-1 border-t border-slate-100">
                  {!isSimpleMode && (
                    <button
                      type="button"
                      onClick={() => setLabelPrintProducts([p])}
                      className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                    >
                      <Printer className="h-4 w-4" />
                      <span>Print Label</span>
                    </button>
                  )}
                  {!isSimpleMode && !p.barcode && canManageProducts && (
                    <button
                      type="button"
                      disabled={generatingProductId === p.id}
                      onClick={() => void handleGenerateSingleBarcode(p)}
                      className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                    >
                      <Wand2 className="h-4 w-4" />
                      <span>{generatingProductId === p.id ? '...' : 'Generate Barcode'}</span>
                    </button>
                  )}
                  {canManageProducts && (
                    <button
                      type="button"
                      onClick={() => openEditProductModal(p)}
                      className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Edit2 className="h-4 w-4" />
                      <span>Edit</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* -------------------------------------------------------------------- */}
      {/* Products Table (>= md)                                               */}
      {/* -------------------------------------------------------------------- */}
      <div className="rounded-xl border border-slate-200/90 bg-white shadow-sm overflow-hidden">
        {error && (
          <div className="hidden md:flex p-4 bg-red-50 text-red-700 text-xs font-medium items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            <span>{error}</span>
          </div>
        )}

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs divide-y divide-slate-100">
            <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
              <tr>
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleSelectAllOnPage}
                    aria-label="Select all products on page"
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 cursor-pointer"
                  />
                </th>
                <th className="py-3 px-3">Product Name</th>
                <th className="py-3 px-3">Category</th>
                <th className="py-3 px-3">Barcode</th>
                {canViewCostPrice && (
                  <th className="py-3 px-3 text-right">
                    <span className="inline-flex items-center gap-1 text-purple-700" title="Restricted by inventory.view_cost_price permission">
                      <Shield className="h-3 w-3" /> Cost Price
                    </span>
                  </th>
                )}
                <th className="py-3 px-3 text-right">Selling Price</th>
                <th className="py-3 px-3 text-center">Available Stock</th>
                <th className="py-3 px-3 text-center">Status</th>
                <th className="py-3 pr-4 pl-3 text-right">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 font-medium">
              {isLoading && products.length === 0 ? (
                <tr>
                  <td colSpan={canViewCostPrice ? 9 : 8} className="py-12 text-center text-slate-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
                      <span>Loading products...</span>
                    </div>
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan={canViewCostPrice ? 9 : 8} className="p-6">
                    <EmptyState
                      icon={Package}
                      title={t('inventory.emptyTitle')}
                      description={t('inventory.emptyDesc')}
                      ctaLabel={canManageProducts ? t('inventory.emptyCta') : undefined}
                      onCtaClick={() => setIsAddModalOpen(true)}
                      ctaIcon={Plus}
                    />
                  </td>
                </tr>
              ) : (
                products.map((p) => {
                  const isSelected = selectedProductIds.includes(p.id);
                  return (
                    <tr
                      key={p.id}
                      className={`transition-colors ${
                        isSelected ? 'bg-indigo-50/40' : 'hover:bg-slate-50/60'
                      }`}
                    >
                      <td className="py-3.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleProductSelection(p.id)}
                          aria-label={`Select ${p.name}`}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 cursor-pointer"
                        />
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-900">{p.name}</span>
                          {p.is_sample && (
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700 border border-indigo-200">
                              {t('inventory.sampleBadge')}
                            </span>
                          )}
                        </div>
                        {p.sku && (
                          <span className="block font-mono text-[10px] text-slate-400 mt-0.5">
                            {t('inventory.sku')}: {p.sku}
                          </span>
                        )}
                        {multiUnitEnabled && p.units && p.units.length > 0 && (
                          <span className="mt-1 inline-flex items-center gap-1 rounded bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                            <Layers className="h-2.5 w-2.5" />
                            +{p.units.length} unit{p.units.length === 1 ? '' : 's'} (
                            {p.units.map((u) => u.name).join(', ')})
                          </span>
                        )}
                        {!isSimpleMode && p.needs_label_reprint && (
                          <button
                            type="button"
                            onClick={() => setLabelPrintProducts([p])}
                            className="mt-1 inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                          >
                            <Printer className="h-2.5 w-2.5" />
                            <span>Price Changed — Reprint Tag</span>
                          </button>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-slate-600">
                        {p.category_name ? (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 font-semibold">
                            <Tag className="h-2.5 w-2.5" />
                            {p.category_name}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic text-[11px]">Uncategorized</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 font-mono text-[11px] text-slate-600">
                        {p.barcode ? (
                          p.barcode
                        ) : canManageProducts ? (
                          <button
                            type="button"
                            disabled={generatingProductId === p.id}
                            onClick={() => void handleGenerateSingleBarcode(p)}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                          >
                            <Wand2 className="h-3 w-3" />
                            <span>
                              {generatingProductId === p.id ? 'Generating...' : 'Generate Barcode'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      {canViewCostPrice && (
                        <td className="py-3.5 px-3 text-right text-purple-700 font-semibold">
                          {formatLKR(p.cost_price ?? '0')}
                        </td>
                      )}
                      <td className="py-3.5 px-3 text-right font-bold text-slate-900">
                        {formatLKR(p.selling_price)}
                      </td>
                      <td className="py-3.5 px-3 text-center">
                        <span className="font-bold text-slate-800">
                          {p.stock_quantity} {p.unit_of_measure || 'pcs'}
                        </span>
                        <span className="text-[10px] text-slate-400 ml-1">/ min {p.reorder_level}</span>
                      </td>
                      <td className="py-3.5 px-3 text-center">
                        {p.is_low_stock ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[10px] font-bold text-amber-700 border border-amber-200">
                            <AlertTriangle className="h-3 w-3 text-amber-500" /> Low Stock
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200">
                            In Stock
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 pr-4 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {!isSimpleMode && (
                            <button
                              type="button"
                              onClick={() => setLabelPrintProducts([p])}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                            >
                              <Printer className="h-3.5 w-3.5" />
                              <span>Print Label</span>
                            </button>
                          )}
                          {canManageProducts && (
                            <button
                              type="button"
                              onClick={() => openEditProductModal(p)}
                              aria-label={`Edit ${p.name}`}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
          <span>
            Showing <span className="font-semibold text-slate-800">{products.length}</span> of{' '}
            <span className="font-semibold text-slate-800">{totalCount}</span> products (Page {page})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrevious || isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* -------------------------------------------------------------------- */}
      {/* ADD PRODUCT MODAL                                                    */}
      {/* -------------------------------------------------------------------- */}
      {isAddModalOpen && canManageProducts && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setIsAddModalOpen(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>

            <h3 className="text-lg font-bold text-slate-900 mb-1">Add New Product</h3>
            <p className="text-xs text-slate-500 mb-4">
              Enter product specifications for inventory cataloging and POS barcode checkout
            </p>

            {modalError && (
              <div className="mb-4 rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-700 border border-red-200 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleAddProductSubmit} className="space-y-4 text-xs font-medium">
              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Product Name *
                </label>
                <input
                  type="text"
                  required
                  value={newProduct.name}
                  onChange={(e) => setNewProduct({ ...newProduct, name: e.target.value })}
                  placeholder="e.g. Ceylon Black Tea 500g"
                  className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Barcode / EAN (Optional — leave blank to auto-generate EAN-13)
                </label>
                <input
                  type="text"
                  value={newProduct.barcode}
                  onChange={(e) => setNewProduct({ ...newProduct, barcode: e.target.value })}
                  placeholder="Leave blank for auto in-store 20... EAN-13"
                  className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                />
              </div>

              {/* Category Selection + Inline Category Creator */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-700 font-bold uppercase tracking-wider">
                    Category (Optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsCreatingCategory((prev) => !prev)}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-700 flex items-center gap-1"
                  >
                    <FolderPlus className="h-3 w-3" />
                    <span>{isCreatingCategory ? 'Cancel' : '+ New Category'}</span>
                  </button>
                </div>

                {isCreatingCategory ? (
                  <div className="flex gap-2 mb-2 p-2.5 bg-indigo-50/50 rounded-lg border border-indigo-100">
                    <input
                      type="text"
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="Category name (e.g. Beverages)"
                      className="flex-1 rounded border border-indigo-200 px-2 py-1 text-xs text-slate-900 bg-white"
                    />
                    <button
                      type="button"
                      onClick={handleCreateCategory}
                      className="rounded bg-indigo-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
                    >
                      Create
                    </button>
                  </div>
                ) : null}

                {categoryError && (
                  <p className="text-[11px] text-red-600 mb-1.5">{categoryError}</p>
                )}

                <select
                  value={newProduct.category}
                  onChange={(e) => setNewProduct({ ...newProduct, category: e.target.value })}
                  className="block w-full rounded-lg border border-slate-300 py-2 px-3 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 bg-white"
                >
                  <option value="">-- No Category --</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Pricing Section */}
              <div className="grid grid-cols-2 gap-3">
                {canViewCostPrice && (
                  <div>
                    <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                      Cost Price (LKR)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={newProduct.cost_price}
                      onChange={(e) => setNewProduct({ ...newProduct, cost_price: e.target.value })}
                      placeholder="0.00"
                      className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                    />
                  </div>
                )}

                <div className={canViewCostPrice ? '' : 'col-span-2'}>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Selling Price (LKR) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={newProduct.selling_price}
                    onChange={(e) => setNewProduct({ ...newProduct, selling_price: e.target.value })}
                    placeholder="0.00"
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600 font-semibold"
                  />
                </div>
              </div>

              {/* Quantities (Decimal precision) */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Initial Stock Qty
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    value={newProduct.stock_quantity}
                    onChange={(e) => setNewProduct({ ...newProduct, stock_quantity: e.target.value })}
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Reorder Alert Level
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    value={newProduct.reorder_level}
                    onChange={(e) => setNewProduct({ ...newProduct, reorder_level: e.target.value })}
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    {t('inventory.multiUnit.baseUomLabel')}
                  </label>
                  <input
                    type="text"
                    maxLength={20}
                    value={newProduct.unit_of_measure}
                    onChange={(e) =>
                      setNewProduct({ ...newProduct, unit_of_measure: e.target.value })
                    }
                    placeholder="pcs, kg, L, m"
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    {t('inventory.multiUnit.skuLabel')}
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={newProduct.sku}
                    onChange={(e) => setNewProduct({ ...newProduct, sku: e.target.value })}
                    placeholder="e.g. TEA-500G"
                    className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>
              </div>

              {multiUnitEnabled && (
                <ProductUnitsManager
                  baseSellingPrice={newProduct.selling_price || '0'}
                  baseUnitOfMeasure={newProduct.unit_of_measure || 'pcs'}
                  draftUnits={draftUnits}
                  onDraftUnitsChange={setDraftUnits}
                />
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? 'Saving...' : 'Save Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------------- */}
      {/* EDIT PRODUCT MODAL                                                   */}
      {/* -------------------------------------------------------------------- */}
      {editTarget && canManageProducts && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto">
            <button
              type="button"
              onClick={() => setEditTarget(null)}
              aria-label="Close edit product modal"
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>

            <h3 className="text-lg font-bold text-slate-900 mb-1">Edit Product</h3>
            <p className="text-xs text-slate-500 mb-4">
              Changing selling price automatically flags this item for barcode/shelf tag reprinting.
            </p>

            {editError && (
              <div className="mb-4 rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-700 border border-red-200 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{editError}</span>
              </div>
            )}

            <form onSubmit={handleEditProductSubmit} className="space-y-4 text-xs font-medium">
              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Product Name *
                </label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Barcode / EAN (Leave blank to auto-generate EAN-13)
                </label>
                <input
                  type="text"
                  value={editForm.barcode}
                  onChange={(e) => setEditForm({ ...editForm, barcode: e.target.value })}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 font-mono focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Category
                </label>
                <select
                  value={editForm.category}
                  onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 py-2 px-3 text-xs text-slate-900 bg-white focus:border-indigo-600 focus:outline-none"
                >
                  <option value="">-- No Category --</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {canViewCostPrice && (
                  <div>
                    <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                      Cost Price (LKR)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editForm.cost_price}
                      onChange={(e) => setEditForm({ ...editForm, cost_price: e.target.value })}
                      className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                )}

                <div className={canViewCostPrice ? '' : 'col-span-2'}>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Selling Price (LKR) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={editForm.selling_price}
                    onChange={(e) => setEditForm({ ...editForm, selling_price: e.target.value })}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 font-semibold focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Reorder Alert Level
                </label>
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  value={editForm.reorder_level}
                  onChange={(e) => setEditForm({ ...editForm, reorder_level: e.target.value })}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    {t('inventory.multiUnit.baseUomLabel')}
                  </label>
                  <input
                    type="text"
                    maxLength={20}
                    value={editForm.unit_of_measure}
                    onChange={(e) =>
                      setEditForm({ ...editForm, unit_of_measure: e.target.value })
                    }
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    {t('inventory.multiUnit.skuLabel')}
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={editForm.sku}
                    onChange={(e) => setEditForm({ ...editForm, sku: e.target.value })}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              {multiUnitEnabled && (
                <ProductUnitsManager
                  productPublicId={editTarget.public_id}
                  baseSellingPrice={editForm.selling_price || editTarget.selling_price}
                  baseUnitOfMeasure={editForm.unit_of_measure || editTarget.unit_of_measure || 'pcs'}
                  onUnitsUpdated={(updatedUnits: ProductUnit[]) => {
                    setProducts((prev) =>
                      prev.map((item) =>
                        item.public_id === editTarget.public_id
                          ? { ...item, units: updatedUnits }
                          : item
                      )
                    );
                  }}
                />
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="min-h-[44px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isEditSubmitting}
                  className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {isEditSubmitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------------- */}
      {/* BARCODE & SHELF LABEL PRINT STUDIO MODAL (Advanced Mode)            */}
      {/* -------------------------------------------------------------------- */}
      {!isSimpleMode && labelPrintProducts && (
        <LabelPrintModal
          isOpen
          products={labelPrintProducts}
          canManageProducts={canManageProducts}
          shopName={shop?.name}
          onClose={() => setLabelPrintProducts(null)}
          onProductsUpdated={() => {
            void fetchProducts();
          }}
        />
      )}
        </>
      )}

      <Suspense fallback={null}>
        <ProductTour tourKey="inventory" forceOpenCount={tourReplayCount} />
      </Suspense>
    </div>
  );
};
