from decimal import Decimal

from django.db import transaction
from django.db.models import F
from rest_framework.exceptions import ValidationError

from core.audit import log_audit_event

from .models import Product, ProductBatch, StockAdjustment, StockMovement


def _reconcile_product_batches(
    *,
    shop,
    product: Product,
    old_stock: Decimal,
    qty_change: Decimal,
    batch: ProductBatch | None = None,
) -> ProductBatch | None:
    """
    Lock all ProductBatch records for `(shop, product)` and reconcile them alongside
    the stock change so `Product.stock_quantity == sum(ProductBatch.quantity_remaining)`.
    Raises 400 ValidationError if pre-existing batch drift is detected instead of compounding it.
    """
    batches = list(
        ProductBatch.objects.select_for_update()
        .filter(shop=shop, product=product)
        .order_by(F('expiry_date').asc(nulls_last=True), 'created_at', 'id')
    )
    if not batches:
        if batch is not None:
            raise ValidationError({'batch': 'Batch not found for product.'})
        return None

    batch_total = sum((b.quantity_remaining for b in batches), Decimal('0.000'))
    if batch_total != old_stock:
        raise ValidationError({
            'stock_quantity': (
                f"Batch stock total ({batch_total}) is out of sync with product stock "
                f"({old_stock}) for '{product.name}'. Reconcile stock integrity before adjusting."
            )
        })

    locked_batch = None
    if batch is not None:
        for candidate in batches:
            if candidate.id == batch.id:
                locked_batch = candidate
                break
        if locked_batch is None:
            raise ValidationError({'batch': 'Batch not found for product.'})

        new_batch_remaining = locked_batch.quantity_remaining + qty_change
        if new_batch_remaining < Decimal('0.000'):
            raise ValidationError({
                'quantity_change': (
                    f'Insufficient batch stock for adjustment. '
                    f'Batch remaining: {locked_batch.quantity_remaining}, '
                    f'Requested change: {qty_change}.'
                )
            })
        locked_batch.quantity_remaining = new_batch_remaining
        if new_batch_remaining > locked_batch.quantity_received:
            locked_batch.quantity_received = new_batch_remaining
        locked_batch.save(update_fields=['quantity_remaining', 'quantity_received', 'updated_at'])
        return locked_batch

    if qty_change < Decimal('0.000'):
        remaining_to_deduct = -qty_change
        for b in batches:
            if remaining_to_deduct <= Decimal('0.000'):
                break
            if b.quantity_remaining <= Decimal('0.000'):
                continue
            deduct = min(b.quantity_remaining, remaining_to_deduct)
            b.quantity_remaining -= deduct
            b.save(update_fields=['quantity_remaining', 'updated_at'])
            remaining_to_deduct -= deduct
    elif qty_change > Decimal('0.000'):
        remaining_to_restore = qty_change
        for b in reversed(batches):
            if remaining_to_restore <= Decimal('0.000'):
                break
            capacity = max(Decimal('0.000'), b.quantity_received - b.quantity_remaining)
            if capacity > Decimal('0.000'):
                add_qty = min(capacity, remaining_to_restore)
                b.quantity_remaining += add_qty
                b.save(update_fields=['quantity_remaining', 'updated_at'])
                remaining_to_restore -= add_qty

        if remaining_to_restore > Decimal('0.000'):
            surplus_batch, created = ProductBatch.objects.select_for_update().get_or_create(
                shop=shop,
                product=product,
                batch_number='AUDIT-CORRECTION',
                defaults={
                    'expiry_date': None,
                    'quantity_received': remaining_to_restore,
                    'quantity_remaining': remaining_to_restore,
                    'unit_cost': product.cost_price,
                },
            )
            if not created:
                surplus_batch.quantity_received += remaining_to_restore
                surplus_batch.quantity_remaining += remaining_to_restore
                surplus_batch.save(update_fields=['quantity_received', 'quantity_remaining', 'updated_at'])

    return None


