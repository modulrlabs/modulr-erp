import csv
import io
from decimal import Decimal

import openpyxl
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from core.models import AuditLog, Shop, ShopSettings, User
from inventory.models import Category, Product, StockAdjustment, StockMovement, UnitOfMeasure
from purchasing.models import Supplier
from sales.models import Customer


@override_settings(
    REST_FRAMEWORK={
        'DEFAULT_AUTHENTICATION_CLASSES': ('core.authentication.ShopJWTAuthentication',),
        'DEFAULT_PERMISSION_CLASSES': (
            'rest_framework.permissions.IsAuthenticated',
            'core.permissions.EnforcePasswordChange',
        ),
        'DEFAULT_PAGINATION_CLASS': 'core.pagination.StandardResultsSetPagination',
        'DEFAULT_FILTER_BACKENDS': (
            'django_filters.rest_framework.DjangoFilterBackend',
            'rest_framework.filters.SearchFilter',
            'rest_framework.filters.OrderingFilter',
        ),
        'DEFAULT_THROTTLE_CLASSES': (),
    }
)
class Stage13EaseOfUseTests(APITestCase):
    def setUp(self):
        self.shop_a = Shop.objects.create(
            name='Colombo Mini-Mart',
            enable_credit_module=True,
            is_active=True,
            subscription_status=Shop.SubscriptionStatus.ACTIVE,
        )
        self.shop_b = Shop.objects.create(
            name='Kandy Traders',
            enable_credit_module=True,
            is_active=True,
            subscription_status=Shop.SubscriptionStatus.ACTIVE,
        )
        ShopSettings.objects.get_or_create(shop=self.shop_a)
        ShopSettings.objects.get_or_create(shop=self.shop_b)

        self.owner_a = User.objects.create_user(
            username='owner_a13',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.OWNER,
        )
        self.manager_a = User.objects.create_user(
            username='manager_a13',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.MANAGER,
        )
        self.inv_mgr_a = User.objects.create_user(
            username='inv_a13',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.INVENTORY_MANAGER,
        )
        self.cashier_a = User.objects.create_user(
            username='cashier_a13',
            password='Password123!',
            shop=self.shop_a,
            role=User.Role.CASHIER,
        )
        self.owner_b = User.objects.create_user(
            username='owner_b13',
            password='Password123!',
            shop=self.shop_b,
            role=User.Role.OWNER,
        )

    def _xlsx_upload(self, filename: str, headers: list[str], rows: list[list[object]]) -> SimpleUploadedFile:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(headers)
        for row in rows:
            ws.append(row)
        out = io.BytesIO()
        wb.save(out)
        wb.close()
        return SimpleUploadedFile(
            filename,
            out.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )

    def _csv_upload(
        self,
        filename: str,
        headers: list[str],
        rows: list[list[object]],
        *,
        bom: bool = True,
    ) -> SimpleUploadedFile:
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        for row in rows:
            writer.writerow(row)
        text = buf.getvalue()
        payload = text.encode('utf-8-sig' if bom else 'utf-8')
        return SimpleUploadedFile(filename, payload, content_type='text/csv')

    def test_shop_settings_ui_mode_owner_only_and_user_language_patch(self):
        # Owner reads defaults via /api/auth/me/
        self.client.force_authenticate(user=self.owner_a)
        me_res = self.client.get(reverse('auth_me'))
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertEqual(me_res.data['preferred_language'], 'en')
        self.assertEqual(me_res.data['shop']['ui_mode'], 'SIMPLE')
        self.assertFalse(me_res.data['shop']['onboarding_completed'])

        # Cashier can persist their own UI language, but cannot touch shop settings
        self.client.force_authenticate(user=self.cashier_a)
        lang_res = self.client.patch(reverse('auth_me'), {'preferred_language': 'si'}, format='json')
        self.assertEqual(lang_res.status_code, status.HTTP_200_OK)
        self.assertEqual(lang_res.data['preferred_language'], 'si')

        denied = self.client.patch(reverse('shop-settings'), {'ui_mode': 'ADVANCED'}, format='json')
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)

        # Manager also gets 403 changing OWNER-only shop settings
        self.client.force_authenticate(user=self.manager_a)
        mgr_denied = self.client.patch(reverse('shop-settings'), {'ui_mode': 'ADVANCED'}, format='json')
        self.assertEqual(mgr_denied.status_code, status.HTTP_403_FORBIDDEN)

        # Owner can switch UI mode cleanly
        self.client.force_authenticate(user=self.owner_a)
        ok_res = self.client.patch(
            reverse('shop-settings'),
            {'ui_mode': 'ADVANCED', 'business_type': 'GROCERIES'},
            format='json',
        )
        self.assertEqual(ok_res.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_res.data['ui_mode'], 'ADVANCED')
        self.assertEqual(ok_res.data['business_type'], 'GROCERIES')

    def test_onboarding_templates_apply_shop_scoped_idempotent_and_sample_opt_in(self):
        self.client.force_authenticate(user=self.owner_a)
        tpl_res = self.client.get(reverse('onboarding-templates'))
        self.assertEqual(tpl_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(tpl_res.data['results']), 17)

        # Non-owner blocked
        self.client.force_authenticate(user=self.manager_a)
        self.assertEqual(
            self.client.post(reverse('onboarding-apply'), {'business_type': 'GROCERIES'}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Owner applies GROCERIES WITHOUT samples first
        self.client.force_authenticate(user=self.owner_a)
        first = self.client.post(
            reverse('onboarding-apply'),
            {'business_type': 'GROCERIES', 'include_samples': False},
            format='json',
        )
        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertGreater(first.data['categories_created'], 0)
        self.assertGreater(first.data['units_created'], 0)
        self.assertEqual(first.data['samples_created'], 0)
        self.assertTrue(first.data['shop']['onboarding_completed'])
        self.assertTrue(first.data['shop']['enable_batch_expiry'])
        self.assertIn('ස්තූතියි', first.data['shop']['receipt_footer'])
        self.assertEqual(Product.objects.filter(shop=self.shop_a).count(), 0)
        # Shop B completely untouched
        self.assertEqual(Category.objects.filter(shop=self.shop_b).count(), 0)
        self.assertEqual(UnitOfMeasure.objects.filter(shop=self.shop_b).count(), 0)

        # Second call WITH samples=True: idempotently skips existing categories/units, creates samples once
        second = self.client.post(
            reverse('onboarding-apply'),
            {'business_type': 'GROCERIES', 'include_samples': True},
            format='json',
        )
        self.assertEqual(second.status_code, status.HTTP_200_OK)
        self.assertEqual(second.data['categories_created'], 0)
        self.assertEqual(second.data['units_created'], 0)
        self.assertGreater(second.data['samples_created'], 0)
        sample_count = Product.objects.filter(shop=self.shop_a, is_sample=True).count()
        self.assertEqual(sample_count, second.data['samples_created'])

        # Third call WITH samples=True: zero new samples created
        third = self.client.post(
            reverse('onboarding-apply'),
            {'business_type': 'GROCERIES', 'include_samples': True},
            format='json',
        )
        self.assertEqual(third.status_code, status.HTTP_200_OK)
        self.assertEqual(third.data['samples_created'], 0)
        self.assertEqual(Product.objects.filter(shop=self.shop_a, is_sample=True).count(), sample_count)
        self.assertTrue(
            AuditLog.objects.filter(shop=self.shop_a, action='ONBOARDING_TEMPLATE_APPLIED').exists()
        )

    def test_product_import_dry_run_formula_utf8_duplicates_opening_stock_and_isolation(self):
        # Seed existing product in Shop A and same barcode in Shop B
        Product.objects.create(
            shop=self.shop_a,
            name='Existing Soap',
            barcode='4790009990001',
            sku='EX-01',
            selling_price=Decimal('150.00'),
        )
        Product.objects.create(
            shop=self.shop_b,
            name='Shop B Cross Barcode',
            barcode='4790008880002',
            sku='SHB-01',
            selling_price=Decimal('200.00'),
        )

        # Cashier forbidden on import endpoints
        self.client.force_authenticate(user=self.cashier_a)
        self.assertEqual(self.client.get(reverse('inventory-import-template')).status_code, status.HTTP_403_FORBIDDEN)

        # Inventory manager allowed on products import (and gets template xlsx/csv)
        self.client.force_authenticate(user=self.inv_mgr_a)
        tpl_xlsx = self.client.get(reverse('inventory-import-template'), {'file_format': 'xlsx'})
        self.assertEqual(tpl_xlsx.status_code, status.HTTP_200_OK)
        self.assertIn('openxmlformats', tpl_xlsx['Content-Type'])

        # Upload CSV with Sinhala/Tamil text, formula payload, cross-tenant barcode (allowed!),
        # and opening stock > 0
        upload = self._csv_upload(
            'products.csv',
            [
                'name', 'barcode', 'sku', 'category', 'unit_of_measure',
                'cost_price', 'selling_price', 'opening_stock', 'reorder_level',
            ],
            [
                ['=SUM(1,2) සිංහල தமிழ்', '4790008880002', 'SIN-01', 'Dry Foods', 'kg', '200.00', '260.00', '15', '3'],
                ['Duplicate Existing Barcode', '4790009990001', 'DUP-BC', 'Dry Foods', 'pcs', '100', '120', '5', '2'],
                ['Duplicate File SKU 1', '4790007770003', 'SAME-SKU', 'Dry Foods', 'pcs', '50', '80', '2', '1'],
                ['Duplicate File SKU 2', '4790007770004', 'same-sku', 'Dry Foods', 'pcs', '50', '80', '2', '1'],
            ],
            bom=True,
        )

        # Dry run validate: writes NOTHING
        before_count = Product.objects.filter(shop=self.shop_a).count()
        val_res = self.client.post(reverse('inventory-import-validate'), {'file': upload}, format='multipart')
        self.assertEqual(val_res.status_code, status.HTTP_200_OK)
        self.assertTrue(val_res.data['dry_run'])
        self.assertEqual(val_res.data['total_rows'], 4)
        self.assertEqual(val_res.data['valid_count'], 2)  # Row 1 and Row 3 valid; Row 2 & Row 4 error
        self.assertEqual(val_res.data['error_count'], 2)
        self.assertEqual(Product.objects.filter(shop=self.shop_a).count(), before_count)

        # Error report neutralizes formulas
        self.assertIn("4790009990001", val_res.data['error_report_csv'])

        # Re-upload clean XLSX file with Sinhala/Tamil + formula name + opening stock
        xlsx_upload = self._xlsx_upload(
            'products.xlsx',
            [
                'name', 'barcode', 'sku', 'category', 'unit_of_measure',
                'cost_price', 'selling_price', 'opening_stock', 'reorder_level',
            ],
            [
                ['=HYPERLINK("bad") රතු හාල් தமிழ்', '4790008880002', 'SIN-01', 'Rice', 'kg', 210, 275, 12.5, 5],
            ],
        )
        commit_res = self.client.post(reverse('inventory-import-commit'), {'file': xlsx_upload}, format='multipart')
        self.assertEqual(commit_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(commit_res.data['imported_count'], 1)

        imported = Product.objects.get(shop=self.shop_a, sku='SIN-01')
        # Formula neutralized with leading apostrophe + UTF-8 Sinhala/Tamil preserved!
        self.assertTrue(imported.name.startswith("'="))
        self.assertIn('රතු හාල්', imported.name)
        self.assertIn('தமிழ்', imported.name)
        self.assertEqual(imported.stock_quantity, Decimal('12.500'))
        self.assertEqual(imported.unit_of_measure, 'kg')

        # Opening stock went through StockAdjustment + StockMovement!
        adj = StockAdjustment.objects.filter(shop=self.shop_a, product=imported).first()
        self.assertIsNotNone(adj)
        self.assertEqual(adj.quantity_change, Decimal('12.500'))
        mov = StockMovement.objects.filter(shop=self.shop_a, product=imported, movement_type='ADJUSTMENT').first()
        self.assertIsNotNone(mov)
        self.assertEqual(mov.balance_after, Decimal('12.500'))

    def test_import_rejects_oversized_too_many_rows_unknown_policies_and_disallowed_roles(self):
        self.client.force_authenticate(user=self.owner_a)

        # 1. Oversized file (> 5MB)
        big_file = SimpleUploadedFile('big.csv', b'a' * (5 * 1024 * 1024 + 10), content_type='text/csv')
        res_big = self.client.post(reverse('inventory-import-validate'), {'file': big_file}, format='multipart')
        self.assertEqual(res_big.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Too many rows (> 5000 rows)
        lines = ['name,selling_price'] + [f'Item {i},100.00' for i in range(5001)]
        many_rows = SimpleUploadedFile('many.csv', '\n'.join(lines).encode('utf-8'), content_type='text/csv')
        res_many = self.client.post(reverse('inventory-import-validate'), {'file': many_rows}, format='multipart')
        self.assertEqual(res_many.status_code, status.HTTP_400_BAD_REQUEST)

        # 3. Unknown category & unit policy='reject'
        unknown_csv = self._csv_upload(
            'unknown.csv',
            ['name', 'category', 'unit_of_measure', 'selling_price'],
            [['Widget', 'MissingCat', 'gallon', '100']],
        )
        res_unk = self.client.post(
            reverse('inventory-import-validate'),
            {'file': unknown_csv, 'unknown_category_policy': 'reject', 'unknown_unit_policy': 'reject'},
            format='multipart',
        )
        self.assertEqual(res_unk.status_code, status.HTTP_200_OK)
        self.assertEqual(res_unk.data['error_count'], 1)
        self.assertIn('Unknown category', res_unk.data['rows'][0]['message'])
        self.assertIn('Unknown unit', res_unk.data['rows'][0]['message'])

        # 4. Customer & Supplier import RBAC + phone normalization + Sinhala/Tamil round-trip
        self.client.force_authenticate(user=self.inv_mgr_a)
        self.assertEqual(
            self.client.get(reverse('customers-import-template')).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.client.get(reverse('suppliers-import-template')).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        self.client.force_authenticate(user=self.manager_a)
        cust_xlsx = self._xlsx_upload(
            'customers.xlsx',
            ['name', 'phone', 'address', 'credit_limit'],
            [
                ['සුමනා පෙරේරා', '+94 77 123 4567', '=EvilFormula', 15000],
                ['அருண் ஸ்டோர்ஸ்', 719876543, 'Jaffna', ''],
            ],
        )
        cust_res = self.client.post(reverse('customers-import-commit'), {'file': cust_xlsx}, format='multipart')
        self.assertEqual(cust_res.status_code, status.HTTP_201_CREATED)
        c1 = Customer.objects.get(shop=self.shop_a, phone='0771234567')
        self.assertEqual(c1.name, 'සුමනා පෙරේරා')
        self.assertEqual(c1.address, "'=EvilFormula")
        c2 = Customer.objects.get(shop=self.shop_a, phone='0719876543')
        self.assertEqual(c2.name, 'அருண் ஸ்டோர்ஸ்')

        sup_csv = self._csv_upload(
            'suppliers.csv',
            ['name', 'contact_person', 'phone', 'email', 'address'],
            [['ලංකා ඩිස්ට්‍රිබියුටර්ස්', '@BadPerson', '94775556677', 'sales@lanka.lk', 'Colombo']],
        )
        sup_res = self.client.post(reverse('suppliers-import-commit'), {'file': sup_csv}, format='multipart')
        self.assertEqual(sup_res.status_code, status.HTTP_201_CREATED)
        sup = Supplier.objects.get(shop=self.shop_a, phone='0775556677')
        self.assertEqual(sup.contact_person, "'@BadPerson")
