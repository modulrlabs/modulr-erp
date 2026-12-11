import { apiClient } from './client';
import type {
  CheckoutPayload,
  Customer,
  InvoiceResponse,
  PaginatedResponse,
  PricePreviewRequestPayload,
  PricePreviewResponse,
} from '../types/erp';

export async function getAllCustomers(maxPages = 20): Promise<Customer[]> {
  const firstPage = await apiClient.get<PaginatedResponse<Customer>>('/sales/customers/', {
    params: { page: 1, page_size: 50 },
  });
  const aggregated = [...firstPage.data.results];
  let nextUrl = firstPage.data.next;
  let page = 2;
  while (nextUrl && page <= maxPages) {
    const nextPage = await apiClient.get<PaginatedResponse<Customer>>('/sales/customers/', {
      params: { page, page_size: 50 },
    });
    aggregated.push(...nextPage.data.results);
    nextUrl = nextPage.data.next;
    page += 1;
  }
  return aggregated;
}

export async function createInvoice(
  payload: CheckoutPayload,
  idempotencyKey: string
): Promise<InvoiceResponse> {
  const response = await apiClient.post<InvoiceResponse>('/sales/invoices/', payload, {
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
  });
  return response.data;
}

export async function previewCartPrices(
  payload: PricePreviewRequestPayload
): Promise<PricePreviewResponse> {
  const response = await apiClient.post<PricePreviewResponse>('/sales/price-preview/', payload);
  return response.data;
}