def assert_product_batch_integrity(*, shop, product: Product) -> None:
    """
    Read-only validation helper verifying batch totals match `product.stock_quantity`
    whenever batches exist for `(shop, product)`.
    """
    with transaction.atomic():
        locked = Product.objects.select_for_update().filter(
            id=product.id, shop=shop, is_deleted=False
        ).first()
        if not locked:
            raise ValidationError({'product': 'Product not found or unavailable.'})
        batches = list(
            ProductBatch.objects.select_for_update().filter(shop=shop, product=locked)
        )
        if batches:
            batch_total = sum((b.quantity_remaining for b in batches), Decimal('0.000'))
            if batch_total != locked.stock_quantity:
                raise ValidationError({
                    'stock_quantity': (
                        f"Batch stock total ({batch_total}) is out of sync with product stock "
                        f"({locked.stock_quantity}) for '{locked.name}'."
                    )
                })


def apply_stock_adjustment(
    *,
    shop,
    actor,
    product: Product,
    qty_change: Decimal,
    adjustment_type: str = StockAdjustment.AdjustmentType.AUDIT_CORRECTION,
    reason: str = 'Manual stock adjustment',
    batch: ProductBatch | None = None,
    movement_notes: str | None = None,
) -> tuple[StockAdjustment, Product]:
    """
    Single audited stock-adjustment service function.
    - Acquires row locks (`select_for_update()`) on Product and ProductBatches.
    - Reconciles FEFO batch quantities or rejects drifted batch totals with 400.
    - Creates `StockAdjustment`, `StockMovement`, and `AuditLog(STOCK_ADJUSTED)`.
    """
    clean_reason = (reason or '').strip()
    if not clean_reason:
        raise ValidationError({'reason': 'A non-empty reason is required for stock adjustments.'})
    if qty_change == Decimal('0.000'):
        raise ValidationError({'quantity_change': 'Quantity change cannot be zero.'})

    negative_only_types = {
        StockAdjustment.AdjustmentType.DAMAGE,
        StockAdjustment.AdjustmentType.EXPIRED,
        StockAdjustment.AdjustmentType.THEFT_LOSS,
        StockAdjustment.AdjustmentType.RETURN_TO_SUPPLIER,
    }
    if adjustment_type in negative_only_types and qty_change > Decimal('0.000'):
        raise ValidationError({
            'quantity_change': f'{adjustment_type} adjustments must have a negative quantity_change.'
        })

    with transaction.atomic():
        locked_product = Product.objects.select_for_update().filter(
            id=product.id,
            shop=shop,
            is_deleted=False,
        ).first()
        if not locked_product:
            raise ValidationError({'product': 'Product not found or unavailable.'})

        old_stock = locked_product.stock_quantity
        new_stock = old_stock + qty_change
        if new_stock < Decimal('0.000'):
            raise ValidationError({
                'quantity_change': (
                    f'Insufficient stock for adjustment. '
                    f'Available: {old_stock}, Requested change: {qty_change}.'
                )
            })

        locked_batch = _reconcile_product_batches(
            shop=shop,
            product=locked_product,
            old_stock=old_stock,
            qty_change=qty_change,
            batch=batch,
        )

        locked_product.stock_quantity = new_stock
        locked_product.save(update_fields=['stock_quantity', 'updated_at'])

        adjustment = StockAdjustment.objects.create(
            shop=shop,
            product=locked_product,
            batch=locked_batch,
            adjustment_type=adjustment_type,
            quantity_change=qty_change,
            reason=clean_reason,
            adjusted_by=actor,
        )

        StockMovement.objects.create(
            shop=shop,
            product=locked_product,
            movement_type=StockMovement.MovementType.ADJUSTMENT,
            quantity_change=qty_change,
            balance_after=new_stock,
            reference_type='StockAdjustment',
            reference_id=str(adjustment.public_id),
            notes=movement_notes or f'[{adjustment_type}] {clean_reason[:200]}',
            performed_by=actor,
        )

        log_audit_event(
            action='STOCK_ADJUSTED',
            target_model='StockAdjustment',
            target_id=str(adjustment.public_id),
            shop=shop,
            actor=actor,
            before_state={'stock_quantity': old_stock},
            after_state={
                'stock_quantity': new_stock,
                'adjustment_type': adjustment_type,
                'quantity_change': qty_change,
                'batch': locked_batch.batch_number if locked_batch else None,
            },
        )

    return adjustment, locked_product
