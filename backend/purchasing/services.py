import re
import uuid
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import models, transaction
from django.db.models import F, OuterRef, Subquery, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from core.audit import log_audit_event
from core.models import Shop, ShopSettings, User
from inventory.models import Product, ProductBatch, StockMovement
from sales.models import PDCheque

from .models import (
    GRN,
    GRNItem,
    Supplier,
    SupplierLedgerEntry,
    SupplierPayment,
    SupplierPaymentAllocation,
    SupplierReturn,
    SupplierReturnItem,
)

ZERO_MONEY = Decimal('0.00')
MONEY_FIELD = models.DecimalField(max_digits=14, decimal_places=2)


def _quantize_money(value: Decimal) -> Decimal:
    return value.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def resolve_shop_entity(model_cls, raw_ref, shop: Shop, *, extra_filters: dict | None = None, label: str = 'Record'):
    """
    Resolve an entity scoped strictly to `shop` using either integer PK or UUID public_id.
    """
    qs = model_cls.objects.filter(shop=shop, **(extra_filters or {}))
    ref_str = str(raw_ref).strip() if raw_ref is not None else ''
    if not ref_str:
        raise ValidationError({label.lower(): f'{label} is required.'})

    obj = None
    try:
        parsed_uuid = uuid.UUID(ref_str)
        obj = qs.filter(public_id=parsed_uuid).first()
    except ValueError:
        if ref_str.isdigit():
            obj = qs.filter(id=int(ref_str)).first()

    if obj is None:
        raise ValidationError({label.lower(): f'{label} not found in your shop.'})
    return obj


def generate_sequential_code(shop: Shop, model_cls, field_name: str, prefix: str, width: int = 5) -> str:
    """
    Generate sequential per-shop code (`PREFIX-00001`). Caller must hold `Shop.objects.select_for_update()`.
    """
    values = model_cls.objects.filter(shop=shop).values_list(field_name, flat=True)
    max_seq = 0
    pattern = re.compile(rf'^{re.escape(prefix)}-(\d+)$')
    for val in values:
        if not val:
            continue
        m = pattern.match(str(val).strip())
        if m:
            max_seq = max(max_seq, int(m.group(1)))
    next_seq = max(max_seq + 1, model_cls.objects.filter(shop=shop).count() + 1)
    return f'{prefix}-{next_seq:0{width}d}'


def annotate_supplier_balances(queryset):
    """
    Annotate Supplier queryset with ledger-derived net balance (`derived_net_balance`)
    using Subquery aggregations (zero JOIN row-multiplication).
    """
    debit_sq = (
        SupplierLedgerEntry.objects.filter(supplier=OuterRef('pk'))
        .values('supplier')
        .annotate(total=Sum('debit_amount', output_field=MONEY_FIELD))
        .values('total')[:1]
    )
    credit_sq = (
        SupplierLedgerEntry.objects.filter(supplier=OuterRef('pk'))
        .values('supplier')
        .annotate(total=Sum('credit_amount', output_field=MONEY_FIELD))
        .values('total')[:1]
    )
    return queryset.annotate(
        derived_debits=Coalesce(Subquery(debit_sq, output_field=MONEY_FIELD), ZERO_MONEY, output_field=MONEY_FIELD),
        derived_credits=Coalesce(Subquery(credit_sq, output_field=MONEY_FIELD), ZERO_MONEY, output_field=MONEY_FIELD),
    ).annotate(
        derived_net_balance=F('derived_debits') - F('derived_credits'),
    )


def annotate_grn_allocations(queryset):
    """
    Annotate GRN queryset with POSTED payment allocations and linked supplier return totals.
    """
    alloc_sq = (
        SupplierPaymentAllocation.objects.filter(
            grn=OuterRef('pk'),
            payment__status=SupplierPayment.Status.POSTED,
        )
        .values('grn')
        .annotate(total=Sum('allocated_amount', output_field=MONEY_FIELD))
        .values('total')[:1]
    )
    return_sq = (
        SupplierReturn.objects.filter(grn=OuterRef('pk'))
        .values('grn')
        .annotate(total=Sum('total_amount', output_field=MONEY_FIELD))
        .values('total')[:1]
    )
    return queryset.annotate(
        allocated_paid_agg=Coalesce(
            Subquery(alloc_sq, output_field=MONEY_FIELD),
            ZERO_MONEY,
            output_field=MONEY_FIELD,
        ),
        returned_credit_agg=Coalesce(
            Subquery(return_sq, output_field=MONEY_FIELD),
            ZERO_MONEY,
            output_field=MONEY_FIELD,
        ),
    )


