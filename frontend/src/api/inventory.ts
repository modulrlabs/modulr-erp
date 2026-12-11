import { apiClient } from './client';
import type {
  Category,
  PaginatedResponse,
  Product,
  ProductBarcodeLookupResponse,
  ProductUnit,
  ProductUnitPayload,
} from '../types/erp';

export interface ProductQueryParams {
  page?: number;
  page_size?: number;
  search?: string;
  category?: number | string;
  low_stock?: boolean;
  ordering?: string;
  include_units?: boolean;
}

export interface CreateProductPayload {
  category: number | null;
  name: string;
  barcode: string | null;
  sku?: string;
  unit_of_measure?: string;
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

export async function getProductByBarcode(
  code: string
): Promise<ProductBarcodeLookupResponse> {
  const response = await apiClient.get<ProductBarcodeLookupResponse>(
    '/inventory/products/by-barcode/',
    {
      params: { code },
    }
  );
  return response.data;
}

export interface UpdateProductPayload {
  category?: number | null;
  name?: string;
  barcode?: string | null;
  sku?: string;
  unit_of_measure?: string;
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
  pageSize = 50
): Promise<PaginatedResponse<Category>> {
  const firstPage = await apiClient.get<PaginatedResponse<Category>>('/inventory/categories/', {
    params: { page: 1, page_size: pageSize },
  });
  const aggregated = [...firstPage.data.results];
  let nextUrl = firstPage.data.next;
  let page = 2;
  while (nextUrl && page <= 20) {
    const nextPage = await apiClient.get<PaginatedResponse<Category>>('/inventory/categories/', {
      params: { page, page_size: pageSize },
    });
    aggregated.push(...nextPage.data.results);
    nextUrl = nextPage.data.next;
    page += 1;
  }
  return {
    ...firstPage.data,
    results: aggregated,
  };
}

export async function createCategory(payload: CreateCategoryPayload): Promise<Category> {
  const response = await apiClient.post<Category>('/inventory/categories/', payload);
  return response.data;
}

export async function getProductUnits(
  productPublicId: string
): Promise<ProductUnit[]> {
  const response = await apiClient.get<PaginatedResponse<ProductUnit> | ProductUnit[]>(
    `/inventory/products/${productPublicId}/units/`
  );
  if (Array.isArray(response.data)) {
    return response.data;
  }
  return response.data.results ?? [];
}

export async function createProductUnit(
  productPublicId: string,
  payload: ProductUnitPayload
): Promise<ProductUnit> {
  const response = await apiClient.post<ProductUnit>(
    `/inventory/products/${productPublicId}/units/`,
    payload
  );
  return response.data;
}

export async function updateProductUnit(
  productPublicId: string,
  unitPublicId: string,
  payload: Partial<ProductUnitPayload>
): Promise<ProductUnit> {
  const response = await apiClient.patch<ProductUnit>(
    `/inventory/products/${productPublicId}/units/${unitPublicId}/`,
    payload
  );
  return response.data;
}

export async function deleteProductUnit(
  productPublicId: string,
  unitPublicId: string
): Promise<void> {
  await apiClient.delete(`/inventory/products/${productPublicId}/units/${unitPublicId}/`);
}
