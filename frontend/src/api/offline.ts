import { apiClient } from './client';
import type {
  InvoiceResponse,
  OfflineCatalogResponse,
  OfflineCreditAction,
  OfflineSyncBatchResponse,
  OfflineSyncBillPayload,
  PaginatedResponse,
  PosDevice,
  SyncReviewStatus,
} from '../types/erp';

export async function registerPosDevice(
  clientDeviceUuid: string,
  deviceName: string
): Promise<PosDevice> {
  const response = await apiClient.post<PosDevice>('/core/pos-devices/register/', {
    client_device_uuid: clientDeviceUuid,
    device_name: deviceName,
  });
  return response.data;
}

export async function getPosDevices(): Promise<PaginatedResponse<PosDevice>> {
  const firstPage = await apiClient.get<PaginatedResponse<PosDevice>>('/core/pos-devices/', {
    params: { page: 1, page_size: 50 },
  });
  const aggregated = [...firstPage.data.results];
  let nextUrl = firstPage.data.next;
  let page = 2;
  while (nextUrl && page <= 10) {
    const nextPage = await apiClient.get<PaginatedResponse<PosDevice>>('/core/pos-devices/', {
      params: { page, page_size: 50 },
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

export async function revokePosDevice(publicId: string, reason?: string): Promise<PosDevice> {
  const response = await apiClient.post<PosDevice>(`/core/pos-devices/${publicId}/revoke/`, {
    reason: reason || 'Revoked via Shop Settings',
  });
  return response.data;
}

export async function syncOfflineBills(
  deviceUuid: string,
  bills: OfflineSyncBillPayload[]
): Promise<OfflineSyncBatchResponse> {
  const response = await apiClient.post<OfflineSyncBatchResponse>('/sales/offline-sync/', {
    device_uuid: deviceUuid,
    bills,
  });
  return response.data;
}

export async function getOfflineReviewQueue(params: {
  page?: number;
  page_size?: number;
  status?: SyncReviewStatus | '';
} = {}): Promise<PaginatedResponse<InvoiceResponse>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.status) cleanParams.status = params.status;

  const response = await apiClient.get<PaginatedResponse<InvoiceResponse>>(
    '/sales/offline-sync/review-queue/',
    { params: cleanParams }
  );
  return response.data;
}

export interface ResolveOfflineInvoicePayload {
  notes: string;
  action?: Exclude<OfflineCreditAction, ''>;
}

export async function resolveOfflineInvoice(
  publicId: string,
  payload: ResolveOfflineInvoicePayload | string
): Promise<InvoiceResponse> {
  const body: ResolveOfflineInvoicePayload =
    typeof payload === 'string' ? { notes: payload } : payload;
  const response = await apiClient.post<InvoiceResponse>(
    `/sales/offline-sync/${publicId}/resolve/`,
    body
  );
  return response.data;
}

export async function getOfflineCatalog(): Promise<OfflineCatalogResponse> {
  const response = await apiClient.get<OfflineCatalogResponse>('/sales/offline-catalog/');
  return response.data;
}

export async function getQrReuseAlerts(params: {
  page?: number;
  page_size?: number;
  status?: 'FLAGGED' | 'RESOLVED' | 'ALL';
} = {}): Promise<PaginatedResponse<InvoiceResponse>> {
  const cleanParams: Record<string, string | number> = {};
  if (params.page) cleanParams.page = params.page;
  if (params.page_size) cleanParams.page_size = params.page_size;
  if (params.status) cleanParams.status = params.status;

  const response = await apiClient.get<PaginatedResponse<InvoiceResponse>>(
    '/sales/qr-reuse-alerts/',
    { params: cleanParams }
  );
  return response.data;
}

export async function resolveQrReuseAlert(
  publicId: string,
  notes: string
): Promise<InvoiceResponse> {
  const response = await apiClient.post<InvoiceResponse>(
    `/sales/qr-reuse-alerts/${publicId}/resolve/`,
    { notes }
  );
  return response.data;
}