def get_grn_remaining_unpaid(grn: GRN) -> Decimal:
    """
    Compute exact live remaining unpaid amount for a locked GRN inside `transaction.atomic()`.
    """
    alloc_total = SupplierPaymentAllocation.objects.filter(
        grn=grn,
        payment__status=SupplierPayment.Status.POSTED,
    ).aggregate(total=Coalesce(Sum('allocated_amount'), ZERO_MONEY))['total']

    ret_total = SupplierReturn.objects.filter(grn=grn).aggregate(
        total=Coalesce(Sum('total_amount'), ZERO_MONEY)
    )['total']

    remaining = _quantize_money(grn.total_amount - grn.amount_paid - alloc_total - ret_total)
    return max(ZERO_MONEY, remaining)


def auto_apply_open_advances_to_grn(*, shop: Shop, supplier: Supplier, grn: GRN, user: User) -> Decimal:
    """
    If the supplier has unallocated advance credit from earlier POSTED payments,
    automatically allocate it against a newly created GRN with unpaid credit balance.
    Returns total advance amount allocated.
    """
    grn_remaining = get_grn_remaining_unpaid(grn)
    if grn_remaining <= ZERO_MONEY or supplier.advance_credit_balance <= ZERO_MONEY:
        return ZERO_MONEY

    budget = min(grn_remaining, supplier.advance_credit_balance)
    total_applied = ZERO_MONEY

    posted_payments = list(
        SupplierPayment.objects.select_for_update()
        .filter(
            shop=shop,
            supplier=supplier,
            status=SupplierPayment.Status.POSTED,
        )
        .order_by('payment_date', 'created_at', 'id')
    )

    for pay in posted_payments:
        if budget <= ZERO_MONEY:
            break
        already_allocated = pay.allocations.aggregate(
            total=Coalesce(Sum('allocated_amount'), ZERO_MONEY)
        )['total']
        unallocated = _quantize_money(pay.amount_paid - already_allocated)
        if unallocated <= ZERO_MONEY:
            continue

        apply_amt = min(budget, unallocated)
        SupplierPaymentAllocation.objects.create(
            shop=shop,
            payment=pay,
            grn=grn,
            allocated_amount=apply_amt,
        )
        SupplierLedgerEntry.objects.create(
            shop=shop,
            supplier=supplier,
            entry_type=SupplierLedgerEntry.EntryType.ADVANCE_ADJUSTMENT,
            reference_number=pay.voucher_number or f'PAY-{pay.pk}',
            grn=grn,
            payment=pay,
            debit_amount=ZERO_MONEY,
            credit_amount=ZERO_MONEY,
            notes=(
                f'Applied Rs. {apply_amt:.2f} prior advance from '
                f'{pay.voucher_number or pay.public_id} to {grn.grn_number}'
            ),
            created_by=user,
        )
        total_applied = _quantize_money(total_applied + apply_amt)
        budget = _quantize_money(budget - apply_amt)

    return total_applied


