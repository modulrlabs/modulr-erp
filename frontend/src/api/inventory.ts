import { apiClient } from './client';
import type { Category, CsvImportResponse, PaginatedResponse, Product } from '../types/erp';

export interface ProductQueryParams {
  page?: number;
  page_size?: number;
  search?: string;
  category?: number | string;
  low_stock?: boolean;
  ordering?: string;
}

export interface CreateProductPayload {
  category: number | null;
  name: string;
  barcode: string | null;
  cost_price?: string;
  selling_price: string;
  stock_quantity: string;
  reorder_level: string;
}

export interface CreateCategoryPayload {
  name: string;
  description?: string;
}

export async function getProducts(
  params: ProductQueryParams = {}
): Promise<PaginatedResponse<Product>> {
  const response = await apiClient.get<PaginatedResponse<Product>>('/inventory/products/', {
    params,
  });
  return response.data;
}

export async function getProductByBarcode(code: string): Promise<Product> {
  const response = await apiClient.get<Product>('/inventory/products/by-barcode/', {
    params: { code },
  });
  return response.data;
}

export interface UpdateProductPayload {
  category?: number | null;
  name?: string;
  barcode?: string | null;
  cost_price?: string;
  selling_price?: string;
  stock_quantity?: string;
  reorder_level?: string;
}

export async function createProduct(payload: CreateProductPayload): Promise<Product> {
  const response = await apiClient.post<Product>('/inventory/products/', payload);
  return response.data;
}

export async function updateProduct(
  publicId: string,
  payload: UpdateProductPayload
): Promise<Product> {
  const response = await apiClient.patch<Product>(`/inventory/products/${publicId}/`, payload);
  return response.data;
}

export async function generateProductBarcode(publicId: string): Promise<Product> {
  const response = await apiClient.post<Product>(
    `/inventory/products/${publicId}/generate-barcode/`,
    {}
  );
  return response.data;
}

export async function generateMissingBarcodes(): Promise<{
  updated_count: number;
  products: Product[];
}> {
  const response = await apiClient.post<{ updated_count: number; products: Product[] }>(
    '/inventory/products/generate-missing-barcodes/',
    {}
  );
  return response.data;
}

export async function markLabelsPrinted(
  productIds: number[]
): Promise<{ updated_count: number }> {
  const response = await apiClient.post<{ updated_count: number }>(
    '/inventory/products/mark-labels-printed/',
    { product_ids: productIds }
  );
  return response.data;
}

export async function getCategories(
  pageSize = 100
): Promise<PaginatedResponse<Category>> {
  const response = await apiClient.get<PaginatedResponse<Category>>('/inventory/categories/', {
    params: { page_size: pageSize },
  });
  return response.data;
}

export async function createCategory(payload: CreateCategoryPayload): Promise<Category> {
  const response = await apiClient.post<Category>('/inventory/categories/', payload);
  return response.data;
}

export async function uploadProductsCsv(file: File): Promise<CsvImportResponse> {
  const formData = new FormData();
  formData.append('file', file);
  const response = await apiClient.post<CsvImportResponse>(
    '/inventory/products/upload-csv/',
    formData,
    {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    }
  );
  return response.data;
}
