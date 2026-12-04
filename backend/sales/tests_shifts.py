from decimal import Decimal

from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, ShopSettings, User
from inventory.models import Category, Product
from sales.models import Customer, Invoice, RegisterShift


class RegisterShiftTests(APITestCase):
    """
    Comprehensive tests for Stage 5A POS Cash Register Shifts:
    - 24/7 back-to-back shifts on the same counter (Kasun closes -> Nimal opens)
    - Multi-counter concurrent open shifts + duplicate-open guard per counter
    - Exact, short, and over cash drawer variance reconciliation + AuditLog
    - Voided invoice exclusion and tendered change handling
    - ShopSettings.require_pos_shift enforcement & /api/auth/me/ exposure
    - Strict multi-tenant isolation & RBAC v2 checks
    """

    def setUp(self):
        cache.clear()
        self.shop_a = Shop.objects.create(
            name='24/7 Supermart A',
            enable_credit_module=True,
            is_active=True,
        )
        self.settings_a, _ = ShopSettings.objects.get_or_create(shop=self.shop_a)

        self.owner_a = User.objects.create_user(
            username='shift_owner_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.OWNER,
        )
        self.manager_a = User.objects.create_user(
            username='shift_mgr_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.MANAGER,
        )
        self.kasun = User.objects.create_user(
            username='shift_kasun',
            first_name='Kasun',
            last_name='Perera',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.CASHIER,
        )
        self.nimal = User.objects.create_user(
            username='shift_nimal',
            first_name='Nimal',
            last_name='Silva',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.CASHIER,
        )
        self.accountant_a = User.objects.create_user(
            username='shift_acc_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.ACCOUNTANT,
        )
        self.inv_mgr_a = User.objects.create_user(
            username='shift_inv_a',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.INVENTORY_MANAGER,
        )

        self.cat_a = Category.objects.create(shop=self.shop_a, name='Beverages')
        self.prod_a = Product.objects.create(
            shop=self.shop_a,
            category=self.cat_a,
            name='Ceylon Tea 200g',
            barcode='SHIFT-TEA-01',
            cost_price=Decimal('200.00'),
            selling_price=Decimal('350.00'),
            stock_quantity=Decimal('100.000'),
            reorder_level=Decimal('5.000'),
        )
        self.cust_a = Customer.objects.create(
            shop=self.shop_a,
            name='Walk-in Regular',
            phone='0771112233',
        )

        # Tenant B
        self.shop_b = Shop.objects.create(
            name='Competitor Shop B',
            enable_credit_module=True,
            is_active=True,
        )
        self.owner_b = User.objects.create_user(
            username='shift_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )
        self.cat_b = Category.objects.create(shop=self.shop_b, name='Snacks')
        self.prod_b = Product.objects.create(
            shop=self.shop_b,
            category=self.cat_b,
            name='Biscuits',
            selling_price=Decimal('100.00'),
            stock_quantity=Decimal('50.000'),
        )

    def _checkout(self, user, payment_method='CASH', qty='1.000', amount_paid=None, customer=None, shift_id=None):
        self.client.force_authenticate(user=user)
        payload = {
            'payment_method': payment_method,
            'discount': '0.00',
            'items': [{'product_id': self.prod_a.id, 'quantity': qty}],
        }
        if amount_paid is not None:
            payload['amount_paid'] = amount_paid
        if customer is not None:
            payload['customer'] = customer.id
        if shift_id is not None:
            payload['shift_id'] = shift_id
        return self.client.post('/api/sales/invoices/', data=payload, format='json')

    def test_24_7_back_to_back_shifts_and_variance_math(self):
        """
        Kasun opens Counter #1 -> rings up CASH (with tendered change), CARD, CREDIT, and a VOIDED bill
        -> closes short -> Nimal immediately opens Counter #1 back-to-back and closes exact.
        """
        # 1. Initially no active shift
        self.client.force_authenticate(user=self.kasun)
        active_res = self.client.get('/api/sales/shifts/active/')
        self.assertEqual(active_res.status_code, status.HTTP_200_OK)
        self.assertIsNone(active_res.data)

        # 2. Kasun opens Counter #1 with Rs. 5,000.00 opening float
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            data={
                'counter_name': 'Counter #1',
                'cashier_name': 'Kasun (Morning)',
                'opening_float': '5000.00',
                'notes': 'Morning float counted',
            },
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)
        kasun_shift_id = open_res.data['public_id']
        self.assertEqual(open_res.data['status'], 'OPEN')
        self.assertEqual(open_res.data['cashier_name'], 'Kasun (Morning)')
        self.assertEqual(open_res.data['opening_float'], '5000.00')

        # Duplicate open on same counter fails with 400
        self.client.force_authenticate(user=self.nimal)
        dup_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'counter #1', 'opening_float': '1000.00'},
            format='json',
        )
        self.assertEqual(dup_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Opening a different counter concurrently succeeds
        counter2_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'Counter #2', 'opening_float': '2000.00'},
            format='json',
        )
        self.assertEqual(counter2_res.status_code, status.HTTP_201_CREATED)

        # 3. Kasun makes sales:
        # Sale 1: CASH Rs. 350.00, customer tenders Rs. 500.00 -> net cash in drawer = 350.00
        res1 = self._checkout(self.kasun, payment_method='CASH', qty='1.000', amount_paid='500.00')
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res1.data['shift_public_id'], kasun_shift_id)

        # Sale 2: CARD Rs. 700.00 (2 units * 350) -> card_sales_total = 700.00 (not in cash drawer)
        res2 = self._checkout(self.kasun, payment_method='CARD', qty='2.000', amount_paid='700.00')
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED)

        # Sale 3: CREDIT Rs. 350.00 -> credit_sales_total = 350.00
        res3 = self._checkout(
            self.kasun,
            payment_method='CREDIT',
            qty='1.000',
            amount_paid='0.00',
            customer=self.cust_a,
        )
        self.assertEqual(res3.status_code, status.HTTP_201_CREATED)

        # Sale 4: CASH Rs. 350.00 -> VOIDED before closing (must NOT count toward shift totals)
        res4 = self._checkout(self.kasun, payment_method='CASH', qty='1.000', amount_paid='350.00')
        self.assertEqual(res4.status_code, status.HTTP_201_CREATED)
        inv4_public_id = res4.data['public_id']
        self.client.force_authenticate(user=self.manager_a)
        void_res = self.client.post(
            f'/api/sales/invoices/{inv4_public_id}/void/',
            data={'reason': 'Customer changed mind'},
            format='json',
        )
        self.assertEqual(void_res.status_code, status.HTTP_200_OK)

        # Check live active endpoint totals
        self.client.force_authenticate(user=self.kasun)
        active_kasun = self.client.get('/api/sales/shifts/active/')
        self.assertEqual(active_kasun.status_code, status.HTTP_200_OK)
        self.assertEqual(active_kasun.data['invoice_count'], 3)
        self.assertEqual(active_kasun.data['cash_sales_total'], '350.00')
        self.assertEqual(active_kasun.data['card_sales_total'], '700.00')
        self.assertEqual(active_kasun.data['credit_sales_total'], '350.00')
        self.assertEqual(active_kasun.data['expected_cash'], '5350.00')

        # 4. Kasun closes with actual cash = 5200.00 (Rs. 150.00 short)
        close_res = self.client.post(
            f'/api/sales/shifts/{kasun_shift_id}/close/',
            data={'closing_cash_actual': '5200.00', 'notes': 'Missing coin roll'},
            format='json',
        )
        self.assertEqual(close_res.status_code, status.HTTP_200_OK)
        self.assertEqual(close_res.data['status'], 'CLOSED')
        self.assertEqual(close_res.data['expected_cash'], '5350.00')
        self.assertEqual(close_res.data['closing_cash_actual'], '5200.00')
        self.assertEqual(close_res.data['variance'], '-150.00')
        self.assertIsNotNone(close_res.data['closed_at'])

        # Closing an already closed shift fails cleanly
        reclose_res = self.client.post(
            f'/api/sales/shifts/{kasun_shift_id}/close/',
            data={'closing_cash_actual': '5200.00'},
            format='json',
        )
        self.assertEqual(reclose_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Verify audit logs for SHIFT_OPENED & SHIFT_CLOSED
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop_a,
                action='SHIFT_OPENED',
                target_id=kasun_shift_id,
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop_a,
                action='SHIFT_CLOSED',
                target_id=kasun_shift_id,
            ).exists()
        )

        # 5. Back-to-back 24/7 shift on Counter #1 by Nimal (immediately after Kasun closed Counter #1)
        self.client.force_authenticate(user=self.nimal)
        nimal_c1_res = self.client.post(
            '/api/sales/shifts/open/',
            data={
                'counter_name': 'Counter #1',
                'cashier_name': 'Nimal (Night)',
                'opening_float': '3000.00',
            },
            format='json',
        )
        self.assertEqual(nimal_c1_res.status_code, status.HTTP_201_CREATED)
        nimal_shift_id = nimal_c1_res.data['public_id']

        # Checkout explicitly linked via shift_id
        res_nimal_sale = self._checkout(
            self.nimal,
            payment_method='CASH',
            qty='2.000',
            amount_paid='700.00',
            shift_id=nimal_shift_id,
        )
        self.assertEqual(res_nimal_sale.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res_nimal_sale.data['shift_public_id'], nimal_shift_id)

        # Nimal closes Counter #1 with Rs. 200.00 over (expected 3700.00, actual 3900.00)
        close_nimal = self.client.post(
            f'/api/sales/shifts/{nimal_shift_id}/close/',
            data={'closing_cash_actual': '3900.00'},
            format='json',
        )
        self.assertEqual(close_nimal.status_code, status.HTTP_200_OK)
        self.assertEqual(close_nimal.data['expected_cash'], '3700.00')
        self.assertEqual(close_nimal.data['variance'], '200.00')

        # Verify Invoice.shift links preserved
        self.assertEqual(Invoice.objects.filter(shift__public_id=nimal_shift_id).count(), 1)

    def test_require_pos_shift_enforcement_and_auth_exposure(self):
        """
        When ShopSettings.require_pos_shift is True:
        - Exposed in /api/core/shop-settings/, /api/auth/login/, and /api/auth/me/
        - POS checkout without an open shift returns 400 Bad Request
        - Opening a shift allows checkout and links the invoice
        """
        self.client.force_authenticate(user=self.owner_a)
        patch_res = self.client.patch(
            '/api/core/shop-settings/',
            data={'require_pos_shift': True},
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertTrue(patch_res.data['require_pos_shift'])

        # Check /api/auth/login/ and /api/auth/me/ expose require_pos_shift=True
        self.client.force_authenticate(user=None)
        login_res = self.client.post(
            '/api/auth/login/',
            data={'username': 'shift_kasun', 'password': 'Password123!'},
            format='json',
        )
        self.assertEqual(login_res.status_code, status.HTTP_200_OK)
        self.assertTrue(login_res.data['shop']['require_pos_shift'])
        self.assertIn('shifts.manage_own', login_res.data['permissions'])

        me_res = self.client.get(
            '/api/auth/me/',
            HTTP_AUTHORIZATION=f"Bearer {login_res.data['access']}",
        )
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertTrue(me_res.data['shop']['require_pos_shift'])

        # Checkout fails with no active open shift
        fail_checkout = self._checkout(self.kasun, payment_method='CASH')
        self.assertEqual(fail_checkout.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('An open cash register shift is required', str(fail_checkout.data))

        # Open shift -> checkout succeeds
        self.client.force_authenticate(user=self.kasun)
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'Counter #1', 'opening_float': '1000.00'},
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)

        ok_checkout = self._checkout(self.kasun, payment_method='CASH')
        self.assertEqual(ok_checkout.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok_checkout.data['shift_public_id'], open_res.data['public_id'])

    def test_tenant_isolation_and_rbac_permissions(self):
        """
        Tenant isolation & RBAC checks:
        - Shop B cannot view or close Shop A shifts
        - Cashier cannot close another cashier's shift; Manager/Owner can
        - Accountant has read-only access (403 on open/close)
        - Inventory Manager has 403 on shifts list/open
        """
        self.client.force_authenticate(user=self.kasun)
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            data={'counter_name': 'Counter #1', 'opening_float': '1000.00'},
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)
        kasun_shift_id = open_res.data['public_id']

        # Tenant B cannot see or close Shop A's shift
        self.client.force_authenticate(user=self.owner_b)
        list_b = self.client.get('/api/sales/shifts/')
        self.assertEqual(list_b.status_code, status.HTTP_200_OK)
        self.assertEqual(list_b.data['count'], 0)

        close_b = self.client.post(
            f'/api/sales/shifts/{kasun_shift_id}/close/',
            data={'closing_cash_actual': '1000.00'},
            format='json',
        )
        self.assertEqual(close_b.status_code, status.HTTP_404_NOT_FOUND)

        # Nimal (CASHIER) cannot view or close Kasun's shift (scoped out -> 404)
        self.client.force_authenticate(user=self.nimal)
        close_nimal = self.client.post(
            f'/api/sales/shifts/{kasun_shift_id}/close/',
            data={'closing_cash_actual': '1000.00'},
            format='json',
        )
        self.assertEqual(close_nimal.status_code, status.HTTP_404_NOT_FOUND)

        # Accountant can read list, forbidden from open/close
        self.client.force_authenticate(user=self.accountant_a)
        acc_list = self.client.get('/api/sales/shifts/')
        self.assertEqual(acc_list.status_code, status.HTTP_200_OK)
        self.assertEqual(acc_list.data['count'], 1)
        acc_open = self.client.post('/api/sales/shifts/open/', data={}, format='json')
        self.assertEqual(acc_open.status_code, status.HTTP_403_FORBIDDEN)

        # Inventory Manager cannot access shifts
        self.client.force_authenticate(user=self.inv_mgr_a)
        inv_list = self.client.get('/api/sales/shifts/')
        self.assertEqual(inv_list.status_code, status.HTTP_403_FORBIDDEN)

        # Manager can reconcile and close Kasun's shift
        self.client.force_authenticate(user=self.manager_a)
        mgr_close = self.client.post(
            f'/api/sales/shifts/{kasun_shift_id}/close/',
            data={'closing_cash_actual': '1000.00'},
            format='json',
        )
        self.assertEqual(mgr_close.status_code, status.HTTP_200_OK)
        self.assertEqual(mgr_close.data['variance'], '0.00')
        self.assertEqual(
            RegisterShift.objects.get(public_id=kasun_shift_id).closed_by_id,
            self.manager_a.id,
        )