def record_supplier_payment(
    *,
    shop: Shop,
    actor: User,
    supplier_ref,
    validated_data: dict,
) -> SupplierPayment:
    """
    Atomically record an immutable SupplierPayment voucher with FIFO or Manual GRN allocations,
    overpayment/advance guard, optional Outgoing PDCheque creation, and immutable ledger posting.
    """
    amount_paid = _quantize_money(validated_data['resolved_amount'])
    payment_method = validated_data.get('payment_method', SupplierPayment.PaymentMethod.CASH)
    payment_date = validated_data.get('payment_date') or timezone.localdate()
    reference_no = (
        validated_data.get('resolved_reference') or ''
    ).strip()
    notes = (validated_data.get('notes') or '').strip()
    allow_advance = bool(validated_data.get('allow_advance', False))
    allocations_input = validated_data.get('allocations') or []
    cheque_number = (validated_data.get('cheque_number') or reference_no).strip()
    bank_name = (validated_data.get('bank_name') or '').strip()
    cheque_due_date = validated_data.get('due_date')

    if amount_paid <= ZERO_MONEY:
        raise ValidationError({'amount_paid': 'Payment amount must be greater than zero.'})

    with transaction.atomic():
        Shop.objects.select_for_update().get(pk=shop.pk)
        supplier_locked = resolve_shop_entity(
            Supplier,
            supplier_ref,
            shop,
            extra_filters={'is_deleted': False},
            label='Supplier',
        )
        supplier_locked = Supplier.objects.select_for_update().get(pk=supplier_locked.pk)

        open_payable = supplier_locked.total_payable_balance
        if amount_paid > open_payable and not allow_advance:
            raise ValidationError({
                'amount_paid': (
                    f'Payment amount (Rs. {amount_paid:.2f}) exceeds outstanding payable '
                    f'balance (Rs. {open_payable:.2f}). Set allow_advance=true to record '
                    'the excess as Supplier Advance Credit.'
                )
            })

        voucher_number = generate_sequential_code(
            shop, SupplierPayment, 'voucher_number', 'SP', width=5
        )

        # Resolve GRN allocations (Manual vs FIFO Auto)
        allocations_to_create: list[tuple[GRN, Decimal]] = []

        if allocations_input:
            merged_manual: dict[int, Decimal] = {}
            resolved_grn_map: dict[int, GRN] = {}

            for item in allocations_input:
                grn_obj = resolve_shop_entity(
                    GRN,
                    item['grn_id'],
                    shop,
                    extra_filters={'supplier': supplier_locked},
                    label='GRN',
                )
                alloc_amt = _quantize_money(item['amount'])
                if alloc_amt <= ZERO_MONEY:
                    raise ValidationError({'allocations': 'Allocated amount must be greater than zero.'})
                resolved_grn_map[grn_obj.id] = grn_obj
                merged_manual[grn_obj.id] = _quantize_money(
                    merged_manual.get(grn_obj.id, ZERO_MONEY) + alloc_amt
                )

            manual_total = sum(merged_manual.values(), ZERO_MONEY)
            if manual_total > amount_paid:
                raise ValidationError({
                    'allocations': (
                        f'Sum of GRN allocations (Rs. {manual_total:.2f}) cannot exceed '
                        f'payment amount (Rs. {amount_paid:.2f}).'
                    )
                })

            locked_grns = {
                g.id: g
                for g in GRN.objects.select_for_update().filter(
                    id__in=list(merged_manual.keys()),
                    shop=shop,
                    supplier=supplier_locked,
                )
            }

            for gid, alloc_amt in merged_manual.items():
                grn = locked_grns[gid]
                grn_unpaid = get_grn_remaining_unpaid(grn)
                if alloc_amt > grn_unpaid:
                    raise ValidationError({
                        'allocations': (
                            f'Allocation of Rs. {alloc_amt:.2f} exceeds remaining unpaid '
                            f'balance on {grn.grn_number} (Rs. {grn_unpaid:.2f}).'
                        )
                    })
                allocations_to_create.append((grn, alloc_amt))

            total_allocated = manual_total
            # If user left unallocated portion and there are no advance flags,
            # auto-apply remainder FIFO up to remaining payable
            leftover = _quantize_money(amount_paid - total_allocated)
            if leftover > ZERO_MONEY and not allow_advance:
                other_open_grns = list(
                    GRN.objects.select_for_update()
                    .filter(shop=shop, supplier=supplier_locked)
                    .exclude(id__in=list(locked_grns.keys()))
                    .order_by('received_date', 'created_at', 'id')
                )
                for other_grn in other_open_grns:
                    if leftover <= ZERO_MONEY:
                        break
                    unpaid = get_grn_remaining_unpaid(other_grn)
                    if unpaid <= ZERO_MONEY:
                        continue
                    take = min(leftover, unpaid)
                    allocations_to_create.append((other_grn, take))
                    leftover = _quantize_money(leftover - take)
                    total_allocated = _quantize_money(total_allocated + take)

            advance_amount = _quantize_money(amount_paid - total_allocated)
            if advance_amount > ZERO_MONEY and not allow_advance:
                raise ValidationError({
                    'amount_paid': (
                        f'Unallocated excess of Rs. {advance_amount:.2f} requires allow_advance=true.'
                    )
                })
        else:
            # FIFO Auto-Allocation (oldest unpaid GRNs first, capped at remaining supplier payable)
            alloc_budget = min(amount_paid, open_payable)
            total_allocated = ZERO_MONEY
            candidate_grns = list(
                GRN.objects.select_for_update()
                .filter(shop=shop, supplier=supplier_locked)
                .order_by('received_date', 'created_at', 'id')
            )
            for grn in candidate_grns:
                if alloc_budget <= ZERO_MONEY:
                    break
                grn_unpaid = get_grn_remaining_unpaid(grn)
                if grn_unpaid <= ZERO_MONEY:
                    continue
                alloc_amt = min(alloc_budget, grn_unpaid)
                allocations_to_create.append((grn, alloc_amt))
                alloc_budget = _quantize_money(alloc_budget - alloc_amt)
                total_allocated = _quantize_money(total_allocated + alloc_amt)

            advance_amount = _quantize_money(max(ZERO_MONEY, amount_paid - open_payable))

        # Handle Outgoing PD Cheque creation when payment_method == CHEQUE
        cheque_record: PDCheque | None = None
        if payment_method == SupplierPayment.PaymentMethod.CHEQUE:
            resolved_chq_no = cheque_number or voucher_number
            resolved_bank = bank_name or 'Supplier Cheque'
            resolved_due = cheque_due_date or payment_date
            cheque_record = PDCheque.objects.create(
                shop=shop,
                direction=PDCheque.Direction.OUTGOING,
                customer=None,
                supplier=supplier_locked,
                cheque_number=resolved_chq_no,
                bank_name=resolved_bank,
                amount=amount_paid,
                due_date=resolved_due,
                status=PDCheque.Status.PENDING,
                notes=f'Outgoing supplier payment {voucher_number}' + (f': {notes}' if notes else ''),
            )
            if not reference_no:
                reference_no = resolved_chq_no
            log_audit_event(
                action='PD_CHEQUE_CREATED',
                target_model='PDCheque',
                target_id=str(cheque_record.public_id),
                shop=shop,
                actor=actor,
                after_state={
                    'direction': PDCheque.Direction.OUTGOING,
                    'supplier': supplier_locked.name,
                    'cheque_number': cheque_record.cheque_number,
                    'amount': cheque_record.amount,
                    'due_date': cheque_record.due_date.isoformat(),
                },
            )

        payment = SupplierPayment.objects.create(
            shop=shop,
            voucher_number=voucher_number,
            supplier=supplier_locked,
            payment_date=payment_date,
            amount_paid=amount_paid,
            advance_amount=advance_amount,
            payment_method=payment_method,
            reference_number=reference_no,
            cheque_record=cheque_record,
            status=SupplierPayment.Status.POSTED,
            notes=notes,
            paid_by=actor,
        )

        for grn, alloc_amt in allocations_to_create:
            SupplierPaymentAllocation.objects.create(
                shop=shop,
                payment=payment,
                grn=grn,
                allocated_amount=alloc_amt,
            )

        SupplierLedgerEntry.objects.create(
            shop=shop,
            supplier=supplier_locked,
            entry_type=SupplierLedgerEntry.EntryType.PAYMENT,
            reference_number=voucher_number,
            payment=payment,
            debit_amount=ZERO_MONEY,
            credit_amount=amount_paid,
            notes=notes or f'Supplier payment via {payment.get_payment_method_display()}',
            created_by=actor,
        )

        log_audit_event(
            action='SUPPLIER_PAYMENT_RECORDED',
            target_model='SupplierPayment',
            target_id=str(payment.public_id),
            shop=shop,
            actor=actor,
            before_state={
                'supplier_id': str(supplier_locked.public_id),
                'total_payable_balance': open_payable,
            },
            after_state={
                'supplier_id': str(supplier_locked.public_id),
                'voucher_number': voucher_number,
                'amount_paid': amount_paid,
                'advance_amount': advance_amount,
                'total_payable_balance': supplier_locked.total_payable_balance,
                'advance_credit_balance': supplier_locked.advance_credit_balance,
                'allocations': [
                    {'grn_number': grn.grn_number, 'amount': amt}
                    for grn, amt in allocations_to_create
                ],
            },
        )

    return payment


