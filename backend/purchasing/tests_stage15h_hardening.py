from datetime import timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from core.models import Shop, ShopSettings, User
from inventory.models import Product
from purchasing.models import GRN, Supplier, SupplierPayment
from sales.models import PDCheque


class Stage15HPurchasingRbacHardeningTests(APITestCase):
    def setUp(self):
        self.client = APIClient()
        self.shop = Shop.objects.create(name='AP Hardening Mart')
        self.settings_obj, _ = ShopSettings.objects.get_or_create(shop=self.shop)
        self.settings_obj.managers_can_manage_purchasing = True
        self.settings_obj.save(update_fields=['managers_can_manage_purchasing'])

        self.owner = User.objects.create_user(
            username='ap_owner', password='Password123!', shop=self.shop, role=User.Role.OWNER
        )
        self.manager = User.objects.create_user(
            username='ap_manager', password='Password123!', shop=self.shop, role=User.Role.MANAGER
        )
        self.accountant = User.objects.create_user(
            username='ap_accountant', password='Password123!', shop=self.shop, role=User.Role.ACCOUNTANT
        )
        self.inv_mgr = User.objects.create_user(
            username='ap_invmgr', password='Password123!', shop=self.shop, role=User.Role.INVENTORY_MANAGER
        )

        self.supplier = Supplier.objects.create(shop=self.shop, name='Ceylon Wholesalers')
        self.product = Product.objects.create(
            shop=self.shop,
            name='Basmati 5kg',
            barcode='4794000100001',
            cost_price=Decimal('1000.00'),
            selling_price=Decimal('1300.00'),
            stock_quantity=Decimal('0.000'),
        )

        # Create GRN + ledger entry and one AP payment via owner so retrieve can be tested
        self.client.force_authenticate(user=self.owner)
        grn_res = self.client.post(
            '/api/purchasing/grns/',
            {
                'supplier': self.supplier.id,
                'received_date': timezone.localdate().isoformat(),
                'payment_method': 'CREDIT',
                'amount_paid': '0.00',
                'items': [
                    {
                        'product_id': self.product.id,
                        'quantity': '10.000',
                        'unit_cost': '1000.00',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(grn_res.status_code, status.HTTP_201_CREATED, grn_res.data)
        self.grn = GRN.objects.get(pk=grn_res.data['id'])

        res = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '1000.00',
                'payment_method': 'CASH',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.payment_public_id = res.data['public_id']

    def test_inventory_manager_forbidden_on_supplier_payment_create_list_retrieve_and_cheques(self):
        """
        Fix 6: INVENTORY_MANAGER must receive 403 on supplier payment list, retrieve, and create
        (including CHEQUE method creating Outgoing PDCheque), while keeping access to GRNs and Suppliers.
        OWNER, MANAGER (when permitted), and ACCOUNTANT retain existing permissions.
        """
        self.client.force_authenticate(user=self.inv_mgr)

        # Goods-receiving endpoints remain accessible to INVENTORY_MANAGER
        self.assertEqual(self.client.get('/api/purchasing/grns/').status_code, status.HTTP_200_OK)
        self.assertEqual(self.client.get('/api/purchasing/suppliers/').status_code, status.HTTP_200_OK)

        # Financial AP payment endpoints must deny INVENTORY_MANAGER (403)
        self.assertEqual(self.client.get('/api/purchasing/payments/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            self.client.get(f'/api/purchasing/payments/{self.payment_public_id}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        cash_create = self.client.post(
            '/api/purchasing/payments/',
            {'supplier': self.supplier.id, 'amount_paid': '500.00', 'payment_method': 'CASH'},
            format='json',
        )
        self.assertEqual(cash_create.status_code, status.HTTP_403_FORBIDDEN)

        cheque_create = self.client.post(
            '/api/purchasing/payments/',
            {
                'supplier': self.supplier.id,
                'amount_paid': '2000.00',
                'payment_method': 'CHEQUE',
                'cheque_number': 'CHQ-BLOCK-1',
                'bank_name': 'HNB',
                'due_date': (timezone.localdate() + timedelta(days=7)).isoformat(),
            },
            format='json',
        )
        self.assertEqual(cheque_create.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(PDCheque.objects.filter(shop=self.shop, cheque_number='CHQ-BLOCK-1').exists())
        self.assertEqual(SupplierPayment.objects.filter(shop=self.shop).count(), 1)

        # Operational physical stock return remains accessible to INVENTORY_MANAGER
        ret_res = self.client.post(
            '/api/purchasing/returns/',
            {
                'supplier': self.supplier.id,
                'grn': self.grn.id,
                'reason': 'Torn sacks on receiving bay',
                'items': [{'product_id': self.product.id, 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(ret_res.status_code, status.HTTP_201_CREATED, ret_res.data)
        self.assertEqual(self.client.get('/api/purchasing/returns/').status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.get(f"/api/purchasing/returns/{ret_res.data['public_id']}/").status_code,
            status.HTTP_200_OK,
        )

        # ACCOUNTANT: read-only on AP payments
        self.client.force_authenticate(user=self.accountant)
        self.assertEqual(self.client.get('/api/purchasing/payments/').status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.get(f'/api/purchasing/payments/{self.payment_public_id}/').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.client.post(
                '/api/purchasing/payments/',
                {'supplier': self.supplier.id, 'amount_paid': '500.00', 'payment_method': 'CASH'},
                format='json',
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # MANAGER (when managers_can_manage_purchasing=True): can retrieve and create
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(
            self.client.get(f'/api/purchasing/payments/{self.payment_public_id}/').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.client.post(
                '/api/purchasing/payments/',
                {'supplier': self.supplier.id, 'amount_paid': '500.00', 'payment_method': 'CASH'},
                format='json',
            ).status_code,
            status.HTTP_201_CREATED,
        )
