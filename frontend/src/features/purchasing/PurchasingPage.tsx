import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Banknote,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Edit2,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  PackageCheck,
  PackageMinus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Truck,
  UserPlus,
  X,
} from 'lucide-react';
import { AsyncSearchableSelect } from '../../components/AsyncSearchableSelect';
import { BulkImportModal } from '../../components/BulkImportModal';
import { Can } from '../../components/Can';
import { EmptyState } from '../../components/EmptyState';
import { formatLKR, formatQuantityFixed, parseMoney } from '../../lib/money';
import { useAuthStore } from '../../stores/authStore';
import type { GRN, Supplier, SupplierPayment, SupplierReturn } from '../../types/erp';
import { NewGRNModal } from './NewGRNModal';
import { PayablesAgingTab } from './PayablesAgingTab';
import { PayablesDocumentReceiptModal } from './PayablesDocumentReceipt';
import {
  createSupplier,
  deleteSupplier,
  getGRNDetail,
  getGRNs,
  getSupplierPayments,
  getSuppliers,
  reverseSupplierPayment,
  updateSupplier,
} from './purchasing.api';
import { SupplierLedgerModal } from './SupplierLedgerModal';
import { SupplierPaymentModal } from './SupplierPaymentModal';
import { SupplierReturnModal } from './SupplierReturnModal';
import { SupplierReturnsTab } from './SupplierReturnsTab';

type PurchasingTab = 'suppliers' | 'grns' | 'payments' | 'returns' | 'aging';

