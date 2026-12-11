import { apiClient } from './client';
import type {
  BankDetailsStatusResponse,
  BillingCycle,
  BillingPaymentStatus,
  BillingPlansConfigResponse,
  BillingQuoteResponse,
  OwnerReferralSummaryResponse,
  PlanTier,
  PlatformRevenueResponse,
  SubscriptionInvoiceRecord,
  SubscriptionPaymentCreateResponse,
  SubscriptionPaymentRecord,
} from '../types/erp';

export async function getBillingPlans(): Promise<BillingPlansConfigResponse> {
  const response = await apiClient.get<BillingPlansConfigResponse>('/billing/plans/');
  return response.data;
}

export async function getBankDetails(): Promise<BankDetailsStatusResponse> {
  const response = await apiClient.get<BankDetailsStatusResponse>('/billing/bank-details/');
  return response.data;
}

export async function getBillingQuote(payload: {
  plan_code: Exclude<PlanTier, 'TRIAL'>;
  billing_period: BillingCycle;
  coupon_code?: string;
}): Promise<BillingQuoteResponse> {
  const response = await apiClient.post<BillingQuoteResponse>('/billing/quote/', payload);
  return response.data;
}

export async function getOwnerPayments(): Promise<SubscriptionPaymentRecord[]> {
  const response = await apiClient.get<{ results: SubscriptionPaymentRecord[] }>('/billing/payments/');
  return response.data.results;
}

export async function createOwnerPayment(payload: {
  plan_code: Exclude<PlanTier, 'TRIAL'>;
  billing_period: BillingCycle;
  method?: 'BANK_TRANSFER' | 'PAYHERE';
  coupon_code?: string;
  bank_reference?: string;
  slip_image?: File | null;
}): Promise<SubscriptionPaymentCreateResponse> {
  const formData = new FormData();
  formData.append('plan_code', payload.plan_code);
  formData.append('billing_period', payload.billing_period);
  formData.append('method', payload.method ?? 'BANK_TRANSFER');
  if (payload.coupon_code?.trim()) {
    formData.append('coupon_code', payload.coupon_code.trim().toUpperCase());
  }
  if (payload.bank_reference?.trim()) {
    formData.append('bank_reference', payload.bank_reference.trim());
  }
  if (payload.slip_image) {
    formData.append('slip_image', payload.slip_image);
  }

  const response = await apiClient.post<SubscriptionPaymentCreateResponse>(
    '/billing/payments/',
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return response.data;
}

export async function attachOwnerPaymentSlip(
  paymentPublicId: string,
  payload: { bank_reference?: string; slip_image?: File | null }
): Promise<SubscriptionPaymentRecord> {
  const formData = new FormData();
  if (payload.bank_reference !== undefined) {
    formData.append('bank_reference', payload.bank_reference.trim());
  }
  if (payload.slip_image) {
    formData.append('slip_image', payload.slip_image);
  }

  const response = await apiClient.patch<SubscriptionPaymentRecord>(
    `/billing/payments/${paymentPublicId}/`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return response.data;
}

export async function getOwnerInvoices(): Promise<SubscriptionInvoiceRecord[]> {
  const response = await apiClient.get<{ results: SubscriptionInvoiceRecord[] }>('/billing/invoices/');
  return response.data.results;
}

export async function fetchPaymentSlipBlobUrl(paymentPublicId: string): Promise<string> {
  const response = await apiClient.get<Blob>(`/billing/payments/${paymentPublicId}/slip/`, {
    responseType: 'blob',
  });
  return URL.createObjectURL(response.data);
}

export async function downloadSubscriptionInvoicePdf(
  invoicePublicId: string,
  invoiceNumber: string
): Promise<void> {
  const response = await apiClient.get<Blob>(
    `/billing/invoices/${invoicePublicId}/receipt/?download=1`,
    { responseType: 'blob' }
  );
  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = `${invoiceNumber}.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
}

export async function getOwnerReferralSummary(): Promise<OwnerReferralSummaryResponse> {
  const response = await apiClient.get<OwnerReferralSummaryResponse>('/billing/referral/');
  return response.data;
}

// -----------------------------------------------------------------------------
// Platform SuperAdmin Billing & Revenue Endpoints
// -----------------------------------------------------------------------------

export async function getAdminPayments(params?: {
  status?: BillingPaymentStatus | 'ALL';
  search?: string;
}): Promise<SubscriptionPaymentRecord[]> {
  const cleanParams: Record<string, string> = {};
  if (params?.status) cleanParams.status = params.status;
  if (params?.search?.trim()) cleanParams.search = params.search.trim();

  const response = await apiClient.get<{ results: SubscriptionPaymentRecord[] }>(
    '/billing/admin/payments/',
    { params: cleanParams }
  );
  return response.data.results;
}

export async function approveAdminPayment(
  paymentPublicId: string,
  reviewNote?: string
): Promise<{
  already_approved: boolean;
  payment: SubscriptionPaymentRecord;
  invoice: SubscriptionInvoiceRecord | null;
}> {
  const response = await apiClient.post<{
    already_approved: boolean;
    payment: SubscriptionPaymentRecord;
    invoice: SubscriptionInvoiceRecord | null;
  }>(`/billing/admin/payments/${paymentPublicId}/approve/`, {
    review_note: reviewNote ?? '',
  });
  return response.data;
}

export async function rejectAdminPayment(
  paymentPublicId: string,
  reviewNote: string
): Promise<SubscriptionPaymentRecord> {
  const response = await apiClient.post<SubscriptionPaymentRecord>(
    `/billing/admin/payments/${paymentPublicId}/reject/`,
    { review_note: reviewNote }
  );
  return response.data;
}

export async function getAdminRevenueMetrics(): Promise<PlatformRevenueResponse> {
  const response = await apiClient.get<PlatformRevenueResponse>('/billing/admin/revenue/');
  return response.data;
}
