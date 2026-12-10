import hashlib
import shutil
import tempfile
from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, PromoCoupon, Shop

from .models import Plan, Referral, RenewalReminderLog, SubscriptionInvoice, SubscriptionPayment

User = get_user_model()

VALID_PNG_BYTES = (
    b'\x89PNG\r\n\x1a\n'
    b'\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde'
    b'\x00\x00\x00\x0cIDATx\x9cc```\x00\x00\x00\x04\x00\x01\xf6\x178U'
    b'\x00\x00\x00\x00IEND\xaeB`\x82'
)


def _payhere_sig(merchant_id: str, order_id: str, amount_str: str, currency: str, status_code: str, secret: str) -> str:
    secret_md5 = hashlib.md5(secret.encode('utf-8'), usedforsecurity=False).hexdigest().upper()
    raw = f"{merchant_id}{order_id}{amount_str}{currency}{status_code}{secret_md5}"
    return hashlib.md5(raw.encode('utf-8'), usedforsecurity=False).hexdigest().upper()


class Stage14BillingEngineTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.temp_media = tempfile.mkdtemp(prefix='modulr_billing_test_')
        self.addCleanup(lambda: shutil.rmtree(self.temp_media, ignore_errors=True))

        self.superadmin = User.objects.create_superuser(
            username='platform_super',
            email='super@modulrlabs.com',
            password='SuperPassword123!',
        )

        self.shop_a = Shop.objects.create(
            name='Alpha Groceries',
            address='No 10, Galle Road, Colombo',
            phone='0771112222',
            subscription_status=Shop.SubscriptionStatus.EXPIRED,
            plan_tier=Shop.PlanTier.TRIAL,
            trial_ends_at=timezone.now() - timedelta(days=2),
            max_staff=10,
        )
        self.owner_a = User.objects.create_user(
            username='alpha_owner',
            email='alpha@shop.lk',
            password='OwnerPassword123!',
            first_name='Kasun',
            last_name='Perera',
            shop=self.shop_a,
            role=User.Role.OWNER,
        )
        self.cashier_a = User.objects.create_user(
            username='alpha_cashier',
            email='cashier@shop.lk',
            password='CashierPassword123!',
            shop=self.shop_a,
            role=User.Role.CASHIER,
        )

        self.shop_b = Shop.objects.create(
            name='Beta Hardware',
            phone='0719998888',
            subscription_status=Shop.SubscriptionStatus.ACTIVE,
            plan_tier=Shop.PlanTier.STARTER,
            subscription_ends_at=timezone.now() + timedelta(days=10),
            max_staff=2,
        )
        self.owner_b = User.objects.create_user(
            username='beta_owner',
            email='beta@shop.lk',
            password='OwnerPassword123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )

    def test_plans_catalog_seeded_and_public(self):
        res = self.client.get('/api/billing/plans/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        codes = [p['code'] for p in res.data['plans']]
        self.assertEqual(codes, ['TRIAL', 'STARTER', 'GROWTH', 'BUSINESS_PRO'])
        growth = next(p for p in res.data['plans'] if p['code'] == 'GROWTH')
        self.assertEqual(Decimal(growth['monthly_price_lkr']), Decimal('3490.00'))
        self.assertEqual(Decimal(growth['annual_price_lkr']), Decimal('34900.00'))
        self.assertIn('bank_details', res.data)

    def test_expired_shop_can_submit_payment_and_server_ignores_client_amount_or_shop(self):
        with override_settings(MEDIA_ROOT=self.temp_media):
            # Cashier forbidden
            self.client.force_authenticate(user=self.cashier_a)
            res_cashier = self.client.post(
                '/api/billing/payments/',
                {'plan_code': 'GROWTH', 'billing_period': 'MONTHLY'},
                format='json',
            )
            self.assertEqual(res_cashier.status_code, status.HTTP_403_FORBIDDEN)

            # Expired shop owner CAN submit renewal payment; server ignores forged shop/amount/status
            self.client.force_authenticate(user=self.owner_a)
            slip = SimpleUploadedFile('receipt.png', VALID_PNG_BYTES, content_type='image/png')
            res = self.client.post(
                '/api/billing/payments/',
                {
                    'plan_code': 'GROWTH',
                    'billing_period': 'ANNUAL',
                    'bank_reference': 'COMB-998811',
                    'slip_image': slip,
                    'amount_lkr': '1.00',
                    'status': 'APPROVED',
                    'shop': self.shop_b.id,
                },
                format='multipart',
            )
            self.assertEqual(res.status_code, status.HTTP_201_CREATED)
            payment_data = res.data['payment']
            self.assertEqual(payment_data['shop_public_id'], str(self.shop_a.public_id))
            self.assertEqual(payment_data['status'], SubscriptionPayment.Status.PENDING)
            self.assertEqual(Decimal(payment_data['amount_lkr']), Decimal('34900.00'))
            self.assertTrue(payment_data['reference_code'].startswith(f'ML-{self.shop_a.id}-'))
            self.assertTrue(payment_data['has_slip_image'])

            # Fake non-PNG slip rejected
            bad_slip = SimpleUploadedFile('malware.png', b'NOT_A_REAL_PNG_FILE', content_type='image/png')
            res_bad = self.client.post(
                '/api/billing/payments/',
                {
                    'plan_code': 'STARTER',
                    'billing_period': 'MONTHLY',
                    'slip_image': bad_slip,
                },
                format='multipart',
            )
            self.assertEqual(res_bad.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn('slip_image', res_bad.data)

    def test_cross_tenant_isolation_and_non_superadmin_admin_block(self):
        with override_settings(MEDIA_ROOT=self.temp_media):
            self.client.force_authenticate(user=self.owner_a)
            slip = SimpleUploadedFile('slip.png', VALID_PNG_BYTES, content_type='image/png')
            create_res = self.client.post(
                '/api/billing/payments/',
                {'plan_code': 'STARTER', 'billing_period': 'MONTHLY', 'slip_image': slip},
                format='multipart',
            )
            payment_uuid = create_res.data['payment']['public_id']

            # Shop B owner cannot read Shop A's payment or download Shop A's slip
            self.client.force_authenticate(user=self.owner_b)
            self.assertEqual(
                self.client.get(f'/api/billing/payments/{payment_uuid}/').status_code,
                status.HTTP_404_NOT_FOUND,
            )
            self.assertEqual(
                self.client.get(f'/api/billing/payments/{payment_uuid}/slip/').status_code,
                status.HTTP_404_NOT_FOUND,
            )
            self.assertEqual(
                self.client.patch(f'/api/billing/payments/{payment_uuid}/', {'bank_reference': 'HIJACK'}).status_code,
                status.HTTP_404_NOT_FOUND,
            )

            # Regular owner blocked from SuperAdmin billing routes
            self.assertEqual(self.client.get('/api/billing/admin/payments/').status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(
                self.client.post(f'/api/billing/admin/payments/{payment_uuid}/approve/', {}, format='json').status_code,
                status.HTTP_403_FORBIDDEN,
            )
            self.assertEqual(self.client.get('/api/billing/admin/revenue/').status_code, status.HTTP_403_FORBIDDEN)

    def test_approve_payment_idempotency_reactivates_expired_and_extends_active_shop(self):
        # 1. Expired Shop A submits Monthly GROWTH payment
        self.client.force_authenticate(user=self.owner_a)
        res_a = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'GROWTH', 'billing_period': 'MONTHLY', 'bank_reference': 'REF-A1'},
            format='json',
        )
        pay_a_id = res_a.data['payment']['public_id']

        # SuperAdmin approves
        self.client.force_authenticate(user=self.superadmin)
        app_res_1 = self.client.post(
            f'/api/billing/admin/payments/{pay_a_id}/approve/',
            {'review_note': 'Verified on Commercial Bank'},
            format='json',
        )
        self.assertEqual(app_res_1.status_code, status.HTTP_200_OK)
        self.assertFalse(app_res_1.data['already_approved'])
        inv_num = app_res_1.data['invoice']['invoice_number']
        self.assertTrue(inv_num.startswith('SUB-'))
        inv_uuid = app_res_1.data['invoice']['public_id']

        self.shop_a.refresh_from_db()
        self.assertEqual(self.shop_a.subscription_status, Shop.SubscriptionStatus.ACTIVE)
        self.assertEqual(self.shop_a.plan_tier, 'GROWTH')
        self.assertEqual(self.shop_a.max_staff, 5)
        self.assertTrue(self.shop_a.enable_credit_module)
        first_end = self.shop_a.subscription_ends_at

        # 2. Double approval is a safe idempotent no-op
        app_res_2 = self.client.post(
            f'/api/billing/admin/payments/{pay_a_id}/approve/',
            {'review_note': 'Clicked twice'},
            format='json',
        )
        self.assertEqual(app_res_2.status_code, status.HTTP_200_OK)
        self.assertTrue(app_res_2.data['already_approved'])
        self.shop_a.refresh_from_db()
        self.assertEqual(self.shop_a.subscription_ends_at, first_end)
        self.assertEqual(SubscriptionInvoice.objects.filter(payment__public_id=pay_a_id).count(), 1)

        # 3. Owner A can download valid PDF receipt; Owner B gets 404; invoice is immutable
        self.client.force_authenticate(user=self.owner_a)
        pdf_res = self.client.get(f'/api/billing/invoices/{inv_uuid}/receipt/')
        self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
        self.assertEqual(pdf_res['Content-Type'], 'application/pdf')
        self.assertTrue(pdf_res.content.startswith(b'%PDF-1.4'))

        self.client.force_authenticate(user=self.owner_b)
        self.assertEqual(
            self.client.get(f'/api/billing/invoices/{inv_uuid}/receipt/').status_code,
            status.HTTP_404_NOT_FOUND,
        )

        invoice_obj = SubscriptionInvoice.objects.get(public_id=inv_uuid)
        with self.assertRaises(ValueError):
            invoice_obj.save()
        with self.assertRaises(ValueError):
            invoice_obj.delete()

        # 4. Active Shop B (10 days remaining) renews Monthly -> extends from existing subscription_ends_at
        old_end_b = self.shop_b.subscription_ends_at
        res_b = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'STARTER', 'billing_period': 'MONTHLY'},
            format='json',
        )
        pay_b_id = res_b.data['payment']['public_id']
        self.client.force_authenticate(user=self.superadmin)
        self.client.post(f'/api/billing/admin/payments/{pay_b_id}/approve/', {}, format='json')
        self.shop_b.refresh_from_db()
        # Extension started from old_end_b, so new end is ~38-41 days from now (> now + 35d)
        self.assertGreater(self.shop_b.subscription_ends_at, old_end_b + timedelta(days=27))

    def test_founder50_coupon_no_double_redemption_and_cap_enforced(self):
        coupon = PromoCoupon.objects.get(code='FOUNDER50')
        # Register Shop C with FOUNDER50 -> count becomes 1
        reg_res = self.client.post(
            '/api/auth/register/',
            {
                'shop_name': 'Gamma Mart',
                'username': 'gamma_owner',
                'password': 'SecurePassword123!',
                'coupon_code': 'FOUNDER50',
            },
            format='json',
        )
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)
        coupon.refresh_from_db()
        self.assertEqual(coupon.redeemed_count, 1)

        gamma_shop = Shop.objects.get(public_id=reg_res.data['shop']['public_id'])
        gamma_owner = User.objects.get(username='gamma_owner')
        self.client.force_authenticate(user=gamma_owner)

        pay_res = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'GROWTH', 'billing_period': 'MONTHLY', 'coupon_code': 'FOUNDER50'},
            format='json',
        )
        self.assertEqual(pay_res.status_code, status.HTTP_201_CREATED)
        # 50% off 3490 = 1745.00
        self.assertEqual(Decimal(pay_res.data['payment']['amount_lkr']), Decimal('1745.00'))

        # Approve -> must NOT double-increment coupon.redeemed_count!
        self.client.force_authenticate(user=self.superadmin)
        app_res = self.client.post(
            f"/api/billing/admin/payments/{pay_res.data['payment']['public_id']}/approve/",
            {},
            format='json',
        )
        self.assertEqual(app_res.status_code, status.HTTP_200_OK)
        coupon.refresh_from_db()
        self.assertEqual(coupon.redeemed_count, 1)

        # Exhaust remaining spots; another shop without FOUNDER50 cannot redeem 51st slot
        coupon.redeemed_count = coupon.max_redemptions
        coupon.save(update_fields=['redeemed_count'])
        self.client.force_authenticate(user=self.owner_b)
        exhausted_res = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'GROWTH', 'billing_period': 'MONTHLY', 'coupon_code': 'FOUNDER50'},
            format='json',
        )
        self.assertEqual(exhausted_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('coupon_code', exhausted_res.data)
        self.assertEqual(gamma_shop.applied_coupon.code, 'FOUNDER50')

    @override_settings(
        PAYHERE_ENABLED=True,
        PAYHERE_MERCHANT_ID='1219999',
        PAYHERE_MERCHANT_SECRET='test_payhere_secret',
        PAYHERE_SANDBOX=True,
    )
    def test_payhere_webhook_signature_amount_mismatch_and_replay_idempotency(self):
        self.client.force_authenticate(user=self.owner_a)
        create_res = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'GROWTH', 'billing_period': 'MONTHLY', 'method': 'PAYHERE'},
            format='json',
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(create_res.data['checkout']['mode'], 'GATEWAY_FORM')
        order_id = create_res.data['payment']['reference_code']
        amount_str = '3490.00'

        # 1. Invalid signature rejected
        self.client.force_authenticate(user=None)
        bad_sig = self.client.post(
            '/api/billing/webhooks/payhere/',
            {
                'merchant_id': '1219999',
                'order_id': order_id,
                'payhere_amount': amount_str,
                'payhere_currency': 'LKR',
                'status_code': '2',
                'payment_id': 'PH-TXN-100',
                'md5sig': 'DEADBEEF',
            },
        )
        self.assertEqual(bad_sig.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Tampered / mismatched amount rejected even with valid hash for tampered amount
        tampered_sig = _payhere_sig('1219999', order_id, '10.00', 'LKR', '2', 'test_payhere_secret')
        mismatch_res = self.client.post(
            '/api/billing/webhooks/payhere/',
            {
                'merchant_id': '1219999',
                'order_id': order_id,
                'payhere_amount': '10.00',
                'payhere_currency': 'LKR',
                'status_code': '2',
                'payment_id': 'PH-TXN-101',
                'md5sig': tampered_sig,
            },
        )
        self.assertEqual(mismatch_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(AuditLog.objects.filter(action='PAYHERE_WEBHOOK_AMOUNT_MISMATCH').exists())

        # 3. Valid webhook activates & creates invoice
        valid_sig = _payhere_sig('1219999', order_id, amount_str, 'LKR', '2', 'test_payhere_secret')
        ok_res = self.client.post(
            '/api/billing/webhooks/payhere/',
            {
                'merchant_id': '1219999',
                'order_id': order_id,
                'payhere_amount': amount_str,
                'payhere_currency': 'LKR',
                'status_code': '2',
                'payment_id': 'PH-TXN-202',
                'md5sig': valid_sig,
            },
        )
        self.assertEqual(ok_res.status_code, status.HTTP_200_OK)
        self.shop_a.refresh_from_db()
        self.assertEqual(self.shop_a.subscription_status, Shop.SubscriptionStatus.ACTIVE)
        end_after_first = self.shop_a.subscription_ends_at

        # 4. Duplicate webhook replay is idempotent
        replay_res = self.client.post(
            '/api/billing/webhooks/payhere/',
            {
                'merchant_id': '1219999',
                'order_id': order_id,
                'payhere_amount': amount_str,
                'payhere_currency': 'LKR',
                'status_code': '2',
                'payment_id': 'PH-TXN-202',
                'md5sig': valid_sig,
            },
        )
        self.assertEqual(replay_res.status_code, status.HTTP_200_OK)
        self.shop_a.refresh_from_db()
        self.assertEqual(self.shop_a.subscription_ends_at, end_after_first)
        self.assertEqual(SubscriptionInvoice.objects.filter(payment__reference_code=order_id).count(), 1)

    def test_renewal_reminder_engine_idempotent_per_period(self):
        now = timezone.now()
        # Reset existing fixtures to exact windows + add demo shop ignored
        self.shop_a.subscription_status = Shop.SubscriptionStatus.EXPIRED
        self.shop_a.subscription_ends_at = now - timedelta(hours=6)
        self.shop_a.save()

        self.shop_b.subscription_status = Shop.SubscriptionStatus.ACTIVE
        self.shop_b.subscription_ends_at = now + timedelta(days=7)
        self.shop_b.save()

        Shop.objects.create(
            name='D3 Trial Shop',
            phone='0773334444',
            subscription_status=Shop.SubscriptionStatus.TRIAL,
            trial_ends_at=now + timedelta(days=3),
        )
        Shop.objects.create(
            name='Demo Should Ignore',
            is_demo=True,
            subscription_status=Shop.SubscriptionStatus.ACTIVE,
            subscription_ends_at=now + timedelta(days=1),
        )

        call_command('send_renewal_reminders')
        first_total = RenewalReminderLog.objects.count()
        self.assertGreaterEqual(first_total, 3)
        self.assertTrue(RenewalReminderLog.objects.filter(shop=self.shop_a, kind='EXPIRED').exists())
        self.assertTrue(RenewalReminderLog.objects.filter(shop=self.shop_b, kind='D7').exists())
        self.assertFalse(RenewalReminderLog.objects.filter(shop__is_demo=True).exists())

        # Second run in the same period adds ZERO duplicate logs
        call_command('send_renewal_reminders')
        self.assertEqual(RenewalReminderLog.objects.count(), first_total)

    def test_referral_program_rewards_once_on_first_approved_payment_and_abuse_flag(self):
        # 1. Invalid referral code rejected
        bad_reg = self.client.post(
            '/api/auth/register/',
            {
                'shop_name': 'Bad Ref Shop',
                'username': 'badref_owner',
                'password': 'SecurePassword123!',
                'referral_code': 'NO_SUCH_CODE',
            },
            format='json',
        )
        self.assertEqual(bad_reg.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Valid referral using Shop B's code (with matching phone to verify abuse detection flag)
        reg_res = self.client.post(
            '/api/auth/register/',
            {
                'shop_name': 'Referred Shop',
                'phone': self.shop_b.phone,
                'username': 'ref_owner',
                'email': 'ref@shop.lk',
                'password': 'SecurePassword123!',
                'referral_code': self.shop_b.referral_code,
            },
            format='json',
        )
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)
        referred_shop = Shop.objects.get(public_id=reg_res.data['shop']['public_id'])
        referral = Referral.objects.get(referred_shop=referred_shop)
        self.assertEqual(referral.status, Referral.Status.PENDING)
        self.assertTrue(referral.is_flagged_abuse)

        shop_b_before = self.shop_b.subscription_ends_at

        # 3. Approving first paid payment rewards BOTH Shop B & Referred Shop (+30 days) once
        ref_owner = User.objects.get(username='ref_owner')
        self.client.force_authenticate(user=ref_owner)
        p1 = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'STARTER', 'billing_period': 'MONTHLY'},
            format='json',
        ).data['payment']['public_id']

        self.client.force_authenticate(user=self.superadmin)
        self.client.post(f'/api/billing/admin/payments/{p1}/approve/', {}, format='json')

        referral.refresh_from_db()
        self.shop_b.refresh_from_db()
        referred_shop.refresh_from_db()
        self.assertEqual(referral.status, Referral.Status.REWARDED)
        self.assertEqual(self.shop_b.subscription_ends_at, shop_b_before + timedelta(days=30))
        shop_b_after_first = self.shop_b.subscription_ends_at

        # 4. Second payment by referred shop does NOT reward referrer again
        self.client.force_authenticate(user=ref_owner)
        p2 = self.client.post(
            '/api/billing/payments/',
            {'plan_code': 'GROWTH', 'billing_period': 'MONTHLY'},
            format='json',
        ).data['payment']['public_id']
        self.client.force_authenticate(user=self.superadmin)
        self.client.post(f'/api/billing/admin/payments/{p2}/approve/', {}, format='json')

        self.shop_b.refresh_from_db()
        self.assertEqual(self.shop_b.subscription_ends_at, shop_b_after_first)

        # Verify Owner referral summary endpoint
        self.client.force_authenticate(user=self.owner_b)
        ref_summary = self.client.get('/api/billing/referral/')
        self.assertEqual(ref_summary.status_code, status.HTTP_200_OK)
        self.assertEqual(ref_summary.data['stats']['rewarded_count'], 1)
        self.assertEqual(ref_summary.data['stats']['total_reward_days_earned'], 30)

    def test_superadmin_revenue_metrics_and_demo_shop_exclusion(self):
        # Seed active GROWTH monthly paid shop, active STARTER annual shop, and an excluded demo shop
        demo_shop = Shop.objects.create(
            name='Internal Demo Shop',
            is_demo=True,
            subscription_status=Shop.SubscriptionStatus.ACTIVE,
            plan_tier=Shop.PlanTier.BUSINESS_PRO,
            subscription_ends_at=timezone.now() + timedelta(days=30),
        )
        growth_plan = Plan.objects.get(code='GROWTH')
        SubscriptionPayment.objects.create(
            shop=demo_shop,
            plan=growth_plan,
            billing_period='MONTHLY',
            subtotal_lkr=Decimal('3490.00'),
            discount_lkr=Decimal('0.00'),
            amount_lkr=Decimal('3490.00'),
            status=SubscriptionPayment.Status.APPROVED,
            reference_code='DEMO-9999',
        )

        self.shop_b.plan_tier = 'STARTER'
        self.shop_b.billing_cycle = 'MONTHLY'
        self.shop_b.subscription_status = Shop.SubscriptionStatus.ACTIVE
        self.shop_b.save()

        self.client.force_authenticate(user=self.superadmin)
        rev_res = self.client.get('/api/billing/admin/revenue/')
        self.assertEqual(rev_res.status_code, status.HTTP_200_OK)
        metrics = rev_res.data['metrics']
        # Only shop_b (STARTER = 1490.00) is active paid non-demo!
        self.assertEqual(Decimal(metrics['mrr_lkr']), Decimal('1490.00'))
        self.assertEqual(Decimal(metrics['arr_estimate_lkr']), Decimal('17880.00'))
        self.assertEqual(metrics['active_paid_shops'], 1)
        self.assertEqual(Decimal(metrics['total_revenue_lkr']), Decimal('0.00'))
        self.assertIsInstance(metrics['revenue_by_month'], list)
