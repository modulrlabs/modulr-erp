"""
Shared Excel (.xlsx) and CSV (.csv) Bulk Import & Sanitized Export Engine for Stage 13.

Security & Integrity Guarantees:
- Strict 5 MB size cap and 5,000 data-row cap enforced before committing anything.
- Strict extension and MIME content-type validation (.csv / .xlsx only).
- Full UTF-8 & UTF-8 BOM handling so Sinhala and Tamil strings round-trip intact.
- Spreadsheet formula-injection neutralization (=, +, -, @, tab, CR) on BOTH import
  (for text fields) and export (CSV templates, XLSX workbooks, and error-report CSVs).
- True dry-run validation (`dry_run=True`) with zero database mutations.
- Atomic commit inside `transaction.atomic()` with `skip_invalid` opt-in support.
"""

from __future__ import annotations

import csv
import io
import os
import re
from collections.abc import Callable
from decimal import Decimal, InvalidOperation
from itertools import zip_longest

import openpyxl
from django.core.validators import EmailValidator
from django.db import transaction
from django.http import HttpResponse
from rest_framework import permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from core.audit import log_audit_event
from core.permissions import EnforcePasswordChange, HasActiveSubscription
from inventory.models import Category, Product, ProductUnit, StockAdjustment, StockMovement, UnitOfMeasure
from purchasing.models import Supplier
from sales.models import Customer, PriceList, PriceListItem

MAX_IMPORT_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_IMPORT_ROWS = 5000
ALLOWED_EXTENSIONS = frozenset({'.csv', '.xlsx'})
ALLOWED_CONTENT_TYPES = frozenset({
    '',
    'text/csv',
    'application/csv',
    'application/x-csv',
    'text/x-csv',
    'text/plain',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream',
})
FORMULA_PREFIXES = ('=', '+', '-', '@', '\t', '\r')

_email_validator = EmailValidator()


def sanitize_spreadsheet_cell(value: object) -> str:
    """
    Neutralizes leading spreadsheet formula characters (`=`, `+`, `-`, `@`, `\\t`, `\\r`)
    before exporting OR persisting untrusted text cells.
    """
    text = '' if value is None else str(value)
    if text and text[0] in FORMULA_PREFIXES:
        return f"'{text}"
    return text


def sanitize_imported_text(value: object, *, max_length: int | None = None) -> str:
    """
    Trims whitespace and neutralizes leading formula prefixes on imported text values.
    """
    cleaned = ('' if value is None else str(value)).strip()
    if not cleaned:
        return ''
    if cleaned[0] in FORMULA_PREFIXES:
        cleaned = f"'{cleaned}"
    if max_length is not None:
        cleaned = cleaned[:max_length]
    return cleaned


def normalize_sri_lankan_phone(raw_phone: object) -> str:
    """
    Normalizes Sri Lankan phone numbers (`0771234567`, `+94771234567`, `94771234567`,
    and Excel-stripped 9-digit `771234567`) into canonical 10-digit `0XXXXXXXXX`.
    Returns '' when blank; raises ValueError on invalid formats or formulas.
    """
    raw = ('' if raw_phone is None else str(raw_phone)).strip()
    if not raw:
        return ''
    if raw[0] in ('=', '-', '@'):
        raise ValueError("Invalid phone number format.")

    cleaned = re.sub(r'[\s\-().]', '', raw)
    if cleaned.endswith('.0') and cleaned[:-2].isdigit():
        cleaned = cleaned[:-2]

    if re.fullmatch(r'0\d{9}', cleaned):
        return cleaned
    if re.fullmatch(r'\+?94\d{9}', cleaned):
        return f'0{cleaned[-9:]}'
    if re.fullmatch(r'[1-9]\d{8}', cleaned):
        return f'0{cleaned}'
    if re.fullmatch(r'\+?\d{7,15}', cleaned):
        # Allow valid international customer/supplier numbers, stripping leading '+' so it cannot
        # act as a spreadsheet formula while keeping clean digits.
        return cleaned.lstrip('+')

    raise ValueError(
        "Invalid phone number (expected e.g. 0771234567 or +94771234567)."
    )


def _cell_to_string(cell_val: object) -> str:
    if cell_val is None:
        return ''
    if isinstance(cell_val, bool):
        return 'true' if cell_val else 'false'
    if isinstance(cell_val, int):
        return str(cell_val)
    if isinstance(cell_val, float):
        if cell_val.is_integer():
            return str(int(cell_val))
        return format(cell_val, 'g')
    return str(cell_val)


def _normalize_header(raw_header: object) -> str:
    return re.sub(r'[\s\-]+', '_', ('' if raw_header is None else str(raw_header)).strip().lower())


