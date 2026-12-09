import os
from decimal import Decimal
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.db import DatabaseError, connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from config.sentry import (
    MASKED_PHONE,
    REDACTED,
    init_sentry,
    scrub_sentry_event,
)
from core.models import Shop, ShopSettings, User
from inventory.models import Category, Product
from sales.models import Invoice, InvoiceItem, SalesReturn, SalesReturnItem


class Stage12HealthCheckTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    def test_health_endpoint_ok_without_auth_and_exempt_from_throttling(self):
        for _ in range(15):
            res = self.client.get('/api/health/')
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertEqual(
                res.data,
                {
                    'status': 'ok',
                    'db': 'ok',
                    'version': settings.APP_VERSION,
                },
            )

    @patch('config.health.connection.cursor', side_effect=DatabaseError('db credentials leak test'))
    def test_health_endpoint_returns_503_when_db_fails(self, _mock_cursor):
        res = self.client.get('/api/health/')
        self.assertEqual(res.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertEqual(
            res.data,
            {
                'status': 'error',
                'db': 'error',
                'version': settings.APP_VERSION,
            },
        )
        self.assertNotIn('credentials', str(res.data).lower())


class Stage12SentryPrivacyTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.shop = Shop.objects.create(name='Lanka Secret Mart', phone='0771234567')
        ShopSettings.objects.get_or_create(shop=self.shop)
        self.owner = User.objects.create_user(
            username='sentry_owner',
            email='owner@lankamart.lk',
            password='StrongPassword123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )

    def tearDown(self):
        cache.clear()

    def test_init_sentry_disabled_when_dsn_missing(self):
        with patch.dict(os.environ, {'SENTRY_DSN': ''}, clear=False):
            self.assertFalse(init_sentry(debug=False, app_version='1.5.0'))

    def test_before_send_scrubs_headers_cookies_secrets_phones_and_sensitive_bodies(self):
        auth_event = {
            'request': {
                'url': 'https://erp.example.com/api/auth/login/',
                'headers': {
                    'Authorization': 'Bearer super.secret.jwt.token',
                    'Cookie': 'modulr_refresh_token=secretrefreshcookie',
                    'X-CSRFToken': 'csrf123',
                    'Content-Type': 'application/json',
                },
                'cookies': {'modulr_refresh_token': 'secretrefreshcookie'},
                'data': {
                    'username': 'sentry_owner',
                    'password': 'SuperSecretPassword!',
                },
            },
            'user': {
                'id': 42,
                'email': 'owner@lankamart.lk',
                'username': 'sentry_owner',
                'ip_address': '203.94.12.10',
                'phone': '0771234567',
            },
            'tags': {
                'shop_name': 'Lanka Secret Mart',
                'phone': '0771234567',
                'shop_public_id': str(self.shop.public_id),
            },
            'extra': {
                'customer_phone': '0779876543',
                'refresh_token': 'rtok_abc123',
                'note': 'Customer reachable at +94 77 123 4567 with Bearer eyJhbGciOiJIUzI1NiJ9.xyz',
            },
            'exception': {
                'values': [
                    {
                        'type': 'ValueError',
                        'value': 'Failed sending to 0771234567 with Bearer abc.def.ghi',
                    }
                ]
            },
        }

        cleaned = scrub_sentry_event(auth_event, {})

        headers = cleaned['request']['headers']
        self.assertEqual(headers['Authorization'], REDACTED)
        self.assertEqual(headers['Cookie'], REDACTED)
        self.assertEqual(headers['X-CSRFToken'], REDACTED)
        self.assertEqual(headers['Content-Type'], 'application/json')
        self.assertEqual(cleaned['request']['cookies'], REDACTED)
        self.assertEqual(cleaned['request']['data'], REDACTED)

        self.assertNotIn('email', cleaned['user'])
        self.assertNotIn('username', cleaned['user'])
        self.assertNotIn('ip_address', cleaned['user'])
        self.assertNotIn('phone', cleaned['user'])

        self.assertEqual(cleaned['tags']['shop_public_id'], str(self.shop.public_id))
        self.assertNotIn('shop_name', cleaned['tags'])
        self.assertNotIn('phone', cleaned['tags'])

        self.assertEqual(cleaned['extra']['customer_phone'], REDACTED)
        self.assertEqual(cleaned['extra']['refresh_token'], REDACTED)
        self.assertNotIn('077', cleaned['extra']['note'])
        self.assertNotIn('eyJhbGci', cleaned['extra']['note'])
        self.assertIn(MASKED_PHONE, cleaned['extra']['note'])

        exc_msg = cleaned['exception']['values'][0]['value']
        self.assertNotIn('0771234567', exc_msg)
        self.assertNotIn('abc.def.ghi', exc_msg)
        self.assertIn(MASKED_PHONE, exc_msg)

    def test_before_send_scrubs_offline_sync_request_body(self):
        sync_event = {
            'request': {
                'url': 'https://erp.example.com/api/sales/offline-sync/',
                'data': {
                    'device_uuid': '11111111-1111-1111-1111-111111111111',
                    'bills': [{'customer_phone': '0771234567'}],
                },
            }
        }
        cleaned = scrub_sentry_event(sync_event, {})
        self.assertEqual(cleaned['request']['data'], REDACTED)


class Stage12LoginThrottleTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.shop = Shop.objects.create(name='Throttle Shop')
        ShopSettings.objects.get_or_create(shop=self.shop)
        self.user = User.objects.create_user(
            username='throttle_user',
            password='ValidPassword123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )

    def tearDown(self):
        cache.clear()

    def test_login_endpoint_enforces_5_per_minute_throttle(self):
        payload = {'username': 'throttle_user', 'password': 'ValidPassword123!'}
        for _ in range(5):
            res = self.client.post('/api/auth/login/', data=payload, format='json')
            self.assertEqual(res.status_code, status.HTTP_200_OK)

        throttled = self.client.post('/api/auth/login/', data=payload, format='json')
        self.assertEqual(throttled.status_code, status.HTTP_429_TOO_MANY_REQUESTS)


class Stage12NPlusOneQueryTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.shop = Shop.objects.create(name='N+1 Audit Mart', phone='0112233445')
        ShopSettings.objects.get_or_create(shop=self.shop)
        self.owner = User.objects.create_user(
            username='query_owner',
            password='StrongPassword123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.owner)

    def tearDown(self):
        cache.clear()

    def _create_product(self, name: str, category: Category) -> Product:
        return Product.objects.create(
            shop=self.shop,
            category=category,
            name=name,
            cost_price=Decimal('50.00'),
            selling_price=Decimal('100.00'),
            stock_quantity=Decimal('25.000'),
        )

    def _create_invoice_with_return(self, idx: int, product: Product) -> Invoice:
        inv = Invoice.objects.create(
            shop=self.shop,
            invoice_number=f'INV-20261209-{idx:04d}',
            status=Invoice.Status.PARTIALLY_RETURNED,
            cashier=self.owner,
            subtotal=Decimal('200.00'),
            total_amount=Decimal('200.00'),
            amount_paid=Decimal('200.00'),
            payment_method=Invoice.PaymentMethod.CASH,
        )
        inv_item = InvoiceItem.objects.create(
            shop=self.shop,
            invoice=inv,
            product=product,
            quantity=Decimal('2.000'),
            unit_price=Decimal('100.00'),
            cost_price_at_sale=Decimal('50.00'),
            line_total=Decimal('200.00'),
        )
        sales_ret = SalesReturn.objects.create(
            shop=self.shop,
            return_number=f'CN-{idx:05d}',
            credit_note_number=f'CN-{idx:05d}',
            invoice=inv,
            refund_method=SalesReturn.RefundMethod.CASH,
            total_refund_amount=Decimal('100.00'),
            total_cost_reversed=Decimal('50.00'),
            cash_refunded=Decimal('100.00'),
            processed_by=self.owner,
            approved_by=self.owner,
        )
        SalesReturnItem.objects.create(
            shop=self.shop,
            sales_return=sales_ret,
            invoice_item=inv_item,
            product=product,
            quantity=Decimal('1.000'),
            condition=SalesReturnItem.Condition.RESTOCK,
            unit_price=Decimal('100.00'),
            cost_price_at_sale=Decimal('50.00'),
            line_total=Decimal('100.00'),
        )
        return inv

    def test_invoice_list_has_constant_query_count_no_n_plus_1(self):
        cat = Category.objects.create(shop=self.shop, name='Beverages')
        prod = self._create_product('Query Cola', cat)
        for i in range(1, 3):
            self._create_invoice_with_return(i, prod)

        with CaptureQueriesContext(connection) as small_ctx:
            res_small = self.client.get('/api/sales/invoices/')
        self.assertEqual(res_small.status_code, status.HTTP_200_OK)
        self.assertEqual(res_small.data['count'], 2)
        baseline_queries = len(small_ctx)

        for i in range(3, 11):
            self._create_invoice_with_return(i, prod)

        with self.assertNumQueries(baseline_queries):
            res_large = self.client.get('/api/sales/invoices/')
        self.assertEqual(res_large.status_code, status.HTTP_200_OK)
        self.assertEqual(res_large.data['count'], 10)

    def test_inventory_list_and_pos_search_have_constant_query_count(self):
        cat1 = Category.objects.create(shop=self.shop, name='Snacks')
        cat2 = Category.objects.create(shop=self.shop, name='Dairy')
        self._create_product('SearchWidget One', cat1)
        self._create_product('SearchWidget Two', cat2)

        with CaptureQueriesContext(connection) as list_small_ctx:
            res_list = self.client.get('/api/inventory/products/')
        self.assertEqual(res_list.status_code, status.HTTP_200_OK)
        baseline_list_queries = len(list_small_ctx)

        with CaptureQueriesContext(connection) as search_small_ctx:
            res_search = self.client.get('/api/inventory/products/?search=SearchWidget')
        self.assertEqual(res_search.status_code, status.HTTP_200_OK)
        baseline_search_queries = len(search_small_ctx)

        with CaptureQueriesContext(connection) as cat_small_ctx:
            res_cats = self.client.get('/api/inventory/categories/')
        self.assertEqual(res_cats.status_code, status.HTTP_200_OK)
        baseline_cat_queries = len(cat_small_ctx)

        for i in range(3, 12):
            cat = Category.objects.create(shop=self.shop, name=f'Category {i}')
            self._create_product(f'SearchWidget {i}', cat)

        with self.assertNumQueries(baseline_list_queries):
            res_list_large = self.client.get('/api/inventory/products/')
        self.assertEqual(res_list_large.data['count'], 11)

        with self.assertNumQueries(baseline_search_queries):
            res_search_large = self.client.get('/api/inventory/products/?search=SearchWidget')
        self.assertEqual(res_search_large.data['count'], 11)

        with self.assertNumQueries(baseline_cat_queries):
            res_cats_large = self.client.get('/api/inventory/categories/')
        self.assertEqual(res_cats_large.data['count'], 11)

    def test_gzip_middleware_enabled(self):
        self.assertIn('django.middleware.gzip.GZipMiddleware', settings.MIDDLEWARE)
