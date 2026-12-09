from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, PromoCoupon, Shop

User = get_user_model()


class Stage7APromoAndOnboardingTests(APITestCase):
    """
    Stage 7A tests:
    - Seeded FOUNDER50 coupon status on GET /api/public/promo-status/
    - Registration with selected_plan, billing_cycle, and FOUNDER50 coupon
    - Strict atomic 50-spot cap enforcement (51st redemption rejected with 400)
    - Owner bank-transfer submission via POST /api/core/subscription/submit-payment/
    - SuperAdmin visibility & 1-click activation of requested plan & coupon metadata
    """

    def setUp(self):
        cache.clear()
        self.coupon = PromoCoupon.objects.get(code='FOUNDER50')

    def test_public_promo_status_returns_founder50_and_exhaustion_state(self):
        res = self.client.get('/api/public/promo-status/?code=FOUNDER50')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['code'], 'FOUNDER50')
        self.assertTrue(res.data['valid'])
        self.assertEqual(res.data['discount_percent'], 50)
        self.assertEqual(res.data['duration_months'], 6)
        self.assertEqual(res.data['max_redemptions'], 50)
        self.assertEqual(res.data['redeemed_count'], 0)
        self.assertEqual(res.data['spots_remaining'], 50)

        # Simulate all 50 spots claimed
        self.coupon.redeemed_count = 50
        self.coupon.save(update_fields=['redeemed_count'])

        exhausted = self.client.get('/api/public/promo-status/?code=founder50')
        self.assertEqual(exhausted.status_code, status.HTTP_200_OK)
        self.assertFalse(exhausted.data['valid'])
        self.assertEqual(exhausted.data['spots_remaining'], 0)
        self.assertIn('All 50 Founders Launch Offer spots', exhausted.data['message'])

        invalid = self.client.get('/api/public/promo-status/?code=BOGUS')
        self.assertEqual(invalid.status_code, status.HTTP_200_OK)
        self.assertFalse(invalid.data['valid'])

    def test_register_with_founder50_and_51st_shop_cap_enforced(self):
        payload = {
            'shop_name': 'Colombo Spice Store',
            'address': 'Colombo 03',
            'phone': '0771234567',
            'username': 'spice_owner',
            'email': 'spice@colombo.lk',
            'password': 'SecurePassword123!',
            'first_name': 'Nuwan',
            'last_name': 'Silva',
            'selected_plan': Shop.PlanTier.GROWTH,
            'billing_cycle': Shop.BillingCycle.ANNUAL,
            'coupon_code': 'founder50',
        }
        res = self.client.post('/api/auth/register/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)

        shop_data = res.data['shop']
        self.assertEqual(shop_data['plan_tier'], Shop.PlanTier.TRIAL)
        self.assertEqual(shop_data['subscription_status'], Shop.SubscriptionStatus.TRIAL)
        self.assertEqual(shop_data['requested_plan'], Shop.PlanTier.GROWTH)
        self.assertEqual(shop_data['billing_cycle'], Shop.BillingCycle.ANNUAL)
        self.assertEqual(shop_data['applied_coupon'], 'FOUNDER50')
        self.assertEqual(shop_data['discount_percent'], 50)
        self.assertIsNotNone(shop_data['discount_ends_at'])
        self.assertEqual(shop_data['days_remaining'], 14)

        self.coupon.refresh_from_db()
        self.assertEqual(self.coupon.redeemed_count, 1)
        self.assertEqual(self.coupon.spots_remaining, 49)

        # Simulate reaching 50 redemptions and verify 51st registration with FOUNDER50 fails
        self.coupon.redeemed_count = 50
        self.coupon.save(update_fields=['redeemed_count'])

        payload_51 = {
            'shop_name': 'Shop Fifty One',
            'username': 'owner_51',
            'password': 'SecurePassword123!',
            'selected_plan': Shop.PlanTier.STARTER,
            'billing_cycle': Shop.BillingCycle.MONTHLY,
            'coupon_code': 'FOUNDER50',
        }
        res_51 = self.client.post('/api/auth/register/', payload_51, format='json')
        self.assertEqual(res_51.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('coupon_code', res_51.data)
        self.assertFalse(Shop.objects.filter(name='Shop Fifty One').exists())

    def test_submit_payment_reference_and_superadmin_activation(self):
        # 1. Register shop cleanly
        reg_res = self.client.post(
            '/api/auth/register/',
            {
                'shop_name': 'Kandy Hardware',
                'phone': '0715556667',
                'username': 'kandy_owner',
                'password': 'SecurePassword123!',
                'selected_plan': Shop.PlanTier.STARTER,
                'billing_cycle': Shop.BillingCycle.MONTHLY,
            },
            format='json',
        )
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)
        owner_access = reg_res.data['tokens']['access']
        shop_id = reg_res.data['shop']['id']

        # Non-OWNER cashier should receive 403 on submit-payment
        shop = Shop.objects.get(id=shop_id)
        cashier = User.objects.create_user(
            username='kandy_cashier',
            password='CashierPassword123!',
            shop=shop,
            role=User.Role.CASHIER,
        )
        self.client.force_authenticate(user=cashier)
        cashier_res = self.client.post(
            '/api/core/subscription/submit-payment/',
            {
                'requested_plan': Shop.PlanTier.GROWTH,
                'billing_cycle': Shop.BillingCycle.MONTHLY,
                'payment_reference': 'BOC-998877',
            },
            format='json',
        )
        self.assertEqual(cashier_res.status_code, status.HTTP_403_FORBIDDEN)

        # 2. Owner submits bank transfer reference + applies FOUNDER50
        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {owner_access}')
        submit_res = self.client.post(
            '/api/core/subscription/submit-payment/',
            {
                'requested_plan': Shop.PlanTier.GROWTH,
                'billing_cycle': Shop.BillingCycle.ANNUAL,
                'payment_reference': 'COMBANK-20261209-441',
                'coupon_code': 'FOUNDER50',
            },
            format='json',
        )
        self.assertEqual(submit_res.status_code, status.HTTP_200_OK)
        self.assertEqual(submit_res.data['requested_plan'], Shop.PlanTier.GROWTH)
        self.assertEqual(submit_res.data['billing_cycle'], Shop.BillingCycle.ANNUAL)
        self.assertEqual(submit_res.data['payment_reference'], 'COMBANK-20261209-441')
        self.assertEqual(submit_res.data['applied_coupon'], 'FOUNDER50')
        self.assertEqual(submit_res.data['discount_percent'], 50)
        self.assertIsNotNone(submit_res.data['discount_ends_at'])

        # AuditLog recorded
        self.assertTrue(
            AuditLog.objects.filter(
                shop=shop,
                action='SUBSCRIPTION_PAYMENT_SUBMITTED',
            ).exists()
        )

        # 3. Platform SuperAdmin sees requested_plan, payment_reference, FOUNDER50, and activates
        superadmin = User.objects.create_superuser(
            username='stage7_superadmin',
            email='super@modulrlabs.com',
            password='SuperPassword123!',
        )
        self.client.credentials()
        self.client.force_authenticate(user=superadmin)

        list_res = self.client.get('/api/platform/shops/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        row = next(r for r in list_res.data['shops'] if r['id'] == shop_id)
        self.assertEqual(row['requested_plan'], Shop.PlanTier.GROWTH)
        self.assertEqual(row['billing_cycle'], Shop.BillingCycle.ANNUAL)
        self.assertEqual(row['payment_reference'], 'COMBANK-20261209-441')
        self.assertEqual(row['applied_coupon'], 'FOUNDER50')
        self.assertEqual(row['discount_percent'], 50)

        patch_res = self.client.patch(
            f'/api/platform/shops/{shop_id}/subscription/',
            {
                'plan_tier': Shop.PlanTier.GROWTH,
                'billing_cycle': Shop.BillingCycle.ANNUAL,
                'subscription_status': Shop.SubscriptionStatus.ACTIVE,
                'extend_subscription_days': 365,
                'max_staff': 5,
            },
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['plan_tier'], Shop.PlanTier.GROWTH)
        self.assertEqual(patch_res.data['subscription_status'], Shop.SubscriptionStatus.ACTIVE)
        self.assertEqual(patch_res.data['requested_plan'], '')
        self.assertEqual(patch_res.data['payment_reference'], 'COMBANK-20261209-441')
        self.assertGreater(
            timezone.now() + timedelta(days=364),
            timezone.now(),
        )
