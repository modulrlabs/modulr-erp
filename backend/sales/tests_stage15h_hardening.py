import uuid
from datetime import timedelta
from decimal import Decimal

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from core.models import AuditLog, PosDevice, Shop, ShopSettings, User
from inventory.models import Category, Product, ProductUnit
from sales.models import (
    CreditPayment,
    Customer,
    Invoice,
    PriceList,
    PriceListItem,
    SalesReturn,
)
from sales.offline_sync import (
    OFFLINE_BILL_PAYLOAD_VERSION,
    build_canonical_offline_payload,
    compute_chained_bill_hash,
    format_utc_iso_ms,
)


def _sign_offline_bill(
    *,
    device_uuid: str,
    device_code: str,
    sequence_number: int,
    prev_hash: str,
    client_created_at_iso: str,
    payment_method: str,
    discount: str = '0.00',
    amount_paid: str = '100.00',
    client_total: str = '100.00',
    customer_id: int | None = None,
    items: list[dict],
    client_uuid: str | None = None,
    price_list_id: int | None = None,
    payment_reference: str = '',
    qr_provider: str = '',
    split_payments: dict | None = None,
    payload_override_hash: str | None = None,
):
    bill_uuid = client_uuid or str(uuid.uuid4())
    canonical = build_canonical_offline_payload(
        device_uuid=device_uuid,
        device_code=device_code,
        sequence_number=sequence_number,
        client_uuid=bill_uuid,
        client_created_at_iso=client_created_at_iso,
        payment_method=payment_method,
        discount=Decimal(discount),
        amount_paid=Decimal(amount_paid),
        client_total=Decimal(client_total),
        customer_id=customer_id,
        items=items,
        payload_version=OFFLINE_BILL_PAYLOAD_VERSION,
        price_list_id=price_list_id,
        payment_reference=payment_reference,
        qr_provider=qr_provider,
        split_payments=split_payments,
    )
    payload_hash = payload_override_hash or compute_chained_bill_hash(prev_hash, canonical)
    return (
        {
            'client_uuid': bill_uuid,
            'sequence_number': sequence_number,
            'prev_hash': prev_hash,
            'payload_hash': payload_hash,
            'payload_version': OFFLINE_BILL_PAYLOAD_VERSION,
            'client_created_at': client_created_at_iso,
            'payment_method': payment_method,
            'discount': discount,
            'amount_paid': amount_paid,
            'client_reported_total': client_total,
            'customer': customer_id,
            'price_list_id': price_list_id,
            'payment_reference': payment_reference,
            'qr_provider': qr_provider,
            'split_payments': split_payments,
            'items': items,
        },
        payload_hash,
    )