def reverse_supplier_payment(
    *,
    shop: Shop,
    actor: User,
    payment: SupplierPayment,
    reason: str,
) -> SupplierPayment:
    """
    Atomically reverse a POSTED SupplierPayment voucher, posting an immutable
    PAYMENT_REVERSAL debit ledger entry and cancelling any uncleared outgoing PD cheque.
    """
    cleaned_reason = (reason or '').strip()
    if len(cleaned_reason) < 3:
        raise ValidationError({'reason': 'Please enter a reversal reason (at least 3 characters).'})

    with transaction.atomic():
        locked_payment = SupplierPayment.objects.select_for_update().get(pk=payment.pk, shop=shop)
        if locked_payment.status == SupplierPayment.Status.REVERSED:
            raise ValidationError({'detail': 'This supplier payment has already been reversed.'})

        locked_supplier = Supplier.objects.select_for_update().get(
            pk=locked_payment.supplier_id, shop=shop
        )
        before_payable = locked_supplier.total_payable_balance

        if locked_payment.cheque_record_id:
            locked_cheque = PDCheque.objects.select_for_update().get(
                pk=locked_payment.cheque_record_id, shop=shop
            )
            if locked_cheque.status == PDCheque.Status.CLEARED:
                raise ValidationError({
                    'detail': 'Cannot reverse a supplier payment whose outgoing PD cheque has cleared.'
                })
            if locked_cheque.status in (PDCheque.Status.PENDING, PDCheque.Status.DEPOSITED):
                old_cheque_status = locked_cheque.status
                locked_cheque.status = PDCheque.Status.CANCELLED
                locked_cheque.save(update_fields=['status', 'updated_at'])
                log_audit_event(
                    action='PD_CHEQUE_UPDATED',
                    target_model='PDCheque',
                    target_id=str(locked_cheque.public_id),
                    shop=shop,
                    actor=actor,
                    before_state={'status': old_cheque_status},
                    after_state={'status': locked_cheque.status, 'reason': cleaned_reason},
                )

        locked_payment.status = SupplierPayment.Status.REVERSED
        locked_payment.reversed_by = actor
        locked_payment.reversed_at = timezone.now()
        locked_payment.reversal_reason = cleaned_reason
        locked_payment.save(
            update_fields=[
                'status',
                'reversed_by',
                'reversed_at',
                'reversal_reason',
                'updated_at',
            ]
        )

        ref_code = (
            f'{locked_payment.voucher_number}-REV'
            if locked_payment.voucher_number
            else f'REV-{locked_payment.pk}'
        )
        SupplierLedgerEntry.objects.create(
            shop=shop,
            supplier=locked_supplier,
            entry_type=SupplierLedgerEntry.EntryType.PAYMENT_REVERSAL,
            reference_number=ref_code,
            payment=locked_payment,
            debit_amount=locked_payment.amount_paid,
            credit_amount=ZERO_MONEY,
            notes=f'Reversal of {locked_payment.voucher_number}: {cleaned_reason}',
            created_by=actor,
        )

        log_audit_event(
            action='SUPPLIER_PAYMENT_REVERSED',
            target_model='SupplierPayment',
            target_id=str(locked_payment.public_id),
            shop=shop,
            actor=actor,
            before_state={
                'status': SupplierPayment.Status.POSTED,
                'total_payable_balance': before_payable,
            },
            after_state={
                'status': SupplierPayment.Status.REVERSED,
                'voucher_number': locked_payment.voucher_number,
                'reversal_reason': cleaned_reason,
                'total_payable_balance': locked_supplier.total_payable_balance,
            },
        )

    return locked_payment


