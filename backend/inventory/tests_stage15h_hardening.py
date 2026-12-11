from datetime import timedelta
from decimal import Decimal
from io import StringIO

from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from core.models import AuditLog, Shop, ShopSettings, User
from inventory.models import Category, Product, ProductBatch, StockAdjustment, StockMovement


class Stage15HInventoryHardeningTests(APITestCase):
    def setUp(self):
        self.client = APIClient()
        self.shop_a = Shop.objects.create(name='Inv Shop A')
        self.shop_b = Shop.objects.create(name='Inv Shop B')
        ShopSettings.objects.get_or_create(shop=self.shop_a)
        ShopSettings.objects.get_or_create(shop=self.shop_b)

        self.owner_a = User.objects.create_user(
            username='inv_owner_a', password='Password123!', shop=self.shop_a, role=User.Role.OWNER
        )
        self.owner_b = User.objects.create_user(
            username='inv_owner_b', password='Password123!', shop=self.shop_b, role=User.Role.OWNER
        )

        self.cat_a = Category.objects.create(shop=self.shop_a, name='Dairy')
        self.cat_b = Category.objects.create(shop=self.shop_b, name='Electronics')

        self.milk = Product.objects.create(
            shop=self.shop_a,
            category=self.cat_a,
            name='Fresh Milk 1L',
            barcode='4791110001001',
            cost_price=Decimal('250.00'),
            selling_price=Decimal('320.00'),
            stock_quantity=Decimal('10.000'),
            reorder_level=Decimal('2.000'),
        )
        self.batch_early = ProductBatch.objects.create(
            shop=self.shop_a,
            product=self.milk,
            batch_number='MILK-EARLY',
            expiry_date=timezone.localdate() + timedelta(days=5),
            quantity_received=Decimal('4.000'),
            quantity_remaining=Decimal('4.000'),
            unit_cost=Decimal('250.00'),
        )
        self.batch_late = ProductBatch.objects.create(
            shop=self.shop_a,
            product=self.milk,
            batch_number='MILK-LATE',
            expiry_date=timezone.localdate() + timedelta(days=30),
            quantity_received=Decimal('6.000'),
            quantity_remaining=Decimal('6.000'),
            unit_cost=Decimal('250.00'),
        )
        self.other_prod = Product.objects.create(
            shop=self.shop_b,
            category=self.cat_b,
            name='TV Cable',
            barcode='4792220002002',
            cost_price=Decimal('100.00'),
            selling_price=Decimal('200.00'),
            stock_quantity=Decimal('5.000'),
        )

    def test_patch_stock_quantity_is_read_only_and_ignored(self):
        """
        Fix 3a: PATCH /api/inventory/products/{public_id}/ must NOT allow direct mutation of stock_quantity.
        """
        self.client.force_authenticate(user=self.owner_a)
        res = self.client.patch(
            f'/api/inventory/products/{self.milk.public_id}/',
            {'stock_quantity': '999.000', 'selling_price': '350.00'},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.milk.refresh_from_db()
        self.assertEqual(self.milk.selling_price, Decimal('350.00'))
        self.assertEqual(self.milk.stock_quantity, Decimal('10.000'))

    def test_adjust_stock_reconciles_fefo_batches_creates_adjustment_and_blocks_drift(self):
        """
        Fix 3b: Legacy adjust-stock routes through the unified service function: creates StockAdjustment,
        deducts batches in FEFO order, and rejects (400) if existing batch totals are out of sync.
        """
        self.client.force_authenticate(user=self.owner_a)
        res = self.client.post(
            f'/api/inventory/products/{self.milk.public_id}/adjust-stock/',
            {'stock_quantity': '5.000', 'notes': 'Routine count shrink'},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)

        self.milk.refresh_from_db()
        self.batch_early.refresh_from_db()
        self.batch_late.refresh_from_db()
        self.assertEqual(self.milk.stock_quantity, Decimal('5.000'))
        self.assertEqual(self.batch_early.quantity_remaining, Decimal('0.000'))
        self.assertEqual(self.batch_late.quantity_remaining, Decimal('5.000'))
        self.assertTrue(
            StockAdjustment.objects.filter(
                shop=self.shop_a,
                product=self.milk,
                quantity_change=Decimal('-5.000'),
            ).exists()
        )
        self.assertTrue(
            StockMovement.objects.filter(
                shop=self.shop_a,
                product=self.milk,
                movement_type=StockMovement.MovementType.ADJUSTMENT,
                quantity_change=Decimal('-5.000'),
            ).exists()
        )
        self.assertTrue(AuditLog.objects.filter(shop=self.shop_a, action='STOCK_ADJUSTED').exists())

        # Inject a manual DB drift: batch sum (5.000) != stock_quantity (9.000) -> adjustment MUST fail with 400
        self.milk.stock_quantity = Decimal('9.000')
        self.milk.save(update_fields=['stock_quantity'])

        drift_res = self.client.post(
            f'/api/inventory/products/{self.milk.public_id}/adjust-stock/',
            {'stock_quantity': '4.000', 'notes': 'Attempt while drifted'},
            format='json',
        )
        self.assertEqual(drift_res.status_code, status.HTTP_400_BAD_REQUEST)

        drift_adj = self.client.post(
            '/api/inventory/adjustments/',
            {
                'product': self.milk.id,
                'adjustment_type': 'AUDIT_CORRECTION',
                'quantity_change': '-1.000',
                'reason': 'Attempt adjustment while drifted',
            },
            format='json',
        )
        self.assertEqual(drift_adj.status_code, status.HTTP_400_BAD_REQUEST)

    def test_legacy_upload_csv_returns_410_gone(self):
        """
        Fix 3c: Legacy POST /api/inventory/products/upload-csv/ returns 410 Gone pointing to Stage 13 import.
        """
        self.client.force_authenticate(user=self.owner_a)
        csv_file = SimpleUploadedFile(
            'products.csv',
            b'name,barcode,selling_price\nTest,123,10.00\n',
            content_type='text/csv',
        )
        res = self.client.post(
            '/api/inventory/products/upload-csv/',
            {'file': csv_file},
            format='multipart',
        )
        self.assertEqual(res.status_code, status.HTTP_410_GONE)
        self.assertIn('/api/inventory/import/', str(res.data))

    def test_check_stock_integrity_command_is_read_only_and_detects_mismatch(self):
        """
        Fix 3d: check_stock_integrity management command detects injected batch drift without mutating DB.
        """
        out_ok = StringIO()
        call_command('check_stock_integrity', stdout=out_ok)
        self.assertNotIn(self.milk.name, out_ok.getvalue())

        # Inject drift: stock=12.000 while batches=10.000
        self.milk.stock_quantity = Decimal('12.000')
        self.milk.save(update_fields=['stock_quantity'])

        out_bad = StringIO()
        call_command('check_stock_integrity', stdout=out_bad)
        text = out_bad.getvalue()
        self.assertIn(self.shop_a.name, text)
        self.assertIn(self.milk.name, text)

        # Command must be strictly read-only
        self.milk.refresh_from_db()
        self.assertEqual(self.milk.stock_quantity, Decimal('12.000'))

    def test_inventory_uuid_filters_reject_ints_garbage_and_isolate_tenants(self):
        """
        Fix 4: ProductViewSet (?category=) and ProductBatchFilter/StockAdjustmentFilter (?product=)
        accept UUID public_id only, return 400 for ints/garbage, and empty for another shop's UUID.
        """
        self.client.force_authenticate(user=self.owner_a)
        ok_cat = self.client.get(f'/api/inventory/products/?category={self.cat_a.public_id}')
        self.assertEqual(ok_cat.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_cat.data['count'], 1)

        other_cat = self.client.get(f'/api/inventory/products/?category={self.cat_b.public_id}')
        self.assertEqual(other_cat.status_code, status.HTTP_200_OK)
        self.assertEqual(other_cat.data['count'], 0)

        for bad_val in [str(self.cat_a.id), 'garbage-uuid']:
            self.assertEqual(
                self.client.get(f'/api/inventory/products/?category={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )

        ok_batch = self.client.get(f'/api/inventory/batches/?product={self.milk.public_id}')
        self.assertEqual(ok_batch.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_batch.data['count'], 2)

        other_batch = self.client.get(f'/api/inventory/batches/?product={self.other_prod.public_id}')
        self.assertEqual(other_batch.status_code, status.HTTP_200_OK)
        self.assertEqual(other_batch.data['count'], 0)

        for bad_val in [str(self.milk.id), 'bad-product-id']:
            self.assertEqual(
                self.client.get(f'/api/inventory/batches/?product={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )
            self.assertEqual(
                self.client.get(f'/api/inventory/adjustments/?product={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )
