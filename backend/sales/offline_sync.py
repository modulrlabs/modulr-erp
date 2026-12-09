import datetime
import hashlib
import hmac
import re
import uuid
from decimal import ROUND_HALF_UP, Decimal

from django.db import IntegrityError, transaction
from django.db.models import F, Prefetch
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, serializers, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from core.audit import log_audit_event
from core.models import PosDevice, ShopSettings, User
from core.pagination import StandardResultsSetPagination
from core.permissions import HasActiveSubscription, HasPermission, IsShopOwnerOrManager
from core.rbac import get_request_permissions
from inventory.models import Product, ProductBatch, StockMovement

from .models import Customer, Invoice, InvoiceItem, SalesReturn
from .pos_helpers import (
    compute_invoice_tax,
    generate_next_invoice_number,
    resolve_active_open_shift,
)

MAX_OFFLINE_SYNC_BATCH_SIZE = 50
CLOCK_SKEW_TOLERANCE_SECONDS = 72 * 3600
PRICE_MISMATCH_TOLERANCE = Decimal('0.05')

TAMPER_OR_POLICY_FLAGS = frozenset({
    'PRICE_MISMATCH',
    'HASH_CHAIN_BROKEN',
    'SEQUENCE_GAP',
    'CLOCK_SKEW',
    'CREDIT_LIMIT_EXCEEDED',
    'OFFLINE_CREDIT_DISABLED',
})


def format_utc_iso_ms(dt: datetime.datetime) -> str:
    """
    Format a timezone-aware datetime to JS Date.toISOString() millisecond format
    (`YYYY-MM-DDTHH:MM:SS.mmmZ`) for deterministic SHA-256 verification.
    """
    if timezone.is_naive(dt):
        dt = timezone.make_aware(dt, datetime.UTC)
    utc_dt = dt.astimezone(datetime.UTC)
    ms = utc_dt.microsecond // 1000
    return f"{utc_dt.strftime('%Y-%m-%dT%H:%M:%S')}.{ms:03d}Z"


def build_canonical_offline_payload(
    *,
    device_uuid: str,
    device_code: str,
    sequence_number: int,
    client_uuid: str,
    client_created_at_iso: str,
    payment_method: str,
    discount: Decimal,
    amount_paid: Decimal,
    client_total: Decimal,
    customer_id: int | None,
    items: list[dict],
) -> str:
    """
    Construct a deterministic canonical payload string matching the frontend
    Web Crypto SHA-256 input character-for-character.
    """
    sorted_items = sorted(items, key=lambda x: int(x['product_id']))
    formatted_items: list[str] = []
    for item in sorted_items:
        qty_str = str(Decimal(item['quantity']).quantize(Decimal('0.001')))
        raw_price = item['unit_price'] if item.get('unit_price') is not None else '0.00'
        price_str = f"{Decimal(raw_price).quantize(Decimal('0.01')):.2f}"
        formatted_items.append(f"{int(item['product_id'])}:{qty_str}:{price_str}")
    items_part = ','.join(formatted_items)
    customer_part = str(customer_id) if customer_id is not None else ''
    return '|'.join([
        'v1',
        str(device_uuid).lower(),
        device_code,
        str(int(sequence_number)),
        str(client_uuid).lower(),
        client_created_at_iso,
        payment_method,
        f"{Decimal(discount).quantize(Decimal('0.01')):.2f}",
        f"{Decimal(amount_paid).quantize(Decimal('0.01')):.2f}",
        f"{Decimal(client_total).quantize(Decimal('0.01')):.2f}",
        customer_part,
        items_part,
    ])


def compute_chained_bill_hash(prev_hash: str, canonical_payload: str) -> str:
    """
    Compute lowercase hex SHA-256(prev_hash + '|' + canonical_payload).
    """
    raw = f"{prev_hash or ''}|{canonical_payload}".encode()
    return hashlib.sha256(raw).hexdigest()


