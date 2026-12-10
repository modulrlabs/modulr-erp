import io
from datetime import timedelta
from decimal import Decimal

import openpyxl
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, ShopSettings, User
from inventory.models import Category, Product, ProductBatch, ProductUnit, UnitOfMeasure
from purchasing.models import Supplier
from sales.models import Customer, Invoice, InvoiceItem, PriceList, PriceListItem
from sales.offline_sync import (
    build_canonical_offline_payload,
    compute_chained_bill_hash,
    format_utc_iso_ms,
)
from sales.pricing_service import resolve_line_price


class Stage15ASellingFlexibilityTests(APITestCase):
    """
    Comprehensive tests for Stage 15A (Backend Phase 1):
    - Feature flags & onboarding template recommendations
    - Multi-unit packaging, barcode collision guard, integer-base precision, FEFO & cross-unit returns
    - Receiving GRNs in units -> base weighted-avg cost & batch tracking
    - Price lists, resolution order, quantity tiers, below-cost WARN/BLOCK, preview & bulk import/export
    - QR payment tender (single/mixed), 48h reuse guard & alerts, shift Z-report & sales summary separation
    - Offline catalog extension (no cost_price) + v1/v2 idempotent offline sync
    """

    def setUp(self):
        self.shop = Shop.objects.create(
            name='Ruhuna Supermarket',
            enable_credit_module=True,
            is_active=True,
        )
        self.shop_b = Shop.objects.create(
            name='Other District Mart',
            enable_credit_module=True,
            is_active=True,
        )

        self.owner = User.objects.create_user(
            username='s15a_owner',
            password='Password123!',
            shop=self.shop,
            role=User.Role.OWNER,
        )
        self.owner.set_manager_approval_pin('2468')
        self.owner.save(update_fields=['manager_approval_pin'])

        self.manager = User.objects.create_user(
            username='s15a_manager',
            password='Password123!',
            shop=self.shop,
            role=User.Role.MANAGER,
        )
        self.manager.set_manager_approval_pin('1357')
        self.manager.save(update_fields=['manager_approval_pin'])

        self.cashier = User.objects.create_user(
            username='s15a_cashier',
            password='Password123!',
            shop=self.shop,
            role=User.Role.CASHIER,
        )
        self.inv_mgr = User.objects.create_user(
            username='s15a_invmgr',
            password='Password123!',
            shop=self.shop,
            role=User.Role.INVENTORY_MANAGER,
        )
        self.accountant = User.objects.create_user(
            username='s15a_accountant',
            password='Password123!',
            shop=self.shop,
            role=User.Role.ACCOUNTANT,
        )
        self.owner_b = User.objects.create_user(
            username='s15a_owner_b',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )

        self.cat_a = Category.objects.create(shop=self.shop, name='Dry Goods')
        self.cat_b = Category.objects.create(shop=self.shop_b, name='Foreign Goods')
        self.uom_pcs = UnitOfMeasure.objects.create(shop=self.shop, symbol='pcs', name='Pieces', allow_decimal=False)
        self.uom_kg = UnitOfMeasure.objects.create(shop=self.shop, symbol='kg', name='Kilogram', allow_decimal=True)

        # Base product (integer pcs)
        self.soap = Product.objects.create(
            shop=self.shop,
            category=self.cat_a,
            name='Herbal Soap Bar',
            barcode='8901000000011',
            sku='SKU-SOAP-01',
            unit_of_measure='pcs',
            cost_price=Decimal('80.00'),
            selling_price=Decimal('100.00'),
            stock_quantity=Decimal('50.000'),
        )
        # Weight product (fractional kg allowed)
        self.rice = Product.objects.create(
            shop=self.shop,
            category=self.cat_a,
            name='Samba Rice Bulk',
            barcode='8901000000028',
            sku='SKU-RICE-01',
            unit_of_measure='kg',
            cost_price=Decimal('180.00'),
            selling_price=Decimal('250.00'),
            stock_quantity=Decimal('50.000'),
        )
        self.prod_b = Product.objects.create(
            shop=self.shop_b,
            category=self.cat_b,
            name='Shop B Item',
            barcode='8902000000018',
            sku='SKU-B-01',
            unit_of_measure='pcs',
            cost_price=Decimal('50.00'),
            selling_price=Decimal('90.00'),
            stock_quantity=Decimal('20.000'),
        )

    def _enable_stage15a_flags(self, *, multi_unit=True, price_lists=True, qr=True, req_qr_ref=True):
        s = self.shop.settings
        s.multi_unit_enabled = multi_unit
        s.price_lists_enabled = price_lists
        s.qr_payments_enabled = qr
        s.require_qr_reference = req_qr_ref
        s.save()
        return s

    # --------------------------------------------------------------------------
    # 1. Feature Flags & Onboarding Templates
    # --------------------------------------------------------------------------
    def test_shop_settings_feature_flags_rbac_and_me_exposure(self):
        self.client.force_authenticate(user=self.cashier)
        me_res = self.client.get('/api/auth/me/')
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertFalse(me_res.data['shop']['multi_unit_enabled'])
        self.assertFalse(me_res.data['shop']['price_lists_enabled'])
        self.assertTrue(me_res.data['shop']['qr_payments_enabled'])
        self.assertTrue(me_res.data['shop']['require_qr_reference'])
        self.assertEqual(me_res.data['shop']['block_sale_below_cost'], 'OFF')

        # Manager and Cashier cannot modify ShopSettings flags
        self.client.force_authenticate(user=self.manager)
        self.assertEqual(
            self.client.patch(
                '/api/core/shop-settings/',
                {'multi_unit_enabled': True},
                format='json',
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Owner can update them + AuditLog captures change
        self.client.force_authenticate(user=self.owner)
        patch_res = self.client.patch(
            '/api/core/shop-settings/',
            {
                'multi_unit_enabled': True,
                'price_lists_enabled': True,
                'qr_payments_enabled': True,
                'require_qr_reference': False,
                'block_sale_below_cost': 'WARN',
            },
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertTrue(patch_res.data['multi_unit_enabled'])
        self.assertEqual(patch_res.data['block_sale_below_cost'], 'WARN')
        self.assertTrue(
            AuditLog.objects.filter(shop=self.shop, action='SHOP_SETTINGS_UPDATED').exists()
        )

    def test_onboarding_templates_recommend_multi_unit_and_price_lists_on_opt_in(self):
        self.client.force_authenticate(user=self.owner)
        res = self.client.get('/api/core/onboarding/templates/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        by_key = {t['key']: t for t in res.data['results']}

        for k in ('GROCERIES', 'FRUITS_VEGETABLES'):
            self.assertTrue(by_key[k]['recommended_flags'].get('multi_unit_enabled'))
            self.assertTrue(len(by_key[k].get('sample_packaging_units', [])) >= 2)
        for k in ('HARDWARE_CONSTRUCTION', 'AGRICULTURE_FARMING', 'VEHICLE_SPARE_PARTS'):
            self.assertTrue(by_key[k]['recommended_flags'].get('multi_unit_enabled'))
            self.assertTrue(by_key[k]['recommended_flags'].get('price_lists_enabled'))

        # Apply without applying flags -> flags stay False until owner confirms
        no_flag_res = self.client.post(
            '/api/core/onboarding/apply/',
            {'business_type': 'HARDWARE_CONSTRUCTION', 'apply_recommended_flags': False},
            format='json',
        )
        self.assertEqual(no_flag_res.status_code, status.HTTP_200_OK)
        self.assertFalse(no_flag_res.data['shop']['multi_unit_enabled'])
        self.assertFalse(no_flag_res.data['shop']['price_lists_enabled'])

        # Owner confirms recommended flags -> enabled
        apply_res = self.client.post(
            '/api/core/onboarding/apply/',
            {'business_type': 'HARDWARE_CONSTRUCTION', 'apply_recommended_flags': True},
            format='json',
        )
        self.assertEqual(apply_res.status_code, status.HTTP_200_OK)
        self.assertTrue(apply_res.data['shop']['multi_unit_enabled'])
        self.assertTrue(apply_res.data['shop']['price_lists_enabled'])

    # --------------------------------------------------------------------------
    # 2. Multi-Unit Packaging, Barcode Uniqueness & Integer-Base Validation
    # --------------------------------------------------------------------------
    def test_product_unit_crud_rbac_combined_barcode_and_integer_validation(self):
        self._enable_stage15a_flags()

        # Cashier and Accountant are denied unit CRUD
        for denied_user in (self.cashier, self.accountant):
            self.client.force_authenticate(user=denied_user)
            self.assertEqual(
                self.client.get(f'/api/inventory/products/{self.soap.public_id}/units/').status_code,
                status.HTTP_403_FORBIDDEN,
            )
            self.assertEqual(
                self.client.post(
                    f'/api/inventory/products/{self.soap.public_id}/units/',
                    {'name': 'Box', 'conversion_factor': '12.000'},
                    format='json',
                ).status_code,
                status.HTTP_403_FORBIDDEN,
            )

        # Inventory Manager can create units; integer-only 'pcs' rejects fractional conversion factor
        self.client.force_authenticate(user=self.inv_mgr)
        bad_frac = self.client.post(
            f'/api/inventory/products/{self.soap.public_id}/units/',
            {'name': 'Half Pack', 'conversion_factor': '1.500'},
            format='json',
        )
        self.assertEqual(bad_frac.status_code, status.HTTP_400_BAD_REQUEST)

        # Weight product ('kg') allows fractional 100g = 0.100 kg
        ok_gram = self.client.post(
            f'/api/inventory/products/{self.rice.public_id}/units/',
            {'name': '100g Packet', 'conversion_factor': '0.100', 'barcode': 'UNIT-RICE-100G'},
            format='json',
        )
        self.assertEqual(ok_gram.status_code, status.HTTP_201_CREATED, ok_gram.data)
        self.assertEqual(Decimal(ok_gram.data['effective_selling_price']), Decimal('25.00'))

        # Combined barcode namespace: Unit cannot reuse a Product barcode or another Unit barcode
        dup_prod_bar = self.client.post(
            f'/api/inventory/products/{self.soap.public_id}/units/',
            {'name': 'Dozen', 'conversion_factor': '12.000', 'barcode': self.soap.barcode},
            format='json',
        )
        self.assertEqual(dup_prod_bar.status_code, status.HTTP_400_BAD_REQUEST)

        dup_unit_bar = self.client.post(
            f'/api/inventory/products/{self.soap.public_id}/units/',
            {'name': 'Dozen', 'conversion_factor': '12.000', 'barcode': 'UNIT-RICE-100G'},
            format='json',
        )
        self.assertEqual(dup_unit_bar.status_code, status.HTTP_400_BAD_REQUEST)

        # Product creation also cannot reuse an active ProductUnit barcode
        dup_on_prod = self.client.post(
            '/api/inventory/products/',
            {'name': 'Collider', 'barcode': 'UNIT-RICE-100G', 'selling_price': '50.00'},
            format='json',
        )
        self.assertEqual(dup_on_prod.status_code, status.HTTP_400_BAD_REQUEST)
        with self.assertRaises(DjangoValidationError):
            Product.objects.create(
                shop=self.shop,
                name='ORM Collider',
                barcode='UNIT-RICE-100G',
                selling_price=Decimal('50.00'),
            )

        # Cross-tenant unit endpoint blocked
        self.client.force_authenticate(user=self.owner_b)
        self.assertEqual(
            self.client.post(
                f'/api/inventory/products/{self.soap.public_id}/units/',
                {'name': 'Box', 'conversion_factor': '10.000'},
                format='json',
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_unit_barcode_lookup_fefo_base_deduction_and_cross_unit_return(self):
        self._enable_stage15a_flags()

        box = ProductUnit.objects.create(
            shop=self.shop,
            product=self.soap,
            name='Box',
            conversion_factor=Decimal('12.000'),
            barcode='8901999000015',
            selling_price=Decimal('1140.00'),  # Rs 95/pc instead of 100/pc
        )
        gram_pack = ProductUnit.objects.create(
            shop=self.shop,
            product=self.rice,
            name='100g',
            conversion_factor=Decimal('0.100'),
            barcode='8901999000022',
            selling_price=None,  # derived: 250 * 0.1 = Rs. 25.00
        )

        # Two FEFO batches on soap totaling 50 pcs: earliest expiring has 8 pcs, second has 42 pcs
        today = timezone.localdate()
        b_early = ProductBatch.objects.create(
            shop=self.shop,
            product=self.soap,
            batch_number='SOAP-B1',
            expiry_date=today + timedelta(days=5),
            quantity_received=Decimal('8.000'),
            quantity_remaining=Decimal('8.000'),
            unit_cost=Decimal('80.00'),
        )
        b_late = ProductBatch.objects.create(
            shop=self.shop,
            product=self.soap,
            batch_number='SOAP-B2',
            expiry_date=today + timedelta(days=30),
            quantity_received=Decimal('42.000'),
            quantity_remaining=Decimal('42.000'),
            unit_cost=Decimal('80.00'),
        )

        # Barcode lookup returns product WITH matched_unit pre-selected
        self.client.force_authenticate(user=self.cashier)
        lookup_res = self.client.get(f'/api/inventory/products/by-barcode/?code={box.barcode}')
        self.assertEqual(lookup_res.status_code, status.HTTP_200_OK)
        self.assertEqual(lookup_res.data['id'], self.soap.id)
        self.assertIsNotNone(lookup_res.data['matched_unit'])
        self.assertEqual(lookup_res.data['matched_unit']['id'], box.id)

        # Base product barcode returns matched_unit=None
        base_lookup = self.client.get(f'/api/inventory/products/by-barcode/?code={self.soap.barcode}')
        self.assertEqual(base_lookup.status_code, status.HTTP_200_OK)
        self.assertIsNone(base_lookup.data['matched_unit'])

        # Fractional quantity on integer-only 'pcs' via unit rejected
        bad_sale = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'items': [{'product_id': self.soap.id, 'unit_id': box.id, 'quantity': '0.100'}],
            },
            format='json',
        )
        self.assertEqual(bad_sale.status_code, status.HTTP_400_BAD_REQUEST)

        # Sell BOTH 1 Box (12 pcs) AND 2 loose pcs of the SAME product + 3 x 100g Rice (0.300 kg)
        sale_res = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'items': [
                    {'product_id': self.soap.id, 'unit_id': str(box.public_id), 'quantity': '1.000'},
                    {'product_id': self.soap.id, 'quantity': '2.000'},
                    {'product_id': self.rice.id, 'unit_id': gram_pack.id, 'quantity': '3.000'},
                ],
            },
            format='json',
        )
        self.assertEqual(sale_res.status_code, status.HTTP_201_CREATED, sale_res.data)
        self.assertEqual(Decimal(sale_res.data['subtotal']), Decimal('1415.00'))  # 1140 + 200 + 75

        self.soap.refresh_from_db()
        self.rice.refresh_from_db()
        b_early.refresh_from_db()
        b_late.refresh_from_db()
        self.assertEqual(self.soap.stock_quantity, Decimal('36.000'))  # 50 - 14
        self.assertEqual(self.rice.stock_quantity, Decimal('49.700'))  # 50 - 0.3
        self.assertEqual(b_early.quantity_remaining, Decimal('0.000'))  # FEFO consumed all 8
        self.assertEqual(b_late.quantity_remaining, Decimal('36.000'))  # consumed remaining 6

        # Snapshot check: renaming the unit later must NOT mutate the historical invoice receipt line
        box.name = 'Mega Carton'
        box.save()
        inv_res = self.client.get(f"/api/sales/invoices/{sale_res.data['public_id']}/")
        box_line = next(it for it in inv_res.data['items'] if it['unit'] == box.id)
        self.assertEqual(box_line['unit_name_snapshot'], 'Box')
        self.assertIn('Box @ Rs. 1140.00', box_line['display_line'])

        # Cross-unit return: Return 3 loose pcs from the 1 Box (12 pcs) sold
        self.client.force_authenticate(user=self.owner)
        ret_res = self.client.post(
            '/api/sales/returns/',
            {
                'original_invoice': str(sale_res.data['public_id']),
                'refund_method': 'CASH',
                'reason': 'Damaged inner pieces',
                'items': [
                    {
                        'invoice_item_id': box_line['id'],
                        'return_qty': '3.000',  # base pcs
                        'condition': 'RESTOCK',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(ret_res.status_code, status.HTTP_201_CREATED, ret_res.data)
        # 1140 * (3/12) = Rs. 285.00; cost reversed = 3 * 80.00 = Rs. 240.00
        self.assertEqual(Decimal(ret_res.data['total_refund_amount']), Decimal('285.00'))
        self.assertEqual(Decimal(ret_res.data['total_cost_reversed']), Decimal('240.00'))
        self.soap.refresh_from_db()
        self.assertEqual(self.soap.stock_quantity, Decimal('39.000'))

        # Cannot return another 1 Box (12 pcs > 9 remaining base pcs!)
        over_ret = self.client.post(
            '/api/sales/returns/',
            {
                'original_invoice': str(sale_res.data['public_id']),
                'refund_method': 'CASH',
                'items': [
                    {
                        'invoice_item_id': box_line['id'],
                        'unit_id': box.id,
                        'return_qty': '1.000',
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(over_ret.status_code, status.HTTP_400_BAD_REQUEST)

    # --------------------------------------------------------------------------
    # 3. Purchasing GRN in Boxes -> Base Weighted Average Cost & Batch
    # --------------------------------------------------------------------------
    def test_grn_receiving_in_boxes_computes_base_weighted_avg_cost_and_batch(self):
        self._enable_stage15a_flags()
        supplier = Supplier.objects.create(shop=self.shop, name='Lanka Wholesalers')
        box = ProductUnit.objects.create(
            shop=self.shop,
            product=self.soap,
            name='Box',
            conversion_factor=Decimal('12.000'),
        )
        # Set known baseline: 10 pcs @ Rs. 50.00
        self.soap.stock_quantity = Decimal('10.000')
        self.soap.cost_price = Decimal('50.00')
        self.soap.save(update_fields=['stock_quantity', 'cost_price', 'updated_at'])

        expiry = (timezone.localdate() + timedelta(days=90)).isoformat()
        self.client.force_authenticate(user=self.inv_mgr)
        res = self.client.post(
            '/api/purchasing/grns/',
            {
                'supplier': supplier.id,
                'payment_method': 'CASH',
                'items': [
                    {
                        'product_id': self.soap.id,
                        'unit_id': box.id,
                        'quantity': '2.000',      # 2 boxes = 24 pcs
                        'unit_cost': '1200.00',   # Rs 1200 per box -> Rs 100.00 / pc
                        'batch_number': 'BOX-BATCH-01',
                        'expiry_date': expiry,
                    }
                ],
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.assertEqual(Decimal(res.data['total_amount']), Decimal('2400.00'))

        item_data = res.data['items'][0]
        self.assertEqual(Decimal(item_data['quantity']), Decimal('24.000'))
        self.assertEqual(Decimal(item_data['unit_cost']), Decimal('100.00'))
        self.assertEqual(Decimal(item_data['qty_in_unit']), Decimal('2.000'))
        self.assertEqual(Decimal(item_data['unit_cost_in_unit']), Decimal('1200.00'))
        self.assertEqual(item_data['unit_name_snapshot'], 'Box')

        # Weighted avg cost: ((10 * 50) + (24 * 100)) / 34 = 2900 / 34 = 85.29
        self.soap.refresh_from_db()
        self.assertEqual(self.soap.stock_quantity, Decimal('34.000'))
        self.assertEqual(self.soap.cost_price, Decimal('85.29'))

        # Batch stores base units & base unit_cost
        batch = ProductBatch.objects.get(shop=self.shop, product=self.soap, batch_number='BOX-BATCH-01')
        self.assertEqual(batch.quantity_received, Decimal('24.000'))
        self.assertEqual(batch.quantity_remaining, Decimal('24.000'))
        self.assertEqual(batch.unit_cost, Decimal('100.00'))

    # --------------------------------------------------------------------------
    # 4. Price Lists, Tiers, Below-Cost WARN/BLOCK, Preview & Bulk Import/Export
    # --------------------------------------------------------------------------
    def test_price_resolution_order_tiers_and_cashier_override_guard(self):
        settings_obj = self._enable_stage15a_flags()
        settings_obj.cashier_max_discount_pct = Decimal('10.00')
        settings_obj.save(update_fields=['cashier_max_discount_pct'])

        box = ProductUnit.objects.create(
            shop=self.shop,
            product=self.soap,
            name='Box',
            conversion_factor=Decimal('12.000'),
            selling_price=Decimal('1180.00'),
        )
        default_list = PriceList.objects.create(
            shop=self.shop, name='Retail Default', kind=PriceList.Kind.RETAIL, is_default=True
        )
        wholesale_list = PriceList.objects.create(
            shop=self.shop, name='Wholesale', kind=PriceList.Kind.WHOLESALE, is_default=False
        )
        vip_list = PriceList.objects.create(
            shop=self.shop, name='VIP Explicit', kind=PriceList.Kind.CUSTOM, is_default=False
        )

        # Tier rules in default list: base min_qty 1 -> 98.00, min_qty 5 -> 92.00
        PriceListItem.objects.create(
            shop=self.shop, price_list=default_list, product=self.soap, unit=None,
            min_qty=Decimal('1.000'), price=Decimal('98.00'),
        )
        PriceListItem.objects.create(
            shop=self.shop, price_list=default_list, product=self.soap, unit=None,
            min_qty=Decimal('5.000'), price=Decimal('92.00'),
        )
        # Wholesale list: Box >= 1 -> 1100.00, base >= 1 -> 88.00
        PriceListItem.objects.create(
            shop=self.shop, price_list=wholesale_list, product=self.soap, unit=box,
            min_qty=Decimal('1.000'), price=Decimal('1100.00'),
        )
        PriceListItem.objects.create(
            shop=self.shop, price_list=wholesale_list, product=self.soap, unit=None,
            min_qty=Decimal('1.000'), price=Decimal('88.00'),
        )
        # VIP explicit list: Box >= 1 -> 1050.00
        PriceListItem.objects.create(
            shop=self.shop, price_list=vip_list, product=self.soap, unit=box,
            min_qty=Decimal('1.000'), price=Decimal('1050.00'),
        )

        vip_customer = Customer.objects.create(shop=self.shop, name='Nimal Traders', price_list=wholesale_list)

        # Verify resolve_line_price precedence:
        # 1. Explicit list beats customer list
        r1 = resolve_line_price(self.shop, self.soap, box, Decimal('1'), vip_customer, explicit_price_list=vip_list)
        self.assertEqual(r1['unit_price'], Decimal('1050.00'))
        self.assertEqual(r1['source'], 'EXPLICIT_PRICE_LIST')
        # 2. Customer list beats default list
        r2 = resolve_line_price(self.shop, self.soap, box, Decimal('1'), vip_customer)
        self.assertEqual(r2['unit_price'], Decimal('1100.00'))
        self.assertEqual(r2['source'], 'CUSTOMER_PRICE_LIST')
        # 3. Default list quantity tiers (qty=6 picks min_qty=5 tier = 92.00)
        r3 = resolve_line_price(self.shop, self.soap, None, Decimal('6'), None)
        self.assertEqual(r3['unit_price'], Decimal('92.00'))
        self.assertEqual(r3['source'], 'DEFAULT_PRICE_LIST')
        # 4. Fallback to ProductUnit when no list has matching unit rule
        r4 = resolve_line_price(self.shop, self.soap, box, Decimal('1'), None)
        self.assertEqual(r4['unit_price'], Decimal('1180.00'))
        self.assertEqual(r4['source'], 'PRODUCT_UNIT')

        # Cashier CANNOT manage PriceLists or PriceListItems (403)
        self.client.force_authenticate(user=self.cashier)
        self.assertEqual(self.client.get('/api/sales/price-lists/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            self.client.post('/api/sales/price-lists/', {'name': 'Hack'}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Cashier CANNOT manually select non-default vip_list at POS without approval (403)
        blocked_res = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'price_list_id': vip_list.id,
                'items': [{'product_id': self.soap.id, 'unit_id': box.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(blocked_res.status_code, status.HTTP_403_FORBIDDEN)

        # Price preview is read-only & computes resolved tier price without deducting stock
        preview_res = self.client.post(
            '/api/sales/price-preview/',
            {'items': [{'product_id': self.soap.id, 'quantity': '5.000'}]},
            format='json',
        )
        self.assertEqual(preview_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(preview_res.data['lines'][0]['unit_price']), Decimal('92.00'))
        self.assertEqual(Decimal(preview_res.data['total_amount']), Decimal('460.00'))
        self.soap.refresh_from_db()
        self.assertEqual(self.soap.stock_quantity, Decimal('50.000'))

        # With manager PIN, Cashier can use vip_list & discount cap applies AFTER resolution
        # Subtotal = 1050.00; 10% cap = 105.00 -> discount 150.00 rejected!
        over_disc = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'price_list_id': vip_list.id,
                'approver_username': self.manager.username,
                'approver_pin': '1357',
                'discount': '150.00',
                'items': [{'product_id': self.soap.id, 'unit_id': box.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(over_disc.status_code, status.HTTP_400_BAD_REQUEST)

        # Valid 50.00 discount within 10% of 1050.00 succeeds
        approved_res = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'price_list_id': vip_list.id,
                'approver_username': self.manager.username,
                'approver_pin': '1357',
                'discount': '50.00',
                'items': [{'product_id': self.soap.id, 'unit_id': box.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(approved_res.status_code, status.HTTP_201_CREATED, approved_res.data)
        self.assertEqual(Decimal(approved_res.data['total_amount']), Decimal('1000.00'))
        self.assertEqual(approved_res.data['price_list_used_name'], 'VIP Explicit')
        self.assertTrue(AuditLog.objects.filter(shop=self.shop, action='PRICE_LIST_OVERRIDE').exists())

    def test_below_cost_warn_and_block_with_manager_pin(self):
        settings_obj = self._enable_stage15a_flags()
        settings_obj.block_sale_below_cost = ShopSettings.BelowCostPolicy.WARN
        settings_obj.cashier_max_discount_pct = Decimal('50.00')
        settings_obj.save(update_fields=['block_sale_below_cost', 'cashier_max_discount_pct'])

        # Promo list selling soap at Rs. 70.00 (cost is 80.00)
        promo = PriceList.objects.create(shop=self.shop, name='Clearance', is_default=True)
        PriceListItem.objects.create(
            shop=self.shop, price_list=promo, product=self.soap, min_qty=Decimal('1.000'), price=Decimal('70.00')
        )

        # WARN policy: preview warns without exposing cost_price to cashier; checkout saves with below_cost_warning=True
        self.client.force_authenticate(user=self.cashier)
        prev_warn = self.client.post(
            '/api/sales/price-preview/',
            {'items': [{'product_id': self.soap.id, 'quantity': '1.000'}]},
            format='json',
        )
        self.assertEqual(prev_warn.status_code, status.HTTP_200_OK)
        self.assertTrue(prev_warn.data['below_cost_warning'])
        self.assertFalse(prev_warn.data['blocked_below_cost'])
        self.assertNotIn('cost_price', prev_warn.data['warnings'][0])

        warn_inv = self.client.post(
            '/api/sales/invoices/',
            {'payment_method': 'CASH', 'items': [{'product_id': self.soap.id, 'quantity': '1.000'}]},
            format='json',
        )
        self.assertEqual(warn_inv.status_code, status.HTTP_201_CREATED)
        self.assertTrue(warn_inv.data['below_cost_warning'])

        # Switch to BLOCK: Cashier without manager approval is blocked (403)
        settings_obj.block_sale_below_cost = ShopSettings.BelowCostPolicy.BLOCK
        settings_obj.save(update_fields=['block_sale_below_cost'])

        prev_block = self.client.post(
            '/api/sales/price-preview/',
            {'items': [{'product_id': self.soap.id, 'quantity': '1.000'}]},
            format='json',
        )
        self.assertTrue(prev_block.data['blocked_below_cost'])

        blocked_inv = self.client.post(
            '/api/sales/invoices/',
            {'payment_method': 'CASH', 'items': [{'product_id': self.soap.id, 'quantity': '1.000'}]},
            format='json',
        )
        self.assertEqual(blocked_inv.status_code, status.HTTP_403_FORBIDDEN)

        # With valid Stage 9 manager approval PIN, succeeds & records override approver
        override_inv = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'CASH',
                'approver_username': self.owner.username,
                'approver_pin': '2468',
                'items': [{'product_id': self.soap.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(override_inv.status_code, status.HTTP_201_CREATED, override_inv.data)
        self.assertEqual(override_inv.data['price_override_approved_by_name'], self.owner.username)

    def test_price_list_default_constraints_cross_tenant_and_bulk_import_export(self):
        self._enable_stage15a_flags()
        self.client.force_authenticate(user=self.owner)

        pl1_res = self.client.post(
            '/api/sales/price-lists/',
            {'name': 'Retail Main', 'kind': 'RETAIL', 'is_default': True},
            format='json',
        )
        self.assertEqual(pl1_res.status_code, status.HTTP_201_CREATED)
        pl2_res = self.client.post(
            '/api/sales/price-lists/',
            {'name': 'Wholesale', 'kind': 'WHOLESALE', 'is_default': False},
            format='json',
        )
        self.assertEqual(pl2_res.status_code, status.HTTP_201_CREATED)

        # Cannot unset default directly or delete default while other active lists exist
        self.assertEqual(
            self.client.patch(
                f"/api/sales/price-lists/{pl1_res.data['public_id']}/",
                {'is_default': False},
                format='json',
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.delete(f"/api/sales/price-lists/{pl1_res.data['public_id']}/").status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Bulk import dry-run & commit (CSV with formula neutralisation & cross-tenant rejection)
        tpl_res = self.client.get('/api/sales/price-lists/import/template/?file_format=csv')
        self.assertEqual(tpl_res.status_code, status.HTTP_200_OK)

        box = ProductUnit.objects.create(
            shop=self.shop, product=self.soap, name='Box', conversion_factor=Decimal('12.000')
        )
        csv_content = (
            'price_list_name,product_sku,product_barcode,product_name,unit_name,min_qty,price\n'
            f'Wholesale,{self.soap.sku},,,Box,1.000,1080.00\n'
            f'=EvilList,{self.soap.sku},,,,1.000,=99.00\n'
            f'Wholesale,{self.prod_b.sku},,,,1.000,50.00\n'  # cross-tenant SKU -> error row!
        ).encode()
        upload_dry = SimpleUploadedFile('prices.csv', csv_content, content_type='text/csv')
        val_res = self.client.post(
            '/api/sales/price-lists/import/validate/',
            {'file': upload_dry},
            format='multipart',
        )
        self.assertEqual(val_res.status_code, status.HTTP_200_OK, val_res.data)
        self.assertEqual(val_res.data['valid_count'], 1)
        self.assertEqual(val_res.data['error_count'], 2)
        self.assertIn("'=EvilList", val_res.data['error_report_csv'])
        # Dry run writes nothing
        self.assertEqual(PriceListItem.objects.filter(shop=self.shop).count(), 0)

        # Formula injection neutralised & skip_invalid commits valid shop-scoped row only
        upload_commit = SimpleUploadedFile('prices.csv', csv_content, content_type='text/csv')
        com_res = self.client.post(
            '/api/sales/price-lists/import/commit/',
            {'file': upload_commit, 'skip_invalid': 'true'},
            format='multipart',
        )
        self.assertEqual(com_res.status_code, status.HTTP_201_CREATED, com_res.data)
        self.assertEqual(PriceListItem.objects.filter(shop=self.shop, unit=box).count(), 1)
        self.assertFalse(PriceListItem.objects.filter(product=self.prod_b).exists())

        # Export XLSX works cleanly & Shop B cannot export Shop A list
        exp_res = self.client.get(f"/api/sales/price-lists/{pl2_res.data['public_id']}/export/?file_format=xlsx")
        self.assertEqual(exp_res.status_code, status.HTTP_200_OK)
        wb = openpyxl.load_workbook(io.BytesIO(exp_res.content))
        self.assertEqual(wb.active.max_row, 2)

        self.client.force_authenticate(user=self.owner_b)
        self.assertEqual(
            self.client.get(f"/api/sales/price-lists/{pl2_res.data['public_id']}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )

    # --------------------------------------------------------------------------
    # 5. QR Payment Tender, 48h Reuse Alerts & Z-Report Separation
    # --------------------------------------------------------------------------
    def test_qr_payment_validation_reuse_guard_and_z_report_separation(self):
        self._enable_stage15a_flags(qr=True, req_qr_ref=True)

        # Open a shift with Rs. 1,000.00 float
        self.client.force_authenticate(user=self.cashier)
        open_res = self.client.post(
            '/api/sales/shifts/open/',
            {'counter_name': 'Counter #1', 'opening_float': '1000.00'},
            format='json',
        )
        self.assertEqual(open_res.status_code, status.HTTP_201_CREATED)

        # QR without payment_reference rejected when require_qr_reference=True
        no_ref = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'QR',
                'qr_provider': 'LANKAQR',
                'items': [{'product_id': self.soap.id, 'quantity': '2.000'}],
            },
            format='json',
        )
        self.assertEqual(no_ref.status_code, status.HTTP_400_BAD_REQUEST)

        # Too short (<4) or formula reference rejected
        short_ref = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'QR',
                'payment_reference': '12',
                'items': [{'product_id': self.soap.id, 'quantity': '2.000'}],
            },
            format='json',
        )
        self.assertEqual(short_ref.status_code, status.HTTP_400_BAD_REQUEST)

        # 1. Valid QR invoice: Rs. 500.00
        qr1 = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'QR',
                'qr_provider': 'LANKAQR',
                'payment_reference': 'LQ-REF-990011',
                'confirmed_by_cashier': True,
                'items': [{'product_id': self.soap.id, 'quantity': '5.000'}],
            },
            format='json',
        )
        self.assertEqual(qr1.status_code, status.HTTP_201_CREATED, qr1.data)
        self.assertEqual(qr1.data['payment_method'], 'QR')
        self.assertEqual(qr1.data['payment_method_display'], 'Paid by QR (confirmed by cashier)')
        self.assertNotIn('verified', qr1.data['payment_method_display'].lower())
        self.assertTrue(qr1.data['confirmed_by_cashier'])
        self.assertEqual(Decimal(qr1.data['qr_paid_amount']), Decimal('500.00'))
        self.assertEqual(Decimal(qr1.data['cash_paid_amount']), Decimal('0.00'))
        self.assertEqual(qr1.data['sync_review_status'], 'NONE')

        # 2. Mixed bill (Cash + QR) reusing ref -> STILL SAVES but flags QR_REFERENCE_REUSED!
        qr2 = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'MIXED',
                'qr_provider': 'BANK_APP',
                'payment_reference': 'lq-ref-990011',  # case-insensitive duplicate!
                'split_payments': {'cash': '200.00', 'card': '0.00', 'qr': '300.00'},
                'items': [{'product_id': self.soap.id, 'quantity': '5.000'}],
            },
            format='json',
        )
        self.assertEqual(qr2.status_code, status.HTTP_201_CREATED, qr2.data)
        self.assertIn('QR_REFERENCE_REUSED', qr2.data['sync_flags'])
        self.assertEqual(qr2.data['sync_review_status'], 'FLAGGED')
        self.assertTrue(AuditLog.objects.filter(shop=self.shop, action='QR_REFERENCE_REUSED').exists())

        # Cashier CANNOT access QR reuse alerts (403); Owner sees it and can resolve
        self.assertEqual(self.client.get('/api/sales/qr-reuse-alerts/').status_code, status.HTTP_403_FORBIDDEN)
        self.client.force_authenticate(user=self.owner)
        alerts_res = self.client.get('/api/sales/qr-reuse-alerts/')
        self.assertEqual(alerts_res.status_code, status.HTTP_200_OK)
        self.assertEqual(alerts_res.data['count'], 1)
        self.assertEqual(alerts_res.data['results'][0]['public_id'], qr2.data['public_id'])

        # Owner resolves QR reuse alert cleanly
        resolve_res = self.client.post(
            f"/api/sales/qr-reuse-alerts/{qr2.data['public_id']}/resolve/",
            {'notes': 'Verified duplicate slip from customer'},
            format='json',
        )
        self.assertEqual(resolve_res.status_code, status.HTTP_200_OK)
        self.assertEqual(resolve_res.data['sync_review_status'], 'RESOLVED')

        # 3. QR refund on qr1 (Rs. 100.00 back via QR linked to active shift) -> does NOT reduce drawer expected cash
        qr_ret = self.client.post(
            '/api/sales/returns/',
            {
                'original_invoice': str(qr1.data['public_id']),
                'refund_method': 'QR',
                'qr_reference': 'REFUND-QR-77',
                'shift_id': str(open_res.data['public_id']),
                'items': [{'product_id': self.soap.id, 'return_qty': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(qr_ret.status_code, status.HTTP_201_CREATED, qr_ret.data)
        self.assertEqual(Decimal(qr_ret.data['qr_refunded']), Decimal('100.00'))
        self.assertEqual(Decimal(qr_ret.data['cash_refunded']), Decimal('0.00'))

        # Close shift -> expected_cash = 1000 float + 200 cash part - 0 cash refund = 1200.00
        # qr_sales_total = 500 + 300 = 800.00; qr_refunds_total = 100.00
        close_res = self.client.post(
            f"/api/sales/shifts/{open_res.data['public_id']}/close/",
            {'closing_cash_actual': '1200.00'},
            format='json',
        )
        self.assertEqual(close_res.status_code, status.HTTP_200_OK, close_res.data)
        self.assertEqual(Decimal(close_res.data['qr_sales_total']), Decimal('800.00'))
        self.assertEqual(Decimal(close_res.data['qr_refunds_total']), Decimal('100.00'))
        self.assertEqual(Decimal(close_res.data['cash_sales_total']), Decimal('200.00'))
        self.assertEqual(Decimal(close_res.data['expected_cash']), Decimal('1200.00'))
        self.assertEqual(Decimal(close_res.data['variance']), Decimal('0.00'))

        # Sales summary report separates Cash vs QR and never labels QR as "verified"
        today = timezone.localdate().isoformat()
        sum_res = self.client.get(f'/api/sales/reports/summary/?date_from={today}&date_to={today}')
        self.assertEqual(sum_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(sum_res.data['total_qr_collected'])), Decimal('800.00'))
        self.assertEqual(Decimal(str(sum_res.data['total_cash_collected'])), Decimal('200.00'))
        qr_row = next(r for r in sum_res.data['payment_breakdown'] if r['payment_method'] == 'QR')
        self.assertEqual(qr_row['label'], 'Paid by QR (confirmed by cashier)')

    # --------------------------------------------------------------------------
    # 6. Offline Catalog Sync & Attack-Resistant Offline Sync v1 + v2
    # --------------------------------------------------------------------------
    def test_offline_catalog_and_v1_v2_sync_with_units_qr_and_tamper_guards(self):
        s = self._enable_stage15a_flags(multi_unit=True, price_lists=False, qr=True, req_qr_ref=True)
        s.offline_mode_enabled = True
        s.save(update_fields=['offline_mode_enabled'])

        box = ProductUnit.objects.create(
            shop=self.shop,
            product=self.soap,
            name='Box',
            conversion_factor=Decimal('12.000'),
            barcode='8901555000017',
            selling_price=Decimal('1140.00'),
        )
        pl_def = PriceList.objects.create(shop=self.shop, name='Def', is_default=True)
        PriceListItem.objects.create(
            shop=self.shop, price_list=pl_def, product=self.soap, unit=box,
            min_qty=Decimal('1.000'), price=Decimal('1100.00'),
        )

        # Catalog when price_lists_enabled=False hides price lists and NEVER leaks cost_price
        self.client.force_authenticate(user=self.cashier)
        cat_off = self.client.get('/api/sales/offline-catalog/')
        self.assertEqual(cat_off.status_code, status.HTTP_200_OK)
        self.assertIsNone(cat_off.data['default_price_list'])
        soap_cat = next(p for p in cat_off.data['products'] if p['id'] == self.soap.id)
        self.assertNotIn('cost_price', soap_cat)
        self.assertEqual(soap_cat['unit_barcodes'], ['8901555000017'])

        # Enable price_lists_enabled -> exposes default & customer lists cleanly, still no cost_price
        s.price_lists_enabled = True
        s.save(update_fields=['price_lists_enabled'])
        cat_on = self.client.get('/api/sales/offline-catalog/')
        self.assertIsNotNone(cat_on.data['default_price_list'])
        self.assertEqual(Decimal(cat_on.data['default_price_list']['items'][0]['price']), Decimal('1100.00'))
        self.assertNotIn('cost_price', cat_on.data['products'][0])

        # Register offline POS device
        import uuid

        dev_uuid = str(uuid.uuid4())
        reg_res = self.client.post(
            '/api/core/pos-devices/register/',
            {'client_device_uuid': dev_uuid, 'device_name': 'Counter 1'},
            format='json',
        )
        self.assertEqual(reg_res.status_code, status.HTTP_201_CREATED)

        # Also create prior online QR invoice with same reference to verify offline 48h reuse detection
        prior_inv = self.client.post(
            '/api/sales/invoices/',
            {
                'payment_method': 'QR',
                'payment_reference': 'OFF-DUP-REF',
                'items': [{'product_id': self.soap.id, 'quantity': '1.000'}],
            },
            format='json',
        )
        self.assertEqual(prior_inv.status_code, status.HTTP_201_CREATED)

        # Bill #1: Legacy v1 payload (no payload_version, no unit_id) still works cleanly
        t1 = timezone.now() - timedelta(minutes=10)
        b1_uuid = str(uuid.uuid4())
        c1 = build_canonical_offline_payload(
            device_uuid=dev_uuid,
            device_code='DEV01',
            sequence_number=1,
            client_uuid=b1_uuid,
            client_created_at_iso=format_utc_iso_ms(t1),
            payment_method='CASH',
            discount=Decimal('0.00'),
            amount_paid=Decimal('100.00'),
            client_total=Decimal('100.00'),
            customer_id=None,
            items=[{'product_id': self.soap.id, 'quantity': '1.000', 'unit_price': '100.00'}],
            payload_version=1,
        )
        h1 = compute_chained_bill_hash('', c1)
        bill1 = {
            'client_uuid': b1_uuid,
            'sequence_number': 1,
            'client_created_at': t1.isoformat(),
            'payment_method': 'CASH',
            'discount': '0.00',
            'amount_paid': '100.00',
            'client_reported_total': '100.00',
            'items': [{'product_id': self.soap.id, 'quantity': '1.000', 'unit_price': '100.00'}],
            'payload_hash': h1,
        }

        # Bill #2: v2 payload with Box unit, QR ref reuse & tampered price (50 vs 1100)!
        t2 = timezone.now() - timedelta(minutes=5)
        b2_uuid = str(uuid.uuid4())
        v2_items = [{'product_id': self.soap.id, 'unit_id': box.id, 'quantity': '1.000', 'unit_price': '50.00'}]
        c2 = build_canonical_offline_payload(
            device_uuid=dev_uuid,
            device_code='DEV01',
            sequence_number=2,
            client_uuid=b2_uuid,
            client_created_at_iso=format_utc_iso_ms(t2),
            payment_method='QR',
            discount=Decimal('0.00'),
            amount_paid=Decimal('1100.00'),
            client_total=Decimal('50.00'),
            customer_id=None,
            items=v2_items,
            payload_version=2,
            payment_reference='OFF-DUP-REF',
            qr_provider='LANKAQR',
        )
        h2 = compute_chained_bill_hash(h1, c2)
        bill2 = {
            'payload_version': 2,
            'client_uuid': b2_uuid,
            'sequence_number': 2,
            'client_created_at': t2.isoformat(),
            'payment_method': 'QR',
            'payment_reference': 'OFF-DUP-REF',
            'qr_provider': 'LANKAQR',
            'discount': '0.00',
            'amount_paid': '1100.00',
            'client_reported_total': '50.00',
            'items': v2_items,
            'payload_hash': h2,
        }

        sync_res = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [bill1, bill2]},
            format='json',
        )
        self.assertEqual(sync_res.status_code, status.HTTP_200_OK, sync_res.data)
        res_by_uuid = {r['client_uuid']: r for r in sync_res.data['results']}

        self.assertEqual(res_by_uuid[b1_uuid]['status'], 'OK')
        self.assertEqual(res_by_uuid[b2_uuid]['status'], 'FLAGGED')
        self.assertIn('PRICE_MISMATCH', res_by_uuid[b2_uuid]['sync_flags'])
        self.assertIn('QR_REFERENCE_REUSED', res_by_uuid[b2_uuid]['sync_flags'])
        self.assertNotIn('HASH_CHAIN_BROKEN', res_by_uuid[b2_uuid]['sync_flags'])

        # Server ignored tampered Rs. 50.00, charged Rs. 1100.00/Box, and deducted 12 base pcs!
        inv2 = Invoice.objects.get(public_id=res_by_uuid[b2_uuid]['public_id'])
        self.assertEqual(inv2.total_amount, Decimal('1100.00'))
        self.assertEqual(inv2.qr_paid_amount, Decimal('1100.00'))
        self.assertEqual(inv2.cash_paid_amount, Decimal('0.00'))
        inv2_item = InvoiceItem.objects.get(invoice=inv2)
        self.assertEqual(inv2_item.quantity, Decimal('12.000'))
        self.assertEqual(inv2_item.qty_in_unit, Decimal('1.000'))

        # Stock deducted: 50 - 1 (prior QR) - 1 (v1 cash) - 12 (v2 Box) = 36.000
        self.soap.refresh_from_db()
        self.assertEqual(self.soap.stock_quantity, Decimal('36.000'))

        # Replay batch is idempotent (DUPLICATE, zero extra stock change)
        replay = self.client.post(
            '/api/sales/offline-sync/',
            {'device_uuid': dev_uuid, 'bills': [bill1, bill2]},
            format='json',
        )
        self.assertEqual(replay.data['summary']['duplicate'], 2)
        self.soap.refresh_from_db()
        self.assertEqual(self.soap.stock_quantity, Decimal('36.000'))
