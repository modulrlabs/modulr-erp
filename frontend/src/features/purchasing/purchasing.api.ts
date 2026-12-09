import { apiClient } from '../../api/client';
import type {
  CreateGRNPayload,
  CreateSupplierPayload,
  CreateSupplierPaymentPayload,
  CreateSupplierReturnPayload,
  GRN,
  PaginatedResponse,
  PayablesAgingReport,
  Supplier,
  SupplierLedgerEntry,
  SupplierLedgerEntryType,
  SupplierLedgerResponse,
  SupplierPayment,
  SupplierPaymentMethod,
  SupplierPaymentStatus,
  SupplierReturn,
  UpdateSupplierPayload,
} from '../../types/erp';

export interface SupplierQueryParams {
  page?: number;
  page_size?: number;
  search?: string;
  has_payable?: boolean;
  ordering?: string;
}

export interface GRNQueryParams {
  page?: number;
  page_size?: number;
  supplier?: string; // supplier public_id UUID
  date_from?: string;
  date_to?: string;
  search?: string;
  ordering?: string;
}

export interface SupplierPaymentQueryParams {
  page?: number;
  page_size?: number;
  supplier?: string; // supplier public_id UUID
  status?: SupplierPaymentStatus | '';
  payment_method?: SupplierPaymentMethod | '';
  date_from?: string;
  date_to?: string;
  search?: string;
  ordering?: string;
}

export interface SupplierReturnQueryParams {
  page?: number;
  page_size?: number;
  supplier?: string;
  grn?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
}

export interface SupplierLedgerQueryParams {
  page?: number;
  page_size?: number;
  supplier?: string;
  entry_type?: SupplierLedgerEntryType | '';
  date_from?: string;
  date_to?: string;
}

export async function getSuppliers(
  params: SupplierQueryParams = {}
): Promise<PaginatedResponse<Supplier>> {
  const cleanParams: Record<string, string | number | boolean> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.search?.trim()) cleanParams.search = params.search.trim();
  if (params.has_payable !== undefined) cleanParams.has_payable = params.has_payable;
  if (params.ordering) cleanParams.ordering = params.ordering;

  const response = await apiClient.get<PaginatedResponse<Supplier>>('/purchasing/suppliers/', {
    params: cleanParams,
  });
  return response.data;
}

export async function createSupplier(payload: CreateSupplierPayload): Promise<Supplier> {
  const response = await apiClient.post<Supplier>('/purchasing/suppliers/', payload);
  return response.data;
}

export async function updateSupplier(
  publicId: string,
  payload: UpdateSupplierPayload
): Promise<Supplier> {
  const response = await apiClient.patch<Supplier>(
    `/purchasing/suppliers/${publicId}/`,
    payload
  );
  return response.data;
}

export async function deleteSupplier(publicId: string): Promise<void> {
  await apiClient.delete(`/purchasing/suppliers/${publicId}/`);
}

export async function getGRNs(
  params: GRNQueryParams = {}
): Promise<PaginatedResponse<GRN>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.supplier) cleanParams.supplier = params.supplier;
  if (params.date_from) cleanParams.date_from = params.date_from;
  if (params.date_to) cleanParams.date_to = params.date_to;
  if (params.search?.trim()) cleanParams.search = params.search.trim();
  if (params.ordering) cleanParams.ordering = params.ordering;

  const response = await apiClient.get<PaginatedResponse<GRN>>('/purchasing/grns/', {
    params: cleanParams,
  });
  return response.data;
}

export async function getGRNDetail(publicId: string): Promise<GRN> {
  const response = await apiClient.get<GRN>(`/purchasing/grns/${publicId}/`);
  return response.data;
}

export async function createGRN(payload: CreateGRNPayload): Promise<GRN> {
  const response = await apiClient.post<GRN>('/purchasing/grns/', payload);
  return response.data;
}

export async function getSupplierPayments(
  params: SupplierPaymentQueryParams = {}
): Promise<PaginatedResponse<SupplierPayment>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.supplier) cleanParams.supplier = params.supplier;
  if (params.status) cleanParams.status = params.status;
  if (params.payment_method) cleanParams.payment_method = params.payment_method;
  if (params.date_from) cleanParams.date_from = params.date_from;
  if (params.date_to) cleanParams.date_to = params.date_to;
  if (params.search?.trim()) cleanParams.search = params.search.trim();
  if (params.ordering) cleanParams.ordering = params.ordering;

  const response = await apiClient.get<PaginatedResponse<SupplierPayment>>(
    '/purchasing/payments/',
    { params: cleanParams }
  );
  return response.data;
}

export async function createSupplierPayment(
  payload: CreateSupplierPaymentPayload
): Promise<SupplierPayment> {
  const response = await apiClient.post<SupplierPayment>('/purchasing/payments/', payload);
  return response.data;
}

export async function reverseSupplierPayment(
  publicId: string,
  reason: string
): Promise<SupplierPayment> {
  const response = await apiClient.post<SupplierPayment>(
    `/purchasing/payments/${publicId}/reverse/`,
    { reason }
  );
  return response.data;
}

export async function getSupplierLedger(
  publicId: string,
  params?: { date_from?: string; date_to?: string }
): Promise<SupplierLedgerResponse> {
  const cleanParams: Record<string, string> = {};
  if (params?.date_from) cleanParams.date_from = params.date_from;
  if (params?.date_to) cleanParams.date_to = params.date_to;
  const response = await apiClient.get<SupplierLedgerResponse>(
    `/purchasing/suppliers/${publicId}/ledger/`,
    { params: cleanParams }
  );
  return response.data;
}

export async function getSupplierReturns(
  params: SupplierReturnQueryParams = {}
): Promise<PaginatedResponse<SupplierReturn>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.supplier) cleanParams.supplier = params.supplier;
  if (params.grn) cleanParams.grn = params.grn;
  if (params.date_from) cleanParams.date_from = params.date_from;
  if (params.date_to) cleanParams.date_to = params.date_to;
  if (params.search?.trim()) cleanParams.search = params.search.trim();

  const response = await apiClient.get<PaginatedResponse<SupplierReturn>>(
    '/purchasing/returns/',
    { params: cleanParams }
  );
  return response.data;
}

export async function createSupplierReturn(
  payload: CreateSupplierReturnPayload
): Promise<SupplierReturn> {
  const response = await apiClient.post<SupplierReturn>('/purchasing/returns/', payload);
  return response.data;
}

export async function getSupplierLedgerEntries(
  params: SupplierLedgerQueryParams = {}
): Promise<PaginatedResponse<SupplierLedgerEntry>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.supplier) cleanParams.supplier = params.supplier;
  if (params.entry_type) cleanParams.entry_type = params.entry_type;
  if (params.date_from) cleanParams.date_from = params.date_from;
  if (params.date_to) cleanParams.date_to = params.date_to;

  const response = await apiClient.get<PaginatedResponse<SupplierLedgerEntry>>(
    '/purchasing/ledger/',
    { params: cleanParams }
  );
  return response.data;
}

export async function getPayablesAgingReport(): Promise<PayablesAgingReport> {
  const response = await apiClient.get<PayablesAgingReport>(
    '/purchasing/reports/payables-aging/'
  );
  return response.data;
}