class Stage15HDashboardAndProfitHardeningTests(APITestCase):
    def setUp(self):
        self.client = APIClient()
        self.shop = Shop.objects.create(name='Profit Mart', enable_credit_module=True)
        self.settings_obj, _ = ShopSettings.objects.get_or_create(shop=self.shop)
        self.settings_obj.multi_unit_enabled = True
        self.settings_obj.qr_payments_enabled = True
        self.settings_obj.require_qr_reference = True
        self.settings_obj.return_window_days = 14
        self.settings_obj.require_manager_approval_for_returns = False
        self.settings_obj.save()

        self.owner = User.objects.create_user(
            username='prof_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.category = Category.objects.create(shop=self.shop, name='Beverages')
        self.tea = Product.objects.create(
            shop=self.shop,
            category=self.category,
            name='Ceylon Tea Pack',
            barcode='4790001001001',
            unit_of_measure='pcs',
            cost_price=Decimal('80.00'),
            selling_price=Decimal('100.00'),
            stock_quantity=Decimal('100.000'),
            reorder_level=Decimal('10.000'),
        )
        self.tea_box = ProductUnit.objects.create(
            shop=self.shop,
            product=self.tea,
            name='Box',
            conversion_factor=Decimal('12.000'),
            selling_price=Decimal('1200.00'),
        )
        self.customer = Customer.objects.create(
            shop=self.shop,
            name='Active Customer',
            total_credit_balance=Decimal('250.00'),
        )

    def test_multi_unit_and_return_gross_profit_matches_across_dashboards_and_profit_report(self):
        """
        Fix 1a: Multi-unit Box (12 pcs @ cost 80/pc = 960 COGS, sold Rs. 1200 with Rs. 120 discount ->
        net revenue 1080, gross profit 120), minus 3 pcs returned (net refund 270, COGS reversed 240, profit -30)
        must give identical gross_profit = 90.00 on profit report, /api/sales/dashboard/, and /api/dashboard/summary/.
        """
        self.client.force_authenticate(user=self.owner)
        sale_res = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'discount': '120.00',
                'amount_paid': '1080.00',
                'items': [{'product_id': self.tea.id, 'unit_id': self.tea_box.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(sale_res.status_code, status.HTTP_201_CREATED, sale_res.data)
        inv_id = sale_res.data['id']
        inv_item_id = sale_res.data['items'][0]['id']

        ret_res = self.client.post(
            '/api/sales/returns/',
            {
                'invoice': inv_id,
                'refund_method': 'CASH',
                'reason': 'Damaged box corner',
                'items': [
                    {
                        'invoice_item_id': inv_item_id,
                        'return_qty': '3.000',
                        'condition': 'RESTOCK',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(ret_res.status_code, status.HTTP_201_CREATED, ret_res.data)

        today_str = timezone.localdate().isoformat()
        report_res = self.client.get(f'/api/sales/reports/profit/?date_from={today_str}&date_to={today_str}')
        self.assertEqual(report_res.status_code, status.HTTP_200_OK)
        expected_gross = Decimal('90.00')
        self.assertEqual(Decimal(str(report_res.data['gross_profit'])), expected_gross)

        legacy_dash = self.client.get('/api/sales/dashboard/')
        self.assertEqual(legacy_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(legacy_dash.data['kpis']['gross_profit'])), expected_gross)
        self.assertEqual(Decimal(str(legacy_dash.data['kpis']['month_net_profit'])), expected_gross)

        summary_dash = self.client.get('/api/dashboard/summary/')
        self.assertEqual(summary_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(summary_dash.data['profit']['month_net_profit'])), expected_gross)
        self.assertEqual(Decimal(str(summary_dash.data['profit']['month_gross_profit'])), expected_gross)

    def test_dashboard_cash_collected_excludes_card_qr_and_splits_mixed(self):
        """
        Fix 1b: cash_collected and today_cash_collected must include ONLY cash (CASH + cash split of MIXED);
        card_collected & qr_collected are reported separately.
        """
        self.client.force_authenticate(user=self.owner)
        # Cash 100
        self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'amount_paid': '100.00',
                'items': [{'product_id': self.tea.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        # Card 200
        self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CARD',
                'amount_paid': '200.00',
                'items': [{'product_id': self.tea.id, 'quantity': '2.000'}],
            },
            format='json',
        )
        # QR 300
        self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'QR',
                'amount_paid': '300.00',
                'payment_reference': 'QR-REF-DASH-001',
                'qr_provider': 'LANKAQR',
                'items': [{'product_id': self.tea.id, 'quantity': '3.000'}],
            },
            format='json',
        )
        # MIXED 400 (150 cash + 150 card + 100 qr)
        mix_res = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'MIXED',
                'payment_reference': 'QR-REF-DASH-002',
                'qr_provider': 'LANKAQR',
                'split_payments': {'cash': '150.00', 'card': '150.00', 'qr': '100.00'},
                'items': [{'product_id': self.tea.id, 'quantity': '4.000'}],
            },
            format='json',
        )
        self.assertEqual(mix_res.status_code, status.HTTP_201_CREATED, mix_res.data)

        legacy_dash = self.client.get('/api/sales/dashboard/')
        self.assertEqual(legacy_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(legacy_dash.data['kpis']['cash_collected'])), Decimal('250.00'))
        self.assertEqual(Decimal(str(legacy_dash.data['kpis']['card_collected'])), Decimal('350.00'))
        self.assertEqual(Decimal(str(legacy_dash.data['kpis']['qr_collected'])), Decimal('400.00'))

        summary_dash = self.client.get('/api/dashboard/summary/')
        self.assertEqual(summary_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(summary_dash.data['finance']['today_cash_collected'])), Decimal('250.00'))
        self.assertEqual(Decimal(str(summary_dash.data['finance']['today_card_collected'])), Decimal('350.00'))
        self.assertEqual(Decimal(str(summary_dash.data['finance']['today_qr_collected'])), Decimal('400.00'))

    def test_soft_deleted_products_and_customers_excluded_from_dashboards(self):
        """
        Fix 1c: Soft-deleted low-stock products and soft-deleted customers with legacy credit balances
        must never appear in dashboard counts or totals.
        """
        Product.objects.create(
            shop=self.shop,
            category=self.category,
            name='Deleted Low Stock',
            barcode='4790009999991',
            cost_price=Decimal('10.00'),
            selling_price=Decimal('20.00'),
            stock_quantity=Decimal('1.000'),
            reorder_level=Decimal('10.000'),
            is_deleted=True,
        )
        Customer.objects.create(
            shop=self.shop,
            name='Deleted Debtor',
            total_credit_balance=Decimal('9000.00'),
            is_deleted=True,
        )

        self.client.force_authenticate(user=self.owner)
        legacy_dash = self.client.get('/api/sales/dashboard/')
        self.assertEqual(legacy_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(legacy_dash.data['kpis']['low_stock_count'], 0)
        self.assertEqual(Decimal(str(legacy_dash.data['kpis']['total_outstanding_credit'])), Decimal('250.00'))

        summary_dash = self.client.get('/api/dashboard/summary/')
        self.assertEqual(summary_dash.status_code, status.HTTP_200_OK)
        self.assertEqual(summary_dash.data['operational']['low_stock_count'], 0)
        self.assertEqual(summary_dash.data['inventory']['low_stock_count'], 0)
        self.assertEqual(summary_dash.data['inventory']['low_stock_items'], [])
        self.assertEqual(Decimal(str(summary_dash.data['finance']['outstanding_credit_total'])), Decimal('250.00'))


class Stage15HOfflineSyncHardeningTests(APITestCase):
    def setUp(self):
        self.client = APIClient()
        self.shop = Shop.objects.create(name='Offline Hardening Mart', enable_credit_module=True)
        self.settings_obj, _ = ShopSettings.objects.get_or_create(shop=self.shop)
        self.settings_obj.offline_mode_enabled = True
        self.settings_obj.allow_offline_credit_sales = False
        self.settings_obj.lock_device_after_broken_chain = 2
        self.settings_obj.save()

        self.owner = User.objects.create_user(
            username='off_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.device_uuid = uuid.uuid4()
        self.device = PosDevice.objects.create(
            shop=self.shop,
            client_device_uuid=self.device_uuid,
            device_code='DEV01',
            device_name='Counter 1',
            registered_by=self.owner,
            offline_grant_expires_at=timezone.now() + timedelta(hours=72),
        )
        self.product = Product.objects.create(
            shop=self.shop,
            name='Sugar 1kg',
            barcode='4792000100001',
            cost_price=Decimal('150.00'),
            selling_price=Decimal('200.00'),
            stock_quantity=Decimal('50.000'),
            reorder_level=Decimal('5.000'),
        )
        self.customer = Customer.objects.create(
            shop=self.shop,
            name='Saman Perera',
            credit_limit=Decimal('500.00'),
            total_credit_balance=Decimal('0.00'),
        )

    def test_forged_hash_never_adopted_as_chain_head_and_auto_locks_device(self):
        """
        Fix 2a: When Bill #1 carries a forged payload_hash, server stores expected_hash (never the forged hash)
        as device.last_bill_hash. Therefore Bill #2 chained off the forged hash STILL triggers HASH_CHAIN_BROKEN
        and hits lock_device_after_broken_chain=2, auto-locking the device and emitting an AuditLog.
        """
        self.client.force_authenticate(user=self.owner)
        forged_hash = 'f' * 64
        iso_now = format_utc_iso_ms(timezone.now())
        items = [{'product_id': self.product.id, 'quantity': '1.000', 'unit_price': '200.00'}]

        bill1_uuid = str(uuid.uuid4())
        canonical1 = build_canonical_offline_payload(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=1,
            client_uuid=bill1_uuid,
            client_created_at_iso=iso_now,
            payment_method='CASH',
            discount=Decimal('0.00'),
            amount_paid=Decimal('200.00'),
            client_total=Decimal('200.00'),
            customer_id=None,
            items=items,
            payload_version=OFFLINE_BILL_PAYLOAD_VERSION,
        )
        expected_hash_1 = compute_chained_bill_hash('', canonical1)

        bill1, _ = _sign_offline_bill(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=1,
            prev_hash='',
            client_created_at_iso=iso_now,
            payment_method='CASH',
            amount_paid='200.00',
            client_total='200.00',
            items=items,
            client_uuid=bill1_uuid,
            payload_override_hash=forged_hash,
        )
        res1 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': str(self.device_uuid), 'bills': [bill1]},
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_200_OK, res1.data)
        self.assertIn('HASH_CHAIN_BROKEN', res1.data['results'][0]['sync_flags'])

        self.device.refresh_from_db()
        self.assertEqual(self.device.last_bill_hash, expected_hash_1)
        self.assertNotEqual(self.device.last_bill_hash, forged_hash)
        self.assertEqual(self.device.broken_chain_count, 1)
        self.assertTrue(self.device.is_active)

        # Attacker sends Bill #2 pretending forged_hash was accepted as prev_hash
        bill2, _ = _sign_offline_bill(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=2,
            prev_hash=forged_hash,
            client_created_at_iso=iso_now,
            payment_method='CASH',
            amount_paid='200.00',
            client_total='200.00',
            items=items,
        )
        res2 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': str(self.device_uuid), 'bills': [bill2]},
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_200_OK, res2.data)
        self.assertIn('HASH_CHAIN_BROKEN', res2.data['results'][0]['sync_flags'])
        self.assertEqual(res2.data['results'][0]['sync_review_status'], Invoice.SyncReviewStatus.FLAGGED)

        self.device.refresh_from_db()
        self.assertEqual(self.device.broken_chain_count, 2)
        self.assertFalse(self.device.is_active)
        self.assertIsNotNone(self.device.revoked_at)
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop,
                action='POS_DEVICE_AUTO_LOCKED',
                target_id=str(self.device.public_id),
            ).exists()
        )

        # Subsequent sync from locked device is blocked with 403
        bill3, _ = _sign_offline_bill(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=3,
            prev_hash=self.device.last_bill_hash,
            client_created_at_iso=iso_now,
            payment_method='CASH',
            amount_paid='200.00',
            client_total='200.00',
            items=items,
        )
        res3 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': str(self.device_uuid), 'bills': [bill3]},
            format='json',
        )
        self.assertEqual(res3.status_code, status.HTTP_403_FORBIDDEN)

    def test_disallowed_offline_credit_held_unposted_and_three_idempotent_resolve_actions(self):
        """
        Fix 2b: OFFLINE_CREDIT_DISABLED & CREDIT_LIMIT_EXCEEDED save invoices in PENDING_REVIEW without
        touching customer.total_credit_balance until explicitly resolved via atomic/idempotent actions.
        """
        self.client.force_authenticate(user=self.owner)
        iso_now = format_utc_iso_ms(timezone.now())
        prev_hash = ''

        # 1. OFFLINE_CREDIT_DISABLED -> PENDING_REVIEW, balance stays 0.00 -> APPROVE_AND_POST_CREDIT
        items_1 = [{'product_id': self.product.id, 'quantity': '1.000', 'unit_price': '200.00'}]
        bill_disabled, h1 = _sign_offline_bill(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=1,
            prev_hash=prev_hash,
            client_created_at_iso=iso_now,
            payment_method='CREDIT',
            amount_paid='0.00',
            client_total='200.00',
            customer_id=self.customer.id,
            items=items_1,
        )
        res1 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': str(self.device_uuid), 'bills': [bill_disabled]},
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_200_OK, res1.data)
        self.assertEqual(res1.data['results'][0]['sync_review_status'], Invoice.SyncReviewStatus.PENDING_REVIEW)
        self.assertIn('OFFLINE_CREDIT_DISABLED', res1.data['results'][0]['sync_flags'])

        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('0.00'))
        inv1 = Invoice.objects.get(public_id=res1.data['results'][0]['public_id'])
        self.assertFalse(inv1.offline_credit_posted)

        # Resolve without action or note must fail with 400
        self.assertEqual(
            self.client.post(f'/api/sales/offline-sync/{inv1.public_id}/resolve/', {'notes': 'ok'}).status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.post(
                f'/api/sales/offline-sync/{inv1.public_id}/resolve/',
                {'action': 'APPROVE_AND_POST_CREDIT', 'notes': ''},
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Approve & post credit (twice -> idempotent!)
        app1 = self.client.post(
            f'/api/sales/offline-sync/{inv1.public_id}/resolve/',
            {'action': 'APPROVE_AND_POST_CREDIT', 'notes': 'Owner approved customer credit offline'},
            format='json',
        )
        self.assertEqual(app1.status_code, status.HTTP_200_OK, app1.data)
        app1_dup = self.client.post(
            f'/api/sales/offline-sync/{inv1.public_id}/resolve/',
            {'action': 'APPROVE_AND_POST_CREDIT', 'notes': 'Duplicate click'},
            format='json',
        )
        self.assertEqual(app1_dup.status_code, status.HTTP_200_OK)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('200.00'))
        # Conflicting action on already-resolved credit bill -> 400
        self.assertEqual(
            self.client.post(
                f'/api/sales/offline-sync/{inv1.public_id}/resolve/',
                {'action': 'RECLASSIFY_AS_CASH', 'notes': 'Too late'},
                format='json',
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # 2. CREDIT_LIMIT_EXCEEDED -> PENDING_REVIEW, balance stays 200 -> RECLASSIFY_AS_CASH
        self.settings_obj.allow_offline_credit_sales = True
        self.settings_obj.save(update_fields=['allow_offline_credit_sales'])
        items_2 = [{'product_id': self.product.id, 'quantity': '2.000', 'unit_price': '200.00'}]
        bill_over, h2 = _sign_offline_bill(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=2,
            prev_hash=h1,
            client_created_at_iso=iso_now,
            payment_method='CREDIT',
            amount_paid='0.00',
            client_total='400.00',
            customer_id=self.customer.id,
            items=items_2,
        )
        res2 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': str(self.device_uuid), 'bills': [bill_over]},
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertEqual(res2.data['results'][0]['sync_review_status'], Invoice.SyncReviewStatus.PENDING_REVIEW)
        self.assertIn('CREDIT_LIMIT_EXCEEDED', res2.data['results'][0]['sync_flags'])
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('200.00'))

        inv2 = Invoice.objects.get(public_id=res2.data['results'][0]['public_id'])
        reclass = self.client.post(
            f'/api/sales/offline-sync/{inv2.public_id}/resolve/',
            {'action': 'RECLASSIFY_AS_CASH', 'notes': 'Customer paid cash immediately at counter'},
            format='json',
        )
        self.assertEqual(reclass.status_code, status.HTTP_200_OK, reclass.data)
        self.customer.refresh_from_db()
        inv2.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('200.00'))
        self.assertEqual(inv2.payment_method, Invoice.PaymentMethod.CASH)
        self.assertEqual(inv2.amount_paid, Decimal('400.00'))
        self.assertEqual(inv2.cash_paid_amount, Decimal('400.00'))
        self.assertEqual(inv2.credit_amount, Decimal('0.00'))

        # 3. REJECT_FOR_MANUAL_HANDLING -> balance stays 200, invoice resolved & offline_credit_posted False
        bill_rej, _ = _sign_offline_bill(
            device_uuid=str(self.device_uuid),
            device_code=self.device.device_code,
            sequence_number=3,
            prev_hash=h2,
            client_created_at_iso=iso_now,
            payment_method='CREDIT',
            amount_paid='0.00',
            client_total='400.00',
            customer_id=self.customer.id,
            items=items_2,
        )
        res3 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': str(self.device_uuid), 'bills': [bill_rej]},
            format='json',
        )
        inv3 = Invoice.objects.get(public_id=res3.data['results'][0]['public_id'])
        rej_res = self.client.post(
            f'/api/sales/offline-sync/{inv3.public_id}/resolve/',
            {'action': 'REJECT_FOR_MANUAL_HANDLING', 'notes': 'Manager handling dispute directly'},
            format='json',
        )
        self.assertEqual(rej_res.status_code, status.HTTP_200_OK, rej_res.data)
        self.customer.refresh_from_db()
        inv3.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('200.00'))
        self.assertFalse(inv3.offline_credit_posted)
        self.assertEqual(inv3.offline_credit_action, Invoice.OfflineCreditAction.REJECT_FOR_MANUAL_HANDLING)
        self.assertEqual(inv3.sync_review_status, Invoice.SyncReviewStatus.RESOLVED)