def parse_spreadsheet_upload(
    uploaded_file,
    header_aliases: dict[str, str],
) -> tuple[list[str], list[tuple[int, dict[str, str]]]]:
    """
    Parses an uploaded `.csv` or `.xlsx` file safely with strict size, type, encoding,
    and 5,000-row caps. Returns `(canonical_headers, [(row_number, row_dict), ...])`.
    """
    if uploaded_file is None:
        raise ValidationError({'file': 'Please select a .csv or .xlsx file to upload.'})

    filename = (getattr(uploaded_file, 'name', '') or '').strip()
    _, ext = os.path.splitext(filename.lower())
    if ext not in ALLOWED_EXTENSIONS:
        raise ValidationError({'file': 'Unsupported file type. Only .csv and .xlsx files are allowed.'})

    content_type = (getattr(uploaded_file, 'content_type', '') or '').split(';')[0].strip().lower()
    if content_type not in ALLOWED_CONTENT_TYPES:
        raise ValidationError({'file': f"Disallowed content type '{content_type}'."})

    if getattr(uploaded_file, 'size', 0) > MAX_IMPORT_BYTES:
        raise ValidationError({'file': 'File size exceeds the 5 MB limit.'})

    if hasattr(uploaded_file, 'seek'):
        uploaded_file.seek(0)
    raw_bytes = uploaded_file.read(MAX_IMPORT_BYTES + 1)
    if len(raw_bytes) > MAX_IMPORT_BYTES:
        raise ValidationError({'file': 'File size exceeds the 5 MB limit.'})
    if not raw_bytes:
        raise ValidationError({'file': 'Uploaded file is empty.'})

    rows_iter: list[tuple[int, list[str]]] = []
    raw_headers: list[str] = []

    if ext == '.csv':
        try:
            decoded = raw_bytes.decode('utf-8-sig')
        except UnicodeDecodeError as exc:
            raise ValidationError({'file': 'CSV file must be UTF-8 encoded (UTF-8 with or without BOM).'}) from exc

        reader = csv.reader(io.StringIO(decoded, newline=''))
        for idx, csv_row in enumerate(reader, start=1):
            if not raw_headers:
                if any(cell.strip() for cell in csv_row):
                    raw_headers = [cell.strip() for cell in csv_row]
                continue
            if not any(cell.strip() for cell in csv_row):
                continue
            rows_iter.append((idx, csv_row))
            if len(rows_iter) > MAX_IMPORT_ROWS:
                raise ValidationError({'file': f'Import exceeds the maximum limit of {MAX_IMPORT_ROWS} rows.'})
    else:
        wb_val = None
        wb_raw = None
        try:
            wb_val = openpyxl.load_workbook(io.BytesIO(raw_bytes), read_only=True, data_only=True)
            wb_raw = openpyxl.load_workbook(io.BytesIO(raw_bytes), read_only=True, data_only=False)
            for idx, (val_row, raw_row) in enumerate(
                zip_longest(
                    wb_val.active.iter_rows(values_only=True),
                    wb_raw.active.iter_rows(values_only=True),
                    fillvalue=(),
                ),
                start=1,
            ):
                str_row = [
                    _cell_to_string(v if v is not None else r)
                    for v, r in zip_longest(val_row, raw_row, fillvalue=None)
                ]
                if not raw_headers:
                    if any(cell.strip() for cell in str_row):
                        raw_headers = [cell.strip() for cell in str_row]
                    continue
                if not any(cell.strip() for cell in str_row):
                    continue
                rows_iter.append((idx, str_row))
                if len(rows_iter) > MAX_IMPORT_ROWS:
                    raise ValidationError({'file': f'Import exceeds the maximum limit of {MAX_IMPORT_ROWS} rows.'})
        except ValidationError:
            raise
        except Exception as exc:
            raise ValidationError({'file': 'Unable to read .xlsx workbook. Please upload a valid Excel file.'}) from exc
        finally:
            if wb_val is not None:
                wb_val.close()
            if wb_raw is not None:
                wb_raw.close()

    if not raw_headers:
        raise ValidationError({'file': 'No header row found in uploaded spreadsheet.'})

    canonical_headers: list[str] = []
    for raw_h in raw_headers:
        norm = _normalize_header(raw_h)
        canonical_headers.append(header_aliases.get(norm, norm))

    parsed_rows: list[tuple[int, dict[str, str]]] = []
    for row_num, values in rows_iter:
        row_dict: dict[str, str] = {}
        for col_idx, canon in enumerate(canonical_headers):
            if not canon:
                continue
            val = values[col_idx] if col_idx < len(values) else ''
            # Keep first non-empty column if duplicate alias exists
            if canon not in row_dict or (val and not row_dict[canon]):
                row_dict[canon] = val
        parsed_rows.append((row_num, row_dict))

    if not parsed_rows:
        raise ValidationError({'file': 'Spreadsheet contains a header row but no data rows.'})

    return canonical_headers, parsed_rows


