import uuid
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import F
from django.utils import timezone
from rest_framework import serializers

from core.models import Shop, ShopSettings, User
from inventory.models import Product, ProductBatch

from .models import Invoice, RegisterShift


def resolve_active_open_shift(
    shop: Shop,
    user: User,
    raw_shift_id: str | None = None,
    *,
    required: bool = False,
    required_message: str = "An open cash register shift is required before billing.",
) -> RegisterShift | None:
    """
    Resolve and row-lock an OPEN RegisterShift belonging to `shop`.
    Used by POS invoice checkout and cash sales return refunds.
    """
    cleaned_id = (raw_shift_id or '').strip()
    shift = None

    if cleaned_id:
        shift_qs = RegisterShift.objects.select_for_update().filter(
            shop=shop,
            status=RegisterShift.Status.OPEN,
        )
        try:
            shift_uuid = uuid.UUID(cleaned_id)
            shift = shift_qs.filter(public_id=shift_uuid).first()
        except ValueError:
            if cleaned_id.isdigit():
                shift = shift_qs.filter(id=int(cleaned_id)).first()
        if shift is None:
            raise serializers.ValidationError(
                "Selected cash register shift is invalid or already closed."
            )
    else:
        shift = (
            RegisterShift.objects.select_for_update()
            .filter(
                shop=shop,
                opened_by=user,
                status=RegisterShift.Status.OPEN,
            )
            .order_by('-opened_at')
            .first()
        )

    if shift is None and required:
        raise serializers.ValidationError(required_message)

    return shift


def deduct_product_stock_and_batches(shop: Shop, product: Product, quantity: Decimal) -> None:
    """
    Validate stock availability, decrement `product.stock_quantity`, and consume
    active ProductBatch quantities in FEFO order (earliest expiry first, nulls last).
    Caller must hold `Product.objects.select_for_update()` inside `transaction.atomic()`.
    """
    if product.stock_quantity < quantity:
        raise serializers.ValidationError(
            f"Insufficient stock for '{product.name}'. "
            f"Available: {product.stock_quantity}, Requested: {quantity}."
        )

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
    if not active_batches:
        return

    remaining_to_deduct = quantity
    for batch in active_batches:
        if remaining_to_deduct <= Decimal('0.000'):
            break
        deduct = min(batch.quantity_remaining, remaining_to_deduct)
        batch.quantity_remaining -= deduct
        batch.save(update_fields=['quantity_remaining', 'updated_at'])
        remaining_to_deduct -= deduct


def compute_invoice_tax(
    shop_settings: ShopSettings | None,
    taxable_base: Decimal,
) -> tuple[str, Decimal, str, Decimal, Decimal]:
    """
    Compute authoritative invoice tax (`NONE`, `EXCLUSIVE`, `INCLUSIVE`).
    Returns `(tax_mode, tax_rate_pct, tax_label, tax_amount, total_amount)`.
    """
    tax_mode = shop_settings.tax_mode if shop_settings else 'NONE'
    tax_rate_pct = shop_settings.tax_rate_pct if shop_settings else Decimal('0.00')
    tax_label = shop_settings.tax_label if shop_settings else 'VAT'

    if tax_mode == 'EXCLUSIVE':
        tax_amount = (
            taxable_base * tax_rate_pct / Decimal('100.00')
        ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        total_amount = taxable_base + tax_amount
    elif tax_mode == 'INCLUSIVE':
        total_amount = taxable_base
        net_amount = taxable_base / (
            Decimal('1.00') + (tax_rate_pct / Decimal('100.00'))
        )
        tax_amount = (taxable_base - net_amount).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
    else:
        tax_amount = Decimal('0.00')
        total_amount = taxable_base

    return tax_mode, tax_rate_pct, tax_label, tax_amount, total_amount


def generate_next_invoice_number(shop: Shop) -> str:
    """
    Generate sequential invoice identifier `INV-<YYYYMMDD>-<0001>` for the local day.
    """
    local_today = timezone.localdate()
    today_str = local_today.strftime('%Y%m%d')
    daily_count = (
        Invoice.objects.filter(
            shop=shop,
            created_at__date=local_today,
        ).count()
        + 1
    )
    return f"INV-{today_str}-{daily_count:04d}"
