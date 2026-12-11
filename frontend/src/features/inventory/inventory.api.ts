import { apiClient } from '../../api/client';
import type {
  CreateStockAdjustmentPayload,
  PaginatedResponse,
  ProductBatch,
  StockAdjustment,
  StockAdjustmentType,
} from '../../types/erp';

export interface ProductBatchQueryParams {
  page?: number;
  page_size?: number;
  search?: string;
  product?: string; // product public_id UUID
  has_stock?: boolean;
  expiring_within_days?: number;
}

export interface StockAdjustmentQueryParams {
  page?: number;
  page_size?: number;
  product?: string; // product public_id UUID
  adjustment_type?: StockAdjustmentType | '';
}

export async function getProductBatches(
  params: ProductBatchQueryParams = {}
): Promise<PaginatedResponse<ProductBatch>> {
  const cleanParams: Record<string, string | number | boolean> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.search?.trim()) cleanParams.search = params.search.trim();
  if (params.product) cleanParams.product = params.product;
  if (params.has_stock !== undefined) cleanParams.has_stock = params.has_stock;
  if (params.expiring_within_days !== undefined) {
    cleanParams.expiring_within_days = params.expiring_within_days;
  }

  const response = await apiClient.get<PaginatedResponse<ProductBatch>>('/inventory/batches/', {
    params: cleanParams,
  });
  return response.data;
}

export async function getStockAdjustments(
  params: StockAdjustmentQueryParams = {}
): Promise<PaginatedResponse<StockAdjustment>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.product) cleanParams.product = params.product;
  if (params.adjustment_type) cleanParams.adjustment_type = params.adjustment_type;

  const response = await apiClient.get<PaginatedResponse<StockAdjustment>>(
    '/inventory/adjustments/',
    { params: cleanParams }
  );
  return response.data;
}

export async function createStockAdjustment(
  payload: CreateStockAdjustmentPayload
): Promise<StockAdjustment> {
  const response = await apiClient.post<StockAdjustment>('/inventory/adjustments/', payload);
  return response.data;
}
