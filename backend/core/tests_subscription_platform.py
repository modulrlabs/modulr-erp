from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, ShopSettings
from inventory.models import Category, Product
from sales.models import Invoice

User = get_user_model()


class Stage6BSubscriptionAndPlatformTests(APITestCase):
    """
    Stage 6B tests:
    - 14-day auto-trial provisioning on /api/auth/register/
    - Non-destructive 402 subscription write lock (GET + auth + settings stay open)
    - Active staff quota enforcement (max_staff)
    - Platform SuperAdmin API (/api/platform/shops/ & PATCH .../subscription/) & isolation
    """

    def setUp(self):
        cache.clear()
        self.owner_password = 'OwnerPassword123!'
        self.super_password = 'SuperPassword123!'

        self.shop = Shop.objects.create(
            name='Alpha Mart',
            phone='0771234567',
            is_active=True,
            enable_credit_module=True,
            plan_tier=Shop.PlanTier.TRIAL,
            subscription_status=Shop.SubscriptionStatus.TRIAL,
            trial_ends_at=timezone.now() + timedelta(days=10),
            max_staff=2,
        )
        ShopSettings.objects.update_or_create(
            shop=self.shop,
            defaults={'require_pos_shift': False},
        )

        self.owner = User.objects.create_user(
            username='alpha_owner',
            email='owner@alphamart.lk',
            first_name='Amal',
            last_name='Perera',
            password=self.owner_password,
            shop=self.shop,
            role=User.Role.OWNER,
        )

        self.superadmin = User.objects.create_superuser(
            username='platform_admin',
            email='admin@modulrlabs.com',
            password=self.super_password,
        )

        self.category = Category.objects.create(shop=self.shop, name='Beverages')
        self.product = Product.objects.create(
            shop=self.shop,
            category=self.category,
            name='Ceylon Tea',
            cost_price=Decimal('100.00'),
            selling_price=Decimal('150.00'),
            stock_quantity=Decimal('20.000'),
        )

    def _login(self, username: str, password: str):
        res = self.client.post(
            '/api/auth/login/',
            {'username': username, 'password': password},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")
        return res

    def test_register_provisions_14_day_full_feature_trial_and_me_fields(self):
        payload = {
            'shop_name': 'Lanka Fresh Grocer',
            'address': 'Colombo 05',
            'phone': '0719876543',
            'username': 'lanka_owner',
            'email': 'lanka@fresh.lk',
            'password': 'SecurePassword123!',
            'first_name': 'Kasun',
            'last_name': 'Silva',
        }
        res = self.client.post('/api/auth/register/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)

        shop_data = res.data['shop']
        self.assertEqual(shop_data['plan_tier'], Shop.PlanTier.TRIAL)
        self.assertEqual(shop_data['subscription_status'], Shop.SubscriptionStatus.TRIAL)
        self.assertTrue(shop_data['is_subscription_valid'])
        self.assertEqual(shop_data['days_remaining'], 14)
        self.assertEqual(shop_data['max_staff'], 10)
        self.assertTrue(shop_data['enable_credit_module'])

        access = res.data['tokens']['access']
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
        me_res = self.client.get('/api/auth/me/')
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertFalse(me_res.data['is_superuser'])
        self.assertEqual(me_res.data['shop']['plan_tier'], Shop.PlanTier.TRIAL)
        self.assertEqual(me_res.data['shop']['subscription_status'], Shop.SubscriptionStatus.TRIAL)
        self.assertIsNotNone(me_res.data['shop']['trial_ends_at'])
        self.assertEqual(me_res.data['shop']['days_remaining'], 14)
        self.assertTrue(me_res.data['shop']['is_subscription_valid'])
        self.assertEqual(me_res.data['shop']['staff_count'], 1)
        self.assertEqual(me_res.data['shop']['max_staff'], 10)

    def test_expired_trial_blocks_writes_with_402_while_reads_and_settings_remain_open(self):
        self.shop.trial_ends_at = timezone.now() - timedelta(hours=2)
        self.shop.save(update_fields=['trial_ends_at'])
        self.assertFalse(self.shop.is_subscription_valid)

        self._login('alpha_owner', self.owner_password)

        # GET endpoints remain accessible (non-destructive read-only mode)
        self.assertEqual(self.client.get('/api/sales/invoices/').status_code, status.HTTP_200_OK)
        self.assertEqual(self.client.get('/api/inventory/products/').status_code, status.HTTP_200_OK)
        self.assertEqual(self.client.get('/api/core/shop-settings/').status_code, status.HTTP_200_OK)

        # Settings PATCH stays unrestricted
        settings_res = self.client.patch(
            '/api/core/shop-settings/',
            {'tax_label': 'VAT'},
            format='json',
        )
        self.assertEqual(settings_res.status_code, status.HTTP_200_OK)

        # Business write endpoints return 402 Payment Required
        invoice_res = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'discount': '0.00',
                'amount_paid': '150.00',
                'items': [{'product_id': self.product.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(invoice_res.status_code, status.HTTP_402_PAYMENT_REQUIRED)
        self.assertEqual(invoice_res.data['code'], 'SUBSCRIPTION_EXPIRED')

        product_res = self.client.post(
            '/api/inventory/products/',
            {
                'name': 'Blocked Tea',
                'cost_price': '50.00',
                'selling_price': '80.00',
                'stock_quantity': '5.000',
            },
            format='json',
        )
        self.assertEqual(product_res.status_code, status.HTTP_402_PAYMENT_REQUIRED)

        expense_res = self.client.post(
            '/api/sales/expenses/',
            {
                'category': 'RENT',
                'title': 'Blocked Rent',
                'amount': '1000.00',
                'payment_method': 'CASH',
                'expense_date': timezone.localdate().isoformat(),
            },
            format='json',
        )
        self.assertEqual(expense_res.status_code, status.HTTP_402_PAYMENT_REQUIRED)

        staff_res = self.client.post(
            '/api/staff/',
            {'first_name': 'Nimal', 'role': User.Role.CASHIER},
            format='json',
        )
        self.assertEqual(staff_res.status_code, status.HTTP_402_PAYMENT_REQUIRED)

    def test_staff_quota_enforcement_and_deactivation_slot_reuse(self):
        self._login('alpha_owner', self.owner_password)

        # Owner = 1 active user, max_staff = 2 -> adding 1st cashier succeeds
        res1 = self.client.post(
            '/api/staff/',
            {'first_name': 'Cashier', 'last_name': 'One', 'role': User.Role.CASHIER},
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        cashier1_public_id = res1.data['public_id']

        # Adding 2nd cashier exceeds max_staff=2 -> 400 Bad Request
        res2 = self.client.post(
            '/api/staff/',
            {'first_name': 'Cashier', 'last_name': 'Two', 'role': User.Role.CASHIER},
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('Staff quota limit reached', str(res2.data))

        # Deactivate Cashier One -> frees 1 slot -> adding Cashier Two succeeds
        deact_res = self.client.post(f'/api/staff/{cashier1_public_id}/deactivate/')
        self.assertEqual(deact_res.status_code, status.HTTP_200_OK)

        res3 = self.client.post(
            '/api/staff/',
            {'first_name': 'Cashier', 'last_name': 'Two', 'role': User.Role.CASHIER},
            format='json',
        )
        self.assertEqual(res3.status_code, status.HTTP_201_CREATED)

        # Attempting to reactivate Cashier One while at max_staff=2 is blocked
        react_res = self.client.post(f'/api/staff/{cashier1_public_id}/reactivate/')
        self.assertEqual(react_res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_platform_superadmin_isolation_metrics_and_plan_updates(self):
        # Create a second expired shop and a completed invoice on Alpha Mart
        expired_shop = Shop.objects.create(
            name='Beta Corner',
            plan_tier=Shop.PlanTier.TRIAL,
            subscription_status=Shop.SubscriptionStatus.EXPIRED,
            trial_ends_at=timezone.now() - timedelta(days=3),
            max_staff=5,
        )
        ShopSettings.objects.get_or_create(shop=expired_shop)

        Invoice.objects.create(
            shop=self.shop,
            invoice_number='INV-TEST-0001',
            cashier=self.owner,
            subtotal=Decimal('150.00'),
            total_amount=Decimal('150.00'),
            payment_method=Invoice.PaymentMethod.CASH,
            amount_paid=Decimal('150.00'),
        )

        # 1. Regular shop OWNER is strictly forbidden from /api/platform/shops/
        self._login('alpha_owner', self.owner_password)
        owner_list_res = self.client.get('/api/platform/shops/')
        self.assertEqual(owner_list_res.status_code, status.HTTP_403_FORBIDDEN)

        owner_patch_res = self.client.patch(
            f'/api/platform/shops/{self.shop.id}/subscription/',
            {'plan_tier': 'BUSINESS_PRO', 'subscription_status': 'ACTIVE'},
            format='json',
        )
        self.assertEqual(owner_patch_res.status_code, status.HTTP_403_FORBIDDEN)

        # 2. Platform SuperAdmin (shop=None) logs in, refreshes cookie token, and manages shops
        login_res = self._login('platform_admin', self.super_password)
        self.assertTrue(login_res.data['user']['is_superuser'])
        self.assertIsNone(login_res.data['shop'])
        self.assertEqual(login_res.data['permissions'], [])

        refresh_res = self.client.post(
            '/api/auth/token/refresh/',
            {},
            format='json',
            HTTP_X_REQUESTED_WITH='XMLHttpRequest',
        )
        self.assertEqual(refresh_res.status_code, status.HTTP_200_OK)
        self.assertIn('access', refresh_res.data)

        me_res = self.client.get('/api/auth/me/')
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertTrue(me_res.data['is_superuser'])
        self.assertIsNone(me_res.data['shop'])
        self.assertEqual(me_res.data['permissions'], [])

        list_res = self.client.get('/api/platform/shops/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(list_res.data['metrics']['total_shops'], 2)
        self.assertEqual(list_res.data['metrics']['trial_shops'], 1)
        self.assertEqual(list_res.data['metrics']['active_shops'], 0)
        self.assertEqual(list_res.data['metrics']['expired_shops'], 1)
        self.assertEqual(list_res.data['metrics']['total_users'], 2)
        self.assertEqual(list_res.data['metrics']['total_invoices_system_wide'], 1)

        shops_by_id = {row['id']: row for row in list_res.data['shops']}
        alpha_row = shops_by_id[self.shop.id]
        self.assertEqual(alpha_row['owner_name'], 'Amal Perera')
        self.assertEqual(alpha_row['owner_email'], 'owner@alphamart.lk')
        self.assertEqual(alpha_row['staff_count'], 1)
        self.assertEqual(alpha_row['invoice_count'], 1)

        # 3. SuperAdmin activates & extends expired_shop to BUSINESS_PRO for 30 days and enables POS shifts
        patch_res = self.client.patch(
            f'/api/platform/shops/{expired_shop.id}/subscription/',
            {
                'plan_tier': Shop.PlanTier.BUSINESS_PRO,
                'subscription_status': Shop.SubscriptionStatus.ACTIVE,
                'extend_subscription_days': 30,
                'max_staff': 25,
                'has_credit_module': True,
                'require_pos_shift': True,
            },
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['plan_tier'], Shop.PlanTier.BUSINESS_PRO)
        self.assertEqual(patch_res.data['subscription_status'], Shop.SubscriptionStatus.ACTIVE)
        self.assertTrue(patch_res.data['is_subscription_valid'])
        self.assertEqual(patch_res.data['max_staff'], 25)
        self.assertTrue(patch_res.data['has_credit_module'])
        self.assertTrue(patch_res.data['require_pos_shift'])
        self.assertGreaterEqual(patch_res.data['days_remaining'], 29)

        # Verify immutable AuditLog created
        audit = AuditLog.objects.filter(
            shop=expired_shop,
            action='PLATFORM_SUBSCRIPTION_UPDATED',
        ).first()
        self.assertIsNotNone(audit)
        self.assertEqual(audit.before_state['subscription_status'], Shop.SubscriptionStatus.EXPIRED)
        self.assertEqual(audit.after_state['subscription_status'], Shop.SubscriptionStatus.ACTIVE)

    def test_createsuperuser_works_without_shop_for_pure_platform_admin(self):
        call_command(
            'createsuperuser',
            interactive=False,
            username='cli_superadmin',
            email='cli@modulrlabs.com',
        )
        cli_admin = User.objects.get(username='cli_superadmin')
        self.assertIsNone(cli_admin.shop)
        self.assertTrue(cli_admin.is_superuser)
        cli_admin.set_password('CliSuperPass123!')
        cli_admin.save(update_fields=['password'])

        login_res = self._login('cli_superadmin', 'CliSuperPass123!')
        self.assertIsNone(login_res.data['shop'])
        self.assertEqual(login_res.data['permissions'], [])
        self.assertTrue(login_res.data['user']['is_superuser'])
