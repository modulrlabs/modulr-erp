import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Banknote,
  ChevronLeft,
  ChevronRight,
  Edit2,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { Can } from '../../components/Can';
import { formatLKR } from '../../lib/money';
import type {
  ExpenseCategory,
  ExpensePaymentMethod,
  StoreExpense,
} from '../../types/erp';
import { ExpenseModal } from './ExpenseModal';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_PAYMENT_METHODS,
  deleteStoreExpense,
  getStoreExpenseSummary,
  getStoreExpenses,
} from './expenses.api';

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getCategoryBadgeClass(cat: ExpenseCategory): string {
  switch (cat) {
    case 'RENT':
      return 'border-purple-200 bg-purple-50 text-purple-700';
    case 'UTILITIES':
      return 'border-sky-200 bg-sky-50 text-sky-700';
    case 'SALARIES':
      return 'border-indigo-200 bg-indigo-50 text-indigo-700';
    case 'TRANSPORT':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'MAINTENANCE':
      return 'border-rose-200 bg-rose-50 text-rose-700';
    case 'PACKAGING':
      return 'border-teal-200 bg-teal-50 text-teal-700';
    case 'MARKETING':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    default:
      return 'border-slate-200 bg-slate-100 text-slate-700';
  }
}

export const ExpensesPage: React.FC = () => {
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [categoryFilter, setCategoryFilter] = useState<ExpenseCategory | ''>('');
  const [paymentFilter, setPaymentFilter] = useState<ExpensePaymentMethod | ''>('');
  const [startDate, setStartDate] = useState(() => {
    const now = new Date();
    return formatLocalDate(new Date(now.getFullYear(), now.getMonth(), 1));
  });
  const [endDate, setEndDate] = useState(() => formatLocalDate(new Date()));
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<StoreExpense | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StoreExpense | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: [
      'expenses',
      'list',
      {
        page,
        category: categoryFilter,
        paymentMethod: paymentFilter,
        startDate,
        endDate,
        search: debouncedSearch,
      },
    ],
    queryFn: () =>
      getStoreExpenses({
        page,
        category: categoryFilter || undefined,
        payment_method: paymentFilter || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        search: debouncedSearch || undefined,
      }),
  });

  const summaryQuery = useQuery({
    queryKey: [
      'expenses',
      'summary',
      {
        category: categoryFilter,
        paymentMethod: paymentFilter,
        startDate,
        endDate,
        search: debouncedSearch,
      },
    ],
    queryFn: () =>
      getStoreExpenseSummary({
        category: categoryFilter || undefined,
        payment_method: paymentFilter || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        search: debouncedSearch || undefined,
      }),
  });

  const deleteMutation = useMutation({
    mutationFn: (publicId: string) => deleteStoreExpense(publicId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      setDeleteTarget(null);
      setDeleteError(null);
    },
    onError: (err: unknown) => {
      if (axios.isAxiosError(err)) {
        const resp = err.response?.data as { detail?: string } | undefined;
        setDeleteError(resp?.detail || 'Failed to delete expense.');
      } else {
        setDeleteError('An unexpected error occurred.');
      }
    },
  });

  const expenses = data?.results ?? [];
  const totalCount = data?.count ?? 0;
  const hasNext = Boolean(data?.next);
  const hasPrevious = Boolean(data?.previous);
  const summary = summaryQuery.data;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Store Operating Expenses
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Track rent, utilities, salaries, transport, and POS cash drawer payouts
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void refetch();
              void summaryQuery.refetch();
            }}
            disabled={isFetching}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <Can permission="expenses.manage">
            <button
              type="button"
              onClick={() => {
                setEditingExpense(null);
                setIsModalOpen(true);
              }}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Add Expense</span>
            </button>
          </Can>
        </div>
      </div>

      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-rose-200 bg-gradient-to-br from-rose-50/70 to-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-rose-700">
            <span className="text-[11px] font-bold uppercase tracking-wider">
              Total Operating Expenses
            </span>
            <Receipt className="h-4 w-4" />
          </div>
          <p className="mt-2 text-2xl font-black text-slate-900">
            {formatLKR(summary?.total_expenses ?? '0.00')}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {summary?.expense_count ?? 0} expense entries in period
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[11px] font-bold uppercase tracking-wider">
              Top Expense Category
            </span>
            <Tag className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-lg font-black text-slate-900 truncate">
            {summary?.top_category?.category_display || '—'}
          </p>
          <p className="mt-1 text-xs font-bold text-indigo-700">
            {summary?.top_category ? formatLKR(summary.top_category.total) : 'Rs. 0.00'}
          </p>
        </div>

        <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 shadow-sm">
          <div className="flex items-center justify-between text-amber-800">
            <span className="text-[11px] font-bold uppercase tracking-wider">
              Cash Drawer Payouts
            </span>
            <Banknote className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-black text-amber-900">
            {formatLKR(summary?.cash_drawer_payouts ?? '0.00')}
          </p>
          <p className="mt-1 text-[11px] text-amber-700">
            Deducted from linked POS register shifts
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="relative lg:col-span-2">
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">
            <Search className="h-4 w-4" />
          </div>
          <input
            type="text"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(1);
            }}
            placeholder="Search title or reference #..."
            className="block w-full min-h-[44px] rounded-lg border border-slate-300 pl-10 pr-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
          />
        </div>

        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value as ExpenseCategory | '');
            setPage(1);
          }}
          className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-700 bg-white focus:border-indigo-600 focus:outline-none"
        >
          <option value="">All Categories</option>
          {EXPENSE_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by payment method"
          value={paymentFilter}
          onChange={(e) => {
            setPaymentFilter(e.target.value as ExpensePaymentMethod | '');
            setPage(1);
          }}
          className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-700 bg-white focus:border-indigo-600 focus:outline-none"
        >
          <option value="">All Payment Methods</option>
          {EXPENSE_PAYMENT_METHODS.map((pm) => (
            <option key={pm.value} value={pm.value}>
              {pm.label}
            </option>
          ))}
        </select>

        <input
          type="date"
          aria-label="Start date"
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            setPage(1);
          }}
          className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
        />

        <input
          type="date"
          aria-label="End date"
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
            setPage(1);
          }}
          className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
        />
      </div>

      {isError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm font-medium text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Failed to load store expenses. Please try again.</span>
        </div>
      )}

      {/* Results Container */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {isLoading && expenses.length === 0 ? (
          <div className="py-12 flex flex-col items-center gap-2 text-slate-400">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
            <span className="text-xs">Loading expenses...</span>
          </div>
        ) : expenses.length === 0 ? (
          <div className="py-12 text-center text-slate-400">
            <Receipt className="h-8 w-8 mx-auto text-slate-300 stroke-[1.5]" />
            <p className="mt-2 text-sm font-semibold text-slate-700">No expenses recorded</p>
            <p className="text-xs text-slate-400">
              Adjust your date filters or click Add Expense to log store costs
            </p>
          </div>
        ) : (
          <>
            {/* Tablet / Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs divide-y divide-slate-100">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="py-3 pl-4 pr-3">Date</th>
                    <th className="py-3 px-3">Category</th>
                    <th className="py-3 px-3">Title &amp; Reference</th>
                    <th className="py-3 px-3">Payment</th>
                    <th className="py-3 px-3">Recorded By</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <Can permission="expenses.manage">
                      <th className="py-3 pr-4 pl-3 text-right">Actions</th>
                    </Can>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {expenses.map((exp) => (
                    <tr key={exp.public_id} className="hover:bg-slate-50/70">
                      <td className="py-3 pl-4 pr-3 text-slate-600 whitespace-nowrap">
                        {exp.expense_date}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${getCategoryBadgeClass(
                            exp.category
                          )}`}
                        >
                          {exp.category_display}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-slate-900">{exp.title}</div>
                        <div className="text-[11px] text-slate-500">
                          {exp.reference_no ? `Ref: ${exp.reference_no}` : ''}
                          {exp.shift_counter_name ? (
                            <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                              Till: {exp.shift_counter_name}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-600">
                        {exp.payment_method_display}
                      </td>
                      <td className="py-3 px-3 text-slate-600">{exp.recorded_by_name}</td>
                      <td className="py-3 px-3 text-right font-bold text-rose-700">
                        {formatLKR(exp.amount)}
                      </td>
                      <Can permission="expenses.manage">
                        <td className="py-3 pr-4 pl-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingExpense(exp);
                                setIsModalOpen(true);
                              }}
                              aria-label={`Edit ${exp.title}`}
                              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 cursor-pointer"
                            >
                              <Edit2 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteTarget(exp);
                                setDeleteError(null);
                              }}
                              aria-label={`Delete ${exp.title}`}
                              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </Can>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {expenses.map((exp) => (
                <div key={exp.public_id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${getCategoryBadgeClass(
                          exp.category
                        )}`}
                      >
                        {exp.category_display}
                      </span>
                      <p className="text-sm font-bold text-slate-900">{exp.title}</p>
                      <p className="text-xs text-slate-500">
                        {exp.expense_date} • {exp.payment_method_display}
                      </p>
                    </div>
                    <span className="text-sm font-black text-rose-700 shrink-0">
                      {formatLKR(exp.amount)}
                    </span>
                  </div>

                  <Can permission="expenses.manage">
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingExpense(exp);
                          setIsModalOpen(true);
                        }}
                        className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(exp);
                          setDeleteError(null);
                        }}
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </Can>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
          <span>
            Showing <span className="font-semibold text-slate-800">{expenses.length}</span> of{' '}
            <span className="font-semibold text-slate-800">{totalCount}</span> expenses (Page{' '}
            {page})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrevious || isLoading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNext || isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Add / Edit Modal */}
      <ExpenseModal
        key={editingExpense?.public_id || (isModalOpen ? 'new-expense' : 'closed-expense')}
        isOpen={isModalOpen}
        editingExpense={editingExpense}
        onClose={() => {
          setIsModalOpen(false);
          setEditingExpense(null);
        }}
      />

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Delete Expense?</h2>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Archive expense <span className="font-bold text-slate-900">{deleteTarget.title}</span> (
              {formatLKR(deleteTarget.amount)})? This removes it from active profit and drawer
              totals.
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
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.public_id)}
                className="min-h-[44px] rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {deleteMutation.isPending ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