def record_supplier_return(
    *,
    shop: Shop,
    actor: User,
    supplier_ref,
    validated_data: dict,
) -> SupplierReturn:
    """
    Atomically record an immutable Supplier Return / Debit Note (`DN-00001`),
    deducting unsold stock (and optional batch qty), logging SUPPLIER_RETURN StockMovement,
    and posting a credit entry on SupplierLedgerEntry reducing payable balance.
    """
    reason = (validated_data.get('reason') or '').strip()
    grn_ref = validated_data.get('grn')
    items_payload = validated_data['items']

    with transaction.atomic():
        Shop.objects.select_for_update().get(pk=shop.pk)
        supplier_locked = resolve_shop_entity(
            Supplier,
            supplier_ref,
            shop,
            extra_filters={'is_deleted': False},
            label='Supplier',
        )
        supplier_locked = Supplier.objects.select_for_update().get(pk=supplier_locked.pk)

        linked_grn: GRN | None = None
        grn_item_costs: dict[int, Decimal] = {}
        if grn_ref not in (None, ''):
            linked_grn = resolve_shop_entity(
                GRN,
                grn_ref,
                shop,
                extra_filters={'supplier': supplier_locked},
                label='GRN',
            )
            linked_grn = GRN.objects.select_for_update().get(pk=linked_grn.pk)
            for gi in GRNItem.objects.filter(grn=linked_grn, shop=shop):
                grn_item_costs[gi.product_id] = gi.unit_cost

        product_ids = list({item['product_id'] for item in items_payload})
        locked_products = {
            p.id: p
            for p in Product.objects.select_for_update().filter(
                id__in=product_ids,
                shop=shop,
                is_deleted=False,
            )
        }
        if len(locked_products) != len(product_ids):
            raise ValidationError({'items': 'One or more products are invalid or unavailable.'})

        batch_ids = [item['batch_id'] for item in items_payload if item.get('batch_id')]
        locked_batches: dict[int, ProductBatch] = {}
        if batch_ids:
            locked_batches = {
                b.id: b
                for b in ProductBatch.objects.select_for_update().filter(
                    id__in=list(set(batch_ids)),
                    shop=shop,
                )
            }

        debit_note_number = generate_sequential_code(
            shop, SupplierReturn, 'debit_note_number', 'DN', width=5
        )

        prepared_items = []
        total_amount = ZERO_MONEY

        for item in items_payload:
            product = locked_products[item['product_id']]
            qty = item.get('return_qty') or item.get('quantity')
            if qty <= Decimal('0.000'):
                raise ValidationError({'items': f"Return quantity for '{product.name}' must be > 0."})

            if product.stock_quantity < qty:
                raise ValidationError({
                    'items': (
                        f"Cannot return {qty} units of '{product.name}' to supplier; "
                        f"only {product.stock_quantity} unsold units remain in stock."
                    )
                })

            batch_obj: ProductBatch | None = None
            if item.get('batch_id'):
                batch_obj = locked_batches.get(item['batch_id'])
                if batch_obj is None or batch_obj.product_id != product.id:
                    raise ValidationError({
                        'items': f"Invalid batch specified for '{product.name}'."
                    })
                if batch_obj.quantity_remaining < qty:
                    raise ValidationError({
                        'items': (
                            f"Batch '{batch_obj.batch_number}' only has "
                            f"{batch_obj.quantity_remaining} remaining units."
                        )
                    })
                batch_obj.quantity_remaining -= qty
                batch_obj.save(update_fields=['quantity_remaining', 'updated_at'])

            unit_cost = item.get('unit_cost')
            if unit_cost is None:
                if batch_obj is not None:
                    unit_cost = batch_obj.unit_cost
                elif product.id in grn_item_costs:
                    unit_cost = grn_item_costs[product.id]
                else:
                    unit_cost = product.cost_price
            unit_cost = _quantize_money(Decimal(unit_cost))
            line_total = _quantize_money(qty * unit_cost)
            total_amount = _quantize_money(total_amount + line_total)

            product.stock_quantity -= qty
            product.save(update_fields=['stock_quantity', 'updated_at'])

            prepared_items.append({
                'product': product,
                'batch': batch_obj,
                'return_qty': qty,
                'unit_cost': unit_cost,
                'line_total': line_total,
            })

        supplier_return = SupplierReturn.objects.create(
            shop=shop,
            debit_note_number=debit_note_number,
            supplier=supplier_locked,
            grn=linked_grn,
            total_amount=total_amount,
            reason=reason,
            created_by=actor,
        )

        for row in prepared_items:
            product = row['product']
            SupplierReturnItem.objects.create(
                shop=shop,
                supplier_return=supplier_return,
                product=product,
                batch=row['batch'],
                return_qty=row['return_qty'],
                unit_cost=row['unit_cost'],
                line_total=row['line_total'],
            )
            StockMovement.objects.create(
                shop=shop,
                product=product,
                movement_type=StockMovement.MovementType.SUPPLIER_RETURN,
                quantity_change=-row['return_qty'],
                balance_after=product.stock_quantity,
                reference_type='SupplierReturn',
                reference_id=str(supplier_return.public_id),
                notes=(
                    f'Returned to supplier {supplier_locked.name} via {debit_note_number}'
                    + (f' ({reason})' if reason else '')
                )[:255],
                performed_by=actor,
            )

        SupplierLedgerEntry.objects.create(
            shop=shop,
            supplier=supplier_locked,
            entry_type=SupplierLedgerEntry.EntryType.SUPPLIER_RETURN,
            reference_number=debit_note_number,
            grn=linked_grn,
            supplier_return=supplier_return,
            debit_amount=ZERO_MONEY,
            credit_amount=total_amount,
            notes=reason or f'Supplier return debit note {debit_note_number}',
            created_by=actor,
        )

        log_audit_event(
            action='SUPPLIER_RETURN_CREATED',
            target_model='SupplierReturn',
            target_id=str(supplier_return.public_id),
            shop=shop,
            actor=actor,
            after_state={
                'debit_note_number': debit_note_number,
                'supplier_id': str(supplier_locked.public_id),
                'grn_number': linked_grn.grn_number if linked_grn else None,
                'total_amount': total_amount,
                'items_count': len(prepared_items),
                'total_payable_balance': supplier_locked.total_payable_balance,
            },
        )

    return supplier_return


