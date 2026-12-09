import { apiClient } from '../../api/client';
import type {
  PromoStatusResponse,
  ShopProfile,
  SubmitSubscriptionPaymentPayload,
} from '../../types/erp';

export async function getPromoStatus(code = 'FOUNDER50'): Promise<PromoStatusResponse> {
  const response = await apiClient.get<PromoStatusResponse>('/public/promo-status/', {
    params: { code },
  });
  return response.data;
}

export async function submitSubscriptionPayment(
  payload: SubmitSubscriptionPaymentPayload
): Promise<ShopProfile> {
  const response = await apiClient.post<ShopProfile>(
    '/core/subscription/submit-payment/',
    payload
  );
  return response.data;
}
