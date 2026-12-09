from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop
from inventory.models import Category, Product
from inventory.utils import calculate_ean13_check_digit, is_valid_ean13

User = get_user_model()


class Stage8BarcodeAndLabelTests(APITestCase):
    """
    Stage 8 tests:
    - EAN-13 Modulo-10 check-digit math and validation
    - Automatic in-store ('20' prefix) EAN-13 barcode generation on blank/empty create & update
    - Shop uniqueness & cross-tenant isolation
    - Single and bulk missing barcode generation endpoints
    - `needs_label_reprint` automatic flag on `selling_price` update and reset via `mark-labels-printed`
    """

    def setUp(self):
        cache.clear()
        self.shop_a = Shop.objects.create(name='Stage 8 Shop A', is_active=True)
        self.shop_b = Shop.objects.create(name='Stage 8 Shop B', is_active=True)

        self.owner_a = User.objects.create_user(
            username='s8_owner_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.OWNER,
        )
        self.cashier_a = User.objects.create_user(
            username='s8_cashier_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.CASHIER,
        )
        self.owner_b = User.objects.create_user(
            username='s8_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )

        self.cat_a = Category.objects.create(shop=self.shop_a, name='Spices')

    def test_ean13_check_digit_math(self):
        self.assertEqual(calculate_ean13_check_digit('400638133393'), '1')
        self.assertEqual(calculate_ean13_check_digit('544900000099'), '6')
        self.assertTrue(is_valid_ean13('4006381333931'))
        self.assertTrue(is_valid_ean13('5449000000996'))
        self.assertFalse(is_valid_ean13('4006381333932'))
        self.assertFalse(is_valid_ean13('12345'))

    def test_auto_generates_valid_20_prefix_ean13_when_barcode_blank_and_unique_per_shop(self):
        self.client.force_authenticate(user=self.owner_a)

        # Create product with empty string barcode -> auto-generated EAN-13
        res1 = self.client.post(
            '/api/inventory/products/',
            {
                'name': 'Loose Cinnamon Sticks',
                'barcode': '',
                'category': self.cat_a.id,
                'cost_price': '200.00',
                'selling_price': '350.00',
                'stock_quantity': '10.000',
            },
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        barcode1 = res1.data['barcode']
        self.assertIsNotNone(barcode1)
        self.assertTrue(barcode1.startswith('20'))
        self.assertTrue(is_valid_ean13(barcode1))
        self.assertFalse(res1.data['needs_label_reprint'])

        # Create second product with null barcode -> different unique EAN-13
        res2 = self.client.post(
            '/api/inventory/products/',
            {
                'name': 'Loose Cardamom',
                'barcode': None,
                'selling_price': '500.00',
                'stock_quantity': '5.000',
            },
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED)
        barcode2 = res2.data['barcode']
        self.assertTrue(barcode2.startswith('20'))
        self.assertTrue(is_valid_ean13(barcode2))
        self.assertNotEqual(barcode1, barcode2)

        # Explicit custom barcode is preserved
        res3 = self.client.post(
            '/api/inventory/products/',
            {
                'name': 'Branded Soda',
                'barcode': '4791234567893',
                'selling_price': '120.00',
                'stock_quantity': '24.000',
            },
            format='json',
        )
        self.assertEqual(res3.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res3.data['barcode'], '4791234567893')

        # Updating a product with cleared barcode auto-generates a valid new EAN-13
        patch_res = self.client.patch(
            f"/api/inventory/products/{res3.data['public_id']}/",
            {'barcode': ''},
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertTrue(patch_res.data['barcode'].startswith('20'))
        self.assertTrue(is_valid_ean13(patch_res.data['barcode']))

    def test_price_change_triggers_reprint_flag_and_mark_labels_printed_clears_it(self):
        self.client.force_authenticate(user=self.owner_a)
        prod = Product.objects.create(
            shop=self.shop_a,
            name='Turmeric Powder 100g',
            selling_price=Decimal('180.00'),
            cost_price=Decimal('120.00'),
            stock_quantity=Decimal('15.000'),
        )
        self.assertFalse(prod.needs_label_reprint)

        # Updating stock or name does NOT set needs_label_reprint
        res_name = self.client.patch(
            f'/api/inventory/products/{prod.public_id}/',
            {'name': 'Turmeric Powder 100g Pack'},
            format='json',
        )
        self.assertEqual(res_name.status_code, status.HTTP_200_OK)
        self.assertFalse(res_name.data['needs_label_reprint'])

        # Updating selling_price sets needs_label_reprint = True
        res_price = self.client.patch(
            f'/api/inventory/products/{prod.public_id}/',
            {'selling_price': '210.00'},
            format='json',
        )
        self.assertEqual(res_price.status_code, status.HTTP_200_OK)
        self.assertTrue(res_price.data['needs_label_reprint'])

        # Cashier cannot reset label reprint flag (403 Forbidden)
        self.client.force_authenticate(user=self.cashier_a)
        cashier_res = self.client.post(
            '/api/inventory/products/mark-labels-printed/',
            {'product_ids': [prod.id]},
            format='json',
        )
        self.assertEqual(cashier_res.status_code, status.HTTP_403_FORBIDDEN)

        # Owner in Shop B cannot reset Shop A's flag (cross-tenant isolation)
        self.client.force_authenticate(user=self.owner_b)
        cross_res = self.client.post(
            '/api/inventory/products/mark-labels-printed/',
            {'product_ids': [prod.id]},
            format='json',
        )
        self.assertEqual(cross_res.status_code, status.HTTP_200_OK)
        self.assertEqual(cross_res.data['updated_count'], 0)
        prod.refresh_from_db()
        self.assertTrue(prod.needs_label_reprint)

        # Owner A marks label printed -> resets flag to False
        self.client.force_authenticate(user=self.owner_a)
        clear_res = self.client.post(
            '/api/inventory/products/mark-labels-printed/',
            {'product_ids': [prod.id]},
            format='json',
        )
        self.assertEqual(clear_res.status_code, status.HTTP_200_OK)
        self.assertEqual(clear_res.data['updated_count'], 1)
        prod.refresh_from_db()
        self.assertFalse(prod.needs_label_reprint)

    def test_generate_barcode_single_and_bulk_endpoints(self):
        # Create legacy products and simulate missing barcodes via QuerySet.update
        p1 = Product.objects.create(
            shop=self.shop_a,
            name='Legacy Item 1',
            selling_price=Decimal('90.00'),
        )
        p2 = Product.objects.create(
            shop=self.shop_a,
            name='Legacy Item 2',
            selling_price=Decimal('140.00'),
        )
        Product.objects.filter(id__in=[p1.id, p2.id]).update(barcode=None)

        self.client.force_authenticate(user=self.owner_a)

        # Single endpoint generates EAN-13 for p1
        single_res = self.client.post(
            f'/api/inventory/products/{p1.public_id}/generate-barcode/',
            {},
            format='json',
        )
        self.assertEqual(single_res.status_code, status.HTTP_200_OK)
        self.assertTrue(single_res.data['barcode'].startswith('20'))
        self.assertTrue(is_valid_ean13(single_res.data['barcode']))
        self.assertTrue(
            AuditLog.objects.filter(shop=self.shop_a, action='BARCODE_GENERATED').exists()
        )

        # Bulk endpoint fills remaining p2
        bulk_res = self.client.post('/api/inventory/products/generate-missing-barcodes/', {}, format='json')
        self.assertEqual(bulk_res.status_code, status.HTTP_200_OK)
        self.assertEqual(bulk_res.data['updated_count'], 1)
        p2.refresh_from_db()
        self.assertTrue(p2.barcode.startswith('20'))
        self.assertTrue(is_valid_ean13(p2.barcode))
        self.assertTrue(
            AuditLog.objects.filter(shop=self.shop_a, action='BARCODES_BULK_GENERATED').exists()
        )