def build_payables_aging_report(shop: Shop) -> dict:
    """
    Compute per-supplier & shop-wide Payables Aging buckets (`0-30`, `31-60`, `60+` days)
    from open unpaid GRNs + ledger balances, plus Upcoming Outgoing PD Cheques (Next 7 Days).
    """
    today = timezone.localdate()
    next_week = today + timedelta(days=7)
    settings_obj = ShopSettings.objects.filter(shop_id=shop.id).first()
    whatsapp_enabled = bool(settings_obj and settings_obj.whatsapp_supplier_alerts_enabled)

    suppliers = list(
        annotate_supplier_balances(
            Supplier.objects.filter(shop=shop, is_deleted=False)
        ).order_by('name')
    )

    grns = list(
        annotate_grn_allocations(
            GRN.objects.filter(shop=shop).select_related('supplier')
        ).order_by('received_date', 'created_at', 'id')
    )

    grns_by_supplier: dict[int, list[GRN]] = {}
    for g in grns:
        grns_by_supplier.setdefault(g.supplier_id, []).append(g)

    unlinked_returns_by_supplier = {
        row['supplier_id']: _quantize_money(row['total'])
        for row in SupplierReturn.objects.filter(shop=shop, grn__isnull=True)
        .values('supplier_id')
        .annotate(total=Coalesce(Sum('total_amount'), ZERO_MONEY, output_field=MONEY_FIELD))
    }

    aging_rows = []
    tot_0_30 = ZERO_MONEY
    tot_31_60 = ZERO_MONEY
    tot_60_plus = ZERO_MONEY
    tot_payable = ZERO_MONEY
    tot_advance = ZERO_MONEY

    for sup in suppliers:
        net_balance = _quantize_money(Decimal(getattr(sup, 'derived_net_balance', ZERO_MONEY)))
        sup_payable = max(ZERO_MONEY, net_balance)
        sup_advance = max(ZERO_MONEY, -net_balance)

        b_0_30 = ZERO_MONEY
        b_31_60 = ZERO_MONEY
        b_60_plus = ZERO_MONEY
        open_grn_count = 0

        sup_grns = grns_by_supplier.get(sup.id, [])
        unlinked_credit = unlinked_returns_by_supplier.get(sup.id, ZERO_MONEY)

        for g in sup_grns:
            unpaid = _quantize_money(
                g.total_amount
                - g.amount_paid
                - Decimal(getattr(g, 'allocated_paid_agg', ZERO_MONEY))
                - Decimal(getattr(g, 'returned_credit_agg', ZERO_MONEY))
            )
            unpaid = max(ZERO_MONEY, unpaid)
            if unpaid > ZERO_MONEY and unlinked_credit > ZERO_MONEY:
                offset = min(unpaid, unlinked_credit)
                unpaid = _quantize_money(unpaid - offset)
                unlinked_credit = _quantize_money(unlinked_credit - offset)

            if unpaid <= ZERO_MONEY:
                continue

            open_grn_count += 1
            age_days = max(0, (today - g.received_date).days)
            if age_days <= 30:
                b_0_30 = _quantize_money(b_0_30 + unpaid)
            elif age_days <= 60:
                b_31_60 = _quantize_money(b_31_60 + unpaid)
            else:
                b_60_plus = _quantize_money(b_60_plus + unpaid)

        if sup_payable > ZERO_MONEY or sup_advance > ZERO_MONEY or open_grn_count > 0:
            tot_0_30 = _quantize_money(tot_0_30 + b_0_30)
            tot_31_60 = _quantize_money(tot_31_60 + b_31_60)
            tot_60_plus = _quantize_money(tot_60_plus + b_60_plus)
            tot_payable = _quantize_money(tot_payable + sup_payable)
            tot_advance = _quantize_money(tot_advance + sup_advance)

            aging_rows.append({
                'supplier_id': sup.id,
                'supplier_public_id': str(sup.public_id),
                'supplier_name': sup.name,
                'phone': sup.phone,
                'open_grn_count': open_grn_count,
                'bucket_0_30': f'{b_0_30:.2f}',
                'bucket_31_60': f'{b_31_60:.2f}',
                'bucket_60_plus': f'{b_60_plus:.2f}',
                'total_payable': f'{sup_payable:.2f}',
                'advance_credit': f'{sup_advance:.2f}',
            })

    upcoming_cheques_qs = (
        PDCheque.objects.filter(
            shop=shop,
            direction=PDCheque.Direction.OUTGOING,
            status=PDCheque.Status.PENDING,
            due_date__gte=today,
            due_date__lte=next_week,
        )
        .select_related('supplier')
        .order_by('due_date', 'id')
    )
    upcoming_cheques = [
        {
            'id': chq.id,
            'public_id': str(chq.public_id),
            'cheque_number': chq.cheque_number,
            'bank_name': chq.bank_name,
            'amount': f'{chq.amount:.2f}',
            'due_date': chq.due_date.isoformat(),
            'days_until_due': max(0, (chq.due_date - today).days),
            'status': chq.status,
            'supplier_id': chq.supplier_id,
            'supplier_public_id': str(chq.supplier.public_id) if chq.supplier else None,
            'supplier_name': chq.supplier.name if chq.supplier else 'Unknown Supplier',
            'supplier_phone': chq.supplier.phone if chq.supplier else '',
        }
        for chq in upcoming_cheques_qs
    ]

    return {
        'as_of_date': today.isoformat(),
        'whatsapp_supplier_alerts_enabled': whatsapp_enabled,
        'summary': {
            'supplier_count': len(aging_rows),
            'bucket_0_30': f'{tot_0_30:.2f}',
            'bucket_31_60': f'{tot_31_60:.2f}',
            'bucket_60_plus': f'{tot_60_plus:.2f}',
            'total_payable': f'{tot_payable:.2f}',
            'total_advance_credit': f'{tot_advance:.2f}',
            'upcoming_cheques_count': len(upcoming_cheques),
            'upcoming_cheques_total': f"{sum((Decimal(c['amount']) for c in upcoming_cheques), ZERO_MONEY):.2f}",
        },
        'suppliers': aging_rows,
        'upcoming_outgoing_cheques': upcoming_cheques,
    }