export const PurchasingPage: React.FC = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const canBulkImportSuppliers = user?.role === 'OWNER' || user?.role === 'MANAGER';
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const canViewAPFinancials =
    user?.role === 'OWNER' || user?.role === 'MANAGER' || user?.role === 'ACCOUNTANT';
  const canReversePayment = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const [activeTab, setActiveTab] = useState<PurchasingTab>('suppliers');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [ledgerSupplier, setLedgerSupplier] = useState<Supplier | null>(null);
  const [returnModalState, setReturnModalState] = useState<{
    isOpen: boolean;
    supplier: Supplier | null;
  }>({ isOpen: false, supplier: null });
  const [reverseTarget, setReverseTarget] = useState<SupplierPayment | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [printableDoc, setPrintableDoc] = useState<
    | { kind: 'payment'; record: SupplierPayment }
    | { kind: 'return'; record: SupplierReturn }
    | null
  >(null);

  // Tab 1: Suppliers state
  const [supPage, setSupPage] = useState(1);
  const [supSearchInput, setSupSearchInput] = useState('');
  const [supDebouncedSearch, setSupDebouncedSearch] = useState('');
  const [hasPayableOnly, setHasPayableOnly] = useState(false);

  const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supplierForm, setSupplierForm] = useState({
    name: '',
    contact_person: '',
    phone: '',
    email: '',
    address: '',
  });
  const [supplierFormError, setSupplierFormError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Supplier | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Tab 2: GRNs state
  const [grnPage, setGrnPage] = useState(1);
  const [grnSupplierUuid, setGrnSupplierUuid] = useState('');
  const [grnDateFrom, setGrnDateFrom] = useState('');
  const [grnDateTo, setGrnDateTo] = useState('');
  const [isNewGrnOpen, setIsNewGrnOpen] = useState(false);
  const [selectedGrnPublicId, setSelectedGrnPublicId] = useState<string | null>(null);

  // Tab 3: Payments state
  const [payPage, setPayPage] = useState(1);
  const [paySupplierUuid, setPaySupplierUuid] = useState('');
  const [payDateFrom, setPayDateFrom] = useState('');
  const [payDateTo, setPayDateTo] = useState('');
  const [paymentModalState, setPaymentModalState] = useState<{
    isOpen: boolean;
    supplier: Supplier | null;
  }>({ isOpen: false, supplier: null });

  useEffect(() => {
    const timer = setTimeout(() => {
      setSupDebouncedSearch(supSearchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [supSearchInput]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  // Queries
  const suppliersQuery = useQuery({
    queryKey: [
      'suppliers',
      { page: supPage, search: supDebouncedSearch, hasPayableOnly },
    ],
    queryFn: () =>
      getSuppliers({
        page: supPage,
        search: supDebouncedSearch || undefined,
        has_payable: hasPayableOnly ? true : undefined,
      }),
    enabled: activeTab === 'suppliers',
  });

  const grnsQuery = useQuery({
    queryKey: [
      'grns',
      { page: grnPage, supplier: grnSupplierUuid, dateFrom: grnDateFrom, dateTo: grnDateTo },
    ],
    queryFn: () =>
      getGRNs({
        page: grnPage,
        supplier: grnSupplierUuid || undefined,
        date_from: grnDateFrom || undefined,
        date_to: grnDateTo || undefined,
      }),
    enabled: activeTab === 'grns',
  });

  const grnDetailQuery = useQuery<GRN>({
    queryKey: ['grns', 'detail', selectedGrnPublicId],
    queryFn: () => getGRNDetail(selectedGrnPublicId!),
    enabled: Boolean(selectedGrnPublicId),
  });

  const paymentsQuery = useQuery({
    queryKey: [
      'supplier-payments',
      { page: payPage, supplier: paySupplierUuid, dateFrom: payDateFrom, dateTo: payDateTo },
    ],
    queryFn: () =>
      getSupplierPayments({
        page: payPage,
        supplier: paySupplierUuid || undefined,
        date_from: payDateFrom || undefined,
        date_to: payDateTo || undefined,
      }),
    enabled: activeTab === 'payments',
  });

  // Mutations
  const saveSupplierMutation = useMutation({
    mutationFn: (payload: typeof supplierForm) =>
      editingSupplier
        ? updateSupplier(editingSupplier.public_id, payload)
        : createSupplier(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      setIsSupplierModalOpen(false);
      setEditingSupplier(null);
      setSupplierFormError(null);
      showToast(editingSupplier ? 'Supplier updated.' : 'Supplier created.');
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as Record<string, string | string[]> | undefined;
        if (resp) {
          const firstKey = Object.keys(resp)[0];
          const val = resp[firstKey];
          setSupplierFormError(`${firstKey}: ${Array.isArray(val) ? val[0] : val}`);
        } else {
          setSupplierFormError('Failed to save supplier.');
        }
      } else {
        setSupplierFormError('An unexpected error occurred.');
      }
    },
  });

  const deleteSupplierMutation = useMutation({
    mutationFn: (publicId: string) => deleteSupplier(publicId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      setDeleteTarget(null);
      setDeleteError(null);
      showToast('Supplier archived.');
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { detail?: string } | string[] | undefined;
        if (Array.isArray(resp)) {
          setDeleteError(resp[0] || 'Cannot delete supplier.');
        } else {
          setDeleteError(resp?.detail || 'Cannot delete supplier.');
        }
      } else {
        setDeleteError('An unexpected error occurred.');
      }
    },
  });

  const reverseMutation = useMutation({
    mutationFn: ({ publicId, reason }: { publicId: string; reason: string }) =>
      reverseSupplierPayment(publicId, reason),
    onSuccess: (reversed) => {
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger'] });
      queryClient.invalidateQueries({ queryKey: ['grns'] });
      queryClient.invalidateQueries({ queryKey: ['payables-aging'] });
      queryClient.invalidateQueries({ queryKey: ['cheques'] });
      queryClient.invalidateQueries({ queryKey: ['cheques', 'upcoming'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setReverseTarget(null);
      setReverseReason('');
      setReverseError(null);
      showToast(`Payment voucher ${reversed.voucher_number} reversed.`);
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { detail?: string; reason?: string[] } | undefined;
        setReverseError(resp?.reason?.[0] || resp?.detail || 'Failed to reverse payment.');
      } else {
        setReverseError('An unexpected error occurred.');
      }
    },
  });

  const openAddSupplier = () => {
    setEditingSupplier(null);
    setSupplierForm({ name: '', contact_person: '', phone: '', email: '', address: '' });
    setSupplierFormError(null);
    setIsSupplierModalOpen(true);
  };

  const openEditSupplier = (s: Supplier) => {
    setEditingSupplier(s);
    setSupplierForm({
      name: s.name,
      contact_person: s.contact_person || '',
      phone: s.phone || '',
      email: s.email || '',
      address: s.address || '',
    });
    setSupplierFormError(null);
    setIsSupplierModalOpen(true);
  };

  const handleSupplierSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSupplierFormError(null);
    if (!supplierForm.name.trim()) {
      setSupplierFormError('Supplier name is required.');
      return;
    }
    saveSupplierMutation.mutate({
      name: supplierForm.name.trim(),
      contact_person: supplierForm.contact_person.trim(),
      phone: supplierForm.phone.trim(),
      email: supplierForm.email.trim(),
      address: supplierForm.address.trim(),
    });
  };

  const suppliers = suppliersQuery.data?.results ?? [];
  const supTotal = suppliersQuery.data?.count ?? 0;
  const supHasNext = Boolean(suppliersQuery.data?.next);
  const supHasPrev = Boolean(suppliersQuery.data?.previous);

  const grns = grnsQuery.data?.results ?? [];
  const grnTotal = grnsQuery.data?.count ?? 0;
  const grnHasNext = Boolean(grnsQuery.data?.next);
  const grnHasPrev = Boolean(grnsQuery.data?.previous);

  const payments = paymentsQuery.data?.results ?? [];
  const payTotal = paymentsQuery.data?.count ?? 0;
  const payHasNext = Boolean(paymentsQuery.data?.next);
  const payHasPrev = Boolean(paymentsQuery.data?.previous);

  const handleRefresh = () => {
    if (activeTab === 'suppliers') suppliersQuery.refetch();
    else if (activeTab === 'grns') grnsQuery.refetch();
    else paymentsQuery.refetch();
  };

  const isFetchingActive =
    (activeTab === 'suppliers' && suppliersQuery.isFetching) ||
    (activeTab === 'grns' && grnsQuery.isFetching) ||
    (activeTab === 'payments' && paymentsQuery.isFetching);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Purchasing, GRNs &amp; Payables
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Manage suppliers, receive stock via GRNs, and settle supplier payables
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isFetchingActive}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${isFetchingActive ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <Can permission="purchasing.manage">
            {activeTab === 'suppliers' && (
              <>
                {canBulkImportSuppliers && (
                  <button
                    type="button"
                    onClick={() => setIsImportModalOpen(true)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs sm:text-sm font-bold text-emerald-700 shadow-sm hover:bg-emerald-100 cursor-pointer"
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    <span>{t('purchasing.importExcel')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={openAddSupplier}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>{t('purchasing.addSupplier')}</span>
                </button>
              </>
            )}

            {activeTab === 'grns' && (
              <button
                type="button"
                onClick={() => setIsNewGrnOpen(true)}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer"
              >
                <FilePlus2 className="h-4 w-4" />
                <span>New GRN</span>
              </button>
            )}

            {activeTab === 'payments' && (
              <button
                type="button"
                onClick={() => setPaymentModalState({ isOpen: true, supplier: null })}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-emerald-700 cursor-pointer"
              >
                <Banknote className="h-4 w-4" />
                <span>Record Payment</span>
              </button>
            )}

            {activeTab === 'returns' && (
              <button
                type="button"
                onClick={() => setReturnModalState({ isOpen: true, supplier: null })}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-amber-700 cursor-pointer"
              >
                <PackageMinus className="h-4 w-4" />
                <span>New Debit Note</span>
              </button>
            )}
          </Can>
        </div>
      </div>

      {/* Toast */}
      {toastMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('suppliers')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'suppliers'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Truck className="h-4 w-4" />
          <span>Suppliers</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('grns')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'grns'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <PackageCheck className="h-4 w-4" />
          <span>GRNs</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('payments')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'payments'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <ClipboardList className="h-4 w-4" />
          <span>Supplier Payments</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('returns')}
          className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'returns'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <PackageMinus className="h-4 w-4" />
          <span>Returns (DN)</span>
        </button>

        {canViewAPFinancials && (
          <button
            type="button"
            onClick={() => setActiveTab('aging')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              activeTab === 'aging'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <CalendarClock className="h-4 w-4" />
            <span>Payables Aging &amp; Cheques</span>
          </button>
        )}
      </div>

      {/* ===================================================================== */}
      {/* TAB 1: SUPPLIERS                                                      */}
      {/* ===================================================================== */}
      {activeTab === 'suppliers' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">
                <Search className="h-4 w-4" />
              </div>
              <input
                type="text"
                value={supSearchInput}
                onChange={(e) => {
                  setSupSearchInput(e.target.value);
                  setSupPage(1);
                }}
                placeholder="Search suppliers by name, contact, or phone..."
                className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-10 pr-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setHasPayableOnly((prev) => !prev);
                setSupPage(1);
              }}
              className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-4 py-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer shrink-0 ${
                hasPayableOnly
                  ? 'border-amber-400 bg-amber-50 text-amber-800'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Banknote className="h-4 w-4 text-amber-600" />
              <span>Has Payable Only</span>
            </button>
          </div>

          {suppliersQuery.isError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Failed to load suppliers.</span>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            {suppliersQuery.isLoading && suppliers.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">Loading suppliers...</div>
            ) : suppliers.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={Truck}
                  title={t('purchasing.emptyTitle')}
                  description={t('purchasing.emptyDesc')}
                  ctaLabel={t('purchasing.emptyCta')}
                  ctaIcon={UserPlus}
                  onCtaClick={openAddSupplier}
                />
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs divide-y divide-slate-100">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="py-3 pl-4 pr-3">Supplier Name</th>
                        <th className="py-3 px-3">Contact Person</th>
                        <th className="py-3 px-3">Phone</th>
                        <th className="py-3 px-3 text-right">Payable Balance</th>
                        <th className="py-3 pr-4 pl-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium">
                      {suppliers.map((sup) => {
                        const hasPayable = parseMoney(sup.total_payable_balance).gt(0);
                        return (
                          <tr key={sup.public_id} className="hover:bg-slate-50/70">
                            <td className="py-3 pl-4 pr-3 font-bold text-slate-900">{sup.name}</td>
                            <td className="py-3 px-3 text-slate-600">
                              {sup.contact_person || '—'}
                            </td>
                            <td className="py-3 px-3 text-slate-600">{sup.phone || '—'}</td>
                            <td className="py-3 px-3 text-right">
                              <span
                                className={`font-bold ${
                                  hasPayable ? 'text-amber-700' : 'text-emerald-700'
                                }`}
                              >
                                {formatLKR(sup.total_payable_balance)}
                              </span>
                              {parseMoney(sup.advance_credit_balance).gt(0) && (
                                <span className="block text-[10px] font-bold text-indigo-700">
                                  Adv: {formatLKR(sup.advance_credit_balance)}
                                </span>
                              )}
                            </td>
                            <td className="py-3 pr-4 pl-3 text-right">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {canViewAPFinancials && (
                                  <button
                                    type="button"
                                    onClick={() => setLedgerSupplier(sup)}
                                    className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                                    title="Supplier Statement & Ledger"
                                  >
                                    <BookOpen className="h-3.5 w-3.5" />
                                    <span>Ledger</span>
                                  </button>
                                )}
                                <Can permission="purchasing.manage">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPaymentModalState({ isOpen: true, supplier: sup })
                                    }
                                    className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                                  >
                                    <Banknote className="h-3.5 w-3.5" />
                                    <span>Pay</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setReturnModalState({ isOpen: true, supplier: sup })
                                    }
                                    className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                                    title="Return to Supplier (Debit Note)"
                                  >
                                    <PackageMinus className="h-3.5 w-3.5" />
                                    <span>Return</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openEditSupplier(sup)}
                                    aria-label={`Edit ${sup.name}`}
                                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                                  >
                                    <Edit2 className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDeleteTarget(sup);
                                      setDeleteError(null);
                                    }}
                                    aria-label={`Delete ${sup.name}`}
                                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </Can>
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
                  {suppliers.map((sup) => {
                    const hasPayable = parseMoney(sup.total_payable_balance).gt(0);
                    return (
                      <div key={sup.public_id} className="p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-bold text-slate-900">{sup.name}</p>
                            <p className="text-xs text-slate-500">
                              {sup.contact_person || 'No contact'} • {sup.phone || 'No phone'}
                            </p>
                          </div>
                          <div className="text-right">
                            <span
                              className={`text-sm font-black ${
                                hasPayable ? 'text-amber-700' : 'text-emerald-700'
                              }`}
                            >
                              {formatLKR(sup.total_payable_balance)}
                            </span>
                            {parseMoney(sup.advance_credit_balance).gt(0) && (
                              <span className="block text-[10px] font-bold text-indigo-700">
                                Adv: {formatLKR(sup.advance_credit_balance)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2 pt-1">
                          {canViewAPFinancials && (
                            <button
                              type="button"
                              onClick={() => setLedgerSupplier(sup)}
                              className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700"
                            >
                              <BookOpen className="h-4 w-4" />
                              <span>Ledger</span>
                            </button>
                          )}
                          <Can permission="purchasing.manage">
                            <button
                              type="button"
                              onClick={() =>
                                setPaymentModalState({ isOpen: true, supplier: sup })
                              }
                              className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white"
                            >
                              <Banknote className="h-4 w-4" />
                              <span>Pay</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setReturnModalState({ isOpen: true, supplier: sup })
                              }
                              className="min-h-[44px] inline-flex items-center justify-center gap-1 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800"
                            >
                              <PackageMinus className="h-4 w-4" />
                              <span>Return</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditSupplier(sup)}
                              className="min-h-[44px] inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                            >
                              <Edit2 className="h-4 w-4" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteTarget(sup);
                                setDeleteError(null);
                              }}
                              className="min-h-[44px] inline-flex items-center justify-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700"
                            >
                              <Trash2 className="h-4 w-4" />
                              <span>Delete</span>
                            </button>
                          </Can>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
              <span>
                Showing <span className="font-semibold text-slate-800">{suppliers.length}</span> of{' '}
                <span className="font-semibold text-slate-800">{supTotal}</span> suppliers (Page{' '}
                {supPage})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!supHasPrev || suppliersQuery.isLoading}
                  onClick={() => setSupPage((p) => Math.max(1, p - 1))}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!supHasNext || suppliersQuery.isLoading}
                  onClick={() => setSupPage((p) => p + 1)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: GRNs                                                           */}
      {/* ===================================================================== */}
      {activeTab === 'grns' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-3">
            <AsyncSearchableSelect<Supplier>
              ariaLabel="Filter GRNs by supplier"
              value={grnSupplierUuid}
              onChange={(nextUuid) => {
                setGrnSupplierUuid(nextUuid);
                setGrnPage(1);
              }}
              fetchPage={({ page: p, pageSize, search }) =>
                getSuppliers({ page: p, page_size: pageSize, search: search || undefined })
              }
              queryKeyPrefix={['suppliers', 'async-select']}
              getOptionValue={(s) => s.public_id}
              getOptionLabel={(s) => s.name}
              getOptionSublabel={(s) => s.phone || s.contact_person || undefined}
              allowClear
              placeholder="All Suppliers"
              clearLabel="All Suppliers"
              searchPlaceholder="Search suppliers..."
            />

            <input
              type="date"
              aria-label="GRN date from"
              value={grnDateFrom}
              onChange={(e) => {
                setGrnDateFrom(e.target.value);
                setGrnPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
            <input
              type="date"
              aria-label="GRN date to"
              value={grnDateTo}
              onChange={(e) => {
                setGrnDateTo(e.target.value);
                setGrnPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            {grnsQuery.isLoading && grns.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">Loading GRNs...</div>
            ) : grns.length === 0 ? (
              <div className="py-12 text-center text-slate-400">
                <PackageCheck className="h-8 w-8 mx-auto text-slate-300 stroke-[1.5]" />
                <p className="mt-2 text-sm font-semibold text-slate-700">No GRNs recorded</p>
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs divide-y divide-slate-100">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="py-3 pl-4 pr-3">GRN #</th>
                        <th className="py-3 px-3">Supplier</th>
                        <th className="py-3 px-3">Supplier Inv #</th>
                        <th className="py-3 px-3">Date</th>
                        <th className="py-3 px-3 text-center">Method</th>
                        <th className="py-3 px-3 text-right">Total</th>
                        <th className="py-3 px-3 text-right">Paid</th>
                        <th className="py-3 px-3 text-right">Credit</th>
                        <th className="py-3 pr-4 pl-3 text-right">Items</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium">
                      {grns.map((grn) => (
                        <tr key={grn.public_id} className="hover:bg-slate-50/70">
                          <td className="py-3 pl-4 pr-3 font-mono font-bold text-indigo-700">
                            {grn.grn_number}
                          </td>
                          <td className="py-3 px-3 font-bold text-slate-900">
                            {grn.supplier_name}
                          </td>
                          <td className="py-3 px-3 text-slate-500">
                            {grn.supplier_invoice_number || '—'}
                          </td>
                          <td className="py-3 px-3 text-slate-600">{grn.received_date}</td>
                          <td className="py-3 px-3 text-center">
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                              {grn.payment_method}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right font-bold text-slate-900">
                            {formatLKR(grn.total_amount)}
                          </td>
                          <td className="py-3 px-3 text-right text-emerald-700 font-semibold">
                            {formatLKR(grn.amount_paid)}
                          </td>
                          <td className="py-3 px-3 text-right text-amber-700 font-semibold">
                            {formatLKR(grn.credit_amount)}
                          </td>
                          <td className="py-3 pr-4 pl-3 text-right">
                            <button
                              type="button"
                              onClick={() => setSelectedGrnPublicId(grn.public_id)}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>View</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="md:hidden divide-y divide-slate-100">
                  {grns.map((grn) => (
                    <div key={grn.public_id} className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-mono font-bold text-indigo-700">
                            {grn.grn_number}
                          </p>
                          <p className="text-xs font-bold text-slate-800">{grn.supplier_name}</p>
                        </div>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                          {grn.payment_method}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs text-slate-500">
                        <span>{grn.received_date}</span>
                        <span>Inv: {grn.supplier_invoice_number || '—'}</span>
                      </div>
                      <div className="flex items-center justify-between pt-1">
                        <div>
                          <span className="text-base font-black text-slate-900">
                            {formatLKR(grn.total_amount)}
                          </span>
                          <span className="block text-[11px] text-amber-700 font-semibold">
                            Credit: {formatLKR(grn.credit_amount)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedGrnPublicId(grn.public_id)}
                          className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-50 px-4 py-2 text-xs font-bold text-indigo-700"
                        >
                          <Eye className="h-4 w-4" />
                          <span>View Items</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
              <span>
                Showing <span className="font-semibold text-slate-800">{grns.length}</span> of{' '}
                <span className="font-semibold text-slate-800">{grnTotal}</span> GRNs (Page{' '}
                {grnPage})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!grnHasPrev || grnsQuery.isLoading}
                  onClick={() => setGrnPage((p) => Math.max(1, p - 1))}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!grnHasNext || grnsQuery.isLoading}
                  onClick={() => setGrnPage((p) => p + 1)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 3: SUPPLIER PAYMENTS                                              */}
      {/* ===================================================================== */}
      {activeTab === 'payments' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-3">
            <AsyncSearchableSelect<Supplier>
              ariaLabel="Filter payments by supplier"
              value={paySupplierUuid}
              onChange={(nextUuid) => {
                setPaySupplierUuid(nextUuid);
                setPayPage(1);
              }}
              fetchPage={({ page: p, pageSize, search }) =>
                getSuppliers({ page: p, page_size: pageSize, search: search || undefined })
              }
              queryKeyPrefix={['suppliers', 'async-select']}
              getOptionValue={(s) => s.public_id}
              getOptionLabel={(s) => s.name}
              getOptionSublabel={(s) => s.phone || s.contact_person || undefined}
              allowClear
              placeholder="All Suppliers"
              clearLabel="All Suppliers"
              searchPlaceholder="Search suppliers..."
            />

            <input
              type="date"
              aria-label="Payment date from"
              value={payDateFrom}
              onChange={(e) => {
                setPayDateFrom(e.target.value);
                setPayPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
            <input
              type="date"
              aria-label="Payment date to"
              value={payDateTo}
              onChange={(e) => {
                setPayDateTo(e.target.value);
                setPayPage(1);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            {paymentsQuery.isLoading && payments.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">Loading payments...</div>
            ) : payments.length === 0 ? (
              <div className="py-12 text-center text-slate-400">
                <Banknote className="h-8 w-8 mx-auto text-slate-300 stroke-[1.5]" />
                <p className="mt-2 text-sm font-semibold text-slate-700">
                  No supplier payments found
                </p>
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs divide-y divide-slate-100">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="py-3 pl-4 pr-3">Voucher # / Date</th>
                        <th className="py-3 px-3">Supplier</th>
                        <th className="py-3 px-3 text-right">Amount Paid</th>
                        <th className="py-3 px-3 text-center">Method / Cheque</th>
                        <th className="py-3 px-3 text-center">Status</th>
                        <th className="py-3 px-3">Allocations / Paid By</th>
                        <th className="py-3 pr-4 pl-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium">
                      {payments.map((pay) => {
                        const isReversed = pay.status === 'REVERSED';
                        const hasAdvance = parseMoney(pay.advance_amount).gt(0);
                        return (
                          <tr
                            key={pay.public_id}
                            className={`hover:bg-slate-50/70 ${isReversed ? 'opacity-65 bg-red-50/20' : ''}`}
                          >
                            <td className="py-3 pl-4 pr-3 whitespace-nowrap">
                              <div className="font-mono font-bold text-indigo-700">
                                {pay.voucher_number || '—'}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {pay.payment_date || new Date(pay.created_at).toLocaleDateString()}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-bold text-slate-900">
                              {pay.supplier_name}
                            </td>
                            <td className="py-3 px-3 text-right whitespace-nowrap">
                              <div
                                className={`font-bold ${
                                  isReversed ? 'line-through text-slate-400' : 'text-emerald-700'
                                }`}
                              >
                                {formatLKR(pay.amount_paid)}
                              </div>
                              {hasAdvance && (
                                <div className="text-[10px] font-bold text-indigo-700">
                                  Adv: {formatLKR(pay.advance_amount)}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3 text-center">
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                                {pay.payment_method}
                              </span>
                              {pay.reference_number && (
                                <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                                  #{pay.reference_number}
                                </div>
                              )}
                              {pay.cheque_status && (
                                <span className="inline-block mt-0.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                                  Chq: {pay.cheque_status}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-center">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                  isReversed
                                    ? 'border-red-200 bg-red-50 text-red-700'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                }`}
                              >
                                {pay.status || 'POSTED'}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-slate-600">
                              <div className="text-[11px]">
                                {pay.allocations && pay.allocations.length > 0
                                  ? pay.allocations
                                      .map((a) => `${a.grn_number}`)
                                      .join(', ')
                                  : 'Unallocated / Advance'}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                by {pay.paid_by_name}
                              </div>
                            </td>
                            <td className="py-3 pr-4 pl-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setPrintableDoc({ kind: 'payment', record: pay })}
                                  className="min-h-[40px] inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                                >
                                  <Printer className="h-3.5 w-3.5" />
                                  <span>Voucher</span>
                                </button>
                                {!isReversed && canReversePayment && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReverseTarget(pay);
                                      setReverseReason('');
                                      setReverseError(null);
                                    }}
                                    className="min-h-[40px] inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 cursor-pointer"
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    <span>Reverse</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="md:hidden divide-y divide-slate-100">
                  {payments.map((pay) => {
                    const isReversed = pay.status === 'REVERSED';
                    return (
                      <div key={pay.public_id} className="p-4 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-mono font-bold text-indigo-700">
                              {pay.voucher_number || 'Payment'}
                            </p>
                            <p className="text-sm font-bold text-slate-900">{pay.supplier_name}</p>
                            <p className="text-slate-500">
                              {pay.payment_date || new Date(pay.created_at).toLocaleDateString()}
                            </p>
                          </div>
                          <div className="text-right">
                            <span
                              className={`text-base font-black ${
                                isReversed ? 'line-through text-slate-400' : 'text-emerald-700'
                              }`}
                            >
                              {formatLKR(pay.amount_paid)}
                            </span>
                            <span
                              className={`block text-[10px] font-bold ${
                                isReversed ? 'text-red-600' : 'text-emerald-700'
                              }`}
                            >
                              {pay.status || 'POSTED'}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between text-slate-600">
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold">
                            {pay.payment_method}
                          </span>
                          <span>
                            Ref: {pay.reference_number || '—'} • By {pay.paid_by_name}
                          </span>
                        </div>
                        {pay.notes && <p className="text-slate-500">{pay.notes}</p>}
                        <div className="flex gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setPrintableDoc({ kind: 'payment', record: pay })}
                            className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700"
                          >
                            <Printer className="h-4 w-4" />
                            <span>Print Voucher</span>
                          </button>
                          {!isReversed && canReversePayment && (
                            <button
                              type="button"
                              onClick={() => {
                                setReverseTarget(pay);
                                setReverseReason('');
                                setReverseError(null);
                              }}
                              className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 text-xs font-bold text-red-700"
                            >
                              <RotateCcw className="h-4 w-4" />
                              <span>Reverse</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
              <span>
                Showing <span className="font-semibold text-slate-800">{payments.length}</span> of{' '}
                <span className="font-semibold text-slate-800">{payTotal}</span> payments (Page{' '}
                {payPage})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!payHasPrev || paymentsQuery.isLoading}
                  onClick={() => setPayPage((p) => Math.max(1, p - 1))}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!payHasNext || paymentsQuery.isLoading}
                  onClick={() => setPayPage((p) => p + 1)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 4: SUPPLIER RETURNS (DEBIT NOTES)                                 */}
      {/* ===================================================================== */}
      {activeTab === 'returns' && (
        <SupplierReturnsTab
          onOpenNewReturn={() => setReturnModalState({ isOpen: true, supplier: null })}
          onPrintDebitNote={(ret) => setPrintableDoc({ kind: 'return', record: ret })}
        />
      )}

      {/* ===================================================================== */}
      {/* TAB 5: PAYABLES AGING & OUTGOING CHEQUES                              */}
      {/* ===================================================================== */}
      {activeTab === 'aging' && canViewAPFinancials && (
        <PayablesAgingTab
          shopName={shop?.name}
          onOpenLedger={(sup) => setLedgerSupplier(sup)}
          onRecordPayment={(sup) => setPaymentModalState({ isOpen: true, supplier: sup })}
        />
      )}

      {/* ===================================================================== */}
      {/* MODALS                                                                */}
      {/* ===================================================================== */}
      {/* Add / Edit Supplier Modal */}
      {isSupplierModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                {editingSupplier ? `Edit ${editingSupplier.name}` : 'Add New Supplier'}
              </h2>
              <button
                type="button"
                onClick={() => setIsSupplierModalOpen(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {supplierFormError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{supplierFormError}</span>
              </div>
            )}

            <form onSubmit={handleSupplierSubmit} className="space-y-3 text-xs font-medium">
              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Supplier Name *
                </label>
                <input
                  type="text"
                  required
                  value={supplierForm.name}
                  onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Contact Person
                </label>
                <input
                  type="text"
                  value={supplierForm.contact_person}
                  onChange={(e) =>
                    setSupplierForm({ ...supplierForm, contact_person: e.target.value })
                  }
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Phone
                  </label>
                  <input
                    type="text"
                    value={supplierForm.phone}
                    onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    value={supplierForm.email}
                    onChange={(e) => setSupplierForm({ ...supplierForm, email: e.target.value })}
                    className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-700 font-bold uppercase tracking-wider mb-1">
                  Address
                </label>
                <input
                  type="text"
                  value={supplierForm.address}
                  onChange={(e) => setSupplierForm({ ...supplierForm, address: e.target.value })}
                  className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsSupplierModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saveSupplierMutation.isPending}
                  className="min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {saveSupplierMutation.isPending ? 'Saving...' : 'Save Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Soft Delete Supplier Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <h2 className="text-base font-bold text-slate-900">
              Delete Supplier {deleteTarget.name}?
            </h2>
            <p className="text-xs text-slate-600">
              Suppliers with an outstanding payable balance cannot be deleted.
            </p>
            {deleteError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteSupplierMutation.isPending}
                onClick={() => deleteSupplierMutation.mutate(deleteTarget.public_id)}
                className="min-h-[44px] rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {deleteSupplierMutation.isPending ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* GRN Detail Modal */}
      {selectedGrnPublicId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-xl rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 max-h-[90vh] flex flex-col space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                GRN Details {grnDetailQuery.data ? `— ${grnDetailQuery.data.grn_number}` : ''}
              </h2>
              <button
                type="button"
                onClick={() => setSelectedGrnPublicId(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {grnDetailQuery.isLoading ? (
              <div className="py-10 text-center text-xs text-slate-500">Loading GRN items...</div>
            ) : grnDetailQuery.isError || !grnDetailQuery.data ? (
              <div className="text-xs text-red-600">Failed to load GRN details.</div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div>
                    <span className="text-slate-500 block">Supplier</span>
                    <span className="font-bold text-slate-900">
                      {grnDetailQuery.data.supplier_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Received Date</span>
                    <span className="font-bold text-slate-900">
                      {grnDetailQuery.data.received_date}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Supplier Invoice #</span>
                    <span className="font-semibold text-slate-800">
                      {grnDetailQuery.data.supplier_invoice_number || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Received By</span>
                    <span className="font-semibold text-slate-800">
                      {grnDetailQuery.data.received_by_name}
                    </span>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                  {grnDetailQuery.data.items.map((item) => (
                    <div key={item.public_id} className="flex items-center justify-between p-3">
                      <div>
                        <p className="font-bold text-slate-900">{item.product_name}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatQuantityFixed(item.quantity)} x {formatLKR(item.unit_cost)}
                        </p>
                      </div>
                      <span className="font-bold text-slate-900">
                        {formatLKR(item.line_total)}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="space-y-1 border-t border-slate-200 pt-3">
                  <div className="flex justify-between font-bold text-slate-900 text-sm">
                    <span>Total Amount</span>
                    <span>{formatLKR(grnDetailQuery.data.total_amount)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Amount Paid ({grnDetailQuery.data.payment_method})</span>
                    <span>{formatLKR(grnDetailQuery.data.amount_paid)}</span>
                  </div>
                  <div className="flex justify-between text-amber-700 font-semibold">
                    <span>Credit Added to Payable</span>
                    <span>{formatLKR(grnDetailQuery.data.credit_amount)}</span>
                  </div>
                </div>

                {grnDetailQuery.data.notes && (
                  <p className="rounded-lg bg-slate-50 p-2.5 text-slate-600">
                    Notes: {grnDetailQuery.data.notes}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* New GRN Modal */}
      <NewGRNModal
        isOpen={isNewGrnOpen}
        onClose={() => setIsNewGrnOpen(false)}
        onSuccess={(grnNumber) => showToast(`GRN ${grnNumber} recorded and stock updated.`)}
      />

      {/* Supplier Payment Modal */}
      <SupplierPaymentModal
        key={paymentModalState.supplier?.public_id ?? (paymentModalState.isOpen ? 'open' : 'closed')}
        isOpen={paymentModalState.isOpen}
        initialSupplier={paymentModalState.supplier}
        onClose={() => setPaymentModalState({ isOpen: false, supplier: null })}
        onSuccess={(createdPayment) => {
          showToast(`Payment voucher ${createdPayment.voucher_number} recorded.`);
          setPrintableDoc({ kind: 'payment', record: createdPayment });
        }}
      />

      {/* Supplier Return (Debit Note) Modal */}
      <SupplierReturnModal
        key={returnModalState.supplier?.public_id ?? (returnModalState.isOpen ? 'open-ret' : 'closed-ret')}
        isOpen={returnModalState.isOpen}
        initialSupplier={returnModalState.supplier}
        onClose={() => setReturnModalState({ isOpen: false, supplier: null })}
        onSuccess={(createdReturn) => {
          showToast(`Debit note ${createdReturn.debit_note_number} issued and stock reduced.`);
          setPrintableDoc({ kind: 'return', record: createdReturn });
        }}
      />

      {/* Supplier Statement / Ledger Modal */}
      <SupplierLedgerModal
        supplier={ledgerSupplier}
        onClose={() => setLedgerSupplier(null)}
        onRecordPayment={(sup) => {
          setLedgerSupplier(null);
          setPaymentModalState({ isOpen: true, supplier: sup });
        }}
        onRecordReturn={(sup) => {
          setLedgerSupplier(null);
          setReturnModalState({ isOpen: true, supplier: sup });
        }}
      />

      {/* Reverse Payment Modal */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                Reverse Payment {reverseTarget.voucher_number}?
              </h2>
              <button
                type="button"
                onClick={() => {
                  setReverseTarget(null);
                  setReverseError(null);
                }}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              This posts an immutable reversal ledger entry for{' '}
              <strong>{formatLKR(reverseTarget.amount_paid)}</strong> to{' '}
              <strong>{reverseTarget.supplier_name}</strong> and cancels any pending outgoing PD cheque.
            </p>
            {reverseError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{reverseError}</span>
              </div>
            )}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1">
                Reversal Reason *
              </label>
              <textarea
                rows={2}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="e.g. Incorrect voucher amount entered..."
                className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setReverseTarget(null);
                  setReverseError(null);
                }}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={reverseMutation.isPending}
                onClick={() =>
                  reverseMutation.mutate({
                    publicId: reverseTarget.public_id,
                    reason: reverseReason.trim(),
                  })
                }
                className="min-h-[44px] rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {reverseMutation.isPending ? 'Reversing...' : 'Confirm Reversal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Payment Voucher / Debit Note Modal */}
      <PayablesDocumentReceiptModal
        doc={printableDoc}
        shop={shop}
        onClose={() => setPrintableDoc(null)}
      />

      <BulkImportModal
        isOpen={isImportModalOpen}
        moduleType="suppliers"
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={() => {
          void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
        }}
      />
    </div>
  );
};
