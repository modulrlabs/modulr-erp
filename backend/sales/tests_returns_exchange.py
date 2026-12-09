from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, User
from inventory.models import Product, ProductBatch, StockMovement
from sales.models import (
    Customer,
    Invoice,
    RegisterShift,
    SalesReturn,
)


class Stage9SalesReturnsAndExchangeTests(APITestCase):
    """
    Comprehensive tests for Stage 9:
    - Partial & full returns via POST /api/sales/returns/ with sequential Credit Note (CN-00001)
    - Condition handling (RESTOCK -> RETURN_RESTOCK vs DAMAGED -> DAMAGED_WRITEOFF, no stock increase)
    - Proportional invoice-level discount allocation and paid-amount refund caps
    - Cost snapshot & profit reversal accuracy in /reports/profit/ & /reports/summary/
    - RegisterShift cash refund deduction & close variance reconciliation
    - Item Exchange (higher-value pay difference & lower-value cash refund difference)
    - Cashier inline Manager/Owner approval (password & hashed PIN) & return window enforcement
    - Returns by Cashier fraud monitoring report (/api/sales/reports/returns-by-cashier/)
    - Multi-tenant isolation, RBAC cost-field stripping, and immutable AuditLog/delete guards
    """

    def setUp(self):
        self.shop = Shop.objects.create(
            name='ReturnGuard Mart',
            enable_credit_module=True,
            is_active=True,
        )
        self.shop_b = Shop.objects.create(
            name='Rival Mart',
            enable_credit_module=True,
            is_active=True,
        )

        self.owner = User.objects.create_user(
            username='rg_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
            first_name='Owner',
            last_name='Silva',
        )
        self.manager = User.objects.create_user(
            username='rg_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
            first_name='Nimal',
            last_name='Perera',
        )
        self.cashier = User.objects.create_user(
            username='rg_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
            first_name='Kasun',
            last_name='Fernando',
        )
        self.accountant = User.objects.create_user(
            username='rg_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.inv_mgr = User.objects.create_user(
            username='rg_inv',
            password='Password123!',
            shop=self.shop,
            role=User.Role.INVENTORY_MANAGER,
        )
        self.owner_b = User.objects.create_user(
            username='rival_owner',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )

        self.customer = Customer.objects.create(
            shop=self.shop,
            name='Kamal Traders',
            phone='0771234567',
        )
        self.rice = Product.objects.create(
            shop=self.shop,
            name='Basmati Rice 5kg',
            cost_price=Decimal('400.00'),
            selling_price=Decimal('600.00'),
            stock_quantity=Decimal('20.000'),
        )
        self.sugar = Product.objects.create(
            shop=self.shop,
            name='White Sugar 1kg',
            cost_price=Decimal('250.00'),
            selling_price=Decimal('400.00'),
            stock_quantity=Decimal('30.000'),
        )
        self.tea = Product.objects.create(
            shop=self.shop,
            name='Ceylon Tea 200g',
            cost_price=Decimal('200.00'),
            selling_price=Decimal('300.00'),
            stock_quantity=Decimal('25.000'),
        )
        self.jacket = Product.objects.create(
            shop=self.shop,
            name='Premium Kettle',
            cost_price=Decimal('450.00'),
            selling_price=Decimal('700.00'),
            stock_quantity=Decimal('10.000'),
        )

    def _create_invoice(
        self,
        user,
        items,
        payment_method='CASH',
        discount='0.00',
        amount_paid=None,
        customer=None,
    ):
        self.client.force_authenticate(user=user)
        payload = {
            'payment_method': payment_method,
            'discount': discount,
            'items': items,
        }
        if customer is not None:
            payload['customer'] = customer.id
        if amount_paid is not None:
            payload['amount_paid'] = amount_paid
        res = self.client.post('/api/sales/invoices/', data=payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        return res.data

    def test_partial_return_restock_vs_damaged_and_immutable_delete_guard(self):
        """
        Returning items with RESTOCK restores sellable stock + RETURN_RESTOCK movement;
        DAMAGED leaves sellable stock unchanged + writes DAMAGED_WRITEOFF movement.
        Sequential partial returns transition Invoice from PARTIALLY_RETURNED -> RETURNED.
        """
        inv = self._create_invoice(
            self.owner,
            items=[
                {'product_id': self.rice.id, 'quantity': '2.000'},
                {'product_id': self.sugar.id, 'quantity': '1.000'},
            ],
        )
        rice_item = next(i for i in inv['items'] if i['product'] == self.rice.id)
        sugar_item = next(i for i in inv['items'] if i['product'] == self.sugar.id)

        # Rice stock is now 18.000, Sugar stock is 29.000
        # 1. Partial return: 1x Rice (RESTOCK) + 1x Sugar (DAMAGED)
        self.client.force_authenticate(user=self.owner)
        res1 = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': str(inv['public_id']),
                'refund_method': 'CASH',
                'reason': 'Rice ok, sugar packet torn',
                'items': [
                    {'invoice_item_id': rice_item['id'], 'return_qty': '1.000', 'condition': 'RESTOCK'},
                    {'invoice_item_id': sugar_item['id'], 'return_qty': '1.000', 'condition': 'DAMAGED'},
                ],
            },
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED, res1.data)
        self.assertTrue(res1.data['credit_note_number'].startswith('CN-'))
        self.assertEqual(Decimal(res1.data['total_refund_amount']), Decimal('1000.00'))
        self.assertEqual(Decimal(res1.data['total_cost_reversed']), Decimal('650.00'))

        self.rice.refresh_from_db()
        self.sugar.refresh_from_db()
        self.assertEqual(self.rice.stock_quantity, Decimal('19.000'))
        self.assertEqual(self.sugar.stock_quantity, Decimal('29.000'))  # NOT restocked

        restock_mv = StockMovement.objects.filter(
            product=self.rice,
            movement_type=StockMovement.MovementType.RETURN_RESTOCK,
        ).first()
        self.assertIsNotNone(restock_mv)
        self.assertEqual(restock_mv.quantity_change, Decimal('1.000'))

        damaged_mv = StockMovement.objects.filter(
            product=self.sugar,
            movement_type=StockMovement.MovementType.DAMAGED_WRITEOFF,
        ).first()
        self.assertIsNotNone(damaged_mv)
        self.assertEqual(damaged_mv.quantity_change, Decimal('0.000'))

        inv_obj = Invoice.objects.get(public_id=inv['public_id'])
        self.assertEqual(inv_obj.status, Invoice.Status.PARTIALLY_RETURNED)

        # 2. Over-returning 2x Rice (only 1x remaining) must fail
        over_res = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['id'],
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': rice_item['id'], 'return_qty': '2.000'}],
            },
            format='json',
        )
        self.assertEqual(over_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 3. Returning final 1x Rice transitions invoice to RETURNED & generates next CN number
        res2 = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': str(inv['public_id']),
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': rice_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED, res2.data)
        self.assertNotEqual(res1.data['credit_note_number'], res2.data['credit_note_number'])
        inv_obj.refresh_from_db()
        self.assertEqual(inv_obj.status, Invoice.Status.RETURNED)

        # 4. Returning on fully RETURNED invoice or VOIDED invoice is blocked
        again_res = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': str(inv['public_id']),
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': rice_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(again_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 5. Hard delete blocked at both API (405) and ORM levels
        del_res = self.client.delete(f"/api/sales/returns/{res1.data['public_id']}/")
        self.assertEqual(del_res.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        with self.assertRaises(ValueError):
            SalesReturn.objects.get(public_id=res1.data['public_id']).delete()

        # 6. AuditLog exists
        audit = AuditLog.objects.filter(
            shop=self.shop,
            action='SALES_RETURN_CREATED',
            target_id=str(res1.data['public_id']),
        ).first()
        self.assertIsNotNone(audit)

    def test_proportional_discount_and_profit_reversal_with_cost_snapshot(self):
        """
        Invoice subtotal = 1000.00 (1x Rice 600 + 1x Sugar 400), discount = 100.00 -> net total 900.00.
        Proportional return refunds 540.00 for Rice and 360.00 for Sugar = 900.00.
        Profit report reverses exact revenue & snapshotted COGS even if current Product.cost_price mutates.
        """
        inv = self._create_invoice(
            self.owner,
            items=[
                {'product_id': self.rice.id, 'quantity': '1.000'},
                {'product_id': self.sugar.id, 'quantity': '1.000'},
            ],
            discount='100.00',
        )
        self.assertEqual(Decimal(inv['total_amount']), Decimal('900.00'))

        # Mutate product cost prices AFTER sale to prove snapshot protection
        self.rice.cost_price = Decimal('999.00')
        self.rice.save()
        self.sugar.cost_price = Decimal('999.00')
        self.sugar.save()

        rice_item = next(i for i in inv['items'] if i['product'] == self.rice.id)
        sugar_item = next(i for i in inv['items'] if i['product'] == self.sugar.id)

        # Return Rice only: 600 * 0.9 = 540.00 refund, snapshotted cost = 400.00
        self.client.force_authenticate(user=self.owner)
        r1 = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['public_id'],
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': rice_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED, r1.data)
        self.assertEqual(Decimal(r1.data['total_refund_amount']), Decimal('540.00'))
        self.assertEqual(Decimal(r1.data['total_cost_reversed']), Decimal('400.00'))
        self.assertEqual(Decimal(r1.data['items'][0]['unit_refund_price']), Decimal('540.00'))

        # Check Profit Report mid-way: remaining net revenue = 360.00 (Sugar), COGS = 250.00, Profit = 110.00
        today = timezone.localdate().isoformat()
        profit_mid = self.client.get(f'/api/sales/reports/profit/?date_from={today}&date_to={today}')
        self.assertEqual(profit_mid.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(profit_mid.data['net_revenue'])), Decimal('360.00'))
        self.assertEqual(Decimal(str(profit_mid.data['net_cogs'])), Decimal('250.00'))
        self.assertEqual(Decimal(str(profit_mid.data['gross_profit'])), Decimal('110.00'))

        # Return remaining Sugar: 400 * 0.9 = 360.00
        r2 = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['public_id'],
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': sugar_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(r2.status_code, status.HTTP_201_CREATED, r2.data)
        self.assertEqual(Decimal(r2.data['total_refund_amount']), Decimal('360.00'))

        # Profit Report after full return -> everything nets cleanly to 0.00
        profit_after = self.client.get(f'/api/sales/reports/profit/?date_from={today}&date_to={today}')
        self.assertEqual(Decimal(str(profit_after.data['net_revenue'])), Decimal('0.00'))
        self.assertEqual(Decimal(str(profit_after.data['net_cogs'])), Decimal('0.00'))
        self.assertEqual(Decimal(str(profit_after.data['gross_profit'])), Decimal('0.00'))

    def test_cash_cap_on_credit_sale_and_customer_credit_refund(self):
        """
        Cash refund is blocked when exceeding net paid amount on a MIXED/CREDIT sale,
        while CUSTOMER_CREDIT accurately decreases customer.total_credit_balance.
        """
        inv = self._create_invoice(
            self.owner,
            customer=self.customer,
            payment_method='MIXED',
            amount_paid='200.00',
            items=[{'product_id': self.rice.id, 'quantity': '2.000'}],  # total 1200, paid 200, credit 1000
        )
        rice_item = inv['items'][0]
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('1000.00'))

        # Attempting CASH refund of 600.00 (1x Rice) exceeds amount_paid 200.00 -> 400
        self.client.force_authenticate(user=self.owner)
        bad_cash = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['public_id'],
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': rice_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(bad_cash.status_code, status.HTTP_400_BAD_REQUEST)

        # CUSTOMER_CREDIT refund of 600.00 succeeds and reduces debt to 400.00
        credit_res = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['public_id'],
                'refund_method': 'CUSTOMER_CREDIT',
                'items': [{'invoice_item_id': rice_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(credit_res.status_code, status.HTTP_201_CREATED, credit_res.data)
        self.assertEqual(Decimal(credit_res.data['credit_reversed']), Decimal('600.00'))
        self.assertEqual(Decimal(credit_res.data['cash_refunded']), Decimal('0.00'))
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('400.00'))

    def test_cashier_approval_guard_pin_and_return_window_and_rbac(self):
        """
        - CASHIER without Manager/Owner approval receives 403.
        - Cross-shop Owner credentials receive 403.
        - ACCOUNTANT and INVENTORY_MANAGER receive 403.
        - Configuring Manager PIN via /api/auth/approval-pin/ allows CASHIER return with PIN.
        - Cost fields (`cost_price_at_sale`, `total_cost_reversed`) are stripped from CASHIER responses.
        - Old invoices outside return_window_days require OWNER/MANAGER override.
        """
        # Set 4-digit PIN for manager
        self.client.force_authenticate(user=self.manager)
        pin_res = self.client.post('/api/auth/approval-pin/', data={'pin': '4321'}, format='json')
        self.assertEqual(pin_res.status_code, status.HTTP_200_OK)
        self.assertTrue(pin_res.data['has_manager_approval_pin'])

        inv = self._create_invoice(
            self.cashier,
            items=[{'product_id': self.tea.id, 'quantity': '3.000'}],  # 900.00
        )
        tea_item = inv['items'][0]

        payload = {
            'original_invoice': inv['public_id'],
            'refund_method': 'CASH',
            'reason': 'Unopened box return',
            'items': [{'invoice_item_id': tea_item['id'], 'return_qty': '1.000'}],
        }

        # Read-only / non-POS roles get 403
        for user in (self.accountant, self.inv_mgr):
            self.client.force_authenticate(user=user)
            res = self.client.post('/api/sales/returns/', data=payload, format='json')
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

        # Cashier without approval -> 403
        self.client.force_authenticate(user=self.cashier)
        no_approval_res = self.client.post('/api/sales/returns/', data=payload, format='json')
        self.assertEqual(no_approval_res.status_code, status.HTTP_403_FORBIDDEN)

        # Cashier with rival shop Owner -> 403
        cross_res = self.client.post(
            '/api/sales/returns/',
            data={
                **payload,
                'approver_username': self.owner_b.username,
                'approver_password': 'Password123!',
            },
            format='json',
        )
        self.assertEqual(cross_res.status_code, status.HTTP_403_FORBIDDEN)

        # Cashier with valid same-shop Manager PIN -> 201, approved_by recorded, cost fields stripped
        pin_ok_res = self.client.post(
            '/api/sales/returns/',
            data={
                **payload,
                'approver_username': self.manager.username,
                'approver_pin': '4321',
            },
            format='json',
        )
        self.assertEqual(pin_ok_res.status_code, status.HTTP_201_CREATED, pin_ok_res.data)
        self.assertEqual(pin_ok_res.data['approved_by_name'], self.manager.username)
        self.assertNotIn('total_cost_reversed', pin_ok_res.data)
        self.assertNotIn('cost_price_at_sale', pin_ok_res.data['items'][0])

        # Return window check on 20-day old invoice
        inv_obj = Invoice.objects.get(public_id=inv['public_id'])
        Invoice.objects.filter(pk=inv_obj.pk).update(
            created_at=timezone.now() - timedelta(days=20)
        )

        # Disable manager approval toggle to verify return_window still blocks unapproved Cashier
        self.shop.settings.require_manager_approval_for_returns = False
        self.shop.settings.return_window_days = 14
        self.shop.settings.save()

        self.client.force_authenticate(user=self.cashier)
        expired_cashier_res = self.client.post('/api/sales/returns/', data=payload, format='json')
        self.assertEqual(expired_cashier_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Owner can override return window directly
        self.client.force_authenticate(user=self.owner)
        owner_override_res = self.client.post('/api/sales/returns/', data=payload, format='json')
        self.assertEqual(owner_override_res.status_code, status.HTTP_201_CREATED, owner_override_res.data)

    def test_shift_cash_refund_deduction_and_close_variance(self):
        """
        Cash refund linked to an OPEN RegisterShift deducts cash_refunded from shift expected_cash
        and Z-Report variance math.
        """
        self.client.force_authenticate(user=self.cashier)
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'Counter #1', 'opening_float': '1000.00'},
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)
        shift_pub_id = open_res.data['public_id']

        inv = self._create_invoice(
            self.cashier,
            items=[{'product_id': self.tea.id, 'quantity': '3.000'}],  # 900.00 CASH
        )
        tea_item = inv['items'][0]

        # Approve return of 1x Tea (300.00 CASH) during active shift
        ret_res = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['public_id'],
                'refund_method': 'CASH',
                'shift_id': shift_pub_id,
                'approver_username': self.owner.username,
                'approver_password': 'Password123!',
                'items': [{'invoice_item_id': tea_item['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(ret_res.status_code, status.HTTP_201_CREATED, ret_res.data)

        # Active shift expected_cash = 1000 + 900 - 300 = 1600.00
        active_res = self.client.get('/api/sales/shifts/active/')
        self.assertEqual(active_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(active_res.data['cash_sales_total']), Decimal('900.00'))
        self.assertEqual(Decimal(active_res.data['cash_refunds_total']), Decimal('300.00'))
        self.assertEqual(Decimal(active_res.data['expected_cash']), Decimal('1600.00'))

        # Close with Rs. 1580.00 counted -> variance = -20.00
        close_res = self.client.post(
            f'/api/sales/shifts/{shift_pub_id}/close/',
            data={'closing_cash_actual': '1580.00'},
            format='json',
        )
        self.assertEqual(close_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(close_res.data['expected_cash']), Decimal('1600.00'))
        self.assertEqual(Decimal(close_res.data['variance']), Decimal('-20.00'))

        shift_obj = RegisterShift.objects.get(public_id=shift_pub_id)
        self.assertEqual(shift_obj.expected_cash, Decimal('1600.00'))

    def test_item_exchange_higher_and_lower_value_updates_stock_fefo_and_shift(self):
        """
        EXCHANGE refund method creates replacement invoice atomically, deducts FEFO batch stock,
        collects net cash difference when replacement > refund, or refunds cash difference when < refund.
        """
        ProductBatch.objects.create(
            shop=self.shop,
            product=self.jacket,
            batch_number='JK-B1',
            quantity_received=Decimal('4.000'),
            quantity_remaining=Decimal('4.000'),
            unit_cost=Decimal('450.00'),
        )

        self.client.force_authenticate(user=self.owner)
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'Counter #1', 'opening_float': '500.00'},
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)
        shift_pub_id = open_res.data['public_id']

        # Sale 1: 1x Rice (600.00) -> exchange for 1x Kettle (700.00), net difference = +100.00 CASH
        inv1 = self._create_invoice(
            self.owner,
            items=[{'product_id': self.rice.id, 'quantity': '1.000'}],
        )
        ex1 = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv1['public_id'],
                'refund_method': 'EXCHANGE',
                'reason': 'Upgrade to Kettle',
                'items': [{'invoice_item_id': inv1['items'][0]['id'], 'return_qty': '1.000'}],
                'exchange_items': [{'product_id': self.jacket.id, 'quantity': '1.000'}],
                'exchange_payment_method': 'CASH',
            },
            format='json',
        )
        self.assertEqual(ex1.status_code, status.HTTP_201_CREATED, ex1.data)
        self.assertEqual(Decimal(ex1.data['total_refund_amount']), Decimal('600.00'))
        self.assertEqual(Decimal(ex1.data['cash_refunded']), Decimal('0.00'))
        self.assertEqual(Decimal(ex1.data['exchange_invoice_total']), Decimal('700.00'))
        self.assertEqual(Decimal(ex1.data['exchange_invoice_amount_paid']), Decimal('100.00'))

        # Verify FEFO batch deducted on replacement item & Rice restocked
        self.rice.refresh_from_db()
        self.jacket.refresh_from_db()
        self.assertEqual(self.rice.stock_quantity, Decimal('20.000'))
        self.assertEqual(self.jacket.stock_quantity, Decimal('9.000'))
        batch = ProductBatch.objects.get(shop=self.shop, batch_number='JK-B1')
        self.assertEqual(batch.quantity_remaining, Decimal('3.000'))

        # Sale 2: Exchange 1x Rice (600.00) -> 1x Tea (300.00), store refunds 300.00 CASH
        inv2 = self._create_invoice(
            self.owner,
            items=[{'product_id': self.rice.id, 'quantity': '1.000'}],
        )
        ex2 = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv2['public_id'],
                'refund_method': 'EXCHANGE',
                'reason': 'Downgrade to Tea',
                'items': [{'invoice_item_id': inv2['items'][0]['id'], 'return_qty': '1.000'}],
                'exchange_items': [{'product_id': self.tea.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(ex2.status_code, status.HTTP_201_CREATED, ex2.data)
        self.assertEqual(Decimal(ex2.data['cash_refunded']), Decimal('300.00'))
        self.assertEqual(Decimal(ex2.data['exchange_invoice_total']), Decimal('300.00'))
        self.assertEqual(Decimal(ex2.data['exchange_invoice_amount_paid']), Decimal('0.00'))

        # Drawer expected cash check:
        # Float 500 + Inv1 600 + Ex1 diff 100 + Inv2 600 - Ex2 cash refund 300 = 1500.00
        shift_res = self.client.get(f'/api/sales/shifts/{shift_pub_id}/')
        self.assertEqual(shift_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(shift_res.data['expected_cash']), Decimal('1500.00'))

    def test_returns_by_cashier_report_and_tenant_isolation(self):
        """
        GET /api/sales/reports/returns-by-cashier/ aggregates return counts, damaged write-offs,
        and approving managers per cashier while isolating tenant data and blocking Cashiers.
        """
        inv = self._create_invoice(
            self.cashier,
            items=[
                {'product_id': self.rice.id, 'quantity': '1.000'},
                {'product_id': self.sugar.id, 'quantity': '1.000'},
            ],
        )
        self.client.force_authenticate(user=self.cashier)
        ret = self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv['public_id'],
                'refund_method': 'CASH',
                'items': [
                    {'invoice_item_id': inv['items'][0]['id'], 'return_qty': '1.000', 'condition': 'DAMAGED'},
                ],
                'approver_username': self.manager.username,
                'approver_password': 'Password123!',
            },
            format='json',
        )
        self.assertEqual(ret.status_code, status.HTTP_201_CREATED)

        # Rival shop creates return that must NOT leak into Shop A
        prod_b = Product.objects.create(
            shop=self.shop_b,
            name='Rival Rice',
            cost_price=Decimal('100.00'),
            selling_price=Decimal('200.00'),
            stock_quantity=Decimal('10.000'),
        )
        inv_b = self._create_invoice(
            self.owner_b,
            items=[{'product_id': prod_b.id, 'quantity': '1.000'}],
        )
        self.client.post(
            '/api/sales/returns/',
            data={
                'original_invoice': inv_b['public_id'],
                'refund_method': 'CASH',
                'items': [{'invoice_item_id': inv_b['items'][0]['id'], 'return_qty': '1.000'}],
            },
            format='json',
        )

        # Cashier gets 403 on fraud monitoring report
        self.client.force_authenticate(user=self.cashier)
        forbidden = self.client.get('/api/sales/reports/returns-by-cashier/')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Shop A Cashier cannot retrieve Shop B return
        other_ret = SalesReturn.objects.filter(shop=self.shop_b).first()
        cross_get = self.client.get(f'/api/sales/returns/{other_ret.public_id}/')
        self.assertEqual(cross_get.status_code, status.HTTP_404_NOT_FOUND)

        # Owner gets accurate fraud monitoring breakdown
        today = timezone.localdate().isoformat()
        self.client.force_authenticate(user=self.owner)
        rep = self.client.get(f'/api/sales/reports/returns-by-cashier/?date_from={today}&date_to={today}')
        self.assertEqual(rep.status_code, status.HTTP_200_OK)
        self.assertEqual(rep.data['totals']['return_count'], 1)
        self.assertEqual(Decimal(str(rep.data['totals']['damaged_value'])), Decimal('600.00'))
        self.assertEqual(len(rep.data['by_cashier']), 1)
        row = rep.data['by_cashier'][0]
        self.assertEqual(row['cashier_username'], self.cashier.username)
        self.assertEqual(Decimal(str(row['total_refund_amount'])), Decimal('600.00'))
        self.assertEqual(Decimal(str(row['damaged_qty'])), Decimal('1.000'))
        self.assertEqual(row['approving_managers'], [self.manager.username])
