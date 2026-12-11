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
from inventory.models import Product, ProductBatch, ProductUnit, StockMovement

from .models import Customer, Invoice, InvoiceItem, PriceList, PriceListItem, SalesReturn
from .pos_helpers import (
    compute_invoice_tax,
    generate_next_invoice_number,
    resolve_active_open_shift,
)
from .pricing_service import (
    check_qr_reference_reused_48h,
    evaluate_below_cost_lines,
    resolve_explicit_price_list,
    resolve_line_price,
    resolve_line_unit_and_qty,
    resolve_payment_splits_and_qr,
)

MAX_OFFLINE_SYNC_BATCH_SIZE = 50
CLOCK_SKEW_TOLERANCE_SECONDS = 72 * 3600
PRICE_MISMATCH_TOLERANCE = Decimal('0.05')
OFFLINE_BILL_PAYLOAD_VERSION = 2

TAMPER_OR_POLICY_FLAGS = frozenset({
    'PRICE_MISMATCH',
    'HASH_CHAIN_BROKEN',
    'SEQUENCE_GAP',
    'CLOCK_SKEW',
    'QR_REFERENCE_REUSED',
    'QR_REFERENCE_MISSING',
    'BELOW_COST_SALE',
})

CREDIT_HOLD_FLAGS = frozenset({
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
    payload_version: int = 1,
    price_list_id: str | int | None = None,
    payment_reference: str = '',
    qr_provider: str = '',
    split_payments: dict | None = None,
) -> str:
    """
    Construct a deterministic canonical payload string matching the frontend
    Web Crypto SHA-256 input character-for-character.
    Supports both v1 (legacy) and v2 (units + price list + QR + splits).
    """
    if int(payload_version) >= 2:
        sorted_items = sorted(
            items,
            key=lambda x: (
                int(x['product_id']),
                str(x.get('unit_id') or x.get('unit') or ''),
            ),
        )
        formatted_items: list[str] = []
        for item in sorted_items:
            unit_part = str(item.get('unit_id') or item.get('unit') or '').strip()
            qty_str = str(Decimal(item['quantity']).quantize(Decimal('0.001')))
            raw_price = item['unit_price'] if item.get('unit_price') is not None else '0.00'
            price_str = f"{Decimal(raw_price).quantize(Decimal('0.01')):.2f}"
            formatted_items.append(
                f"{int(item['product_id'])}:{unit_part}:{qty_str}:{price_str}"
            )
        items_part = ','.join(formatted_items)
        customer_part = str(customer_id) if customer_id is not None else ''
        price_list_part = str(price_list_id).strip() if price_list_id is not None else ''
        pay_ref_part = (payment_reference or '').strip()
        qr_prov_part = (qr_provider or '').strip().upper()
        sp = split_payments if isinstance(split_payments, dict) else {}
        split_part = ':'.join([
            f"{Decimal(str(sp.get('cash') or '0.00')).quantize(Decimal('0.01')):.2f}",
            f"{Decimal(str(sp.get('card') or '0.00')).quantize(Decimal('0.01')):.2f}",
            f"{Decimal(str(sp.get('qr') or '0.00')).quantize(Decimal('0.01')):.2f}",
        ])
        return '|'.join([
            'v2',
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
            price_list_part,
            pay_ref_part,
            qr_prov_part,
            split_part,
            items_part,
        ])

    sorted_items = sorted(items, key=lambda x: int(x['product_id']))
    formatted_items = []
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
    unit_id = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    unit = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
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
    payload_version = serializers.IntegerField(required=False, default=1, min_value=1, max_value=2)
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
        choices=['CASH', 'CARD', 'QR', 'CREDIT', 'MIXED', 'CHEQUE'],
        default='CASH',
    )
    payment_reference = serializers.CharField(max_length=40, required=False, allow_blank=True, default='')
    qr_provider = serializers.CharField(max_length=16, required=False, allow_blank=True, default='')
    confirmed_by_cashier = serializers.BooleanField(required=False, default=True)
    price_list_id = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    split_payments = serializers.DictField(
        child=serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal('0.00')),
        required=False,
        allow_null=True,
        default=None,
    )
    cash_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True, default=None, min_value=Decimal('0.00')
    )
    card_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True, default=None, min_value=Decimal('0.00')
    )
    qr_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True, default=None, min_value=Decimal('0.00')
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
    action = serializers.ChoiceField(
        choices=Invoice.OfflineCreditAction.choices,
        required=False,
        allow_blank=True,
        default='',
    )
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
                unique_pids = list({item['product_id'] for item in items_data})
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

                split_payments = data.get('split_payments')
                if split_payments is None and any(
                    data.get(k) is not None for k in ('cash_amount', 'card_amount', 'qr_amount')
                ):
                    split_payments = {
                        'cash': data.get('cash_amount'),
                        'card': data.get('card_amount'),
                        'qr': data.get('qr_amount'),
                    }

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

                payload_version = int(data.get('payload_version') or 1)
                raw_price_list_id = data.get('price_list_id')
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
                    payload_version=payload_version,
                    price_list_id=raw_price_list_id,
                    payment_reference=data.get('payment_reference', ''),
                    qr_provider=data.get('qr_provider', ''),
                    split_payments=split_payments,
                )
                expected_hash = compute_chained_bill_hash(
                    device_locked.last_bill_hash,
                    canonical_str,
                )
                auto_locked_now = False
                if not payload_hash or not hmac.compare_digest(payload_hash, expected_hash):
                    flags.append('HASH_CHAIN_BROKEN')
                    flag_details.append(
                        f'SHA-256 chain mismatch on {device_locked.device_code} '
                        f'(seq #{sequence_number}).'
                    )
                    device_locked.broken_chain_count += 1
                    lock_threshold = getattr(shop_settings, 'lock_device_after_broken_chain', 2) or 2
                    if device_locked.broken_chain_count >= lock_threshold and device_locked.is_active:
                        device_locked.is_active = False
                        device_locked.revoked_at = server_now
                        auto_locked_now = True
                        flag_details.append(
                            f'SECURITY ALERT: {device_locked.device_code} auto-locked after '
                            f'{device_locked.broken_chain_count} broken hash-chain event(s).'
                        )

                device_locked.last_sequence_number = max(
                    device_locked.last_sequence_number,
                    sequence_number,
                )
                # Never adopt an untrusted client-supplied hash as the chain head.
                device_locked.last_bill_hash = expected_hash
                device_locked.save(
                    update_fields=[
                        'last_sequence_number',
                        'last_bill_hash',
                        'broken_chain_count',
                        'is_active',
                        'revoked_at',
                        'last_seen_at',
                        'updated_at',
                    ]
                )
                if auto_locked_now:
                    log_audit_event(
                        action='POS_DEVICE_AUTO_LOCKED',
                        target_model='PosDevice',
                        target_id=str(device_locked.public_id),
                        shop=shop,
                        actor=cashier,
                        after_state={
                            'device_code': device_locked.device_code,
                            'broken_chain_count': device_locked.broken_chain_count,
                            'threshold': lock_threshold,
                            'sequence_number': sequence_number,
                        },
                    )

                # Resolve optional explicit price list safely (cashier cannot pick non-default without approval)
                authorized_price_list = None
                if raw_price_list_id is not None and str(raw_price_list_id).strip():
                    try:
                        candidate_pl, _ = resolve_explicit_price_list(
                            shop=shop,
                            actor=cashier,
                            raw_price_list_ref=raw_price_list_id,
                            shop_settings=shop_settings,
                            strict_role=False,
                        )
                        if candidate_pl is not None:
                            if (
                                not candidate_pl.is_default
                                and cashier.role not in (User.Role.OWNER, User.Role.MANAGER)
                            ):
                                flags.append('PRICE_MISMATCH')
                                flag_details.append(
                                    f"Cashier '{cashier.username}' selected non-default price list "
                                    f"'{candidate_pl.name}' offline; ignored by server."
                                )
                            else:
                                authorized_price_list = candidate_pl
                    except ValidationError as exc:
                        flags.append('PRICE_MISMATCH')
                        flag_details.append(f'Invalid offline price list reference: {exc.detail}')

                # 7. Server-Side Unit Conversion, Authoritative Pricing, Discount & Tax Recalculation
                subtotal = Decimal('0.00')
                base_qty_by_product: dict[int, Decimal] = {}
                line_items_prepared = []
                matched_price_lists: list[PriceList] = []

                try:
                    for item in items_data:
                        product = product_map[item['product_id']]
                        unit_info = resolve_line_unit_and_qty(
                            shop,
                            product,
                            raw_unit_ref=item.get('unit_id') or item.get('unit'),
                            qty=item['quantity'],
                        )
                        unit = unit_info['unit']
                        qty_in_unit = unit_info['qty_in_unit']
                        base_qty = unit_info['base_qty']
                        base_qty_by_product[product.id] = (
                            base_qty_by_product.get(product.id, Decimal('0.000')) + base_qty
                        )

                        price_res = resolve_line_price(
                            shop,
                            product,
                            unit,
                            qty_in_unit,
                            customer,
                            explicit_price_list=authorized_price_list,
                        )
                        server_unit_price = price_res['unit_price']
                        if price_res['price_list'] is not None:
                            matched_price_lists.append(price_res['price_list'])

                        client_unit_price = item.get('unit_price')
                        if (
                            client_unit_price is not None
                            and abs(Decimal(client_unit_price) - server_unit_price) > Decimal('0.01')
                        ):
                            flags.append('PRICE_MISMATCH')
                            flag_details.append(
                                f"Client unit price Rs. {client_unit_price:.2f} for '{product.name}' "
                                f"differs from server Rs. {server_unit_price:.2f}."
                            )

                        line_total = (qty_in_unit * server_unit_price).quantize(
                            Decimal('0.01'),
                            rounding=ROUND_HALF_UP,
                        )
                        subtotal += line_total
                        line_items_prepared.append({
                            'product': product,
                            'unit': unit,
                            'unit_name_snapshot': unit_info['unit_name'],
                            'unit_factor_snapshot': unit_info['factor'],
                            'qty_in_unit': qty_in_unit,
                            'quantity': base_qty,
                            'base_qty': base_qty,
                            'unit_price': server_unit_price,
                            'cost_price_at_sale': product.cost_price,
                            'line_total': line_total,
                        })
                except ValidationError as exc:
                    return {
                        'client_uuid': str(client_uuid),
                        'status': 'REJECTED',
                        'detail': 'Invalid packaging unit or integer-base quantity conversion.',
                        'errors': exc.detail,
                    }

                for product_id, total_base_qty in base_qty_by_product.items():
                    product = product_map[product_id]
                    went_negative = _deduct_stock_allowing_negative(shop, product, total_base_qty)
                    if went_negative:
                        flags.append('STOCK_CONFLICT')
                        flag_details.append(
                            f"'{product.name}' went negative ({product.stock_quantity}) during offline sale."
                        )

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

                below_cost_policy = (
                    shop_settings.block_sale_below_cost
                    if shop_settings
                    else ShopSettings.BelowCostPolicy.OFF
                )
                below_cost_findings = evaluate_below_cost_lines(
                    line_items=line_items_prepared,
                    subtotal=subtotal,
                    discount=effective_discount,
                    include_cost_values='inventory.view_cost_price' in user_perms,
                )
                below_cost_warning = False
                if below_cost_findings:
                    if below_cost_policy == ShopSettings.BelowCostPolicy.WARN:
                        below_cost_warning = True
                    elif below_cost_policy == ShopSettings.BelowCostPolicy.BLOCK:
                        below_cost_warning = True
                        if cashier.role not in (User.Role.OWNER, User.Role.MANAGER):
                            flags.append('BELOW_COST_SALE')
                            flag_details.append(
                                'Offline bill sold item(s) below cost while BLOCK policy is active.'
                            )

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

                # 8. Payment, QR, Split & Credit Settlement Rules
                saved_payment_method = (
                    Invoice.PaymentMethod.CREDIT
                    if raw_payment_method == 'CHEQUE'
                    else raw_payment_method
                )
                effective_amount_paid = client_amount_paid
                if (
                    raw_payment_method in (
                        Invoice.PaymentMethod.CASH,
                        Invoice.PaymentMethod.CARD,
                        Invoice.PaymentMethod.QR,
                    )
                    and effective_amount_paid == Decimal('0.00')
                    and server_total > Decimal('0.00')
                    and client_reported_total is None
                ):
                    effective_amount_paid = server_total

                payment_info = resolve_payment_splits_and_qr(
                    shop_settings=shop_settings,
                    payment_method=saved_payment_method,
                    amount_paid=effective_amount_paid,
                    total_amount=server_total,
                    exchange_credit_applied=Decimal('0.00'),
                    split_payments=split_payments,
                    payment_reference=data.get('payment_reference', ''),
                    qr_provider=data.get('qr_provider', ''),
                    confirmed_by_cashier=data.get('confirmed_by_cashier', True),
                    strict=False,
                )
                amount_paid = payment_info['amount_paid']
                flags.extend(payment_info['flags'])
                flag_details.extend(payment_info['flag_details'])

                qr_reused_match = None
                if payment_info['uses_qr'] and payment_info['payment_reference']:
                    qr_reused_match = check_qr_reference_reused_48h(
                        shop,
                        payment_info['payment_reference'],
                        reference_time=server_now,
                    )
                    if qr_reused_match is not None:
                        flags.append('QR_REFERENCE_REUSED')
                        flag_details.append(
                            f"Offline QR reference '{payment_info['payment_reference']}' was already used on "
                            f"invoice {qr_reused_match.invoice_number} within 48 hours."
                        )

                credit_amount = max(Decimal('0.00'), server_total - amount_paid)
                is_credit_sale = raw_payment_method in ('CREDIT', 'CHEQUE') or credit_amount > Decimal('0.00')
                offline_credit_posted = True

                if is_credit_sale:
                    credit_disallowed = (
                        not shop.enable_credit_module
                        or not shop_settings.allow_offline_credit_sales
                        or customer is None
                    )
                    credit_limit_exceeded = (
                        customer is not None
                        and customer.credit_limit is not None
                        and (customer.total_credit_balance + credit_amount) > customer.credit_limit
                    )
                    if not shop.enable_credit_module or not shop_settings.allow_offline_credit_sales:
                        flags.append('OFFLINE_CREDIT_DISABLED')
                        flag_details.append(
                            f'Offline {raw_payment_method} sale submitted while offline credit sales are disabled; '
                            'customer balance held pending manager review.'
                        )
                    if customer is None:
                        flags.append('OFFLINE_CREDIT_DISABLED')
                        flag_details.append(
                            'Offline unpaid balance occurred without a linked customer; '
                            'held pending manager review.'
                        )
                    if credit_limit_exceeded:
                        flags.append('CREDIT_LIMIT_EXCEEDED')
                        flag_details.append(
                            f'Customer {customer.name} balance '
                            f'Rs. {customer.total_credit_balance + credit_amount:.2f} '
                            f'exceeds limit Rs. {customer.credit_limit:.2f}; '
                            'customer balance held pending manager review.'
                        )
                    if credit_disallowed or credit_limit_exceeded:
                        offline_credit_posted = False
                    else:
                        customer.total_credit_balance += credit_amount
                        customer.save(update_fields=['total_credit_balance', 'updated_at'])

                dedup_flags = list(dict.fromkeys(flags))
                if any(f in TAMPER_OR_POLICY_FLAGS for f in dedup_flags):
                    review_status = Invoice.SyncReviewStatus.FLAGGED
                elif (
                    any(f in CREDIT_HOLD_FLAGS for f in dedup_flags)
                    or 'REVOKED_OR_EXPIRED_GRANT' in dedup_flags
                ):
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

                resolved_header_pl = (
                    authorized_price_list
                    or (matched_price_lists[0] if matched_price_lists else None)
                )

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
                    cash_paid_amount=payment_info['cash_paid_amount'],
                    card_paid_amount=payment_info['card_paid_amount'],
                    qr_paid_amount=payment_info['qr_paid_amount'],
                    payment_reference=payment_info['payment_reference'],
                    qr_provider=payment_info['qr_provider'],
                    confirmed_by_cashier=payment_info['confirmed_by_cashier'],
                    credit_amount=credit_amount,
                    price_list_used=resolved_header_pl,
                    below_cost_warning=below_cost_warning,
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
                    offline_credit_posted=offline_credit_posted,
                )

                if qr_reused_match is not None:
                    log_audit_event(
                        action='QR_REFERENCE_REUSED',
                        target_model='Invoice',
                        target_id=str(invoice.public_id),
                        shop=shop,
                        actor=cashier,
                        after_state={
                            'invoice_number': invoice.invoice_number,
                            'payment_reference': payment_info['payment_reference'],
                            'previous_invoice_number': qr_reused_match.invoice_number,
                            'is_offline_synced': True,
                        },
                    )

                for line in line_items_prepared:
                    InvoiceItem.objects.create(
                        shop=shop,
                        invoice=invoice,
                        product=line['product'],
                        unit=line['unit'],
                        unit_name_snapshot=line['unit_name_snapshot'],
                        unit_factor_snapshot=line['unit_factor_snapshot'],
                        qty_in_unit=line['qty_in_unit'],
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
                'price_list_used',
                'price_override_approved_by',
            )
            .prefetch_related(
                Prefetch('items', queryset=InvoiceItem.objects.select_related('product', 'unit')),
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
        action_val = (serializer.validated_data.get('action') or '').strip()
        notes = (serializer.validated_data.get('notes') or '').strip()
        if action_val and not notes:
            raise ValidationError({
                'notes': 'A non-empty resolution note is required when performing a credit reconciliation action.'
            })

        shop = request.user.shop
        with transaction.atomic():
            invoice = get_object_or_404(
                Invoice.objects.select_for_update(),
                public_id=public_id,
                shop=shop,
                is_offline_synced=True,
            )
            before_status = invoice.sync_review_status
            before_credit_posted = invoice.offline_credit_posted
            before_action = invoice.offline_credit_action

            if before_action:
                if action_val == before_action and before_status == Invoice.SyncReviewStatus.RESOLVED:
                    return Response(
                        InvoiceSerializer(invoice, context={'request': request}).data,
                        status=status.HTTP_200_OK,
                    )
                if action_val and action_val != before_action:
                    raise ValidationError({
                        'action': f"Offline credit was already reconciled with action '{before_action}'."
                    })
                if not action_val and before_status == Invoice.SyncReviewStatus.RESOLVED:
                    return Response(
                        InvoiceSerializer(invoice, context={'request': request}).data,
                        status=status.HTTP_200_OK,
                    )

            if not invoice.offline_credit_posted and not action_val:
                raise ValidationError({
                    'action': (
                        'An explicit action (APPROVE_AND_POST_CREDIT, RECLASSIFY_AS_CASH, '
                        'or REJECT_FOR_MANUAL_HANDLING) is required to resolve held offline credit.'
                    )
                })

            update_fields = [
                'sync_review_status',
                'sync_resolved_by',
                'sync_resolved_at',
                'sync_resolution_notes',
                'resolved_flags',
                'offline_credit_posted',
                'offline_credit_action',
                'updated_at',
            ]

            if action_val == Invoice.OfflineCreditAction.APPROVE_AND_POST_CREDIT:
                if not invoice.offline_credit_posted:
                    if not invoice.customer_id:
                        raise ValidationError({
                            'action': 'Cannot post offline credit without a linked customer on the invoice.'
                        })
                    locked_cust = Customer.objects.select_for_update().get(
                        pk=invoice.customer_id,
                        shop=shop,
                    )
                    if invoice.credit_amount > Decimal('0.00'):
                        locked_cust.total_credit_balance += invoice.credit_amount
                        locked_cust.save(update_fields=['total_credit_balance', 'updated_at'])
                    invoice.offline_credit_posted = True
                invoice.offline_credit_action = Invoice.OfflineCreditAction.APPROVE_AND_POST_CREDIT

            elif action_val == Invoice.OfflineCreditAction.RECLASSIFY_AS_CASH:
                reclassified = invoice.credit_amount
                if reclassified > Decimal('0.00'):
                    invoice.amount_paid = (invoice.amount_paid + reclassified).quantize(Decimal('0.01'))
                    invoice.cash_paid_amount = (invoice.cash_paid_amount + reclassified).quantize(Decimal('0.01'))
                    invoice.credit_amount = Decimal('0.00')
                    if invoice.card_paid_amount == Decimal('0.00') and invoice.qr_paid_amount == Decimal('0.00'):
                        invoice.payment_method = Invoice.PaymentMethod.CASH
                    else:
                        invoice.payment_method = Invoice.PaymentMethod.MIXED
                    update_fields.extend([
                        'amount_paid',
                        'cash_paid_amount',
                        'credit_amount',
                        'payment_method',
                    ])
                invoice.offline_credit_posted = True
                invoice.offline_credit_action = Invoice.OfflineCreditAction.RECLASSIFY_AS_CASH

            elif action_val == Invoice.OfflineCreditAction.REJECT_FOR_MANUAL_HANDLING:
                invoice.offline_credit_posted = False
                invoice.offline_credit_action = Invoice.OfflineCreditAction.REJECT_FOR_MANUAL_HANDLING

            invoice.resolved_flags = list(
                dict.fromkeys([*(invoice.resolved_flags or []), *(invoice.sync_flags or [])])
            )
            invoice.sync_review_status = Invoice.SyncReviewStatus.RESOLVED
            invoice.sync_resolved_by = request.user
            invoice.sync_resolved_at = timezone.now()
            invoice.sync_resolution_notes = notes
            invoice.save(update_fields=update_fields)

            log_audit_event(
                action='OFFLINE_SYNC_RESOLVED',
                target_model='Invoice',
                target_id=str(invoice.public_id),
                shop=shop,
                actor=request.user,
                before_state={
                    'sync_review_status': before_status,
                    'sync_flags': invoice.sync_flags,
                    'offline_credit_posted': before_credit_posted,
                    'offline_credit_action': before_action,
                },
                after_state={
                    'sync_review_status': Invoice.SyncReviewStatus.RESOLVED,
                    'action': invoice.offline_credit_action,
                    'offline_credit_posted': invoice.offline_credit_posted,
                    'resolution_notes': notes,
                },
            )

        return Response(
            InvoiceSerializer(invoice, context={'request': request}).data,
            status=status.HTTP_200_OK,
        )


class OfflineCatalogView(APIView):
    """
    Lightweight Offline POS Catalog Sync Endpoint (`GET /api/sales/offline-catalog/`).
    - Includes products with active packaging units & unit barcodes (for scanner lookup offline).
    - NEVER exposes `cost_price`.
    - Includes shop default PriceList and customer-assigned PriceLists ONLY when `price_lists_enabled=True`.
    """

    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = 'sales.pos_checkout'

    def get(self, request):
        shop = request.user.shop
        shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()
        price_lists_enabled = bool(shop_settings and shop_settings.price_lists_enabled)
        multi_unit_enabled = bool(shop_settings and shop_settings.multi_unit_enabled)
        qr_payments_enabled = bool(shop_settings.qr_payments_enabled) if shop_settings else True
        require_qr_reference = bool(shop_settings.require_qr_reference) if shop_settings else True
        allow_offline_credit = bool(shop_settings and shop_settings.allow_offline_credit_sales)

        products_qs = (
            Product.objects.filter(shop=shop, is_deleted=False)
            .select_related('category')
            .prefetch_related(
                Prefetch(
                    'units',
                    queryset=ProductUnit.objects.filter(is_active=True).order_by('sort_order', 'name', 'id'),
                )
            )
            .order_by('name')
        )

        products_payload = []
        for p in products_qs:
            unit_rows = []
            unit_barcodes = []
            for u in p.units.all():
                if u.barcode:
                    unit_barcodes.append(u.barcode)
                unit_rows.append({
                    'id': u.id,
                    'public_id': str(u.public_id),
                    'name': u.name,
                    'conversion_factor': f'{u.conversion_factor:.3f}',
                    'barcode': u.barcode,
                    'selling_price': f'{u.selling_price:.2f}' if u.selling_price is not None else None,
                    'effective_selling_price': f'{u.effective_selling_price:.2f}',
                    'sort_order': u.sort_order,
                })
            products_payload.append({
                'id': p.id,
                'public_id': str(p.public_id),
                'name': p.name,
                'barcode': p.barcode,
                'sku': p.sku or '',
                'unit_of_measure': p.unit_of_measure or 'pcs',
                'selling_price': f'{p.selling_price:.2f}',
                'stock_quantity': f'{p.stock_quantity:.3f}',
                'category': p.category_id,
                'category_name': p.category.name if p.category else None,
                'units': unit_rows,
                'unit_barcodes': unit_barcodes,
            })

        default_price_list_payload = None
        customer_price_lists_payload = []
        customers_payload = []

        if price_lists_enabled:
            default_pl = (
                PriceList.objects.filter(shop=shop, is_active=True, is_default=True)
                .prefetch_related(
                    Prefetch(
                        'items',
                        queryset=PriceListItem.objects.select_related('product', 'unit').filter(
                            product__is_deleted=False
                        ),
                    )
                )
                .first()
            )
            if default_pl is not None:
                default_price_list_payload = {
                    'id': default_pl.id,
                    'public_id': str(default_pl.public_id),
                    'name': default_pl.name,
                    'kind': default_pl.kind,
                    'items': [
                        {
                            'product_id': it.product_id,
                            'unit_id': it.unit_id,
                            'min_qty': f'{it.min_qty:.3f}',
                            'price': f'{it.price:.2f}',
                        }
                        for it in default_pl.items.all()
                    ],
                }

            customer_pl_ids = set(
                Customer.objects.filter(
                    shop=shop,
                    is_deleted=False,
                    price_list__isnull=False,
                    price_list__is_active=True,
                ).values_list('price_list_id', flat=True)
            )
            if customer_pl_ids:
                cust_pls = PriceList.objects.filter(
                    shop=shop,
                    is_active=True,
                    id__in=customer_pl_ids,
                ).prefetch_related(
                    Prefetch(
                        'items',
                        queryset=PriceListItem.objects.select_related('product', 'unit').filter(
                            product__is_deleted=False
                        ),
                    )
                )
                for pl in cust_pls:
                    customer_price_lists_payload.append({
                        'id': pl.id,
                        'public_id': str(pl.public_id),
                        'name': pl.name,
                        'kind': pl.kind,
                        'items': [
                            {
                                'product_id': it.product_id,
                                'unit_id': it.unit_id,
                                'min_qty': f'{it.min_qty:.3f}',
                                'price': f'{it.price:.2f}',
                            }
                            for it in pl.items.all()
                        ],
                    })

        if (shop.enable_credit_module and allow_offline_credit) or price_lists_enabled:
            cust_qs = Customer.objects.filter(shop=shop, is_deleted=False).order_by('name')
            for c in cust_qs:
                entry = {
                    'id': c.id,
                    'public_id': str(c.public_id),
                    'name': c.name,
                    'phone': c.phone or '',
                    'price_list_id': c.price_list_id if price_lists_enabled else None,
                }
                if shop.enable_credit_module and allow_offline_credit:
                    entry['total_credit_balance'] = f'{c.total_credit_balance:.2f}'
                    entry['credit_limit'] = f'{c.credit_limit:.2f}' if c.credit_limit is not None else None
                customers_payload.append(entry)

        return Response(
            {
                'shop_public_id': str(shop.public_id),
                'catalog_version': 2,
                'payload_version': OFFLINE_BILL_PAYLOAD_VERSION,
                'multi_unit_enabled': multi_unit_enabled,
                'price_lists_enabled': price_lists_enabled,
                'qr_payments_enabled': qr_payments_enabled,
                'require_qr_reference': require_qr_reference,
                'products': products_payload,
                'default_price_list': default_price_list_payload,
                'customer_price_lists': customer_price_lists_payload,
                'customers': customers_payload,
            },
            status=status.HTTP_200_OK,
        )
