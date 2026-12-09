from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, User
from inventory.models import Product, ProductBatch, StockMovement
from purchasing.models import (
    GRN,
    Supplier,
    SupplierLedgerEntry,
    SupplierPayment,
    SupplierPaymentAllocation,
    SupplierReturn,
)
from sales.models import Customer, PDCheque


class Stage10AccountsPayableTests(APITestCase):
    """
    Stage 10 Accounts Payable test suite covering:
    - Immutable ledger-derived Supplier balances & advance credit auto-application
    - FIFO vs Manual GRN allocations & over-allocation rejection
    - Overpayment guard requiring allow_advance=True
    - Outgoing PD Cheque creation via SupplierPayment & unified /api/sales/pd-cheques/?direction=
    - Payment reversal restoring payable & GRN balance and cancelling uncleared PD cheques
    - Blocking reversal once linked outgoing cheque has CLEARED
    - Supplier Return / Debit Note validating unsold stock (+ batch), decrementing stock & payable
    - Payables Aging buckets (0-30, 31-60, 60+), upcoming 7-day cheques & WhatsApp alert flag
    - RBAC restrictions (CASHIER 403, ACCOUNTANT read-only, MANAGER toggle, OWNER) & tenant isolation
    """

    def setUp(self):
        self.shop = Shop.objects.create(
            name='Stage10 Retail Mart',
            enable_credit_module=True,
            is_active=True,
        )
        self.other_shop = Shop.objects.create(
            name='Other Tenant Mart',
            enable_credit_module=True,
            is_active=True,
        )

        self.owner = User.objects.create_user(
            username='s10_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.manager = User.objects.create_user(
            username='s10_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
        )
        self.inv_manager = User.objects.create_user(
            username='s10_invmgr',
            password='Password123!',
            shop=self.shop,
            role=User.Role.INVENTORY_MANAGER,
        )
        self.accountant = User.objects.create_user(
            username='s10_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.cashier = User.objects.create_user(
            username='s10_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )
        self.other_owner = User.objects.create_user(
            username='s10_other_owner',
            password='Password123!',
            shop=self.other_shop,
            role=User.Role.OWNER,
        )

        self.supplier = Supplier.objects.create(
            shop=self.shop,
            name='Lanka Distributors Ltd',
            contact_person='Kamal',
            phone='0771234567',
        )
        self.supplier_b = Supplier.objects.create(
            shop=self.shop,
            name='Ceylon Wholesale Co',
            phone='0719998887',
        )
        self.other_supplier = Supplier.objects.create(
            shop=self.other_shop,
            name='Shop B Vendor',
            phone='0770001112',
        )

        self.product = Product.objects.create(
            shop=self.shop,
            name='Basmati Rice 5kg',
            cost_price=Decimal('1000.00'),
            selling_price=Decimal('1250.00'),
            stock_quantity=Decimal('0.000'),
        )
        self.product_two = Product.objects.create(
            shop=self.shop,
            name='Coconut Oil 1L',
            cost_price=Decimal('500.00'),
            selling_price=Decimal('650.00'),
            stock_quantity=Decimal('0.000'),
        )

    def _create_grn(
        self,
        *,
        supplier=None,
        product=None,
        quantity='10.000',
        unit_cost='1000.00',
        payment_method='CREDIT',
        amount_paid='0.00',
        received_date=None,
        batch_number='',
        expiry_date=None,
        user=None,
    ) -> GRN:
        self.client.force_authenticate(user=user or self.owner)
        item = {
            'product_id': (product or self.product).id,
            'quantity': quantity,
            'unit_cost': unit_cost,
        }
        if batch_number:
            item['batch_number'] = batch_number
        if expiry_date:
            item['expiry_date'] = expiry_date

        payload = {
            'supplier': (supplier or self.supplier).id,
            'payment_method': payment_method,
            'amount_paid': amount_paid,
            'items': [item],
        }
        if received_date:
            payload['received_date'] = received_date.isoformat()

        res = self.client.post('/api/purchasing/grns/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        return GRN.objects.get(pk=res.data['id'])

    def test_ledger_balance_overpayment_guard_and_auto_advance_application(self):
        # 1. Credit GRN Rs. 10,000 creates GRN_PURCHASE debit entry
        grn1 = self._create_grn(quantity='10.000', unit_cost='1000.00')
        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('10000.00'))
        self.assertEqual(self.supplier.advance_credit_balance, Decimal('0.00'))

        # 2. Paying Rs. 4,000 reduces payable via PAYMENT entry & creates allocation
        self.client.force_authenticate(user=self.owner)
        pay1_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '4000.00',
                'payment_method': 'CASH',
                'notes': 'First partial installment',
            },
            format='json',
        )
        self.assertEqual(pay1_res.status_code, status.HTTP_201_CREATED, pay1_res.data)
        self.assertEqual(pay1_res.data['voucher_number'], 'SP-00001')
        self.assertEqual(Decimal(pay1_res.data['advance_amount']), Decimal('0.00'))
        self.assertEqual(len(pay1_res.data['allocations']), 1)
        self.assertEqual(Decimal(pay1_res.data['allocations'][0]['allocated_amount']), Decimal('4000.00'))

        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('6000.00'))

        # 3. Attempting overpayment Rs. 7,000 without allow_advance must fail cleanly
        over_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '7000.00',
                'payment_method': 'BANK_TRANSFER',
                'reference_number': 'BT-991',
            },
            format='json',
        )
        self.assertEqual(over_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('amount_paid', over_res.data)

        # 4. Overpaying Rs. 7,000 with allow_advance=True settles Rs. 6,000 & tracks Rs. 1,000 advance
        adv_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '7000.00',
                'payment_method': 'BANK_TRANSFER',
                'reference_number': 'BT-991',
                'allow_advance': True,
            },
            format='json',
        )
        self.assertEqual(adv_res.status_code, status.HTTP_201_CREATED, adv_res.data)
        self.assertEqual(adv_res.data['voucher_number'], 'SP-00002')
        self.assertEqual(Decimal(adv_res.data['advance_amount']), Decimal('1000.00'))

        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('0.00'))
        self.assertEqual(self.supplier.advance_credit_balance, Decimal('1000.00'))

        # 5. Next credit GRN for Rs. 2,500 automatically consumes Rs. 1,000 prior advance
        grn2 = self._create_grn(
            product=self.product_two,
            quantity='5.000',
            unit_cost='500.00',
        )
        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('1500.00'))
        self.assertEqual(self.supplier.advance_credit_balance, Decimal('0.00'))

        # Verify ledger endpoint returns open GRNs with accurate unpaid amounts & entries
        ledger_res = self.client.get(f'/api/purchasing/suppliers/{self.supplier.public_id}/ledger/')
        self.assertEqual(ledger_res.status_code, status.HTTP_200_OK)
        open_grn_map = {row['grn_number']: row for row in ledger_res.data['open_grns']}
        self.assertNotIn(grn1.grn_number, open_grn_map)
        self.assertEqual(Decimal(open_grn_map[grn2.grn_number]['remaining_unpaid']), Decimal('1500.00'))
        entry_types = [e['entry_type'] for e in ledger_res.data['entries']]
        self.assertIn('ADVANCE_ADJUSTMENT', entry_types)

    def test_fifo_vs_manual_grn_allocations_and_over_allocation_rejection(self):
        today = timezone.localdate()
        grn_old = self._create_grn(
            quantity='2.000',
            unit_cost='1000.00',
            received_date=today - timedelta(days=20),
        )
        grn_new = self._create_grn(
            product=self.product_two,
            quantity='6.000',
            unit_cost='500.00',
            received_date=today - timedelta(days=5),
        )

        # Reject manual allocation exceeding GRN remaining unpaid
        self.client.force_authenticate(user=self.owner)
        bad_alloc = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '2500.00',
                'payment_method': 'CASH',
                'allocations': [{'grn_id': grn_old.id, 'amount': '2500.00'}],
            },
            format='json',
        )
        self.assertEqual(bad_alloc.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('allocations', bad_alloc.data)

        # Manual allocation: settle Rs. 2,500 specifically on grn_new while leaving grn_old open
        manual_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '2500.00',
                'payment_method': 'CASH',
                'allocations': [{'grn_id': grn_new.id, 'amount': '2500.00'}],
            },
            format='json',
        )
        self.assertEqual(manual_res.status_code, status.HTTP_201_CREATED, manual_res.data)
        pay = SupplierPayment.objects.get(pk=manual_res.data['id'])
        allocs = list(SupplierPaymentAllocation.objects.filter(payment=pay))
        self.assertEqual(len(allocs), 1)
        self.assertEqual(allocs[0].grn_id, grn_new.id)
        self.assertEqual(allocs[0].allocated_amount, Decimal('2500.00'))

        # Next payment with no explicit allocations uses FIFO: finishes grn_old (2000) then grn_new (500)
        fifo_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '2500.00',
                'payment_method': 'BANK_TRANSFER',
                'reference_number': 'BT-FIFO',
            },
            format='json',
        )
        self.assertEqual(fifo_res.status_code, status.HTTP_201_CREATED, fifo_res.data)
        fifo_map = {a['grn']: Decimal(a['allocated_amount']) for a in fifo_res.data['allocations']}
        self.assertEqual(fifo_map[grn_old.id], Decimal('2000.00'))
        self.assertEqual(fifo_map[grn_new.id], Decimal('500.00'))

        self.supplier.refresh_from_db()
        self.assertEqual(self.supplier.total_payable_balance, Decimal('0.00'))

    def test_outgoing_pd_cheque_reuse_payment_reversal_and_immutability(self):
        self._create_grn(quantity='5.000', unit_cost='1000.00')
        due_date = timezone.localdate() + timedelta(days=4)

        self.client.force_authenticate(user=self.owner)
        pay_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '5000.00',
                'payment_method': 'CHEQUE',
                'cheque_number': 'CHQ-OUT-101',
                'bank_name': 'Sampath Bank - Pettah',
                'due_date': due_date.isoformat(),
                'notes': '30 day PDC to supplier',
            },
            format='json',
        )
        self.assertEqual(pay_res.status_code, status.HTTP_201_CREATED, pay_res.data)
        payment = SupplierPayment.objects.get(pk=pay_res.data['id'])
        self.assertIsNotNone(payment.cheque_record)
        self.assertEqual(payment.cheque_record.direction, PDCheque.Direction.OUTGOING)
        self.assertEqual(payment.cheque_record.supplier_id, self.supplier.id)
        self.assertEqual(payment.cheque_record.status, PDCheque.Status.PENDING)

        # Create an incoming cheque too and check direction filters on unified /api/sales/pd-cheques/
        customer = Customer.objects.create(shop=self.shop, name='Walkin Buyer', phone='0778889990')
        PDCheque.objects.create(
            shop=self.shop,
            direction=PDCheque.Direction.INCOMING,
            customer=customer,
            cheque_number='CHQ-IN-99',
            bank_name='HNB',
            amount=Decimal('1500.00'),
            due_date=due_date,
        )

        out_res = self.client.get('/api/sales/pd-cheques/?direction=OUTGOING')
        self.assertEqual(out_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(out_res.data['results']), 1)
        self.assertEqual(out_res.data['results'][0]['cheque_number'], 'CHQ-OUT-101')

        in_res = self.client.get('/api/sales/pd-cheques/?direction=INCOMING')
        self.assertEqual(in_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(in_res.data['results']), 1)
        self.assertEqual(in_res.data['results'][0]['cheque_number'], 'CHQ-IN-99')

        # Model immutability: hard delete on SupplierPayment or SupplierLedgerEntry must fail
        with self.assertRaises(ValueError):
            payment.delete()
        ledger_entry = SupplierLedgerEntry.objects.filter(payment=payment).first()
        with self.assertRaises(ValueError):
            ledger_entry.delete()

        # Reverse the payment -> restores payable balance & cancels uncleared outgoing cheque
        rev_res = self.client.post(
            f'/api/purchasing/payments/{payment.public_id}/reverse/',
            {'reason': 'Wrong cheque amount typed'},
            format='json',
        )
        self.assertEqual(rev_res.status_code, status.HTTP_200_OK, rev_res.data)
        self.assertEqual(rev_res.data['status'], SupplierPayment.Status.REVERSED)

        payment.refresh_from_db()
        payment.cheque_record.refresh_from_db()
        self.supplier.refresh_from_db()
        self.assertEqual(payment.cheque_record.status, PDCheque.Status.CANCELLED)
        self.assertEqual(self.supplier.total_payable_balance, Decimal('5000.00'))
        self.assertTrue(
            AuditLog.objects.filter(
                shop=self.shop,
                action='SUPPLIER_PAYMENT_REVERSED',
                target_id=str(payment.public_id),
            ).exists()
        )

        # Cannot reverse twice
        rev_again = self.client.post(
            f'/api/purchasing/payments/{payment.public_id}/reverse/',
            {'reason': 'Duplicate attempt'},
            format='json',
        )
        self.assertEqual(rev_again.status_code, status.HTTP_400_BAD_REQUEST)

        # Test blocking reversal once linked outgoing cheque is CLEARED
        pay2_res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '5000.00',
                'payment_method': 'CHEQUE',
                'cheque_number': 'CHQ-OUT-102',
                'bank_name': 'BOC',
                'due_date': due_date.isoformat(),
            },
            format='json',
        )
        self.assertEqual(pay2_res.status_code, status.HTTP_201_CREATED)
        pay2 = SupplierPayment.objects.get(pk=pay2_res.data['id'])
        pay2.cheque_record.status = PDCheque.Status.CLEARED
        pay2.cheque_record.save(update_fields=['status'])

        cleared_rev = self.client.post(
            f'/api/purchasing/payments/{pay2.public_id}/reverse/',
            {'reason': 'Should block cleared cheque'},
            format='json',
        )
        self.assertEqual(cleared_rev.status_code, status.HTTP_400_BAD_REQUEST)

    def test_supplier_return_debit_note_validates_unsold_stock_and_updates_ledger(self):
        grn = self._create_grn(
            quantity='10.000',
            unit_cost='1000.00',
            batch_number='BATCH-RICE-01',
            expiry_date=(timezone.localdate() + timedelta(days=90)).isoformat(),
        )
        batch = ProductBatch.objects.get(shop=self.shop, product=self.product, batch_number='BATCH-RICE-01')

        # Simulate selling 6 units already (4 unsold remain)
        self.product.stock_quantity = Decimal('4.000')
        self.product.save(update_fields=['stock_quantity'])
        batch.quantity_remaining = Decimal('4.000')
        batch.save(update_fields=['quantity_remaining'])

        self.client.force_authenticate(user=self.owner)
        # Returning 5 exceeds remaining 4 -> must fail
        bad_ret = self.client.post(
            '/api/purchasing/returns/',
            {
                'supplier': self.supplier.id,
                'grn': grn.id,
                'reason': 'Wevils found',
                'items': [
                    {'product_id': self.product.id, 'batch_id': batch.id, 'return_qty': '5.000'},
                ],
            },
            format='json',
        )
        self.assertEqual(bad_ret.status_code, status.HTTP_400_BAD_REQUEST)

        # Return valid 3 units -> creates DN-00001, deducts product & batch, posts SUPPLIER_RETURN movement & ledger
        ok_ret = self.client.post(
            '/api/purchasing/returns/',
            {
                'supplier': self.supplier.id,
                'grn': grn.id,
                'reason': 'Damaged bags',
                'items': [
                    {'product_id': self.product.id, 'batch_id': batch.id, 'return_qty': '3.000'},
                ],
            },
            format='json',
        )
        self.assertEqual(ok_ret.status_code, status.HTTP_201_CREATED, ok_ret.data)
        self.assertEqual(ok_ret.data['debit_note_number'], 'DN-00001')
        self.assertEqual(Decimal(ok_ret.data['total_amount']), Decimal('3000.00'))

        self.product.refresh_from_db()
        batch.refresh_from_db()
        self.supplier.refresh_from_db()
        self.assertEqual(self.product.stock_quantity, Decimal('1.000'))
        self.assertEqual(batch.quantity_remaining, Decimal('1.000'))
        self.assertEqual(self.supplier.total_payable_balance, Decimal('7000.00'))

        self.assertTrue(
            StockMovement.objects.filter(
                shop=self.shop,
                product=self.product,
                movement_type=StockMovement.MovementType.SUPPLIER_RETURN,
                quantity_change=Decimal('-3.000'),
            ).exists()
        )
        sup_ret = SupplierReturn.objects.get(pk=ok_ret.data['id'])
        with self.assertRaises(ValueError):
            sup_ret.delete()

    def test_payables_aging_report_buckets_upcoming_cheques_and_rbac_isolation(self):
        today = timezone.localdate()
        # GRNs across 0-30, 31-60, and 60+ buckets
        self._create_grn(
            supplier=self.supplier,
            quantity='2.000',
            unit_cost='1000.00',
            received_date=today - timedelta(days=5),
        )
        self._create_grn(
            supplier=self.supplier,
            quantity='3.000',
            unit_cost='1000.00',
            received_date=today - timedelta(days=40),
        )
        self._create_grn(
            supplier=self.supplier,
            quantity='4.000',
            unit_cost='1000.00',
            received_date=today - timedelta(days=75),
        )

        # Upcoming outgoing PD cheque in 3 days on supplier_b
        self._create_grn(
            supplier=self.supplier_b,
            product=self.product_two,
            quantity='2.000',
            unit_cost='500.00',
            received_date=today - timedelta(days=2),
        )
        self.client.force_authenticate(user=self.owner)
        self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier_b.id,
                'amount_paid': '1000.00',
                'payment_method': 'CHEQUE',
                'cheque_number': 'CHQ-AGE-7D',
                'bank_name': 'Peoples Bank',
                'due_date': (today + timedelta(days=3)).isoformat(),
            },
            format='json',
        )

        # Enable WhatsApp supplier alert flag in ShopSettings
        self.shop.settings.whatsapp_supplier_alerts_enabled = True
        self.shop.settings.save(update_fields=['whatsapp_supplier_alerts_enabled'])

        aging_res = self.client.get('/api/purchasing/reports/payables-aging/')
        self.assertEqual(aging_res.status_code, status.HTTP_200_OK, aging_res.data)
        self.assertTrue(aging_res.data['whatsapp_supplier_alerts_enabled'])
        summary = aging_res.data['summary']
        self.assertEqual(Decimal(summary['bucket_0_30']), Decimal('2000.00'))
        self.assertEqual(Decimal(summary['bucket_31_60']), Decimal('3000.00'))
        self.assertEqual(Decimal(summary['bucket_60_plus']), Decimal('4000.00'))
        self.assertEqual(Decimal(summary['total_payable']), Decimal('9000.00'))
        self.assertEqual(summary['upcoming_cheques_count'], 1)
        self.assertEqual(Decimal(summary['upcoming_cheques_total']), Decimal('1000.00'))

        # RBAC: CASHIER must get 403 on all AP endpoints
        self.client.force_authenticate(user=self.cashier)
        for url in [
            '/api/purchasing/suppliers/',
            f'/api/purchasing/suppliers/{self.supplier.public_id}/ledger/',
            '/api/purchasing/payments/',
            '/api/purchasing/returns/',
            '/api/purchasing/ledger/',
            '/api/purchasing/reports/payables-aging/',
        ]:
            res = self.client.get(url)
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN, f'CASHIER allowed on {url}')

        # RBAC: ACCOUNTANT can GET aging & ledger, cannot POST payments/returns
        self.client.force_authenticate(user=self.accountant)
        self.assertEqual(
            self.client.get('/api/purchasing/reports/payables-aging/').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.client.get(f'/api/purchasing/suppliers/{self.supplier.public_id}/ledger/').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.client.post(
                '/api/purchasing/payments/',
                {'supplier': self.supplier.id, 'amount_paid': '100.00', 'payment_method': 'CASH'},
                format='json',
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.client.post(
                '/api/purchasing/returns/',
                {
                    'supplier': self.supplier.id,
                    'items': [{'product_id': self.product.id, 'return_qty': '1.000'}],
                },
                format='json',
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # RBAC: MANAGER blocked unless managers_can_manage_purchasing=True
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(
            self.client.get('/api/purchasing/reports/payables-aging/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.shop.settings.managers_can_manage_purchasing = True
        self.shop.settings.save(update_fields=['managers_can_manage_purchasing'])
        self.assertEqual(
            self.client.get('/api/purchasing/reports/payables-aging/').status_code,
            status.HTTP_200_OK,
        )

        # Multi-tenant isolation: Shop B owner sees empty aging & 404 on Shop A ledger
        self.client.force_authenticate(user=self.other_owner)
        other_aging = self.client.get('/api/purchasing/reports/payables-aging/')
        self.assertEqual(other_aging.status_code, status.HTTP_200_OK)
        self.assertEqual(other_aging.data['suppliers'], [])
        self.assertEqual(other_aging.data['upcoming_outgoing_cheques'], [])
        self.assertEqual(
            self.client.get(f'/api/purchasing/suppliers/{self.supplier.public_id}/ledger/').status_code,
            status.HTTP_404_NOT_FOUND,
        )