def _deduct_stock_allowing_negative(shop, product: Product, quantity: Decimal) -> bool:
    """
    Deduct stock on an already row-locked Product during offline sync.
    Never blocks checkout on stock exhaustion; returns True if stock dropped below 0.
    Consumes active FEFO ProductBatch quantities down to 0 when present.
    """
    product.stock_quantity -= quantity
    product.save(update_fields=['stock_quantity', 'updated_at'])

    active_batches = list(
        ProductBatch.objects.select_for_update()
        .filter(
            shop=shop,
            product=product,
            quantity_remaining__gt=Decimal('0.000'),
        )
        .order_by(F('expiry_date').asc(nulls_last=True), 'created_at', 'id')
    )
    remaining = quantity
    for batch in active_batches:
        if remaining <= Decimal('0.000'):
            break
        deduct = min(batch.quantity_remaining, remaining)
        batch.quantity_remaining -= deduct
        batch.save(update_fields=['quantity_remaining', 'updated_at'])
        remaining -= deduct

    return product.stock_quantity < Decimal('0.000')


class OfflineBillItemInputSerializer(serializers.Serializer):
    product_id = serializers.IntegerField(min_value=1, required=True)
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        min_value=Decimal('0.001'),
        required=True,
    )
    unit_price = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
        default=None,
    )


class OfflineBillInputSerializer(serializers.Serializer):
    client_uuid = serializers.UUIDField(required=True)
    device_uuid = serializers.UUIDField(required=False, allow_null=True, default=None)
    sequence_number = serializers.IntegerField(min_value=1, required=True)
    offline_bill_number = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        default='',
    )
    payload_hash = serializers.CharField(
        max_length=64,
        required=False,
        allow_blank=True,
        default='',
    )
    client_created_at = serializers.DateTimeField(required=True)
    payment_method = serializers.ChoiceField(
        choices=['CASH', 'CARD', 'CREDIT', 'MIXED', 'CHEQUE'],
        default='CASH',
    )
    discount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        default=Decimal('0.00'),
        min_value=Decimal('0.00'),
    )
    amount_paid = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        default=Decimal('0.00'),
        min_value=Decimal('0.00'),
    )
    client_reported_total = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
        default=None,
    )
    customer = serializers.IntegerField(required=False, allow_null=True, default=None)
    customer_id = serializers.IntegerField(required=False, allow_null=True, default=None)
    customer_phone = serializers.CharField(
        max_length=20,
        required=False,
        allow_blank=True,
        default='',
    )
    shift_id = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        default=None,
    )
    notes = serializers.CharField(required=False, allow_blank=True, default='')
    items = OfflineBillItemInputSerializer(many=True, allow_empty=False)


class OfflineBatchResolveSerializer(serializers.Serializer):
    notes = serializers.CharField(required=False, allow_blank=True, default='')


