import uuid
from datetime import timedelta
from decimal import Decimal

from django.core.cache import cache
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, PosDevice, Shop, User
from inventory.models import Product, ProductBatch, StockMovement
from sales.models import Customer, Invoice
from sales.offline_sync import (
    build_canonical_offline_payload,
    compute_chained_bill_hash,
    format_utc_iso_ms,
)


class Stage11OfflineResilientPosTests(APITestCase):
    """
    Stage 11 Attack-Resistant Offline POS test suite covering:
    - Device binding (DEV01/DEV02) & Owner/Manager remote revocation (403 on revoked sync/register)
    - Idempotent UUID replay protection (`DUPLICATE` without re-deducting stock)
    - Server-side price, cashier discount cap, and tax recalculation (`PRICE_MISMATCH`)
    - Monotonic sequence gap & SHA-256 hash chain verification (`SEQUENCE_GAP`, `HASH_CHAIN_BROKEN`)
    - 72h clock skew (`CLOCK_SKEW`) & expired 72h grant quarantine (`REVOKED_OR_EXPIRED_GRANT`)
    - Negative stock conflict acceptance & FEFO batch deduction (`STOCK_CONFLICT`)
    - Offline credit / cheque policy (`OFFLINE_CREDIT_DISABLED`, `CREDIT_LIMIT_EXCEEDED`)
    - Batch size > 50 guard, cross-tenant payload spoofing isolation, & Owner reconciliation endpoints
    """

    def setUp(self):
        cache.clear()
        self.shop = Shop.objects.create(
            name='Offline Resilient Supermarket',
            enable_credit_module=True,
            is_active=True,
        )
        self.shop.settings.offline_mode_enabled = True
        self.shop.settings.allow_offline_credit_sales = False
        self.shop.settings.cashier_max_discount_pct = Decimal('10.00')
        self.shop.settings.tax_mode = 'EXCLUSIVE'
        self.shop.settings.tax_rate_pct = Decimal('10.00')
        self.shop.settings.tax_label = 'VAT'
        self.shop.settings.save()

        self.other_shop = Shop.objects.create(
            name='Foreign Shop',
            enable_credit_module=True,
            is_active=True,
        )
        self.other_shop.settings.offline_mode_enabled = True
        self.other_shop.settings.save()

        self.owner = User.objects.create_user(
            username='s11_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.manager = User.objects.create_user(
            username='s11_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
        )
        self.cashier = User.objects.create_user(
            username='s11_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )
        self.accountant = User.objects.create_user(
            username='s11_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.other_owner = User.objects.create_user(
            username='s11_other_owner',
            password='Password123!',
            shop=self.other_shop,
            role=User.Role.OWNER,
        )

        self.product = Product.objects.create(
            shop=self.shop,
            name='Ceylon Tea 500g',
            barcode='479100000101',
            cost_price=Decimal('100.00'),
            selling_price=Decimal('150.00'),
            stock_quantity=Decimal('10.000'),
        )
        self.batch = ProductBatch.objects.create(
            shop=self.shop,
            product=self.product,
            batch_number='TEA-B1',
            expiry_date=timezone.localdate() + timedelta(days=30),
            quantity_received=Decimal('10.000'),
            quantity_remaining=Decimal('10.000'),
            unit_cost=Decimal('100.00'),
        )
        self.other_product = Product.objects.create(
            shop=self.other_shop,
            name='Foreign Soap',
            cost_price=Decimal('50.00'),
            selling_price=Decimal('90.00'),
            stock_quantity=Decimal('20.000'),
        )
        self.customer = Customer.objects.create(
            shop=self.shop,
            name='Kamal Perera',
            phone='0771234567',
            credit_limit=Decimal('500.00'),
        )
        self.other_customer = Customer.objects.create(
            shop=self.other_shop,
            name='Foreign Buyer',
            phone='0779998887',
        )

    def tearDown(self):
        cache.clear()

    def _register_device(self, *, client_uuid=None, name='Counter 1 Chrome', user=None):
        self.client.force_authenticate(user=user or self.cashier)
        dev_uuid = str(client_uuid or uuid.uuid4())
        res = self.client.post(
            '/api/core/pos-devices/register/',
            {'client_device_uuid': dev_uuid, 'device_name': name},
            format='json',
        )
        return dev_uuid, res

    def _make_signed_bill(
        self,
        *,
        device_uuid: str,
        device_code: str,
        prev_hash: str,
        seq: int,
        client_created_at=None,
        payment_method: str = 'CASH',
        discount: Decimal = Decimal('0.00'),
        amount_paid: Decimal = Decimal('330.00'),
        client_reported_total: Decimal = Decimal('330.00'),
        customer_id: int | None = None,
        items: list[dict] | None = None,
    ) -> tuple[dict, str]:
        created_dt = client_created_at or timezone.now()
        bill_uuid = str(uuid.uuid4())
        bill_items = items or [
            {
                'product_id': self.product.id,
                'quantity': '2.000',
                'unit_price': '150.00',
            }
        ]
        iso_str = format_utc_iso_ms(created_dt)
        canonical = build_canonical_offline_payload(
            device_uuid=device_uuid,
            device_code=device_code,
            sequence_number=seq,
            client_uuid=bill_uuid,
            client_created_at_iso=iso_str,
            payment_method=payment_method,
            discount=discount,
            amount_paid=amount_paid,
            client_total=client_reported_total,
            customer_id=customer_id,
            items=bill_items,
        )
        bill_hash = compute_chained_bill_hash(prev_hash, canonical)
        payload = {
            'client_uuid': bill_uuid,
            'device_uuid': device_uuid,
            'sequence_number': seq,
            'offline_bill_number': f'{device_code}-{seq:06d}',
            'payload_hash': bill_hash,
            'client_created_at': iso_str,
            'payment_method': payment_method,
            'discount': f'{discount:.2f}',
            'amount_paid': f'{amount_paid:.2f}',
            'client_reported_total': f'{client_reported_total:.2f}',
            'customer_id': customer_id,
            'items': bill_items,
        }
        return payload, bill_hash

    def test_device_binding_rbac_and_remote_revocation(self):
        # Feature flag off blocks registration
        self.shop.settings.offline_mode_enabled = False
        self.shop.settings.save(update_fields=['offline_mode_enabled'])
        _, off_res = self._register_device()
        self.assertEqual(off_res.status_code, status.HTTP_403_FORBIDDEN)

        self.shop.settings.offline_mode_enabled = True
        self.shop.settings.save(update_fields=['offline_mode_enabled'])

        dev1_uuid, res1 = self._register_device(name='Counter 1 Tablet')
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED, res1.data)
        self.assertEqual(res1.data['device_code'], 'DEV01')
        self.assertIsNotNone(res1.data['offline_grant_expires_at'])

        # Re-registering existing active UUID returns 200 with same DEV01
        _, res1_again = self._register_device(client_uuid=dev1_uuid, name='Counter 1 Updated')
        self.assertEqual(res1_again.status_code, status.HTTP_200_OK)
        self.assertEqual(res1_again.data['device_code'], 'DEV01')
        self.assertEqual(res1_again.data['device_name'], 'Counter 1 Updated')

        _, res2 = self._register_device(name='Counter 2 Chrome')
        self.assertEqual(res2.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res2.data['device_code'], 'DEV02')

        # Cashier & Accountant get 403 on list & revoke
        for role_user in (self.cashier, self.accountant):
            self.client.force_authenticate(user=role_user)
            self.assertEqual(
                self.client.get('/api/core/pos-devices/').status_code,
                status.HTTP_403_FORBIDDEN,
            )
            self.assertEqual(
                self.client.post(
                    f"/api/core/pos-devices/{res1.data['public_id']}/revoke/",
                    {'reason': 'Unauthorized'},
                    format='json',
                ).status_code,
                status.HTTP_403_FORBIDDEN,
            )

        # Cross-tenant owner gets 404 on DEV01 revoke
        self.client.force_authenticate(user=self.other_owner)
        self.assertEqual(
            self.client.post(
                f"/api/core/pos-devices/{res1.data['public_id']}/revoke/",
                format='json',
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Manager revokes DEV01 cleanly -> AuditLog written
        self.client.force_authenticate(user=self.manager)
        rev_res = self.client.post(
            f"/api/core/pos-devices/{res1.data['public_id']}/revoke/",
            {'reason': 'Lost tablet'},
            format='json',
        )
        self.assertEqual(rev_res.status_code, status.HTTP_200_OK)
        self.assertFalse(rev_res.data['is_active'])
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop,
                action='POS_DEVICE_REVOKED',
                target_id=res1.data['public_id'],
            ).exists()
        )

        # Re-registering or syncing from revoked device returns 403
        _, rereg_revoked = self._register_device(client_uuid=dev1_uuid)
        self.assertEqual(rereg_revoked.status_code, status.HTTP_403_FORBIDDEN)

        bill, _ = self._make_signed_bill(
            device_uuid=dev1_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
        )
        self.client.force_authenticate(user=self.cashier)
        sync_res = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev1_uuid, 'bills': [bill]},
            format='json',
        )
        self.assertEqual(sync_res.status_code, status.HTTP_403_FORBIDDEN)

    def test_valid_chained_batch_sync_sorting_and_idempotent_replay(self):
        dev_uuid, reg_res = self._register_device(name='Counter 1')
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)

        # Bill 1: 2 x 150 = 300 + 10% VAT = 330.00
        bill1, hash1 = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
            amount_paid=Decimal('330.00'),
            client_reported_total=Decimal('330.00'),
        )
        # Bill 2: 1 x 150 = 150 + 10% VAT = 165.00
        bill2, hash2 = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash=hash1,
            seq=2,
            items=[{'product_id': self.product.id, 'quantity': '1.000', 'unit_price': '150.00'}],
            amount_paid=Decimal('165.00'),
            client_reported_total=Decimal('165.00'),
        )

        # Submit reversed order [bill2, bill1] -> server must sort by sequence_number so hash chain passes!
        self.client.force_authenticate(user=self.cashier)
        res = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [bill2, bill1]},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data['summary']['synced'], 2)
        self.assertEqual(res.data['summary']['flagged'], 0)
        self.assertEqual([r['status'] for r in res.data['results']], ['OK', 'OK'])

        self.product.refresh_from_db()
        self.batch.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, Decimal('7.000'))
        self.assertEqual(self.batch.quantity_remaining, Decimal('7.000'))

        dev_obj = PosDevice.objects.get(shop=self.shop, client_device_uuid=dev_uuid)
        self.assertEqual(dev_obj.last_sequence_number, 2)
        self.assertEqual(dev_obj.last_bill_hash, hash2)

        # Replay identical batch -> must return DUPLICATE with zero extra stock deducted
        replay = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [bill1, bill2]},
            format='json',
        )
        self.assertEqual(replay.status_code, status.HTTP_200_OK)
        self.assertEqual(replay.data['summary']['duplicate'], 2)
        self.product.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, Decimal('7.000'))
        self.assertEqual(Invoice.objects.filter(shop=self.shop).count(), 2)

    def test_price_tampering_discount_cap_and_server_recalculation(self):
        dev_uuid, _ = self._register_device()
        # Cashier tampers unit_price to 10.00 & discount to 90.00 (exceeding 10% cap of 30.00)
        tampered_bill, _ = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
            discount=Decimal('90.00'),
            amount_paid=Decimal('10.00'),
            client_reported_total=Decimal('10.00'),
            items=[{'product_id': self.product.id, 'quantity': '2.000', 'unit_price': '10.00'}],
        )

        self.client.force_authenticate(user=self.cashier)
        res = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [tampered_bill]},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        row = res.data['results'][0]
        self.assertEqual(row['status'], 'FLAGGED')
        self.assertIn('PRICE_MISMATCH', row['sync_flags'])

        inv = Invoice.objects.get(public_id=row['public_id'])
        # Authoritative server calculation: subtotal 300.00 - max 10% cap 30.00 = 270.00 + 10% VAT 27.00 = 297.00
        self.assertEqual(inv.subtotal, Decimal('300.00'))
        self.assertEqual(inv.discount, Decimal('30.00'))
        self.assertEqual(inv.tax_amount, Decimal('27.00'))
        self.assertEqual(inv.total_amount, Decimal('297.00'))
        self.assertEqual(inv.sync_review_status, Invoice.SyncReviewStatus.FLAGGED)

    def test_sequence_gap_hash_chain_break_clock_skew_and_expired_grant(self):
        dev_uuid, _ = self._register_device()
        # 1. Valid bill #1
        b1, h1 = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
        )
        self.client.force_authenticate(user=self.cashier)
        r1 = self.client.post('/api/sales/offline-sync/', {'device_uuid': dev_uuid, 'bills': [b1]}, format='json')
        self.assertEqual(r1.data['results'][0]['status'], 'OK')

        # 2. Skip seq=2, jump to seq=3 AND break hash + clock skew (-90 hours)
        skewed_time = timezone.now() - timedelta(hours=90)
        b3, _ = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash=h1,
            seq=3,
            client_created_at=skewed_time,
        )
        b3['payload_hash'] = 'deadbeef' * 8  # forged hash

        r3 = self.client.post('/api/sales/offline-sync/', {'device_uuid': dev_uuid, 'bills': [b3]}, format='json')
        self.assertEqual(r3.status_code, status.HTTP_200_OK)
        row3 = r3.data['results'][0]
        self.assertEqual(row3['status'], 'FLAGGED')
        self.assertIn('SEQUENCE_GAP', row3['sync_flags'])
        self.assertIn('HASH_CHAIN_BROKEN', row3['sync_flags'])
        self.assertIn('CLOCK_SKEW', row3['sync_flags'])
        self.assertTrue(AuditLog.objects.filter(shop=self.shop, action='OFFLINE_SEQUENCE_GAP').exists())

        # Invoice.created_at uses server time (today), not backdated 90h clock skew
        inv3 = Invoice.objects.get(public_id=row3['public_id'])
        self.assertEqual(timezone.localdate(inv3.created_at), timezone.localdate())

        # 3. Expired offline grant test (simulate device grant expired 2 hours before bill creation)
        dev_obj = PosDevice.objects.get(shop=self.shop, client_device_uuid=dev_uuid)
        dev_obj.offline_grant_expires_at = timezone.now() - timedelta(hours=2)
        dev_obj.save(update_fields=['offline_grant_expires_at'])

        b4, _ = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash=dev_obj.last_bill_hash,
            seq=4,
            client_created_at=timezone.now() - timedelta(minutes=10),
        )
        r4 = self.client.post('/api/sales/offline-sync/', {'device_uuid': dev_uuid, 'bills': [b4]}, format='json')
        row4 = r4.data['results'][0]
        self.assertEqual(row4['status'], 'PENDING_REVIEW')
        self.assertIn('REVOKED_OR_EXPIRED_GRANT', row4['sync_flags'])

    def test_stock_conflict_allows_negative_stock_and_credit_guards(self):
        dev_uuid, _ = self._register_device()
        # Product only has 10.000 in stock; sell 13.000 offline -> stock becomes -3.000 with STOCK_CONFLICT
        total_13 = Decimal('2145.00')  # 13 * 150 = 1950 + 10% = 2145.00
        b1, h1 = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
            amount_paid=total_13,
            client_reported_total=total_13,
            items=[{'product_id': self.product.id, 'quantity': '13.000', 'unit_price': '150.00'}],
        )

        # Bill 2: Credit sale when allow_offline_credit_sales=False -> OFFLINE_CREDIT_DISABLED
        b2, h2 = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash=h1,
            seq=2,
            payment_method='CREDIT',
            amount_paid=Decimal('0.00'),
            client_reported_total=Decimal('330.00'),
            customer_id=self.customer.id,
        )

        self.client.force_authenticate(user=self.cashier)
        res = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [b1, b2]},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['results'][0]['status'], 'STOCK_CONFLICT')
        self.assertEqual(res.data['results'][1]['status'], 'PENDING_REVIEW')
        self.assertIn('OFFLINE_CREDIT_DISABLED', res.data['results'][1]['sync_flags'])

        self.product.refresh_from_db()
        # b1 sold 13 units (-3.000) and b2 sold 2 units (-5.000)
        self.assertEqual(self.product.stock_quantity, Decimal('-5.000'))
        self.assertEqual(StockMovement.objects.filter(shop=self.shop, product=self.product).count(), 2)

        # Customer balance stays 0.00 until OWNER approves & posts b2 credit
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('0.00'))

        self.client.force_authenticate(user=self.owner)
        resolve_b2 = self.client.post(
            f"/api/sales/offline-sync/{res.data['results'][1]['public_id']}/resolve/",
            {'action': 'APPROVE_AND_POST_CREDIT', 'notes': 'Owner approved credit sale'},
            format='json',
        )
        self.assertEqual(resolve_b2.status_code, status.HTTP_200_OK, resolve_b2.data)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_credit_balance, Decimal('330.00'))

        # Enable allow_offline_credit_sales=True -> Credit above customer's Rs. 500 limit flags CREDIT_LIMIT_EXCEEDED
        self.shop.settings.allow_offline_credit_sales = True
        self.shop.settings.save(update_fields=['allow_offline_credit_sales'])

        self.client.force_authenticate(user=self.cashier)
        b3, _ = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash=h2,
            seq=3,
            payment_method='CREDIT',
            amount_paid=Decimal('0.00'),
            client_reported_total=Decimal('330.00'),  # Customer already owes 330 -> 660 > 500 limit
            customer_id=self.customer.id,
        )
        r3 = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [b3]},
            format='json',
        )
        self.assertEqual(r3.data['results'][0]['status'], 'PENDING_REVIEW')
        self.assertIn('CREDIT_LIMIT_EXCEEDED', r3.data['results'][0]['sync_flags'])

    def test_batch_cap_tenant_spoofing_and_owner_review_reconciliation(self):
        dev_uuid, _ = self._register_device()

        # 1. Batch > 50 must fail with 400
        self.client.force_authenticate(user=self.cashier)
        oversized = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [{'client_uuid': str(uuid.uuid4())} for _ in range(51)]},
            format='json',
        )
        self.assertEqual(oversized.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Cross-tenant payload spoofing: foreign shop ID ignored, foreign product rejected
        spoof_bill, _ = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
            items=[{'product_id': self.other_product.id, 'quantity': '1.000', 'unit_price': '90.00'}],
        )
        spoof_bill['shop'] = self.other_shop.id
        spoof_res = self.client.post(
            '/api/sales/offline-sync/',
            {'shop': self.other_shop.id, 'device_uuid': dev_uuid, 'bills': [spoof_bill]},
            format='json',
        )
        self.assertEqual(spoof_res.status_code, status.HTTP_200_OK)
        self.assertEqual(spoof_res.data['results'][0]['status'], 'REJECTED')
        self.assertEqual(Invoice.objects.filter(shop=self.other_shop).count(), 0)

        # 3. Create one FLAGGED bill for reconciliation queue tests
        flagged_bill, _ = self._make_signed_bill(
            device_uuid=dev_uuid,
            device_code='DEV01',
            prev_hash='',
            seq=1,
            client_reported_total=Decimal('1.00'),
        )
        sync_ok = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [flagged_bill]},
            format='json',
        )
        flagged_public_id = sync_ok.data['results'][0]['public_id']

        # Cashier forbidden from review queue & resolve
        self.assertEqual(
            self.client.get('/api/sales/offline-sync/review-queue/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.client.post(
                f'/api/sales/offline-sync/{flagged_public_id}/resolve/',
                {'notes': 'Self resolve attempt'},
                format='json',
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Owner lists queue and marks RESOLVED
        self.client.force_authenticate(user=self.owner)
        q_res = self.client.get('/api/sales/offline-sync/review-queue/')
        self.assertEqual(q_res.status_code, status.HTTP_200_OK)
        self.assertEqual(q_res.data['count'], 1)
        self.assertEqual(q_res.data['results'][0]['public_id'], flagged_public_id)

        resolve_res = self.client.post(
            f'/api/sales/offline-sync/{flagged_public_id}/resolve/',
            {'notes': 'Verified price tag discrepancy with cashier'},
            format='json',
        )
        self.assertEqual(resolve_res.status_code, status.HTTP_200_OK)
        self.assertEqual(resolve_res.data['sync_review_status'], Invoice.SyncReviewStatus.RESOLVED)
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop,
                action='OFFLINE_SYNC_RESOLVED',
                target_id=flagged_public_id,
            ).exists()
        )

        # Queue is now empty of unresolved anomalies
        q_after = self.client.get('/api/sales/offline-sync/review-queue/')
        self.assertEqual(q_after.data['count'], 0)
