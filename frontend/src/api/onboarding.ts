import { apiClient } from './client';
import type {
  BulkImportResponse,
  ImportModuleType,
  OnboardingApplyPayload,
  OnboardingApplyResponse,
  OnboardingTemplate,
} from '../types/erp';

export async function getOnboardingTemplates(): Promise<OnboardingTemplate[]> {
  const res = await apiClient.get<{ results: OnboardingTemplate[] }>('/core/onboarding/templates/');
  return res.data.results;
}

export async function applyOnboardingTemplate(
  payload: OnboardingApplyPayload
): Promise<OnboardingApplyResponse> {
  const res = await apiClient.post<OnboardingApplyResponse>('/core/onboarding/apply/', payload);
  return res.data;
}

function getImportBasePath(moduleType: ImportModuleType): string {
  switch (moduleType) {
    case 'products':
      return '/inventory/import';
    case 'customers':
      return '/sales/customers/import';
    case 'suppliers':
      return '/purchasing/suppliers/import';
    case 'price_list_items':
      return '/sales/price-lists/import';
  }
}

export async function downloadImportTemplate(
  moduleType: ImportModuleType,
  fileFormat: 'xlsx' | 'csv'
): Promise<Blob> {
  const res = await apiClient.get<Blob>(`${getImportBasePath(moduleType)}/template/`, {
    params: { file_format: fileFormat },
    responseType: 'blob',
  });
  return res.data;
}

export interface ImportRequestOptions {
  skipInvalid?: boolean;
  unknownCategoryPolicy?: 'create' | 'reject';
  unknownUnitPolicy?: 'create' | 'reject';
}

export async function validateBulkImport(
  moduleType: ImportModuleType,
  file: File,
  options: ImportRequestOptions = {}
): Promise<BulkImportResponse> {
  const formData = new FormData();
  formData.append('file', file);
  if (options.unknownCategoryPolicy) {
    formData.append('unknown_category_policy', options.unknownCategoryPolicy);
  }
  if (options.unknownUnitPolicy) {
    formData.append('unknown_unit_policy', options.unknownUnitPolicy);
  }
  const res = await apiClient.post<BulkImportResponse>(
    `${getImportBasePath(moduleType)}/validate/`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return res.data;
}

export async function commitBulkImport(
  moduleType: ImportModuleType,
  file: File,
  options: ImportRequestOptions = {}
): Promise<BulkImportResponse> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('skip_invalid', options.skipInvalid ? 'true' : 'false');
  if (options.unknownCategoryPolicy) {
    formData.append('unknown_category_policy', options.unknownCategoryPolicy);
  }
  if (options.unknownUnitPolicy) {
    formData.append('unknown_unit_policy', options.unknownUnitPolicy);
  }
  const res = await apiClient.post<BulkImportResponse>(
    `${getImportBasePath(moduleType)}/commit/`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return res.data;
}