class Stage15HSalesFiltersAndFraudReviewTests(APITestCase):
    def setUp(self):
        self.client = APIClient()
        self.shop_a = Shop.objects.create(name='Shop A Fraud', enable_credit_module=True)
        self.shop_b = Shop.objects.create(name='Shop B Fraud', enable_credit_module=True)
        ShopSettings.objects.get_or_create(
            shop=self.shop_a,
            defaults={
                'qr_payments_enabled': True,
                'require_qr_reference': True,
                'multi_unit_enabled': True,
                'price_lists_enabled': True,
                'offline_mode_enabled': True,
                'require_manager_approval_for_returns': False,
            },
        )
        ShopSettings.objects.get_or_create(shop=self.shop_b)

        self.owner_a = User.objects.create_user(
            username='fraud_owner_a', password='Password123!', shop=self.shop_a, role=User.Role.OWNER
        )
        self.owner_b = User.objects.create_user(
            username='fraud_owner_b', password='Password123!', shop=self.shop_b, role=User.Role.OWNER
        )
        self.cust_a = Customer.objects.create(shop=self.shop_a, name='Cust A', total_credit_balance=Decimal('100.00'))
        self.cust_b = Customer.objects.create(shop=self.shop_b, name='Cust B', total_credit_balance=Decimal('100.00'))
        CreditPayment.objects.create(
            shop=self.shop_a, customer=self.cust_a, amount_paid=Decimal('50.00'), received_by=self.owner_a
        )
        CreditPayment.objects.create(
            shop=self.shop_b, customer=self.cust_b, amount_paid=Decimal('50.00'), received_by=self.owner_b
        )

        self.prod_a = Product.objects.create(
            shop=self.shop_a,
            name='Juice',
            barcode='4793000100001',
            cost_price=Decimal('50.00'),
            selling_price=Decimal('100.00'),
            stock_quantity=Decimal('50.000'),
        )
        self.prod_a_expensive = Product.objects.create(
            shop=self.shop_a,
            name='Premium Hamper',
            barcode='4793000100002',
            cost_price=Decimal('200.00'),
            selling_price=Decimal('400.00'),
            stock_quantity=Decimal('50.000'),
        )

    def test_sales_uuid_query_filters_reject_ints_garbage_and_cross_tenant(self):
        """
        Fix 4: Sales query filters (?customer=, ?invoice=, ?processed_by=, ?price_list=, ?product=, ?unit=)
        must accept UUID public_id only, return 400 on int/garbage, and return empty for another shop's UUID.
        """
        self.client.force_authenticate(user=self.owner_a)
        pl = PriceList.objects.create(shop=self.shop_a, name='Wholesale')
        unit = ProductUnit.objects.create(
            shop=self.shop_a, product=self.prod_a, name='Pack', conversion_factor=Decimal('6.000')
        )
        PriceListItem.objects.create(
            shop=self.shop_a,
            price_list=pl,
            product=self.prod_a,
            unit=unit,
            min_qty=Decimal('1.000'),
            price=Decimal('550.00'),
        )

        # CreditPaymentViewSet ?customer=
        ok_cp = self.client.get(f'/api/sales/credit-payments/?customer={self.cust_a.public_id}')
        self.assertEqual(ok_cp.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_cp.data['count'], 1)

        other_cp = self.client.get(f'/api/sales/credit-payments/?customer={self.cust_b.public_id}')
        self.assertEqual(other_cp.status_code, status.HTTP_200_OK)
        self.assertEqual(other_cp.data['count'], 0)

        for bad_val in [str(self.cust_a.id), 'not-a-uuid']:
            self.assertEqual(
                self.client.get(f'/api/sales/credit-payments/?customer={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )
            self.assertEqual(
                self.client.get(f'/api/sales/invoices/?customer={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )
            self.assertEqual(
                self.client.get(f'/api/sales/returns/?invoice={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )
            self.assertEqual(
                self.client.get(f'/api/sales/returns/?processed_by={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )
            self.assertEqual(
                self.client.get(f'/api/sales/price-list-items/?price_list={bad_val}').status_code,
                status.HTTP_400_BAD_REQUEST,
            )

        ok_pli = self.client.get(
            f'/api/sales/price-list-items/?price_list={pl.public_id}&product={self.prod_a.public_id}&unit={unit.public_id}'
        )
        self.assertEqual(ok_pli.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_pli.data['count'], 1)

    def test_qr_reuse_alerts_constant_sql_queries_and_per_flag_resolution(self):
        """
        Fix 5a/5b: QrReuseAlertsView runs SQL filtering with constant query count regardless of invoice count,
        and QrReuseResolveView clears ONLY QR_REFERENCE_REUSED so multi-flag invoices stay unresolved.
        """
        self.client.force_authenticate(user=self.owner_a)
        # Seed 1 flagged invoice + 1 non-flagged invoice, measure query count
        Invoice.objects.create(
            shop=self.shop_a,
            invoice_number='INV-QR-001',
            cashier=self.owner_a,
            subtotal=Decimal('100.00'),
            total_amount=Decimal('100.00'),
            amount_paid=Decimal('100.00'),
            payment_method=Invoice.PaymentMethod.QR,
            qr_paid_amount=Decimal('100.00'),
            payment_reference='QR-SHARED',
            is_offline_synced=True,
            sync_review_status=Invoice.SyncReviewStatus.FLAGGED,
            sync_flags=['QR_REFERENCE_REUSED', 'PRICE_MISMATCH'],
        )
        Invoice.objects.create(
            shop=self.shop_a,
            invoice_number='INV-CLEAN-001',
            cashier=self.owner_a,
            subtotal=Decimal('100.00'),
            total_amount=Decimal('100.00'),
            amount_paid=Decimal('100.00'),
            payment_method=Invoice.PaymentMethod.CASH,
            cash_paid_amount=Decimal('100.00'),
        )

        with CaptureQueriesContext(connection) as ctx_small:
            res_small = self.client.get('/api/sales/qr-reuse-alerts/?status=FLAGGED')
        self.assertEqual(res_small.status_code, status.HTTP_200_OK)
        self.assertEqual(res_small.data['count'], 1)

        # Add 25 more invoices + alerts -> query count must stay constant (O(1)) and response paginated
        for i in range(25):
            Invoice.objects.create(
                shop=self.shop_a,
                invoice_number=f'INV-BULK-{i:03d}',
                cashier=self.owner_a,
                subtotal=Decimal('100.00'),
                total_amount=Decimal('100.00'),
                amount_paid=Decimal('100.00'),
                payment_method=Invoice.PaymentMethod.QR,
                qr_paid_amount=Decimal('100.00'),
                payment_reference=f'QR-REF-{i}',
                sync_review_status=Invoice.SyncReviewStatus.FLAGGED if i < 12 else Invoice.SyncReviewStatus.NONE,
                sync_flags=['QR_REFERENCE_REUSED'] if i < 12 else [],
            )

        with CaptureQueriesContext(connection) as ctx_large:
            res_large = self.client.get('/api/sales/qr-reuse-alerts/?status=FLAGGED&page_size=5')
        self.assertEqual(res_large.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_large.data['results']), 5)
        self.assertEqual(res_large.data['count'], 13)
        self.assertLessEqual(len(ctx_large.captured_queries), len(ctx_small.captured_queries))

        # Resolve ONLY QR_REFERENCE_REUSED on the multi-flag invoice
        multi_inv = Invoice.objects.get(invoice_number='INV-QR-001')
        res_qr = self.client.post(
            f'/api/sales/qr-reuse-alerts/{multi_inv.public_id}/resolve/',
            {'notes': 'Verified second QR transaction was valid'},
            format='json',
        )
        self.assertEqual(res_qr.status_code, status.HTTP_200_OK, res_qr.data)
        multi_inv.refresh_from_db()
        self.assertIn('QR_REFERENCE_REUSED', multi_inv.resolved_flags)
        self.assertEqual(multi_inv.sync_review_status, Invoice.SyncReviewStatus.FLAGGED)

        # AuditLog must name the specific flag resolved
        audit = AuditLog.objects.filter(
            shop=self.shop_a, action='QR_REUSE_RESOLVED', target_id=str(multi_inv.public_id)
        ).first()
        self.assertIsNotNone(audit)
        self.assertEqual(audit.after_state.get('resolved_flag'), 'QR_REFERENCE_REUSED')

        # Still visible in offline-sync review queue because PRICE_MISMATCH remains unresolved
        rev_res = self.client.get('/api/sales/offline-sync/review-queue/')
        self.assertIn(str(multi_inv.public_id), [r['public_id'] for r in rev_res.data['results']])

    def test_legacy_return_endpoint_returns_410_and_exchange_checks_qr_reuse(self):
        """
        Fix 5c/5d: Legacy /api/sales/invoices/{public_id}/return/ returns 410 Gone,
        and exchange-balance QR payments check check_qr_reference_reused_48h.
        """
        self.client.force_authenticate(user=self.owner_a)
        # 1. Create an invoice paid with QR-EX-DUP
        sale1 = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'QR',
                'amount_paid': '100.00',
                'payment_reference': 'QR-EX-DUP',
                'qr_provider': 'LANKAQR',
                'items': [{'product_id': self.prod_a.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(sale1.status_code, status.HTTP_201_CREATED, sale1.data)

        # Legacy return path MUST return 410 Gone
        legacy_ret = self.client.post(
            f"/api/sales/invoices/{sale1.data['public_id']}/return/",
            {'items': [{'product_id': self.prod_a.id, 'quantity': '1.000'}]},
            format='json',
        )
        self.assertEqual(legacy_ret.status_code, status.HTTP_410_GONE)
        self.assertIn('/api/sales/returns/', str(legacy_ret.data))

        # 2. Exchange returning Juice (100) for Premium Hamper (400) -> net due 300 paid by reused QR-EX-DUP
        ret_ex = self.client.post(
            '/api/sales/returns/',
            {
                'invoice': sale1.data['id'],
                'refund_method': 'EXCHANGE',
                'reason': 'Upgrade item',
                'exchange_payment_method': 'QR',
                'payment_reference': 'QR-EX-DUP',
                'qr_provider': 'LANKAQR',
                'items': [
                    {
                        'invoice_item_id': sale1.data['items'][0]['id'],
                        'return_qty': '1.000',
                        'condition': 'RESTOCK',
                    }
                ],
                'exchange_items': [{'product_id': self.prod_a_expensive.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(ret_ex.status_code, status.HTTP_201_CREATED, ret_ex.data)
        sales_ret = SalesReturn.objects.get(public_id=ret_ex.data['public_id'])
        ex_inv = sales_ret.exchange_invoice
        self.assertIsNotNone(ex_inv)
        self.assertIn('QR_REFERENCE_REUSED', ex_inv.sync_flags)
        self.assertEqual(ex_inv.sync_review_status, Invoice.SyncReviewStatus.FLAGGED)
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop_a,
                action='QR_REFERENCE_REUSED',
                target_id=str(ex_inv.public_id),
            ).exists()
        )
