from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, User
from inventory.models import Product, ProductBatch, StockAdjustment, StockMovement
from purchasing.models import Supplier


class Stage3CBatchesAndAdjustmentsTests(APITestCase):
    """
    Stage 3C tests covering:
    - StockAdjustment creation (DAMAGE, EXPIRED, AUDIT_CORRECTION), negative-stock prevention,
      StockMovement + AuditLog integration, and immutability
    - GRN creating ProductBatch with batch_number & expiry_date
    - POS Invoice FEFO batch deduction (earliest expiry first, nulls last)
    - /api/inventory/batches/ filters (expiring_within_days, has_stock, product)
    - RBAC v2 across all 5 roles + ShopSettings toggles + cross-tenant isolation
    """

    def setUp(self):
        self.shop = Shop.objects.create(
            name='Batch & Expiry Mart A',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner = User.objects.create_user(
            username='s3c_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.manager = User.objects.create_user(
            username='s3c_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
        )
        self.inv_manager = User.objects.create_user(
            username='s3c_invmgr',
            password='Password123!',
            shop=self.shop,
            role=User.Role.INVENTORY_MANAGER,
        )
        self.accountant = User.objects.create_user(
            username='s3c_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.cashier = User.objects.create_user(
            username='s3c_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )
        self.supplier = Supplier.objects.create(
            shop=self.shop,
            name='Fresh Foods Distributor',
            phone='0112223334',
        )
        self.yogurt = Product.objects.create(
            shop=self.shop,
            name='Curd Pot 500g',
            barcode='CURD-500',
            cost_price=Decimal('100.00'),
            selling_price=Decimal('180.00'),
            stock_quantity=Decimal('0.000'),
        )
        self.tea = Product.objects.create(
            shop=self.shop,
            name='Ceylon Tea 250g',
            barcode='TEA-250',
            cost_price=Decimal('200.00'),
            selling_price=Decimal('300.00'),
            stock_quantity=Decimal('10.000'),
        )

        # Shop B for cross-tenant isolation
        self.shop_b = Shop.objects.create(
            name='Batch Mart B',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner_b = User.objects.create_user(
            username='s3c_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )
        self.product_b = Product.objects.create(
            shop=self.shop_b,
            name='Shop B Item',
            barcode='B-999',
            cost_price=Decimal('50.00'),
            selling_price=Decimal('90.00'),
            stock_quantity=Decimal('10.000'),
        )
        self.batch_b = ProductBatch.objects.create(
            shop=self.shop_b,
            product=self.product_b,
            batch_number='B-BATCH-01',
            expiry_date=timezone.localdate() + timedelta(days=5),
            quantity_received=Decimal('10.000'),
            quantity_remaining=Decimal('10.000'),
            unit_cost=Decimal('50.00'),
        )

    def test_stock_adjustments_validation_audit_and_immutability(self):
        self.client.force_authenticate(user=self.owner)
        batch = ProductBatch.objects.create(
            shop=self.shop,
            product=self.tea,
            batch_number='TEA-BATCH-1',
            expiry_date=timezone.localdate() + timedelta(days=45),
            quantity_received=Decimal('10.000'),
            quantity_remaining=Decimal('10.000'),
            unit_cost=Decimal('200.00'),
        )

        # 1) DAMAGE with positive quantity_change -> 400
        bad_sign = self.client.post(
            '/api/inventory/adjustments/',
            data={
                'product': self.tea.id,
                'adjustment_type': 'DAMAGE',
                'quantity_change': '2.000',
                'reason': 'Invalid positive damage',
            },
            format='json',
        )
        self.assertEqual(bad_sign.status_code, status.HTTP_400_BAD_REQUEST)

        # 2) Zero quantity_change -> 400
        bad_zero = self.client.post(
            '/api/inventory/adjustments/',
            data={
                'product': self.tea.id,
                'adjustment_type': 'AUDIT_CORRECTION',
                'quantity_change': '0.000',
                'reason': 'Zero change',
            },
            format='json',
        )
        self.assertEqual(bad_zero.status_code, status.HTTP_400_BAD_REQUEST)

        # 3) Valid DAMAGE linked to batch (-3.000)
        dmg_res = self.client.post(
            '/api/inventory/adjustments/',
            data={
                'product': self.tea.id,
                'batch': batch.id,
                'adjustment_type': 'DAMAGE',
                'quantity_change': '-3.000',
                'reason': '3 packs torn during stacking',
            },
            format='json',
        )
        self.assertEqual(dmg_res.status_code, status.HTTP_201_CREATED, dmg_res.data)

        self.tea.refresh_from_db()
        batch.refresh_from_db()
        self.assertEqual(self.tea.stock_quantity, Decimal('7.000'))
        self.assertEqual(batch.quantity_remaining, Decimal('7.000'))

        self.assertTrue(
            StockMovement.objects.filter(
                shop=self.shop,
                product=self.tea,
                movement_type=StockMovement.MovementType.ADJUSTMENT,
                quantity_change=Decimal('-3.000'),
                reference_type='StockAdjustment',
                reference_id=str(dmg_res.data['public_id']),
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop,
                action='STOCK_ADJUSTED',
                target_id=str(dmg_res.data['public_id']),
            ).exists()
        )

        # 4) Positive AUDIT_CORRECTION (+5.000)
        audit_res = self.client.post(
            '/api/inventory/adjustments/',
            data={
                'product': self.tea.id,
                'adjustment_type': 'AUDIT_CORRECTION',
                'quantity_change': '5.000',
                'reason': 'Found uncounted carton during audit',
            },
            format='json',
        )
        self.assertEqual(audit_res.status_code, status.HTTP_201_CREATED, audit_res.data)
        self.tea.refresh_from_db()
        self.assertEqual(self.tea.stock_quantity, Decimal('12.000'))

        # 5) Attempting to drop stock below 0 -> 400
        neg_res = self.client.post(
            '/api/inventory/adjustments/',
            data={
                'product': self.tea.id,
                'adjustment_type': 'EXPIRED',
                'quantity_change': '-20.000',
                'reason': 'Would go negative',
            },
            format='json',
        )
        self.assertEqual(neg_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.tea.refresh_from_db()
        self.assertEqual(self.tea.stock_quantity, Decimal('12.000'))

        # 6) Hard delete blocked via API (405) & ORM (ValueError)
        del_res = self.client.delete(f"/api/inventory/adjustments/{dmg_res.data['public_id']}/")
        self.assertEqual(del_res.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        adj_obj = StockAdjustment.objects.get(public_id=dmg_res.data['public_id'])
        with self.assertRaises(ValueError):
            adj_obj.delete()

    def test_grn_creates_batches_and_pos_deducts_in_fefo_order(self):
        today = timezone.localdate()
        self.client.force_authenticate(user=self.owner)

        # Receive later-expiring batch first (60 days), then soon-expiring batch (10 days), then no-expiry batch
        grn1 = self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier.id,
                'payment_method': 'CASH',
                'items': [
                    {
                        'product_id': self.yogurt.id,
                        'quantity': '5.000',
                        'unit_cost': '100.00',
                        'batch_number': 'B-LATE',
                        'expiry_date': (today + timedelta(days=60)).isoformat(),
                    },
                    {
                        'product_id': self.yogurt.id,
                        'quantity': '5.000',
                        'unit_cost': '110.00',
                        'batch_number': 'B-SOON',
                        'expiry_date': (today + timedelta(days=10)).isoformat(),
                    },
                    {
                        'product_id': self.yogurt.id,
                        'quantity': '5.000',
                        'unit_cost': '120.00',
                        'batch_number': 'B-NOEXP',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(grn1.status_code, status.HTTP_201_CREATED, grn1.data)

        # Verify expiring_within_days=30 returns only B-SOON
        exp_res = self.client.get(
            f'/api/inventory/batches/?product={self.yogurt.public_id}&expiring_within_days=30'
        )
        self.assertEqual(exp_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [b['batch_number'] for b in exp_res.data['results']],
            ['B-SOON'],
        )

        # Sell 7.000 units via POS -> FEFO must exhaust B-SOON (5.000) and take 2.000 from B-LATE
        sale_res = self.client.post(
            '/api/sales/invoices/',
            data={
                'payment_method': 'CASH',
                'items': [{'product_id': self.yogurt.id, 'quantity': '7.000'}],
            },
            format='json',
        )
        self.assertEqual(sale_res.status_code, status.HTTP_201_CREATED, sale_res.data)

        b_soon = ProductBatch.objects.get(shop=self.shop, product=self.yogurt, batch_number='B-SOON')
        b_late = ProductBatch.objects.get(shop=self.shop, product=self.yogurt, batch_number='B-LATE')
        b_noexp = ProductBatch.objects.get(shop=self.shop, product=self.yogurt, batch_number='B-NOEXP')

        self.assertEqual(b_soon.quantity_remaining, Decimal('0.000'))
        self.assertEqual(b_late.quantity_remaining, Decimal('3.000'))
        self.assertEqual(b_noexp.quantity_remaining, Decimal('5.000'))

        # Verify has_stock=true excludes exhausted B-SOON
        in_stock_res = self.client.get(
            f'/api/inventory/batches/?product={self.yogurt.public_id}&has_stock=true'
        )
        self.assertEqual(in_stock_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [b['batch_number'] for b in in_stock_res.data['results']],
            ['B-LATE', 'B-NOEXP'],
        )

    def test_rbac_permissions_and_cross_tenant_isolation(self):
        batch = ProductBatch.objects.create(
            shop=self.shop,
            product=self.tea,
            batch_number='RBAC-B1',
            expiry_date=timezone.localdate() + timedelta(days=15),
            quantity_received=Decimal('10.000'),
            quantity_remaining=Decimal('10.000'),
            unit_cost=Decimal('200.00'),
        )
        adj_payload = {
            'product': self.tea.id,
            'adjustment_type': 'DAMAGE',
            'quantity_change': '-1.000',
            'reason': 'Broken jar',
        }

        # CASHIER -> 403 on batches & adjustments
        self.client.force_authenticate(user=self.cashier)
        self.assertEqual(self.client.get('/api/inventory/batches/').status_code, 403)
        self.assertEqual(self.client.get('/api/inventory/adjustments/').status_code, 403)
        self.assertEqual(
            self.client.post('/api/inventory/adjustments/', adj_payload, format='json').status_code,
            403,
        )

        # ACCOUNTANT -> 200 GET, 403 POST
        self.client.force_authenticate(user=self.accountant)
        self.assertEqual(self.client.get('/api/inventory/batches/').status_code, 200)
        self.assertEqual(self.client.get('/api/inventory/adjustments/').status_code, 200)
        self.assertEqual(
            self.client.post('/api/inventory/adjustments/', adj_payload, format='json').status_code,
            403,
        )

        # INVENTORY_MANAGER -> 200 GET, 201 POST
        self.client.force_authenticate(user=self.inv_manager)
        self.assertEqual(self.client.get('/api/inventory/batches/').status_code, 200)
        self.assertEqual(
            self.client.post('/api/inventory/adjustments/', adj_payload, format='json').status_code,
            201,
        )

        # MANAGER with toggles off -> 403; when managers_can_edit_products=True -> 200 & 201 (cost hidden)
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(self.client.get('/api/inventory/batches/').status_code, 403)
        self.assertEqual(
            self.client.post('/api/inventory/adjustments/', adj_payload, format='json').status_code,
            403,
        )

        settings_obj = self.shop.settings
        settings_obj.managers_can_edit_products = True
        settings_obj.save()
        self.manager.refresh_from_db()
        self.client.force_authenticate(user=self.manager)
        batch_res = self.client.get(f'/api/inventory/batches/{batch.public_id}/')
        self.assertEqual(batch_res.status_code, 200)
        self.assertNotIn('unit_cost', batch_res.data)
        self.assertEqual(
            self.client.post('/api/inventory/adjustments/', adj_payload, format='json').status_code,
            201,
        )

        # Cross-tenant isolation: Shop A owner cannot view Shop B batch or adjust Shop B product
        self.client.force_authenticate(user=self.owner)
        self.assertEqual(
            self.client.get(f'/api/inventory/batches/{self.batch_b.public_id}/').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        spoof = self.client.post(
            '/api/inventory/adjustments/',
            data={
                'product': self.product_b.id,
                'adjustment_type': 'DAMAGE',
                'quantity_change': '-1.000',
                'reason': 'Cross tenant spoof',
            },
            format='json',
        )
        self.assertEqual(spoof.status_code, status.HTTP_400_BAD_REQUEST)
