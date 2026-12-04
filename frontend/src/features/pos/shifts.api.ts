import { apiClient } from '../../api/client';
import type {
  CloseRegisterShiftPayload,
  OpenRegisterShiftPayload,
  PaginatedResponse,
  RegisterShift,
  RegisterShiftStatus,
} from '../../types/erp';

export interface RegisterShiftQueryParams {
  page?: number;
  page_size?: number;
  status?: RegisterShiftStatus | '';
  counter_name?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
}

export async function getRegisterShifts(
  params: RegisterShiftQueryParams = {}
): Promise<PaginatedResponse<RegisterShift>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.status) cleanParams.status = params.status;
  if (params.counter_name?.trim()) cleanParams.counter_name = params.counter_name.trim();
  if (params.date_from) cleanParams.date_from = params.date_from;
  if (params.date_to) cleanParams.date_to = params.date_to;
  if (params.search?.trim()) cleanParams.search = params.search.trim();

  const response = await apiClient.get<PaginatedResponse<RegisterShift>>('/sales/shifts/', {
    params: cleanParams,
  });
  return response.data;
}

export async function getActiveShift(counterName?: string): Promise<RegisterShift | null> {
  const response = await apiClient.get<RegisterShift | null>('/sales/shifts/active/', {
    params: counterName?.trim() ? { counter_name: counterName.trim() } : undefined,
  });
  return response.data ?? null;
}

export async function openRegisterShift(
  payload: OpenRegisterShiftPayload
): Promise<RegisterShift> {
  const response = await apiClient.post<RegisterShift>('/sales/shifts/open/', payload);
  return response.data;
}

export async function closeRegisterShift(
  publicId: string,
  payload: CloseRegisterShiftPayload
): Promise<RegisterShift> {
  const response = await apiClient.post<RegisterShift>(
    `/sales/shifts/${publicId}/close/`,
    payload
  );
  return response.data;
}