class OfflineSyncView(APIView):
    """
    Attack-Resistant Batch Offline POS Synchronization Endpoint:
    POST /api/sales/offline-sync/
    """
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    required_permission = 'sales.pos_checkout'
    throttle_scope = 'offline_sync'

    def post(self, request):
        user = request.user
        shop = user.shop
        shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()
        if not shop_settings or not shop_settings.offline_mode_enabled:
            raise PermissionDenied('Offline POS mode is disabled for this shop.')

        raw_bills = request.data.get('bills')
        if not isinstance(raw_bills, list) or len(raw_bills) == 0:
            raise ValidationError({'bills': 'Provide a non-empty list of offline bills to sync.'})
        if len(raw_bills) > MAX_OFFLINE_SYNC_BATCH_SIZE:
            raise ValidationError({
                'bills': f'Batch size exceeds maximum limit of {MAX_OFFLINE_SYNC_BATCH_SIZE} bills.'
            })

        batch_device_uuid = request.data.get('device_uuid')

        # Pre-validate batch device references cleanly (block revoked devices before processing)
        referenced_device_uuids: set[uuid.UUID] = set()
        if batch_device_uuid:
            try:
                referenced_device_uuids.add(uuid.UUID(str(batch_device_uuid)))
            except ValueError as err:
                raise ValidationError({'device_uuid': 'Invalid device_uuid format.'}) from err

        for bill in raw_bills:
            if isinstance(bill, dict) and bill.get('device_uuid'):
                try:
                    referenced_device_uuids.add(uuid.UUID(str(bill['device_uuid'])))
                except ValueError:
                    pass

        if not referenced_device_uuids:
            raise ValidationError({'device_uuid': 'A registered POS device_uuid is required.'})

        shop_devices = {
            dev.client_device_uuid: dev
            for dev in PosDevice.objects.filter(
                shop=shop,
                client_device_uuid__in=list(referenced_device_uuids),
            )
        }

        for req_uuid in referenced_device_uuids:
            dev = shop_devices.get(req_uuid)
            if dev is None:
                raise ValidationError({'device_uuid': 'Registered POS device not found for this shop.'})
            if not dev.is_active:
                return Response(
                    {
                        'detail': 'POS device has been revoked by an Owner or Manager.',
                        'code': 'DEVICE_REVOKED',
                    },
                    status=status.HTTP_403_FORBIDDEN,
                )

        # Sort bills deterministically by (device_uuid, sequence_number)
        def _sort_key(item):
            if not isinstance(item, dict):
                return ('', 0)
            dev_str = str(item.get('device_uuid') or batch_device_uuid or '')
            try:
                seq = int(item.get('sequence_number') or 0)
            except (TypeError, ValueError):
                seq = 0
            return (dev_str, seq)

        sorted_bills = sorted(raw_bills, key=_sort_key)
        user_perms = get_request_permissions(request)

        results: list[dict] = []
        summary = {
            'total': len(sorted_bills),
            'synced': 0,
            'duplicate': 0,
            'flagged': 0,
            'pending_review': 0,
            'stock_conflict': 0,
            'rejected': 0,
        }

        for raw_bill in sorted_bills:
            bill_res = self._process_single_bill(
                raw_bill=raw_bill,
                batch_device_uuid=batch_device_uuid,
                shop=shop,
                shop_settings=shop_settings,
                cashier=user,
                user_perms=user_perms,
            )
            results.append(bill_res)
            res_status = bill_res['status']
            if res_status == 'OK':
                summary['synced'] += 1
            elif res_status == 'DUPLICATE':
                summary['duplicate'] += 1
            elif res_status == 'FLAGGED':
                summary['flagged'] += 1
            elif res_status == 'PENDING_REVIEW':
                summary['pending_review'] += 1
            elif res_status == 'STOCK_CONFLICT':
                summary['stock_conflict'] += 1
            else:
                summary['rejected'] += 1

        return Response({'summary': summary, 'results': results}, status=status.HTTP_200_OK)

    def _process_single_bill(
        self,
        *,
        raw_bill,
        batch_device_uuid,
        shop,
        shop_settings: ShopSettings,
        cashier: User,
        user_perms: frozenset[str],
    ) -> dict:
        if not isinstance(raw_bill, dict):
            return {
                'client_uuid': None,
                'status': 'REJECTED',
                'detail': 'Invalid bill payload object.',
            }

        client_uuid_raw = raw_bill.get('client_uuid')
        serializer = OfflineBillInputSerializer(data=raw_bill)
        if not serializer.is_valid():
            return {
                'client_uuid': str(client_uuid_raw) if client_uuid_raw else None,
                'status': 'REJECTED',
                'detail': 'Malformed offline bill payload.',
                'errors': serializer.errors,
            }

        data = serializer.validated_data
        client_uuid = data['client_uuid']
        resolved_device_uuid = data.get('device_uuid') or (
            uuid.UUID(str(batch_device_uuid)) if batch_device_uuid else None
        )
        if not resolved_device_uuid:
            return {
                'client_uuid': str(client_uuid),
                'status': 'REJECTED',
                'detail': 'Missing device_uuid for bill.',
            }

        try:
            with transaction.atomic():
                # 1. Idempotent Replay Check
                existing = Invoice.objects.filter(shop=shop, client_uuid=client_uuid).first()
                if existing:
                    return {
                        'client_uuid': str(client_uuid),
                        'status': 'DUPLICATE',
                        'public_id': str(existing.public_id),
                        'invoice_number': existing.invoice_number,
                        'offline_bill_number': existing.offline_bill_number,
                        'sync_review_status': existing.sync_review_status,
                        'sync_flags': existing.sync_flags,
                    }

                # 2. Lock Device & Re-Verify Active State
                device_locked = (
                    PosDevice.objects.select_for_update()
                    .filter(shop=shop, client_device_uuid=resolved_device_uuid)
                    .first()
                )
                if not device_locked or not device_locked.is_active:
                    return {
                        'client_uuid': str(client_uuid),
                        'status': 'REJECTED',
                        'detail': 'POS device is missing or revoked.',
                    }

                flags: list[str] = []
                flag_details: list[str] = []
                server_now = timezone.now()

                sequence_number = data['sequence_number']
                client_created_at = data['client_created_at']
                raw_payment_method = data['payment_method']
                client_discount = data['discount']
                client_amount_paid = data['amount_paid']
                client_reported_total = data['client_reported_total']
                payload_hash = (data.get('payload_hash') or '').strip().lower()
                items_data = data['items']

                raw_customer_id = data.get('customer_id') or data.get('customer')
                customer = None
                if raw_customer_id is not None:
                    customer = (
                        Customer.objects.select_for_update()
                        .filter(id=raw_customer_id, shop=shop, is_deleted=False)
                        .first()
                    )
                    if customer is None:
                        return {
                            'client_uuid': str(client_uuid),
                            'status': 'REJECTED',
                            'detail': 'Selected customer does not belong to your shop.',
                        }

                # 3. Validate Products & Lock Inventory Rows
                qty_by_product: dict[int, Decimal] = {}
                for item in items_data:
                    pid = item['product_id']
                    qty_by_product[pid] = qty_by_product.get(pid, Decimal('0.000')) + item['quantity']

                unique_pids = list(qty_by_product.keys())
                products = list(
                    Product.objects.select_for_update()
                    .filter(id__in=unique_pids, shop=shop, is_deleted=False)
                )
                if len(products) != len(unique_pids):
                    return {
                        'client_uuid': str(client_uuid),
                        'status': 'REJECTED',
                        'detail': 'One or more products were not found in your shop.',
                    }
                product_map = {p.id: p for p in products}

                # 4. Quarantine Check: Offline Grant Expiration / Unauthorized Discount
                if (
                    device_locked.offline_grant_expires_at is None
                    or client_created_at > device_locked.offline_grant_expires_at
                ):
                    flags.append('REVOKED_OR_EXPIRED_GRANT')
                    flag_details.append(
                        'Offline bill timestamp falls outside the authorized 72-hour offline grant.'
                    )

                # 5. Clock Skew Check (> 72h drift between client_created_at and server_now)
                skew_seconds = abs((server_now - client_created_at).total_seconds())
                if skew_seconds > CLOCK_SKEW_TOLERANCE_SECONDS:
                    flags.append('CLOCK_SKEW')
                    flag_details.append(
                        f'Device clock skew of {round(skew_seconds / 3600, 1)}h exceeds 72h tolerance; '
                        'booked under server timestamp.'
                    )

                # 6. Monotonic Sequence Gap & SHA-256 Hash Chain Verification
                expected_seq = device_locked.last_sequence_number + 1
                if sequence_number != expected_seq:
                    flags.append('SEQUENCE_GAP')
                    gap_msg = (
                        f'Expected sequence #{expected_seq} on {device_locked.device_code}, '
                        f'but received #{sequence_number}.'
                    )
                    flag_details.append(gap_msg)
                    log_audit_event(
                        action='OFFLINE_SEQUENCE_GAP',
                        target_model='PosDevice',
                        target_id=str(device_locked.public_id),
                        shop=shop,
                        actor=cashier,
                        after_state={
                            'device_code': device_locked.device_code,
                            'expected_seq': expected_seq,
                            'received_seq': sequence_number,
                            'client_uuid': str(client_uuid),
                        },
                    )

                canonical_str = build_canonical_offline_payload(
                    device_uuid=str(resolved_device_uuid),
                    device_code=device_locked.device_code,
                    sequence_number=sequence_number,
                    client_uuid=str(client_uuid),
                    client_created_at_iso=format_utc_iso_ms(client_created_at),
                    payment_method=raw_payment_method,
                    discount=client_discount,
                    amount_paid=client_amount_paid,
                    client_total=(
                        client_reported_total
                        if client_reported_total is not None
                        else Decimal('0.00')
                    ),
                    customer_id=customer.id if customer else None,
                    items=items_data,
                )
                expected_hash = compute_chained_bill_hash(
                    device_locked.last_bill_hash,
                    canonical_str,
                )
                if not payload_hash or not hmac.compare_digest(payload_hash, expected_hash):
                    flags.append('HASH_CHAIN_BROKEN')
                    flag_details.append(
                        f'SHA-256 chain mismatch on {device_locked.device_code} '
                        f'(seq #{sequence_number}).'
                    )

                device_locked.last_sequence_number = max(
                    device_locked.last_sequence_number,
                    sequence_number,
                )
                device_locked.last_bill_hash = payload_hash or expected_hash
                device_locked.save(
                    update_fields=['last_sequence_number', 'last_bill_hash', 'last_seen_at', 'updated_at']
                )

                # 7. Server-Side Authoritative Price, Discount & Tax Recalculation
                subtotal = Decimal('0.00')
                line_items_prepared = []
                for product_id, qty in qty_by_product.items():
                    product = product_map[product_id]
                    went_negative = _deduct_stock_allowing_negative(shop, product, qty)
                    if went_negative:
                        flags.append('STOCK_CONFLICT')
                        flag_details.append(
                            f"'{product.name}' went negative ({product.stock_quantity}) during offline sale."
                        )

                    line_total = (product.selling_price * qty).quantize(
                        Decimal('0.01'),
                        rounding=ROUND_HALF_UP,
                    )
                    subtotal += line_total
                    line_items_prepared.append({
                        'product': product,
                        'quantity': qty,
                        'unit_price': product.selling_price,
                        'cost_price_at_sale': product.cost_price,
                        'line_total': line_total,
                    })

                effective_discount = min(client_discount, subtotal)
                if effective_discount > Decimal('0.00') and 'sales.apply_discount' not in user_perms:
                    flags.append('REVOKED_OR_EXPIRED_GRANT')
                    flag_details.append('Cashier lacked discount permission; server reset discount to 0.00.')
                    effective_discount = Decimal('0.00')
                elif cashier.role == User.Role.CASHIER and effective_discount > Decimal('0.00'):
                    max_allowed_discount = (
                        subtotal * shop_settings.cashier_max_discount_pct / Decimal('100.00')
                    ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                    if effective_discount > max_allowed_discount:
                        flags.append('PRICE_MISMATCH')
                        flag_details.append(
                            f'Discount Rs. {effective_discount:.2f} exceeded cap Rs. {max_allowed_discount:.2f}.'
                        )
                        effective_discount = max_allowed_discount

                taxable_base = max(Decimal('0.00'), subtotal - effective_discount)
                tax_mode, tax_rate_pct, tax_label, tax_amount, server_total = compute_invoice_tax(
                    shop_settings,
                    taxable_base,
                )

                if (
                    client_reported_total is not None
                    and abs(client_reported_total - server_total) > PRICE_MISMATCH_TOLERANCE
                ):
                    flags.append('PRICE_MISMATCH')
                    flag_details.append(
                        f'Client total Rs. {client_reported_total:.2f} differs from '
                        f'server total Rs. {server_total:.2f}.'
                    )

                # 8. Payment, Credit & PD Cheque Settlement Rules
                saved_payment_method = (
                    Invoice.PaymentMethod.CREDIT
                    if raw_payment_method == 'CHEQUE'
                    else raw_payment_method
                )
                amount_paid = client_amount_paid
                if (
                    raw_payment_method in (Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.CARD)
                    and amount_paid == Decimal('0.00')
                    and server_total > Decimal('0.00')
                    and client_reported_total is None
                ):
                    amount_paid = server_total

                credit_amount = max(Decimal('0.00'), server_total - amount_paid)
                is_credit_sale = raw_payment_method in ('CREDIT', 'CHEQUE') or credit_amount > Decimal('0.00')

                if is_credit_sale:
                    if not shop.enable_credit_module or not shop_settings.allow_offline_credit_sales:
                        flags.append('OFFLINE_CREDIT_DISABLED')
                        flag_details.append(
                            f'Offline {raw_payment_method} sale submitted while offline credit sales are disabled.'
                        )
                    if customer is None:
                        flags.append('OFFLINE_CREDIT_DISABLED')
                        flag_details.append('Offline unpaid balance occurred without a linked customer.')
                    else:
                        if (
                            customer.credit_limit is not None
                            and (customer.total_credit_balance + credit_amount) > customer.credit_limit
                        ):
                            flags.append('CREDIT_LIMIT_EXCEEDED')
                            flag_details.append(
                                f'Customer {customer.name} balance '
                                f'Rs. {customer.total_credit_balance + credit_amount:.2f} '
                                f'exceeds limit Rs. {customer.credit_limit:.2f}.'
                            )
                        customer.total_credit_balance += credit_amount
                        customer.save(update_fields=['total_credit_balance', 'updated_at'])

                dedup_flags = list(dict.fromkeys(flags))
                if any(f in TAMPER_OR_POLICY_FLAGS for f in dedup_flags):
                    review_status = Invoice.SyncReviewStatus.FLAGGED
                elif 'REVOKED_OR_EXPIRED_GRANT' in dedup_flags:
                    review_status = Invoice.SyncReviewStatus.PENDING_REVIEW
                elif 'STOCK_CONFLICT' in dedup_flags:
                    review_status = Invoice.SyncReviewStatus.STOCK_CONFLICT
                else:
                    review_status = Invoice.SyncReviewStatus.NONE

                shift = resolve_active_open_shift(
                    shop=shop,
                    user=cashier,
                    raw_shift_id=(data.get('shift_id') or '').strip() or None,
                    required=False,
                )

                customer_phone = re.sub(r'[\s\-()]', '', (data.get('customer_phone') or '').strip()).lstrip('+')[:20]
                if not customer_phone and customer and customer.phone:
                    customer_phone = re.sub(r'[\s\-()]', '', customer.phone.strip()).lstrip('+')[:20]

                offline_bill_no = (
                    (data.get('offline_bill_number') or '').strip()
                    or f"{device_locked.device_code}-{sequence_number:06d}"
                )
                notes = (data.get('notes') or '').strip()
                if raw_payment_method == 'CHEQUE':
                    notes = f"[Offline Payment: CHEQUE] {notes}".strip()

                invoice_number = generate_next_invoice_number(shop)
                invoice = Invoice.objects.create(
                    shop=shop,
                    invoice_number=invoice_number,
                    customer=customer,
                    customer_phone=customer_phone,
                    cashier=cashier,
                    shift=shift,
                    subtotal=subtotal,
                    discount=effective_discount,
                    tax_mode=tax_mode,
                    tax_rate_pct=tax_rate_pct,
                    tax_label=tax_label,
                    tax_amount=tax_amount,
                    total_amount=server_total,
                    payment_method=saved_payment_method,
                    amount_paid=amount_paid,
                    credit_amount=credit_amount,
                    notes=notes,
                    idempotency_key=str(client_uuid),
                    client_uuid=client_uuid,
                    is_offline_synced=True,
                    offline_device=device_locked,
                    offline_sequence_no=sequence_number,
                    offline_bill_number=offline_bill_no,
                    offline_payload_hash=payload_hash or expected_hash,
                    client_created_at=client_created_at,
                    sync_review_status=review_status,
                    sync_flags=dedup_flags,
                    sync_flag_details='\n'.join(flag_details),
                )

                for line in line_items_prepared:
                    InvoiceItem.objects.create(
                        shop=shop,
                        invoice=invoice,
                        product=line['product'],
                        quantity=line['quantity'],
                        unit_price=line['unit_price'],
                        cost_price_at_sale=line['cost_price_at_sale'],
                        line_total=line['line_total'],
                    )
                    StockMovement.objects.create(
                        shop=shop,
                        product=line['product'],
                        movement_type=StockMovement.MovementType.SALE,
                        quantity_change=-line['quantity'],
                        balance_after=line['product'].stock_quantity,
                        reference_type='Invoice',
                        reference_id=str(invoice.public_id),
                        notes=f"Offline synced bill {offline_bill_no} -> {invoice.invoice_number}",
                        performed_by=cashier,
                    )

                log_audit_event(
                    action='OFFLINE_INVOICE_SYNCED',
                    target_model='Invoice',
                    target_id=str(invoice.public_id),
                    shop=shop,
                    actor=cashier,
                    after_state={
                        'invoice_number': invoice.invoice_number,
                        'offline_bill_number': offline_bill_no,
                        'device_code': device_locked.device_code,
                        'sequence_number': sequence_number,
                        'total_amount': invoice.total_amount,
                        'sync_review_status': review_status,
                        'sync_flags': dedup_flags,
                    },
                )

                resp_status = 'OK' if review_status == Invoice.SyncReviewStatus.NONE else review_status
                return {
                    'client_uuid': str(client_uuid),
                    'status': resp_status,
                    'public_id': str(invoice.public_id),
                    'invoice_number': invoice.invoice_number,
                    'offline_bill_number': offline_bill_no,
                    'total_amount': f'{invoice.total_amount:.2f}',
                    'sync_review_status': review_status,
                    'sync_flags': dedup_flags,
                    'sync_flag_details': invoice.sync_flag_details,
                }
        except IntegrityError:
            existing = Invoice.objects.filter(shop=shop, client_uuid=client_uuid).first()
            if existing:
                return {
                    'client_uuid': str(client_uuid),
                    'status': 'DUPLICATE',
                    'public_id': str(existing.public_id),
                    'invoice_number': existing.invoice_number,
                    'offline_bill_number': existing.offline_bill_number,
                    'sync_review_status': existing.sync_review_status,
                    'sync_flags': existing.sync_flags,
                }
            raise


class OfflineSyncReviewQueueView(APIView):
    """
    Lists all offline invoices requiring Owner/Manager reconciliation:
    GET /api/sales/offline-sync/review-queue/
    """
    permission_classes = [permissions.IsAuthenticated, IsShopOwnerOrManager]

    def get(self, request):
        from .serializers import InvoiceSerializer

        review_status_param = (request.query_params.get('status') or '').strip().upper()
        valid_statuses = {
            Invoice.SyncReviewStatus.PENDING_REVIEW,
            Invoice.SyncReviewStatus.FLAGGED,
            Invoice.SyncReviewStatus.STOCK_CONFLICT,
            Invoice.SyncReviewStatus.RESOLVED,
        }
        qs = (
            Invoice.objects.filter(
                shop=request.user.shop,
                is_offline_synced=True,
            )
            .select_related(
                'shop',
                'customer',
                'cashier',
                'shift',
                'offline_device',
                'sync_resolved_by',
                'voided_by',
            )
            .prefetch_related(
                'items__product',
                Prefetch(
                    'returns',
                    queryset=SalesReturn.objects.select_related(
                        'invoice',
                        'shift',
                        'exchange_invoice',
                        'processed_by',
                        'approved_by',
                    ).prefetch_related('items__product'),
                ),
            )
            .order_by('-created_at')
        )
        if review_status_param in valid_statuses:
            qs = qs.filter(sync_review_status=review_status_param)
        else:
            qs = qs.filter(
                sync_review_status__in=[
                    Invoice.SyncReviewStatus.PENDING_REVIEW,
                    Invoice.SyncReviewStatus.FLAGGED,
                    Invoice.SyncReviewStatus.STOCK_CONFLICT,
                ]
            )

        paginator = StandardResultsSetPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        serializer = InvoiceSerializer(page, many=True, context={'request': request})
        return paginator.get_paginated_response(serializer.data)


class OfflineSyncResolveView(APIView):
    """
    Marks a flagged/conflicted offline invoice as RESOLVED by an Owner/Manager:
    POST /api/sales/offline-sync/{public_id}/resolve/
    """
    permission_classes = [permissions.IsAuthenticated, IsShopOwnerOrManager, HasActiveSubscription]

    def post(self, request, public_id):
        from .serializers import InvoiceSerializer

        serializer = OfflineBatchResolveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        notes = (serializer.validated_data.get('notes') or '').strip()

        shop = request.user.shop
        with transaction.atomic():
            invoice = get_object_or_404(
                Invoice.objects.select_for_update(),
                public_id=public_id,
                shop=shop,
                is_offline_synced=True,
            )
            before_status = invoice.sync_review_status
            invoice.sync_review_status = Invoice.SyncReviewStatus.RESOLVED
            invoice.sync_resolved_by = request.user
            invoice.sync_resolved_at = timezone.now()
            invoice.sync_resolution_notes = notes
            invoice.save(
                update_fields=[
                    'sync_review_status',
                    'sync_resolved_by',
                    'sync_resolved_at',
                    'sync_resolution_notes',
                    'updated_at',
                ]
            )

            log_audit_event(
                action='OFFLINE_SYNC_RESOLVED',
                target_model='Invoice',
                target_id=str(invoice.public_id),
                shop=shop,
                actor=request.user,
                before_state={'sync_review_status': before_status, 'sync_flags': invoice.sync_flags},
                after_state={
                    'sync_review_status': Invoice.SyncReviewStatus.RESOLVED,
                    'resolution_notes': notes,
                },
            )

        return Response(
            InvoiceSerializer(invoice, context={'request': request}).data,
            status=status.HTTP_200_OK,
        )
