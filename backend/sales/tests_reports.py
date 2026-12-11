import csv
import io
from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import Shop, User
from inventory.models import Product
from sales.models import Customer


class SalesAndProfitReportsTests(APITestCase):
    """
    Stage 3A tests for:
    - GET /api/sales/reports/summary/
    - GET /api/sales/reports/profit/
    - GET /api/sales/reports/export/
    - Date validation, snapshot COGS immutability, RBAC v2, tenant isolation, and CSV escaping
    """

    def setUp(self):
        self.shop = Shop.objects.create(
            name='Reports Mart A',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner = User.objects.create_user(
            username='rep_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.manager = User.objects.create_user(
            username='rep_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
        )
        self.accountant = User.objects.create_user(
            username='rep_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.cashier = User.objects.create_user(
            username='rep_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )
        self.inv_manager = User.objects.create_user(
            username='rep_invmgr',
            password='Password123!',
            shop=self.shop,
            role=User.Role.INVENTORY_MANAGER,
        )

        self.customer = Customer.objects.create(
            shop=self.shop,
            name='Kamal',
            phone='0771234567',
        )
        self.tea = Product.objects.create(
            shop=self.shop,
            name='Ceylon Tea',
            barcode='SKU-TEA-01',
            cost_price=Decimal('60.00'),
            selling_price=Decimal('100.00'),
            stock_quantity=Decimal('50.000'),
        )
        self.sugar = Product.objects.create(
            shop=self.shop,
            name='=SUM(A1:A2) Sugar',
            barcode='+CMD-SUGAR',
            cost_price=Decimal('120.00'),
            selling_price=Decimal('200.00'),
            stock_quantity=Decimal('50.000'),
        )

        # Shop B for cross-tenant isolation tests
        self.shop_b = Shop.objects.create(
            name='Reports Mart B',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner_b = User.objects.create_user(
            username='rep_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )
        self.product_b = Product.objects.create(
            shop=self.shop_b,
            name='Secret B Product',
            barcode='B-001',
            cost_price=Decimal('10.00'),
            selling_price=Decimal('500.00'),
            stock_quantity=Decimal('20.000'),
        )

    def _create_invoice(self, user, items, payment_method='CASH', discount='0.00',
                        amount_paid=None, customer=None):
        self.client.force_authenticate(user=user)
        payload = {
            'payment_method': payment_method,
            'discount': discount,
            'items': items,
        }
        if amount_paid is not None:
            payload['amount_paid'] = amount_paid
        if customer is not None:
            payload['customer'] = customer.id
        res = self.client.post('/api/sales/invoices/', data=payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        return res.data

    def test_summary_report_with_completed_voided_and_returns(self):
        # 1. Completed CASH invoice: 2x Tea (200.00) - 20.00 discount = 180.00
        self._create_invoice(
            self.owner,
            items=[{'product_id': self.tea.id, 'quantity': '2.000'}],
            payment_method='CASH',
            discount='20.00',
        )

        # 2. Credit/Mixed invoice: 3x Sugar (600.00), amount_paid=200.00, credit=400.00; then return 1x Sugar (200.00)
        inv2 = self._create_invoice(
            self.owner,
            items=[{'product_id': self.sugar.id, 'quantity': '3.000'}],
            payment_method='MIXED',
            amount_paid='200.00',
            customer=self.customer,
        )
        self.client.force_authenticate(user=self.owner)
        ret_res = self.client.post(
            '/api/sales/returns/',
            data={
                'invoice': inv2['id'],
                'refund_method': 'CASH',
                'reason': 'Damaged pack',
                'items': [{'invoice_item_id': inv2['items'][0]['id'], 'return_qty': '1.000', 'condition': 'RESTOCK'}],
            },
            format='json',
        )
        self.assertEqual(ret_res.status_code, status.HTTP_201_CREATED, ret_res.data)

        # 3. Voided invoice: 5x Tea (500.00) -> excluded from active KPIs, tracked in voided_count/amount
        inv3 = self._create_invoice(
            self.owner,
            items=[{'product_id': self.tea.id, 'quantity': '5.000'}],
            payment_method='CARD',
        )
        void_res = self.client.post(
            f"/api/sales/invoices/{inv3['public_id']}/void/",
            data={'reason': 'Mistake entry'},
            format='json',
        )
        self.assertEqual(void_res.status_code, status.HTTP_200_OK)

        # Shop B sale should NOT appear in Shop A summary
        self._create_invoice(
            self.owner_b,
            items=[{'product_id': self.product_b.id, 'quantity': '4.000'}],
            payment_method='CASH',
        )

        today = timezone.localdate().isoformat()
        self.client.force_authenticate(user=self.owner)
        res = self.client.get(f'/api/sales/reports/summary/?date_from={today}&date_to={today}')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        self.assertEqual(res.data['invoice_count'], 2)
        self.assertEqual(Decimal(str(res.data['gross_sales'])), Decimal('780.00'))
        self.assertEqual(Decimal(str(res.data['total_discount'])), Decimal('20.00'))
        self.assertEqual(Decimal(str(res.data['total_returns'])), Decimal('200.00'))
        self.assertEqual(Decimal(str(res.data['net_sales'])), Decimal('580.00'))
        self.assertEqual(res.data['voided_count'], 1)
        self.assertEqual(Decimal(str(res.data['voided_amount'])), Decimal('500.00'))
        self.assertEqual(Decimal(str(res.data['total_cash_collected'])), Decimal('380.00'))
        self.assertEqual(Decimal(str(res.data['total_credit_issued'])), Decimal('400.00'))

        methods = {row['payment_method']: row for row in res.data['payment_breakdown']}
        self.assertEqual(set(methods.keys()), {'CASH', 'MIXED'})
        self.assertEqual(Decimal(str(methods['CASH']['total_amount'])), Decimal('180.00'))
        self.assertEqual(Decimal(str(methods['MIXED']['total_amount'])), Decimal('600.00'))

        self.assertEqual(len(res.data['daily_trend']), 1)
        self.assertEqual(res.data['daily_trend'][0]['date'], today)
        self.assertEqual(res.data['daily_trend'][0]['invoice_count'], 2)
        self.assertEqual(Decimal(str(res.data['daily_trend'][0]['net_sales'])), Decimal('580.00'))

    def test_profit_report_uses_cost_snapshot_and_handles_returns_and_discounts(self):
        # Sale 1: 2x Tea (rev 200.00, cogs 120.00) with 20.00 discount -> net rev 180.00
        self._create_invoice(
            self.owner,
            items=[{'product_id': self.tea.id, 'quantity': '2.000'}],
            discount='20.00',
        )
        # Sale 2: 3x Sugar (rev 600.00, cogs 360.00), then return 1x Sugar (rev 200.00, cogs 120.00)
        inv2 = self._create_invoice(
            self.owner,
            items=[{'product_id': self.sugar.id, 'quantity': '3.000'}],
        )
        self.client.force_authenticate(user=self.owner)
        self.client.post(
            '/api/sales/returns/',
            data={
                'invoice': inv2['id'],
                'refund_method': 'CASH',
                'reason': 'Return 1 unit',
                'items': [{'invoice_item_id': inv2['items'][0]['id'], 'return_qty': '1.000', 'condition': 'RESTOCK'}],
            },
            format='json',
        )
        # Voided sale should be ignored in profit report
        inv_void = self._create_invoice(
            self.owner,
            items=[{'product_id': self.tea.id, 'quantity': '10.000'}],
        )
        self.client.post(
            f"/api/sales/invoices/{inv_void['public_id']}/void/",
            data={'reason': 'Void test'},
            format='json',
        )

        # Mutate Product.cost_price AFTER checkout — historical COGS must stay snapshotted!
        self.tea.cost_price = Decimal('999.00')
        self.tea.save()
        self.sugar.cost_price = Decimal('999.00')
        self.sugar.save()

        today = timezone.localdate().isoformat()
        res = self.client.get(f'/api/sales/reports/profit/?date_from={today}&date_to={today}&limit=10')
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        # Overall: item_rev=(200+600) - disc(20) - ret_rev(200) = 580.00
        # Overall COGS: (120+360) - 120 = 360.00
        # Gross Profit: 580.00 - 360.00 = 220.00; Margin: 220/580*100 = 37.93%
        self.assertEqual(Decimal(str(res.data['net_revenue'])), Decimal('580.00'))
        self.assertEqual(Decimal(str(res.data['total_discount'])), Decimal('20.00'))
        self.assertEqual(Decimal(str(res.data['net_cogs'])), Decimal('360.00'))
        self.assertEqual(Decimal(str(res.data['gross_profit'])), Decimal('220.00'))
        self.assertEqual(Decimal(str(res.data['margin_pct'])), Decimal('37.93'))

        self.assertEqual(len(res.data['top_products']), 2)
        top0 = res.data['top_products'][0]
        self.assertEqual(top0['product_id'], str(self.sugar.public_id))
        self.assertEqual(Decimal(str(top0['units_sold'])), Decimal('2.000'))
        self.assertEqual(Decimal(str(top0['net_revenue'])), Decimal('400.00'))
        self.assertEqual(Decimal(str(top0['cogs'])), Decimal('240.00'))
        self.assertEqual(Decimal(str(top0['gross_profit'])), Decimal('160.00'))

    def test_empty_range_returns_zero_decimals_and_invalid_dates_return_400(self):
        future_day = (timezone.localdate() + timedelta(days=30)).isoformat()
        self.client.force_authenticate(user=self.owner)

        res = self.client.get(f'/api/sales/reports/profit/?date_from={future_day}&date_to={future_day}')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(res.data['net_revenue'])), Decimal('0.00'))
        self.assertEqual(Decimal(str(res.data['margin_pct'])), Decimal('0.00'))

        bad_fmt = self.client.get('/api/sales/reports/summary/?date_from=28-11-2026')
        self.assertEqual(bad_fmt.status_code, status.HTTP_400_BAD_REQUEST)

        bad_order = self.client.get('/api/sales/reports/summary/?date_from=2026-11-20&date_to=2026-11-10')
        self.assertEqual(bad_order.status_code, status.HTTP_400_BAD_REQUEST)

    def test_rbac_permissions_for_summary_profit_and_export(self):
        # CASHIER -> 403 on all report endpoints
        self.client.force_authenticate(user=self.cashier)
        self.assertEqual(self.client.get('/api/sales/reports/summary/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get('/api/sales/reports/profit/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            self.client.get('/api/sales/reports/export/?report_type=summary').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.client.get('/api/sales/reports/export/?report_type=profit').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # INVENTORY_MANAGER -> 403 on financial/sales/profit reports
        self.client.force_authenticate(user=self.inv_manager)
        self.assertEqual(self.client.get('/api/sales/reports/summary/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get('/api/sales/reports/profit/').status_code, status.HTTP_403_FORBIDDEN)

        # MANAGER with default settings (toggles off) -> 200 summary, 403 profit
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(self.client.get('/api/sales/reports/summary/').status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.get('/api/sales/reports/export/?report_type=summary').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(self.client.get('/api/sales/reports/profit/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            self.client.get('/api/sales/reports/export/?report_type=profit').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Enable managers_can_view_profit -> MANAGER gets 200 on profit & profit CSV export
        settings_obj = self.shop.settings
        settings_obj.managers_can_view_profit = True
        settings_obj.save()
        self.manager.refresh_from_db()
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(self.client.get('/api/sales/reports/profit/').status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.get('/api/sales/reports/export/?report_type=profit').status_code,
            status.HTTP_200_OK,
        )

        # ACCOUNTANT -> 200 on all report endpoints
        self.client.force_authenticate(user=self.accountant)
        self.assertEqual(self.client.get('/api/sales/reports/summary/').status_code, status.HTTP_200_OK)
        self.assertEqual(self.client.get('/api/sales/reports/profit/').status_code, status.HTTP_200_OK)

    def test_cross_tenant_isolation_on_reports(self):
        self._create_invoice(
            self.owner_b,
            items=[{'product_id': self.product_b.id, 'quantity': '2.000'}],
        )
        self.client.force_authenticate(user=self.owner)
        summary_res = self.client.get('/api/sales/reports/summary/')
        profit_res = self.client.get('/api/sales/reports/profit/')

        self.assertEqual(summary_res.status_code, status.HTTP_200_OK)
        self.assertEqual(summary_res.data['invoice_count'], 0)
        self.assertEqual(Decimal(str(summary_res.data['net_sales'])), Decimal('0.00'))

        self.assertEqual(profit_res.status_code, status.HTTP_200_OK)
        self.assertEqual(profit_res.data['top_products'], [])
        self.assertEqual(Decimal(str(profit_res.data['gross_profit'])), Decimal('0.00'))

    def test_csv_export_headers_and_formula_injection_escaping(self):
        # Product self.sugar has name '=SUM(A1:A2) Sugar' and barcode '+CMD-SUGAR'
        self._create_invoice(
            self.owner,
            items=[{'product_id': self.sugar.id, 'quantity': '1.000'}],
        )
        today = timezone.localdate().isoformat()
        self.client.force_authenticate(user=self.owner)

        res = self.client.get(
            f'/api/sales/reports/export/?report_type=profit&date_from={today}&date_to={today}'
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res['Content-Type'], 'text/csv; charset=utf-8')
        self.assertIn(
            f'filename="modulr_profit_{today}_to_{today}.csv"',
            res['Content-Disposition'],
        )

        rows = list(csv.reader(io.StringIO(res.content.decode('utf-8'))))
        flattened_cells = [cell for row in rows for cell in row]
        self.assertIn("'=SUM(A1:A2) Sugar", flattened_cells)
        self.assertIn("'+CMD-SUGAR", flattened_cells)
        self.assertNotIn('=SUM(A1:A2) Sugar', flattened_cells)
        self.assertNotIn('+CMD-SUGAR', flattened_cells)
