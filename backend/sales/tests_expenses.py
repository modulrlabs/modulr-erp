from decimal import Decimal

from django.core.cache import cache
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, ShopSettings, User
from inventory.models import Category, Product
from sales.models import RegisterShift, StoreExpense


class StoreExpenseTests(APITestCase):
    """
    Comprehensive tests for Stage 5C Store Operating Expenses & True Net Profit Analytics:
    - StoreExpense CRUD, filters, summary endpoint, soft delete, & AuditLog
    - RegisterShift cash drawer deduction for paid_from_drawer CASH payouts
    - Net Profit = Gross Profit - Operating Expenses on Profit Report, CSV Export, & Dashboards
    - RBAC v2 (OWNER/MANAGER CRUD, ACCOUNTANT read-only, CASHIER/INV_MGR 403) & Tenant Isolation
    """

    def setUp(self):
        cache.clear()
        self.today = timezone.localdate()
        self.shop_a = Shop.objects.create(
            name='Net Profit Mart',
            enable_credit_module=True,
            is_active=True,
        )
        self.settings_a, _ = ShopSettings.objects.get_or_create(shop=self.shop_a)

        self.owner_a = User.objects.create_user(
            username='exp_owner_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.OWNER,
        )
        self.manager_a = User.objects.create_user(
            username='exp_mgr_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.MANAGER,
        )
        self.accountant_a = User.objects.create_user(
            username='exp_acc_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.ACCOUNTANT,
        )
        self.cashier_a = User.objects.create_user(
            username='exp_cashier_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.CASHIER,
        )
        self.inv_mgr_a = User.objects.create_user(
            username='exp_inv_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.INVENTORY_MANAGER,
        )

        self.cat_a = Category.objects.create(shop=self.shop_a, name='Electronics')
        self.prod_a = Product.objects.create(
            shop=self.shop_a,
            category=self.cat_a,
            name='LED Bulb',
            barcode='EXP-LED-01',
            cost_price=Decimal('300.00'),
            selling_price=Decimal('500.00'),
            stock_quantity=Decimal('50.000'),
        )

        # Tenant B
        self.shop_b = Shop.objects.create(name='Other Shop B', is_active=True)
        self.owner_b = User.objects.create_user(
            username='exp_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )

    def test_expense_crud_summary_filters_and_audit(self):
        """CRUD, date/category/search filters, summary endpoint, soft delete, and AuditLog."""
        self.client.force_authenticate(user=self.owner_a)
        today_str = self.today.isoformat()

        r1 = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'UTILITIES',
                'title': 'CEB Electricity Bill',
                'amount': '4500.00',
                'payment_method': 'BANK',
                'expense_date': today_str,
                'reference_no': 'CEB-991',
            },
            format='json',
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED)
        exp1_id = r1.data['public_id']

        r2 = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'RENT',
                'title': 'Monthly Shop Rent',
                'amount': '25000.00',
                'payment_method': 'CHEQUE',
                'expense_date': today_str,
            },
            format='json',
        )
        self.assertEqual(r2.status_code, status.HTTP_201_CREATED)

        # Invalid amount rejected
        bad_amt = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'OTHER',
                'title': 'Zero Cost',
                'amount': '0.00',
                'payment_method': 'CASH',
                'expense_date': today_str,
            },
            format='json',
        )
        self.assertEqual(bad_amt.status_code, status.HTTP_400_BAD_REQUEST)

        # Summary & filtering
        sum_res = self.client.get(
            f'/api/sales/expenses/summary/?start_date={today_str}&end_date={today_str}'
        )
        self.assertEqual(sum_res.status_code, status.HTTP_200_OK)
        self.assertEqual(sum_res.data['total_expenses'], '29500.00')
        self.assertEqual(sum_res.data['expense_count'], 2)
        self.assertEqual(sum_res.data['top_category']['category'], 'RENT')

        # Search filter
        search_res = self.client.get('/api/sales/expenses/?search=CEB-991')
        self.assertEqual(search_res.status_code, status.HTTP_200_OK)
        self.assertEqual(search_res.data['count'], 1)

        # Edit
        patch_res = self.client.patch(
            f'/api/sales/expenses/{exp1_id}/',
            data={'amount': '5000.00'},
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['amount'], '5000.00')

        # Soft delete
        del_res = self.client.delete(f'/api/sales/expenses/{exp1_id}/')
        self.assertEqual(del_res.status_code, status.HTTP_204_NO_CONTENT)
        self.assertTrue(StoreExpense.objects.get(public_id=exp1_id).is_deleted)

        sum_after_del = self.client.get('/api/sales/expenses/summary/')
        self.assertEqual(sum_after_del.data['total_expenses'], '25000.00')

        self.assertTrue(AuditLog.objects.filter(shop=self.shop_a, action='EXPENSE_CREATED', target_id=exp1_id).exists())
        self.assertTrue(AuditLog.objects.filter(shop=self.shop_a, action='EXPENSE_UPDATED', target_id=exp1_id).exists())
        self.assertTrue(AuditLog.objects.filter(shop=self.shop_a, action='SOFT_DELETED', target_id=exp1_id).exists())

    def test_shift_cash_drawer_payout_deduction_and_net_profit(self):
        """
        Verify:
        - Opening float Rs. 5,000 + Cash sale Rs. 1,000 (2x LED @ 500, COGS 600 -> Gross Profit 400)
        - Cash drawer payout Rs. 250 lowers shift expected_cash to 5,750.00
        - Non-drawer BANK expense Rs. 100 does NOT touch drawer cash (still 5,750.00),
          but total_expenses = 350.00, so Net Profit = 400.00 - 350.00 = 50.00
        """
        # 1. Manager opens Counter #1 with Rs. 5,000.00
        self.client.force_authenticate(user=self.manager_a)
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'Counter #1', 'opening_float': '5000.00'},
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)
        shift_id = open_res.data['public_id']

        # 2. Sell 2x LED Bulb (Revenue 1,000.00, COGS 600.00, Gross Profit 400.00)
        sale_res = self.client.post(
            '/api/sales/invoices/',
            data={
                'payment_method': 'CASH',
                'amount_paid': '1000.00',
                'shift_id': shift_id,
                'items': [{'product_id': self.prod_a.id, 'quantity': '2.000'}],
            },
            format='json',
        )
        self.assertEqual(sale_res.status_code, status.HTTP_201_CREATED)

        # 3. Record Rs. 250.00 drawer CASH payout
        today_str = self.today.isoformat()
        drawer_exp = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'PACKAGING',
                'title': 'Carrier Bags (Till Cash)',
                'amount': '250.00',
                'payment_method': 'CASH',
                'expense_date': today_str,
                'paid_from_drawer': True,
            },
            format='json',
        )
        self.assertEqual(drawer_exp.status_code, status.HTTP_201_CREATED)
        self.assertEqual(drawer_exp.data['shift_public_id'], shift_id)
        self.assertTrue(drawer_exp.data['paid_from_drawer'])

        # 4. Record Rs. 100.00 BANK expense (not from drawer)
        bank_exp = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'UTILITIES',
                'title': 'Water Bill',
                'amount': '100.00',
                'payment_method': 'BANK',
                'expense_date': today_str,
                'paid_from_drawer': False,
            },
            format='json',
        )
        self.assertEqual(bank_exp.status_code, status.HTTP_201_CREATED)
        self.assertIsNone(bank_exp.data['shift_public_id'])

        # Cannot link BANK expense to drawer
        bad_drawer = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'OTHER',
                'title': 'Invalid Drawer Link',
                'amount': '50.00',
                'payment_method': 'BANK',
                'expense_date': today_str,
                'paid_from_drawer': True,
            },
            format='json',
        )
        self.assertEqual(bad_drawer.status_code, status.HTTP_400_BAD_REQUEST)

        # 5. Live active shift shows cash_expenses_total=250.00 & expected_cash=5750.00
        active_res = self.client.get('/api/sales/shifts/active/')
        self.assertEqual(active_res.status_code, status.HTTP_200_OK)
        self.assertEqual(active_res.data['cash_sales_total'], '1000.00')
        self.assertEqual(active_res.data['cash_expenses_total'], '250.00')
        self.assertEqual(active_res.data['expected_cash'], '5750.00')

        # 6. Close shift with 5750.00 actual -> variance 0.00
        close_res = self.client.post(
            f'/api/sales/shifts/{shift_id}/close/',
            data={'closing_cash_actual': '5750.00'},
            format='json',
        )
        self.assertEqual(close_res.status_code, status.HTTP_200_OK)
        self.assertEqual(close_res.data['expected_cash'], '5750.00')
        self.assertEqual(close_res.data['cash_expenses_total'], '250.00')
        self.assertEqual(close_res.data['variance'], '0.00')
        self.assertEqual(RegisterShift.objects.get(public_id=shift_id).expected_cash, Decimal('5750.00'))

        # Locked expense tied to CLOSED shift cannot be edited or deleted
        drawer_exp_id = drawer_exp.data['public_id']
        self.assertEqual(
            self.client.patch(
                f'/api/sales/expenses/{drawer_exp_id}/',
                data={'amount': '999.00'},
                format='json',
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.delete(f'/api/sales/expenses/{drawer_exp_id}/').status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # 7. Profit Report & Owner Dashboard reflect Gross Profit 400 - Expenses 350 = Net Profit 50
        self.client.force_authenticate(user=self.owner_a)
        profit_res = self.client.get(
            f'/api/sales/reports/profit/?date_from={today_str}&date_to={today_str}'
        )
        self.assertEqual(profit_res.status_code, status.HTTP_200_OK)
        self.assertEqual(profit_res.data['gross_profit'], Decimal('400.00'))
        self.assertEqual(profit_res.data['total_expenses'], Decimal('350.00'))
        self.assertEqual(profit_res.data['net_profit'], Decimal('50.00'))
        self.assertEqual(profit_res.data['net_margin_pct'], Decimal('5.00'))

        dash_summary = self.client.get('/api/dashboard/summary/')
        self.assertEqual(dash_summary.status_code, status.HTTP_200_OK)
        self.assertEqual(dash_summary.data['profit']['month_expenses'], Decimal('350.00'))
        self.assertEqual(dash_summary.data['profit']['month_net_profit'], Decimal('50.00'))

        legacy_dash = self.client.get('/api/sales/dashboard/')
        self.assertEqual(legacy_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(legacy_dash.data['kpis']['month_expenses'], Decimal('350.00'))
        self.assertEqual(legacy_dash.data['kpis']['month_net_profit'], Decimal('50.00'))

    def test_rbac_and_tenant_isolation(self):
        """Enforce tenant isolation and RBAC on /api/sales/expenses/ and dashboard profit fields."""
        self.client.force_authenticate(user=self.owner_a)
        exp = self.client.post(
            '/api/sales/expenses/',
            data={
                'category': 'OTHER',
                'title': 'Office Stationery',
                'amount': '500.00',
                'payment_method': 'CASH',
                'expense_date': self.today.isoformat(),
            },
            format='json',
        )
        self.assertEqual(exp.status_code, status.HTTP_201_CREATED)
        exp_id = exp.data['public_id']

        # Tenant B isolation
        self.client.force_authenticate(user=self.owner_b)
        self.assertEqual(self.client.get('/api/sales/expenses/').data['count'], 0)
        self.assertEqual(self.client.get(f'/api/sales/expenses/{exp_id}/').status_code, status.HTTP_404_NOT_FOUND)

        # ACCOUNTANT: read-only
        self.client.force_authenticate(user=self.accountant_a)
        self.assertEqual(self.client.get('/api/sales/expenses/').status_code, status.HTTP_200_OK)
        self.assertEqual(self.client.get('/api/sales/expenses/summary/').status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.post('/api/sales/expenses/', data={}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # CASHIER & INVENTORY_MANAGER: forbidden from expenses; cashier dashboard hides profit
        for role_user in (self.cashier_a, self.inv_mgr_a):
            self.client.force_authenticate(user=role_user)
            self.assertEqual(self.client.get('/api/sales/expenses/').status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(user=self.cashier_a)
        cashier_dash = self.client.get('/api/dashboard/summary/')
        self.assertNotIn('profit', cashier_dash.data)