def build_spreadsheet_response(
    *,
    filename_base: str,
    file_format: str,
    columns: list[str],
    sample_rows: list[list[object]],
    sheet_title: str = 'Template',
) -> HttpResponse:
    """
    Builds a sanitized `.xlsx` or UTF-8-BOM `.csv` downloadable response.
    """
    fmt = (file_format or 'xlsx').strip().lower()
    if fmt == 'csv':
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow([sanitize_spreadsheet_cell(col) for col in columns])
        for row in sample_rows:
            writer.writerow([sanitize_spreadsheet_cell(cell) for cell in row])
        payload = buf.getvalue().encode('utf-8-sig')
        response = HttpResponse(payload, content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="{filename_base}.csv"'
        return response

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_title[:31]
    ws.append([sanitize_spreadsheet_cell(col) for col in columns])
    for row in sample_rows:
        sanitized_row = [
            cell if isinstance(cell, (int, float, Decimal)) else sanitize_spreadsheet_cell(cell)
            for cell in row
        ]
        ws.append(sanitized_row)

    out = io.BytesIO()
    wb.save(out)
    wb.close()
    out.seek(0)
    response = HttpResponse(
        out.getvalue(),
        content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    response['Content-Disposition'] = f'attachment; filename="{filename_base}.xlsx"'
    return response


def build_error_report_csv(columns: list[str], row_results: list[dict]) -> str:
    """
    Builds a UTF-8 CSV string for invalid rows (with all fields formula-neutralized).
    """
    error_rows = [r for r in row_results if r['status'] == 'ERROR']
    if not error_rows:
        return ''
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(['row_number', 'status', 'message', *[sanitize_spreadsheet_cell(c) for c in columns]])
    for row in error_rows:
        raw = row.get('raw', {})
        writer.writerow([
            row['row_number'],
            row['status'],
            sanitize_spreadsheet_cell(row['message']),
            *[sanitize_spreadsheet_cell(raw.get(c, '')) for c in columns],
        ])
    return '\ufeff' + buf.getvalue()


def _parse_non_negative_decimal(
    raw_value: str,
    *,
    field_label: str,
    required: bool = False,
    default: Decimal | None = None,
    places: str = '0.01',
) -> Decimal | None:
    cleaned = (raw_value or '').strip()
    if not cleaned:
        if required:
            raise ValueError(f'{field_label} is required.')
        return default
    if cleaned[0] in ('=', '@', '\t', '\r'):
        raise ValueError(f'{field_label} contains invalid formula characters.')
    cleaned_num = cleaned.replace(',', '')
    try:
        dec = Decimal(cleaned_num)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f'{field_label} must be a valid number.') from exc
    if not dec.is_finite() or dec < Decimal('0'):
        raise ValueError(f'{field_label} must be 0 or greater.')
    return dec.quantize(Decimal(places))


# ------------------------------------------------------------------------------
# Module Specs: Products, Customers, Suppliers
# ------------------------------------------------------------------------------
PRODUCT_COLUMNS = [
    'name',
    'barcode',
    'sku',
    'category',
    'unit_of_measure',
    'cost_price',
    'selling_price',
    'opening_stock',
    'reorder_level',
]
PRODUCT_ALIASES = {
    'product_name': 'name',
    'item_name': 'name',
    'category_name': 'category',
    'unit': 'unit_of_measure',
    'uom': 'unit_of_measure',
    'cost': 'cost_price',
    'buying_price': 'cost_price',
    'price': 'selling_price',
    'retail_price': 'selling_price',
    'stock': 'opening_stock',
    'stock_quantity': 'opening_stock',
    'qty': 'opening_stock',
    'quantity': 'opening_stock',
    'min_stock': 'reorder_level',
    'reorder': 'reorder_level',
}
PRODUCT_SAMPLE_ROWS = [
    ['Keeri Samba Rice 1kg', '4790001000015', 'GR-RICE-01', 'Rice & Grains', 'kg', '290.00', '340.00', '50', '10'],
    ['සුදු සීනි / White Sugar 1kg', '', 'GR-SUG-01', 'Rice & Grains', 'kg', '235.00', '275.00', '40', '8'],
]

CUSTOMER_COLUMNS = ['name', 'phone', 'address', 'credit_limit']
CUSTOMER_ALIASES = {
    'customer_name': 'name',
    'full_name': 'name',
    'mobile': 'phone',
    'telephone': 'phone',
    'contact': 'phone',
    'phone_number': 'phone',
    'max_credit': 'credit_limit',
}
CUSTOMER_SAMPLE_ROWS = [
    ['Nimal Perera', '0771234567', '12 Galle Road, Colombo 03', '25000.00'],
    ['කමල් ට්‍රේඩර්ස් / Kamal Stores', '+94712345678', 'Kandy Road, Kurunegala', ''],
]

SUPPLIER_COLUMNS = ['name', 'contact_person', 'phone', 'email', 'address']
SUPPLIER_ALIASES = {
    'supplier_name': 'name',
    'company_name': 'name',
    'vendor_name': 'name',
    'contact': 'contact_person',
    'rep_name': 'contact_person',
    'mobile': 'phone',
    'telephone': 'phone',
    'phone_number': 'phone',
}
SUPPLIER_SAMPLE_ROWS = [
    ['Lanka Wholesale Distributors', 'Sunil Silva', '0779876543', 'orders@lankawholesale.lk', 'Pettah, Colombo 11'],
    ['රත්න සහල් මෝල / Ratna Rice Mill', 'Kasun Bandara', '0715554433', '', 'Polonnaruwa'],
]


def _validate_product_rows(
    *,
    shop,
    parsed_rows: list[tuple[int, dict[str, str]]],
    unknown_category_policy: str,
    unknown_unit_policy: str,
) -> list[dict]:
    existing_barcodes = {
        b.strip()
        for b in Product.objects.filter(shop=shop, is_deleted=False, barcode__isnull=False).values_list(
            'barcode', flat=True
        )
        if b
    }
    existing_skus = {
        s.strip().lower()
        for s in Product.objects.filter(shop=shop, is_deleted=False).exclude(sku='').values_list('sku', flat=True)
        if s
    }
    existing_categories = {
        c.name.strip().lower(): c
        for c in Category.objects.filter(shop=shop, is_deleted=False)
    }
    existing_units = {
        u.symbol.strip().lower(): u.symbol
        for u in UnitOfMeasure.objects.filter(shop=shop, is_deleted=False)
    }
    existing_unit_names = {
        u.name.strip().lower(): u.symbol
        for u in UnitOfMeasure.objects.filter(shop=shop, is_deleted=False)
    }

    seen_barcodes: set[str] = set()
    seen_skus: set[str] = set()
    results: list[dict] = []

    for row_num, raw in parsed_rows:
        errors: list[str] = []

        name = sanitize_imported_text(raw.get('name', ''), max_length=255)
        if not name:
            errors.append('Product name is required.')

        barcode = sanitize_imported_text(raw.get('barcode', ''), max_length=100)
        if barcode:
            if barcode in seen_barcodes:
                errors.append(f"Duplicate barcode '{barcode}' found in this file.")
            elif barcode in existing_barcodes:
                errors.append(f"Barcode '{barcode}' already exists in your shop.")
            seen_barcodes.add(barcode)

        sku = sanitize_imported_text(raw.get('sku', ''), max_length=64)
        if sku:
            sku_key = sku.lower()
            if sku_key in seen_skus:
                errors.append(f"Duplicate SKU '{sku}' found in this file.")
            elif sku_key in existing_skus:
                errors.append(f"SKU '{sku}' already exists in your shop.")
            seen_skus.add(sku_key)

        category_raw = sanitize_imported_text(raw.get('category', ''), max_length=150)
        if category_raw:
            cat_key = category_raw.lower()
            if cat_key not in existing_categories and unknown_category_policy == 'reject':
                errors.append(f"Unknown category '{category_raw}' (unknown_category_policy=reject).")

        unit_raw = sanitize_imported_text(raw.get('unit_of_measure', ''), max_length=20)
        resolved_unit = 'pcs'
        if unit_raw:
            ukey = unit_raw.lower()
            if ukey in existing_units:
                resolved_unit = existing_units[ukey]
            elif ukey in existing_unit_names:
                resolved_unit = existing_unit_names[ukey]
            elif unknown_unit_policy == 'reject':
                errors.append(f"Unknown unit '{unit_raw}' (unknown_unit_policy=reject).")
            else:
                resolved_unit = unit_raw

        cost_price = Decimal('0.00')
        selling_price = Decimal('0.00')
        opening_stock = Decimal('0.000')
        reorder_level = Decimal('5.000')

        try:
            selling_price = _parse_non_negative_decimal(
                raw.get('selling_price', ''),
                field_label='selling_price',
                required=True,
                places='0.01',
            ) or Decimal('0.00')
        except ValueError as exc:
            errors.append(str(exc))

        try:
            cost_price = _parse_non_negative_decimal(
                raw.get('cost_price', ''),
                field_label='cost_price',
                required=False,
                default=Decimal('0.00'),
                places='0.01',
            ) or Decimal('0.00')
        except ValueError as exc:
            errors.append(str(exc))

        try:
            opening_stock = _parse_non_negative_decimal(
                raw.get('opening_stock', ''),
                field_label='opening_stock',
                required=False,
                default=Decimal('0.000'),
                places='0.001',
            ) or Decimal('0.000')
        except ValueError as exc:
            errors.append(str(exc))

        try:
            reorder_level = _parse_non_negative_decimal(
                raw.get('reorder_level', ''),
                field_label='reorder_level',
                required=False,
                default=Decimal('5.000'),
                places='0.001',
            ) or Decimal('5.000')
        except ValueError as exc:
            errors.append(str(exc))

        results.append({
            'row_number': row_num,
            'status': 'ERROR' if errors else 'OK',
            'message': ' '.join(errors) if errors else 'Ready to import.',
            'raw': raw,
            'clean': {
                'name': name,
                'barcode': barcode or None,
                'sku': sku,
                'category': category_raw,
                'unit_of_measure': resolved_unit,
                'cost_price': str(cost_price),
                'selling_price': str(selling_price),
                'opening_stock': str(opening_stock),
                'reorder_level': str(reorder_level),
            },
        })

    return results


def _commit_product_rows(*, shop, user, valid_rows: list[dict], unknown_category_policy: str) -> int:
    category_cache = {
        c.name.strip().lower(): c
        for c in Category.objects.filter(shop=shop, is_deleted=False)
    }
    uom_cache = {
        u.symbol.strip().lower(): u
        for u in UnitOfMeasure.objects.filter(shop=shop, is_deleted=False)
    }

    created_count = 0
    for item in valid_rows:
        clean = item['clean']
        cat_obj = None
        if clean['category']:
            ckey = clean['category'].lower()
            cat_obj = category_cache.get(ckey)
            if cat_obj is None and unknown_category_policy == 'create':
                cat_obj = Category.objects.create(shop=shop, name=clean['category'][:150])
                category_cache[ckey] = cat_obj

        uom_symbol = clean['unit_of_measure'] or 'pcs'
        if uom_symbol.lower() not in uom_cache:
            uom_obj = UnitOfMeasure.objects.create(
                shop=shop,
                symbol=uom_symbol[:20],
                name=uom_symbol[:60],
                allow_decimal=uom_symbol.lower() in {'kg', 'g', 'l', 'ml', 'm', 'ft'},
            )
            uom_cache[uom_symbol.lower()] = uom_obj

        # Create Product with zero stock first, then credit opening stock via StockAdjustment
        # + StockMovement so ledger history is never bypassed.
        product = Product.objects.create(
            shop=shop,
            category=cat_obj,
            name=clean['name'],
            barcode=clean['barcode'],
            sku=clean['sku'],
            unit_of_measure=uom_symbol,
            cost_price=Decimal(clean['cost_price']),
            selling_price=Decimal(clean['selling_price']),
            stock_quantity=Decimal('0.000'),
            reorder_level=Decimal(clean['reorder_level']),
        )

        opening_qty = Decimal(clean['opening_stock'])
        if opening_qty > Decimal('0.000'):
            locked_product = Product.objects.select_for_update().get(pk=product.pk, shop=shop)
            adj = StockAdjustment.objects.create(
                shop=shop,
                product=locked_product,
                adjustment_type=StockAdjustment.AdjustmentType.AUDIT_CORRECTION,
                quantity_change=opening_qty,
                reason='Opening stock from Excel/CSV bulk import',
                adjusted_by=user,
            )
            locked_product.stock_quantity = opening_qty
            locked_product.save(update_fields=['stock_quantity', 'updated_at'])
            StockMovement.objects.create(
                shop=shop,
                product=locked_product,
                movement_type=StockMovement.MovementType.ADJUSTMENT,
                quantity_change=opening_qty,
                balance_after=opening_qty,
                reference_type='StockAdjustment',
                reference_id=str(adj.public_id),
                notes='Opening stock from Excel/CSV bulk import',
                performed_by=user,
            )

        created_count += 1

    log_audit_event(
        action='BULK_IMPORT_PRODUCTS',
        target_model='Product',
        target_id=str(shop.public_id),
        shop=shop,
        actor=user,
        after_state={'imported_count': created_count},
    )
    return created_count


def _validate_customer_rows(*, shop, parsed_rows: list[tuple[int, dict[str, str]]], **kwargs) -> list[dict]:
    existing_pairs = {
        (c.name.strip().lower(), c.phone.strip())
        for c in Customer.objects.filter(shop=shop, is_deleted=False).exclude(phone='')
    }
    seen_pairs: set[tuple[str, str]] = set()
    results: list[dict] = []

    for row_num, raw in parsed_rows:
        errors: list[str] = []
        name = sanitize_imported_text(raw.get('name', ''), max_length=255)
        if not name:
            errors.append('Customer name is required.')

        phone = ''
        try:
            phone = normalize_sri_lankan_phone(raw.get('phone', ''))
        except ValueError as exc:
            errors.append(str(exc))

        if name and phone:
            pair = (name.lower(), phone)
            if pair in seen_pairs:
                errors.append(f"Duplicate customer '{name}' ({phone}) found in this file.")
            elif pair in existing_pairs:
                errors.append(f"Customer '{name}' ({phone}) already exists in your shop.")
            seen_pairs.add(pair)

        address = sanitize_imported_text(raw.get('address', ''), max_length=500)
        credit_limit: Decimal | None = None
        try:
            credit_limit = _parse_non_negative_decimal(
                raw.get('credit_limit', ''),
                field_label='credit_limit',
                required=False,
                default=None,
                places='0.01',
            )
        except ValueError as exc:
            errors.append(str(exc))

        results.append({
            'row_number': row_num,
            'status': 'ERROR' if errors else 'OK',
            'message': ' '.join(errors) if errors else 'Ready to import.',
            'raw': raw,
            'clean': {
                'name': name,
                'phone': phone,
                'address': address,
                'credit_limit': str(credit_limit) if credit_limit is not None else None,
            },
        })
    return results


def _commit_customer_rows(*, shop, user, valid_rows: list[dict], **kwargs) -> int:
    created_count = 0
    for item in valid_rows:
        clean = item['clean']
        Customer.objects.create(
            shop=shop,
            name=clean['name'],
            phone=clean['phone'],
            address=clean['address'],
            credit_limit=Decimal(clean['credit_limit']) if clean['credit_limit'] is not None else None,
        )
        created_count += 1

    log_audit_event(
        action='BULK_IMPORT_CUSTOMERS',
        target_model='Customer',
        target_id=str(shop.public_id),
        shop=shop,
        actor=user,
        after_state={'imported_count': created_count},
    )
    return created_count


def _validate_supplier_rows(*, shop, parsed_rows: list[tuple[int, dict[str, str]]], **kwargs) -> list[dict]:
    existing_names = {
        s.name.strip().lower()
        for s in Supplier.objects.filter(shop=shop, is_deleted=False)
    }
    seen_names: set[str] = set()
    results: list[dict] = []

    for row_num, raw in parsed_rows:
        errors: list[str] = []
        name = sanitize_imported_text(raw.get('name', ''), max_length=255)
        if not name:
            errors.append('Supplier name is required.')
        else:
            key = name.lower()
            if key in seen_names:
                errors.append(f"Duplicate supplier '{name}' found in this file.")
            elif key in existing_names:
                errors.append(f"Supplier '{name}' already exists in your shop.")
            seen_names.add(key)

        contact_person = sanitize_imported_text(raw.get('contact_person', ''), max_length=150)

        phone = ''
        try:
            phone = normalize_sri_lankan_phone(raw.get('phone', ''))
        except ValueError as exc:
            errors.append(str(exc))

        email = sanitize_imported_text(raw.get('email', ''), max_length=254)
        if email:
            try:
                _email_validator(email.lstrip("'"))
            except Exception:
                errors.append(f"Invalid email address '{email}'.")

        address = sanitize_imported_text(raw.get('address', ''), max_length=500)

        results.append({
            'row_number': row_num,
            'status': 'ERROR' if errors else 'OK',
            'message': ' '.join(errors) if errors else 'Ready to import.',
            'raw': raw,
            'clean': {
                'name': name,
                'contact_person': contact_person,
                'phone': phone,
                'email': email,
                'address': address,
            },
        })
    return results


def _commit_supplier_rows(*, shop, user, valid_rows: list[dict], **kwargs) -> int:
    created_count = 0
    for item in valid_rows:
        clean = item['clean']
        Supplier.objects.create(
            shop=shop,
            name=clean['name'],
            contact_person=clean['contact_person'],
            phone=clean['phone'],
            email=clean['email'],
            address=clean['address'],
        )
        created_count += 1

    log_audit_event(
        action='BULK_IMPORT_SUPPLIERS',
        target_model='Supplier',
        target_id=str(shop.public_id),
        shop=shop,
        actor=user,
        after_state={'imported_count': created_count},
    )
    return created_count


PRICE_LIST_ITEM_COLUMNS = [
    'price_list_name',
    'product_sku',
    'product_barcode',
    'product_name',
    'unit_name',
    'min_qty',
    'price',
]
PRICE_LIST_ITEM_ALIASES = {
    'price_list_name': 'price_list_name',
    'price_list': 'price_list_name',
    'pricelist': 'price_list_name',
    'list_name': 'price_list_name',
    'product_sku': 'product_sku',
    'sku': 'product_sku',
    'product_barcode': 'product_barcode',
    'barcode': 'product_barcode',
    'product_name': 'product_name',
    'product': 'product_name',
    'item_name': 'product_name',
    'unit_name': 'unit_name',
    'unit': 'unit_name',
    'min_qty': 'min_qty',
    'min_quantity': 'min_qty',
    'price': 'price',
    'selling_price': 'price',
    'unit_price': 'price',
}
PRICE_LIST_ITEM_SAMPLE_ROWS = [
    ['Wholesale Tier', 'SKU-001', '', 'Samba Rice 1kg', '', '1.000', '225.00'],
    ['Wholesale Tier', 'SKU-001', '', 'Samba Rice 1kg', '25kg Bag', '5.000', '5400.00'],
]


def _validate_price_list_item_rows(*, shop, parsed_rows: list[tuple[int, dict[str, str]]], **kwargs) -> list[dict]:
    lists_by_lower = {
        pl.name.strip().lower(): pl
        for pl in PriceList.objects.filter(shop=shop, is_active=True)
    }
    products = list(Product.objects.filter(shop=shop, is_deleted=False))
    by_barcode = {p.barcode: p for p in products if p.barcode}
    by_sku = {p.sku.strip().lower(): p for p in products if p.sku and p.sku.strip()}
    by_name = {p.name.strip().lower(): p for p in products if p.name}

    units_by_prod: dict[int, dict[str, ProductUnit]] = {}
    for u in ProductUnit.objects.filter(shop=shop, is_active=True):
        units_by_prod.setdefault(u.product_id, {})[u.name.strip().lower()] = u

    seen_keys: set[tuple[int, int, int | None, Decimal]] = set()
    results: list[dict] = []

    for row_num, raw in parsed_rows:
        errors: list[str] = []

        raw_pl = sanitize_imported_text(raw.get('price_list_name', ''), max_length=100)
        raw_sku = sanitize_imported_text(raw.get('product_sku', ''), max_length=64)
        raw_barcode = sanitize_imported_text(raw.get('product_barcode', ''), max_length=100)
        raw_name = sanitize_imported_text(raw.get('product_name', ''), max_length=255)
        raw_unit = sanitize_imported_text(raw.get('unit_name', ''), max_length=60)

        pl_obj = lists_by_lower.get(raw_pl.strip().lower()) if raw_pl else None
        if not raw_pl:
            errors.append('price_list_name is required.')
        elif pl_obj is None:
            errors.append(f"Price list '{raw_pl}' does not exist in your shop.")

        product_obj = None
        if raw_barcode:
            product_obj = by_barcode.get(raw_barcode.strip())
        if product_obj is None and raw_sku:
            product_obj = by_sku.get(raw_sku.strip().lower())
        if product_obj is None and raw_name:
            product_obj = by_name.get(raw_name.strip().lower())

        if product_obj is None:
            errors.append('Matching active product not found in your shop by barcode, SKU, or name.')

        unit_obj = None
        if product_obj is not None and raw_unit:
            cleaned_unit = raw_unit.strip().lower()
            base_sym = (product_obj.unit_of_measure or 'pcs').strip().lower()
            if cleaned_unit not in ('', 'base', base_sym):
                unit_obj = units_by_prod.get(product_obj.id, {}).get(cleaned_unit)
                if unit_obj is None:
                    errors.append(
                        f"Packaging unit '{raw_unit}' was not found on product '{product_obj.name}'."
                    )

        min_qty = Decimal('1.000')
        try:
            parsed_min = _parse_non_negative_decimal(
                raw.get('min_qty', ''),
                field_label='min_qty',
                required=False,
                default=Decimal('1.000'),
                places='0.001',
            )
            if parsed_min is None or parsed_min <= Decimal('0.000'):
                errors.append('min_qty must be greater than zero.')
            else:
                min_qty = parsed_min
        except ValueError as exc:
            errors.append(str(exc))

        price = Decimal('0.00')
        try:
            parsed_price = _parse_non_negative_decimal(
                raw.get('price', ''),
                field_label='price',
                required=True,
                places='0.01',
            )
            price = parsed_price if parsed_price is not None else Decimal('0.00')
        except ValueError as exc:
            errors.append(str(exc))

        if pl_obj is not None and product_obj is not None and not errors:
            dup_key = (pl_obj.id, product_obj.id, unit_obj.id if unit_obj else None, min_qty)
            if dup_key in seen_keys:
                errors.append('Duplicate (price_list, product, unit, min_qty) row inside upload.')
            seen_keys.add(dup_key)

        results.append({
            'row_number': row_num,
            'status': 'ERROR' if errors else 'OK',
            'message': ' '.join(errors) if errors else 'Ready to import.',
            'raw': raw,
            'clean': {
                'price_list_id': pl_obj.id if pl_obj else None,
                'price_list_name': pl_obj.name if pl_obj else raw_pl,
                'product_id': product_obj.id if product_obj else None,
                'product_name': product_obj.name if product_obj else raw_name,
                'unit_id': unit_obj.id if unit_obj else None,
                'unit_name': unit_obj.name if unit_obj else (product_obj.unit_of_measure if product_obj else ''),
                'min_qty': f'{min_qty:.3f}',
                'price': f'{price:.2f}',
            },
        })

    return results


def _commit_price_list_item_rows(*, shop, user, valid_rows: list[dict], **kwargs) -> int:
    imported_count = 0
    for item in valid_rows:
        clean = item['clean']
        min_qty = Decimal(clean['min_qty'])
        price = Decimal(clean['price'])
        unit_id = clean['unit_id']

        lookup = {
            'shop': shop,
            'price_list_id': clean['price_list_id'],
            'product_id': clean['product_id'],
            'min_qty': min_qty,
        }
        if unit_id is None:
            existing = PriceListItem.objects.filter(**lookup, unit__isnull=True).first()
        else:
            existing = PriceListItem.objects.filter(**lookup, unit_id=unit_id).first()

        if existing:
            existing.price = price
            existing.save(update_fields=['price', 'updated_at'])
        else:
            PriceListItem.objects.create(
                shop=shop,
                price_list_id=clean['price_list_id'],
                product_id=clean['product_id'],
                unit_id=unit_id,
                min_qty=min_qty,
                price=price,
            )
        imported_count += 1

    log_audit_event(
        action='BULK_IMPORT_PRICE_LIST_ITEMS',
        target_model='PriceListItem',
        target_id=str(shop.public_id),
        shop=shop,
        actor=user,
        after_state={'imported_count': imported_count},
    )
    return imported_count


IMPORT_MODULE_SPECS: dict[str, dict] = {
    'products': {
        'columns': PRODUCT_COLUMNS,
        'aliases': PRODUCT_ALIASES,
        'samples': PRODUCT_SAMPLE_ROWS,
        'filename_base': 'products_import_template',
        'sheet_title': 'Products',
        'allowed_roles': frozenset({'OWNER', 'MANAGER', 'INVENTORY_MANAGER'}),
        'validator': _validate_product_rows,
        'committer': _commit_product_rows,
    },
    'customers': {
        'columns': CUSTOMER_COLUMNS,
        'aliases': CUSTOMER_ALIASES,
        'samples': CUSTOMER_SAMPLE_ROWS,
        'filename_base': 'customers_import_template',
        'sheet_title': 'Customers',
        'allowed_roles': frozenset({'OWNER', 'MANAGER'}),
        'validator': _validate_customer_rows,
        'committer': _commit_customer_rows,
    },
    'suppliers': {
        'columns': SUPPLIER_COLUMNS,
        'aliases': SUPPLIER_ALIASES,
        'samples': SUPPLIER_SAMPLE_ROWS,
        'filename_base': 'suppliers_import_template',
        'sheet_title': 'Suppliers',
        'allowed_roles': frozenset({'OWNER', 'MANAGER'}),
        'validator': _validate_supplier_rows,
        'committer': _commit_supplier_rows,
    },
    'price_list_items': {
        'columns': PRICE_LIST_ITEM_COLUMNS,
        'aliases': PRICE_LIST_ITEM_ALIASES,
        'samples': PRICE_LIST_ITEM_SAMPLE_ROWS,
        'filename_base': 'price_list_items_import_template',
        'sheet_title': 'PriceListItems',
        'allowed_roles': frozenset({'OWNER', 'MANAGER'}),
        'validator': _validate_price_list_item_rows,
        'committer': _commit_price_list_item_rows,
    },
}


def _check_import_access(request, module_name: str):
    spec = IMPORT_MODULE_SPECS[module_name]
    user = request.user
    shop = getattr(user, 'shop', None)
    if not shop or not shop.is_active:
        raise PermissionDenied('Active shop membership required.')
    if getattr(user, 'role', None) not in spec['allowed_roles']:
        raise PermissionDenied(f"Your role is not authorized to bulk import {module_name}.")
    return spec, shop


def _serialize_row_summary(
    columns: list[str],
    row_results: list[dict],
    *,
    dry_run: bool,
    module_name: str,
    filename: str,
    imported_count: int = 0,
) -> dict:
    valid_count = sum(1 for r in row_results if r['status'] == 'OK')
    error_count = sum(1 for r in row_results if r['status'] == 'ERROR')
    public_rows = [
        {
            'row_number': r['row_number'],
            'status': r['status'],
            'message': r['message'],
            'data': r['clean'],
        }
        for r in row_results
    ]
    return {
        'dry_run': dry_run,
        'module': module_name,
        'file_name': filename,
        'total_rows': len(row_results),
        'valid_count': valid_count,
        'error_count': error_count,
        'imported_count': imported_count,
        'rows': public_rows,
        'error_report_csv': build_error_report_csv(columns, row_results),
    }


def make_import_views(module_name: str) -> tuple[type[APIView], type[APIView], type[APIView]]:
    """
    Factory creating TemplateDownloadView, ImportValidateView, and ImportCommitView
    for a given bulk-import module (`products`, `customers`, `suppliers`).
    """

    class _ImportTemplateView(APIView):
        permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange]
        throttle_scope = 'bulk_import'

        def get(self, request, *args, **kwargs):
            spec, _ = _check_import_access(request, module_name)
            file_format = request.query_params.get('file_format') or request.query_params.get('ext') or 'xlsx'
            return build_spreadsheet_response(
                filename_base=spec['filename_base'],
                file_format=file_format,
                columns=spec['columns'],
                sample_rows=spec['samples'],
                sheet_title=spec['sheet_title'],
            )

    class _ImportValidateView(APIView):
        permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, HasActiveSubscription]
        parser_classes = [MultiPartParser, FormParser]
        throttle_scope = 'bulk_import'

        def post(self, request, *args, **kwargs):
            spec, shop = _check_import_access(request, module_name)
            uploaded_file = request.FILES.get('file')
            unknown_category_policy = str(
                request.data.get('unknown_category_policy', 'create')
            ).strip().lower()
            if unknown_category_policy not in ('create', 'reject'):
                unknown_category_policy = 'create'
            unknown_unit_policy = str(
                request.data.get('unknown_unit_policy', 'create')
            ).strip().lower()
            if unknown_unit_policy not in ('create', 'reject'):
                unknown_unit_policy = 'create'

            _, parsed_rows = parse_spreadsheet_upload(uploaded_file, spec['aliases'])
            validator: Callable = spec['validator']
            row_results = validator(
                shop=shop,
                parsed_rows=parsed_rows,
                unknown_category_policy=unknown_category_policy,
                unknown_unit_policy=unknown_unit_policy,
            )
            payload = _serialize_row_summary(
                spec['columns'],
                row_results,
                dry_run=True,
                module_name=module_name,
                filename=getattr(uploaded_file, 'name', ''),
                imported_count=0,
            )
            return Response(payload, status=status.HTTP_200_OK)

    class _ImportCommitView(APIView):
        permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, HasActiveSubscription]
        parser_classes = [MultiPartParser, FormParser]
        throttle_scope = 'bulk_import'

        def post(self, request, *args, **kwargs):
            spec, shop = _check_import_access(request, module_name)
            uploaded_file = request.FILES.get('file')
            raw_skip = str(request.data.get('skip_invalid', 'false')).strip().lower()
            skip_invalid = raw_skip in ('true', '1', 'yes')
            unknown_category_policy = str(
                request.data.get('unknown_category_policy', 'create')
            ).strip().lower()
            if unknown_category_policy not in ('create', 'reject'):
                unknown_category_policy = 'create'
            unknown_unit_policy = str(
                request.data.get('unknown_unit_policy', 'create')
            ).strip().lower()
            if unknown_unit_policy not in ('create', 'reject'):
                unknown_unit_policy = 'create'

            _, parsed_rows = parse_spreadsheet_upload(uploaded_file, spec['aliases'])

            with transaction.atomic():
                row_results = spec['validator'](
                    shop=shop,
                    parsed_rows=parsed_rows,
                    unknown_category_policy=unknown_category_policy,
                    unknown_unit_policy=unknown_unit_policy,
                )
                valid_rows = [r for r in row_results if r['status'] == 'OK']
                error_rows = [r for r in row_results if r['status'] == 'ERROR']

                if error_rows and not skip_invalid:
                    payload = _serialize_row_summary(
                        spec['columns'],
                        row_results,
                        dry_run=False,
                        module_name=module_name,
                        filename=getattr(uploaded_file, 'name', ''),
                        imported_count=0,
                    )
                    payload['detail'] = (
                        f"{len(error_rows)} row(s) contain validation errors. "
                        "Fix them or enable skip_invalid=true."
                    )
                    return Response(payload, status=status.HTTP_400_BAD_REQUEST)

                if not valid_rows:
                    payload = _serialize_row_summary(
                        spec['columns'],
                        row_results,
                        dry_run=False,
                        module_name=module_name,
                        filename=getattr(uploaded_file, 'name', ''),
                        imported_count=0,
                    )
                    payload['detail'] = 'No valid rows found to import.'
                    return Response(payload, status=status.HTTP_400_BAD_REQUEST)

                imported_count = spec['committer'](
                    shop=shop,
                    user=request.user,
                    valid_rows=valid_rows,
                    unknown_category_policy=unknown_category_policy,
                )

            payload = _serialize_row_summary(
                spec['columns'],
                row_results,
                dry_run=False,
                module_name=module_name,
                filename=getattr(uploaded_file, 'name', ''),
                imported_count=imported_count,
            )
            return Response(payload, status=status.HTTP_201_CREATED)

    return (
        type(f'{module_name.title()}ImportTemplateView', (_ImportTemplateView,), {}),
        type(f'{module_name.title()}ImportValidateView', (_ImportValidateView,), {}),
        type(f'{module_name.title()}ImportCommitView', (_ImportCommitView,), {}),
    )
