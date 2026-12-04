import { apiClient } from '../../api/client';
import type {
  ExpenseCategory,
  ExpensePaymentMethod,
  PaginatedResponse,
  StoreExpense,
  StoreExpensePayload,
  StoreExpenseSummary,
} from '../../types/erp';

export const EXPENSE_CATEGORIES: { value: ExpenseCategory; label: string }[] = [
  { value: 'RENT', label: 'Shop Rent' },
  { value: 'UTILITIES', label: 'Electricity, Water & Internet' },
  { value: 'SALARIES', label: 'Staff Salaries & Wages' },
  { value: 'TRANSPORT', label: 'Delivery & Transport' },
  { value: 'MAINTENANCE', label: 'Repairs & Maintenance' },
  { value: 'PACKAGING', label: 'Packaging & Store Supplies' },
  { value: 'MARKETING', label: 'Marketing & Promotions' },
  { value: 'OTHER', label: 'Other Operating Expense' },
];

export const EXPENSE_PAYMENT_METHODS: { value: ExpensePaymentMethod; label: string }[] = [
  { value: 'CASH', label: 'Cash / Drawer' },
  { value: 'BANK', label: 'Bank Transfer / Card' },
  { value: 'CHEQUE', label: 'Cheque' },
];

export interface StoreExpenseQueryParams {
  page?: number;
  page_size?: number;
  category?: ExpenseCategory | '';
  payment_method?: ExpensePaymentMethod | '';
  start_date?: string;
  end_date?: string;
  search?: string;
}

function buildCleanExpenseParams(params: StoreExpenseQueryParams) {
  const clean: Record<string, string | number> = {};
  if (params.page) clean.page = params.page;
  if (params.page_size) clean.page_size = params.page_size;
  if (params.category) clean.category = params.category;
  if (params.payment_method) clean.payment_method = params.payment_method;
  if (params.start_date) clean.start_date = params.start_date;
  if (params.end_date) clean.end_date = params.end_date;
  if (params.search?.trim()) clean.search = params.search.trim();
  return clean;
}

export async function getStoreExpenses(
  params: StoreExpenseQueryParams = {}
): Promise<PaginatedResponse<StoreExpense>> {
  const response = await apiClient.get<PaginatedResponse<StoreExpense>>('/sales/expenses/', {
    params: buildCleanExpenseParams(params),
  });
  return response.data;
}

export async function getStoreExpenseSummary(
  params: Omit<StoreExpenseQueryParams, 'page' | 'page_size'> = {}
): Promise<StoreExpenseSummary> {
  const response = await apiClient.get<StoreExpenseSummary>('/sales/expenses/summary/', {
    params: buildCleanExpenseParams(params),
  });
  return response.data;
}

export async function createStoreExpense(payload: StoreExpensePayload): Promise<StoreExpense> {
  const response = await apiClient.post<StoreExpense>('/sales/expenses/', payload);
  return response.data;
}

export async function updateStoreExpense(
  publicId: string,
  payload: Partial<StoreExpensePayload>
): Promise<StoreExpense> {
  const response = await apiClient.patch<StoreExpense>(`/sales/expenses/${publicId}/`, payload);
  return response.data;
}

export async function deleteStoreExpense(publicId: string): Promise<void> {
  await apiClient.delete(`/sales/expenses/${publicId}/`);
}
