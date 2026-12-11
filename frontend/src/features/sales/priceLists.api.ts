import { apiClient } from '../../api/client';
import type {
  CreatePriceListItemPayload,
  CreatePriceListPayload,
  PaginatedResponse,
  PriceList,
  PriceListItem,
  UpdatePriceListItemPayload,
  UpdatePriceListPayload,
} from '../../types/erp';

export interface PriceListQueryParams {
  page?: number;
  page_size?: number;
  search?: string;
}

export async function getPriceLists(
  params: PriceListQueryParams = {}
): Promise<PaginatedResponse<PriceList>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.search?.trim()) cleanParams.search = params.search.trim();

  const response = await apiClient.get<PaginatedResponse<PriceList>>('/sales/price-lists/', {
    params: cleanParams,
  });
  return response.data;
}

export async function getAllPriceLists(): Promise<PaginatedResponse<PriceList>> {
  const firstPage = await getPriceLists({ page: 1, page_size: 50 });
  const aggregated = [...firstPage.results];
  let nextUrl = firstPage.next;
  let page = 2;
  while (nextUrl && page <= 20) {
    const nextPage = await getPriceLists({ page, page_size: 50 });
    aggregated.push(...nextPage.results);
    nextUrl = nextPage.next;
    page += 1;
  }
  return {
    ...firstPage,
    results: aggregated,
  };
}

export async function createPriceList(payload: CreatePriceListPayload): Promise<PriceList> {
  const response = await apiClient.post<PriceList>('/sales/price-lists/', payload);
  return response.data;
}

export async function updatePriceList(
  publicId: string,
  payload: UpdatePriceListPayload
): Promise<PriceList> {
  const response = await apiClient.patch<PriceList>(`/sales/price-lists/${publicId}/`, payload);
  return response.data;
}

export async function deletePriceList(publicId: string): Promise<void> {
  await apiClient.delete(`/sales/price-lists/${publicId}/`);
}

export async function setDefaultPriceList(publicId: string): Promise<PriceList> {
  const response = await apiClient.post<PriceList>(
    `/sales/price-lists/${publicId}/set-default/`,
    {}
  );
  return response.data;
}

export async function exportPriceListItems(
  publicId: string,
  fileFormat: 'xlsx' | 'csv'
): Promise<Blob> {
  const response = await apiClient.get<Blob>(`/sales/price-lists/${publicId}/export/`, {
    params: { file_format: fileFormat },
    responseType: 'blob',
  });
  return response.data;
}

export interface PriceListItemQueryParams {
  page?: number;
  page_size?: number;
  price_list?: number;
  price_list_public_id?: string;
  product?: number;
  unit?: number;
  search?: string;
}

export async function getPriceListItems(
  params: PriceListItemQueryParams = {}
): Promise<PaginatedResponse<PriceListItem>> {
  const response = await apiClient.get<PaginatedResponse<PriceListItem>>(
    '/sales/price-list-items/',
    { params }
  );
  return response.data;
}

export async function createPriceListItem(
  payload: CreatePriceListItemPayload
): Promise<PriceListItem> {
  const response = await apiClient.post<PriceListItem>('/sales/price-list-items/', payload);
  return response.data;
}

export async function updatePriceListItem(
  publicId: string,
  payload: UpdatePriceListItemPayload
): Promise<PriceListItem> {
  const response = await apiClient.patch<PriceListItem>(
    `/sales/price-list-items/${publicId}/`,
    payload
  );
  return response.data;
}

export async function deletePriceListItem(publicId: string): Promise<void> {
  await apiClient.delete(`/sales/price-list-items/${publicId}/`);
}
