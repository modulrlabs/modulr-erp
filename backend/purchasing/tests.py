from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, User
from inventory.models import Product, StockMovement
from purchasing.models import GRN, Supplier, SupplierPayment


class PurchasingGRNAndPayablesTests(APITestCase):
    """
    Stage 3B tests for:
    - Supplier CRUD, soft delete, payable guards, and ?has_payable filtering
    - Atomic GRN creation, stock increment, Weighted Average cost_price, StockMovement, and Supplier payables
    - SupplierPayment settlement & overpayment rejection
    - GRN & SupplierPayment immutability
    - RBAC v2 enforcement across all 5 roles + ShopSettings.managers_can_manage_purchasing
    - Cross-tenant isolation
    """

    def setUp(self):
        self.shop = Shop.objects.create(
            name='Purchasing Mart A',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner = User.objects.create_user(
            username='pur_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.manager = User.objects.create_user(
            username='pur_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
        )
        self.inv_manager = User.objects.create_user(
            username='pur_invmgr',
            password='Password123!',
            shop=self.shop,
            role=User.Role.INVENTORY_MANAGER,
        )
        self.accountant = User.objects.create_user(
            username='pur_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.cashier = User.objects.create_user(
            username='pur_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )

        self.supplier = Supplier.objects.create(
            shop=self.shop,
            name='Lanka Wholesale Co',
            contact_person='Ruwan',
            phone='0112345678',
        )
        self.tea = Product.objects.create(
            shop=self.shop,
            name='Ceylon Tea 500g',
            barcode='TEA-500',
            cost_price=Decimal('100.00'),
            selling_price=Decimal('160.00'),
            stock_quantity=Decimal('10.000'),
        )
        self.milk = Product.objects.create(
            shop=self.shop,
            name='Milk Powder 400g',
            barcode='MILK-400',
            cost_price=Decimal('50.00'),
            selling_price=Decimal('150.00'),
            stock_quantity=Decimal('0.000'),
        )

        # Shop B for cross-tenant isolation tests
        self.shop_b = Shop.objects.create(
            name='Purchasing Mart B',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner_b = User.objects.create_user(
            username='pur_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )
        self.supplier_b = Supplier.objects.create(
            shop=self.shop_b,
            name='Shop B Vendor',
            phone='0779999999',
        )
        self.product_b = Product.objects.create(
            shop=self.shop_b,
            name='Shop B Item',
            barcode='B-100',
            cost_price=Decimal('80.00'),
            selling_price=Decimal('120.00'),
            stock_quantity=Decimal('5.000'),
        )

    def test_grn_creation_updates_stock_weighted_avg_cost_and_payable(self):
        self.client.force_authenticate(user=self.owner)

        # 1) Weighted average when old_qty > 0:
        # ((10 * 100.00) + (10 * 200.00)) / (10 + 10) = 150.00
        res1 = self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier.id,
                'supplier_invoice_number': 'SUP-INV-01',
                'payment_method': 'CASH',
                'amount_paid': '500.00',
                'items': [
                    {'product_id': self.tea.id, 'quantity': '10.000', 'unit_cost': '200.00'},
                ],
            },
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED, res1.data)
        self.assertEqual(res1.data['grn_number'], 'GRN-00001')
        self.assertEqual(Decimal(str(res1.data['total_amount'])), Decimal('2000.00'))
        self.assertEqual(Decimal(str(res1.data['amount_paid'])), Decimal('500.00'))
        self.assertEqual(Decimal(str(res1.data['credit_amount'])), Decimal('1500.00'))

        self.tea.refresh_from_db()
        self.supplier.refresh_from_db()
        self.assertEqual(self.tea.stock_quantity, Decimal('20.000'))
        self.assertEqual(self.tea.cost_price, Decimal('150.00'))
        self.assertEqual(self.supplier.total_payable_balance, Decimal('1500.00'))

        movement = StockMovement.objects.filter(
            shop=self.shop, product=self.tea, movement_type=StockMovement.MovementType.PURCHASE
        ).first()
        self.assertIsNotNone(movement)
        self.assertEqual(movement.quantity_change, Decimal('10.000'))
        self.assertEqual(movement.balance_after, Decimal('20.000'))

        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop, action='GRN_CREATED', target_id=str(res1.data['public_id'])
            ).exists()
        )

        # 2) When old_qty == 0, cost_price becomes new unit_cost directly
        res2 = self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier.id,
                'payment_method': 'CREDIT',
                'items': [
                    {'product_id': self.milk.id, 'quantity': '5.000', 'unit_cost': '120.00'},
                ],
            },
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED, res2.data)
        self.assertEqual(res2.data['grn_number'], 'GRN-00002')
        self.assertEqual(Decimal(str(res2.data['credit_amount'])), Decimal('600.00'))

        self.milk.refresh_from_db()
        self.supplier.refresh_from_db()
        self.assertEqual(self.milk.stock_quantity, Decimal('5.000'))
        self.assertEqual(self.milk.cost_price, Decimal('120.00'))
        self.assertEqual(self.supplier.total_payable_balance, Decimal('2100.00'))

    def test_supplier_payment_reduces_payable_and_rejects_overpayment(self):
        self.client.force_authenticate(user=self.owner)
        self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier.id,
                'payment_method': 'CREDIT',
                'items': [
                    {'product_id': self.tea.id, 'quantity': '5.000', 'unit_cost': '200.00'},
                ],
            },
            format='json',
        )
        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('1000.00'))

        # Partial payment succeeds
        pay_res = self.client.post(
            '/api/purchasing/payments/',
            data={
                'supplier': self.supplier.id,
                'amount_paid': '400.00',
                'payment_method': 'BANK_TRANSFER',
                'reference_number': 'TXN-987',
            },
            format='json',
        )
        self.assertEqual(pay_res.status_code, status.HTTP_201_CREATED, pay_res.data)
        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('600.00'))
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop,
                action='SUPPLIER_PAYMENT_RECORDED',
                target_id=str(pay_res.data['public_id']),
            ).exists()
        )

        # Overpayment (> 600.00) must fail with 400
        over_res = self.client.post(
            '/api/purchasing/payments/',
            data={
                'supplier': self.supplier.id,
                'amount_paid': '650.00',
                'payment_method': 'CASH',
            },
            format='json',
        )
        self.assertEqual(over_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('600.00'))

    def test_supplier_soft_delete_has_payable_filter_and_grn_immutability(self):
        self.client.force_authenticate(user=self.owner)
        grn_res = self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier.id,
                'payment_method': 'CREDIT',
                'items': [{'product_id': self.tea.id, 'quantity': '1.000', 'unit_cost': '100.00'}],
            },
            format='json',
        )
        grn_public_id = grn_res.data['public_id']

        zero_supplier = Supplier.objects.create(shop=self.shop, name='Zero Balance Vendor')

        # Filter has_payable=true
        list_res = self.client.get('/api/purchasing/suppliers/?has_payable=true')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [s['public_id'] for s in list_res.data['results']],
            [str(self.supplier.public_id)],
        )

        # Cannot delete supplier with payable balance > 0
        del_fail = self.client.delete(f'/api/purchasing/suppliers/{self.supplier.public_id}/')
        self.assertEqual(del_fail.status_code, status.HTTP_400_BAD_REQUEST)

        # Soft delete succeeds for zero-balance supplier
        del_ok = self.client.delete(f'/api/purchasing/suppliers/{zero_supplier.public_id}/')
        self.assertEqual(del_ok.status_code, status.HTTP_204_NO_CONTENT)
        zero_supplier.refresh_from_db()
        self.assertTrue(zero_supplier.is_deleted)

        # GRN and SupplierPayment block hard DELETE via API (405) and ORM
        self.assertEqual(
            self.client.delete(f'/api/purchasing/grns/{grn_public_id}/').status_code,
            status.HTTP_405_METHOD_NOT_ALLOWED,
        )
        self.assertEqual(
            self.client.patch(f'/api/purchasing/grns/{grn_public_id}/', data={}).status_code,
            status.HTTP_405_METHOD_NOT_ALLOWED,
        )
        grn_obj = GRN.objects.get(public_id=grn_public_id)
        with self.assertRaises(ValueError):
            grn_obj.delete()

        pay_res = self.client.post(
            '/api/purchasing/payments/',
            data={'supplier': self.supplier.id, 'amount_paid': '50.00', 'payment_method': 'CASH'},
            format='json',
        )
        pay_obj = SupplierPayment.objects.get(public_id=pay_res.data['public_id'])
        self.assertEqual(
            self.client.delete(f'/api/purchasing/payments/{pay_obj.public_id}/').status_code,
            status.HTTP_405_METHOD_NOT_ALLOWED,
        )
        with self.assertRaises(ValueError):
            pay_obj.delete()

    def test_rbac_permissions_across_all_five_roles(self):
        supplier_payload = {'name': 'RBAC Vendor'}
        grn_payload = {
            'supplier': self.supplier.id,
            'payment_method': 'CASH',
            'items': [{'product_id': self.tea.id, 'quantity': '1.000', 'unit_cost': '100.00'}],
        }

        # CASHIER -> 403 everywhere
        self.client.force_authenticate(user=self.cashier)
        self.assertEqual(self.client.get('/api/purchasing/suppliers/').status_code, 403)
        self.assertEqual(
            self.client.post('/api/purchasing/suppliers/', supplier_payload, format='json').status_code,
            403,
        )
        self.assertEqual(self.client.get('/api/purchasing/grns/').status_code, 403)
        self.assertEqual(self.client.get('/api/purchasing/payments/').status_code, 403)

        # ACCOUNTANT -> 200 on GET, 403 on writes
        self.client.force_authenticate(user=self.accountant)
        self.assertEqual(self.client.get('/api/purchasing/suppliers/').status_code, 200)
        self.assertEqual(self.client.get('/api/purchasing/grns/').status_code, 200)
        self.assertEqual(self.client.get('/api/purchasing/payments/').status_code, 200)
        self.assertEqual(
            self.client.post('/api/purchasing/suppliers/', supplier_payload, format='json').status_code,
            403,
        )
        self.assertEqual(
            self.client.post('/api/purchasing/grns/', grn_payload, format='json').status_code,
            403,
        )

        # INVENTORY_MANAGER -> 200 / 201
        self.client.force_authenticate(user=self.inv_manager)
        self.assertEqual(self.client.get('/api/purchasing/suppliers/').status_code, 200)
        self.assertEqual(
            self.client.post('/api/purchasing/grns/', grn_payload, format='json').status_code,
            201,
        )

        # MANAGER with managers_can_manage_purchasing=False -> 403 on all purchasing endpoints
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(self.client.get('/api/purchasing/suppliers/').status_code, 403)
        self.assertEqual(self.client.get('/api/purchasing/grns/').status_code, 403)
        self.assertEqual(
            self.client.post('/api/purchasing/grns/', grn_payload, format='json').status_code,
            403,
        )

        # Enable managers_can_manage_purchasing -> MANAGER succeeds
        settings_obj = self.shop.settings
        settings_obj.managers_can_manage_purchasing = True
        settings_obj.save()
        self.manager.refresh_from_db()
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(self.client.get('/api/purchasing/suppliers/').status_code, 200)
        self.assertEqual(
            self.client.post('/api/purchasing/suppliers/', supplier_payload, format='json').status_code,
            201,
        )

    def test_cross_tenant_isolation(self):
        self.client.force_authenticate(user=self.owner)

        # Cannot list or retrieve Shop B supplier
        list_res = self.client.get('/api/purchasing/suppliers/')
        ids = [s['public_id'] for s in list_res.data['results']]
        self.assertNotIn(str(self.supplier_b.public_id), ids)
        self.assertEqual(
            self.client.get(f'/api/purchasing/suppliers/{self.supplier_b.public_id}/').status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Cannot create GRN referencing Shop B supplier or Shop B product
        spoof_sup = self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier_b.id,
                'items': [{'product_id': self.tea.id, 'quantity': '1.000', 'unit_cost': '50.00'}],
            },
            format='json',
        )
        self.assertEqual(spoof_sup.status_code, status.HTTP_400_BAD_REQUEST)

        spoof_prod = self.client.post(
            '/api/purchasing/grns/',
            data={
                'supplier': self.supplier.id,
                'items': [{'product_id': self.product_b.id, 'quantity': '1.000', 'unit_cost': '50.00'}],
            },
            format='json',
        )
        self.assertEqual(spoof_prod.status_code, status.HTTP_400_BAD_REQUEST)
