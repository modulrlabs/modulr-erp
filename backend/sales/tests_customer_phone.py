from decimal import Decimal

from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import Shop, ShopSettings, User
from inventory.models import Category, Product
from sales.models import Customer, Invoice


class InvoiceCustomerPhoneTests(APITestCase):
    """
    Tests for Stage 5B:
    - ShopSettings.enable_pos_customer_phone exposed on settings & /api/auth/me/ + /login/
    - Optional Invoice.customer_phone capture on POS checkout (07X / +947X / 947X normalization)
    - Empty string non-blocking checkout for walk-in customers
    - Auto-fill customer_phone from linked Customer when blank
    - Validation rejection on invalid non-Sri Lankan phone numbers
    """

    def setUp(self):
        cache.clear()
        self.shop = Shop.objects.create(
            name='Phone Capture Mart',
            enable_credit_module=True,
            is_active=True,
        )
        self.settings_obj, _ = ShopSettings.objects.get_or_create(shop=self.shop)
        self.owner = User.objects.create_user(
            username='phone_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.cashier = User.objects.create_user(
            username='phone_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )
        self.cat = Category.objects.create(shop=self.shop, name='General')
        self.product = Product.objects.create(
            shop=self.shop,
            category=self.cat,
            name='Notebook',
            selling_price=Decimal('250.00'),
            stock_quantity=Decimal('50.000'),
        )
        self.customer_with_phone = Customer.objects.create(
            shop=self.shop,
            name='Saman Kumara',
            phone='077 555-8899',
        )

    def _post_checkout(self, extra_payload=None):
        self.client.force_authenticate(user=self.cashier)
        payload = {
            'payment_method': 'CASH',
            'discount': '0.00',
            'amount_paid': '250.00',
            'items': [{'product_id': self.product.id, 'quantity': '1.000'}],
        }
        if extra_payload:
            payload.update(extra_payload)
        return self.client.post('/api/sales/invoices/', data=payload, format='json')

    def test_shop_settings_and_auth_expose_enable_pos_customer_phone(self):
        """ShopSettings.enable_pos_customer_phone defaults to True and updates cleanly."""
        self.client.force_authenticate(user=self.owner)
        res_get = self.client.get('/api/core/shop-settings/')
        self.assertEqual(res_get.status_code, status.HTTP_200_OK)
        self.assertTrue(res_get.data['enable_pos_customer_phone'])

        res_patch = self.client.patch(
            '/api/core/shop-settings/',
            data={'enable_pos_customer_phone': False},
            format='json',
        )
        self.assertEqual(res_patch.status_code, status.HTTP_200_OK)
        self.assertFalse(res_patch.data['enable_pos_customer_phone'])

        self.client.force_authenticate(user=None)
        login_res = self.client.post(
            '/api/auth/login/',
            data={'username': 'phone_cashier', 'password': 'Password123!'},
            format='json',
        )
        self.assertEqual(login_res.status_code, status.HTTP_200_OK)
        self.assertFalse(login_res.data['shop']['enable_pos_customer_phone'])

        me_res = self.client.get(
            '/api/auth/me/',
            HTTP_AUTHORIZATION=f"Bearer {login_res.data['access']}",
        )
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertFalse(me_res.data['shop']['enable_pos_customer_phone'])

    def test_walk_in_optional_phone_capture_and_normalization(self):
        """Walk-in invoice saves normalized customer_phone and updates whatsapp_share_url."""
        res_local = self._post_checkout({'customer_phone': '077 123-4567'})
        self.assertEqual(res_local.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_local.data['customer_phone'], '0771234567')
        self.assertIn('https://wa.me/94771234567?text=', res_local.data['whatsapp_share_url'])

        res_intl = self._post_checkout({'customer_phone': '+94 71 987 6543'})
        self.assertEqual(res_intl.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_intl.data['customer_phone'], '94719876543')
        self.assertIn('https://wa.me/94719876543?text=', res_intl.data['whatsapp_share_url'])

    def test_empty_phone_allowed_without_blocking(self):
        """Walk-in invoice with empty or omitted customer_phone succeeds normally."""
        res_empty = self._post_checkout({'customer_phone': '   '})
        self.assertEqual(res_empty.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_empty.data['customer_phone'], '')
        self.assertIn('https://wa.me/?text=', res_empty.data['whatsapp_share_url'])

    def test_auto_fill_from_linked_customer_when_blank(self):
        """Selecting a registered customer auto-fills Invoice.customer_phone if blank."""
        res = self._post_checkout({'customer': self.customer_with_phone.id, 'customer_phone': ''})
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data['customer_phone'], '0775558899')
        inv = Invoice.objects.get(public_id=res.data['public_id'])
        self.assertEqual(inv.customer_phone, '0775558899')

        # Explicit override takes precedence over customer.phone
        res_override = self._post_checkout({
            'customer': self.customer_with_phone.id,
            'customer_phone': '0761112222',
        })
        self.assertEqual(res_override.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_override.data['customer_phone'], '0761112222')

    def test_invalid_phone_rejected_cleanly(self):
        """Invalid phone formats return 400 validation error."""
        res_bad = self._post_checkout({'customer_phone': '12345'})
        self.assertEqual(res_bad.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('customer_phone', res_bad.data)
