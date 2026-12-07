import { apiClient } from '../../api/client';
import type {
  PlatformShop,
  PlatformShopsResponse,
  PlatformSubscriptionUpdatePayload,
} from '../../types/erp';

export async function getPlatformShops(params?: {
  search?: string;
  status?: string;
}): Promise<PlatformShopsResponse> {
  const clean: Record<string, string> = {};
  if (params?.search?.trim()) clean.search = params.search.trim();
  if (params?.status) clean.status = params.status;
  const response = await apiClient.get<PlatformShopsResponse>('/platform/shops/', {
    params: clean,
  });
  return response.data;
}

export async function updatePlatformShopSubscription(
  shopId: number,
  payload: PlatformSubscriptionUpdatePayload
): Promise<PlatformShop> {
  const response = await apiClient.patch<PlatformShop>(
    `/platform/shops/${shopId}/subscription/`,
    payload
  );
  return response.data;
}
