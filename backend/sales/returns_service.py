import re
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.db.models import Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from core.audit import log_audit_event
from core.models import Shop, ShopSettings, User
from inventory.models import Product, StockMovement

from .models import (
    Customer,
    Invoice,
    InvoiceItem,
    SalesReturn,
    SalesReturnItem,
)
from .pos_helpers import (
    compute_invoice_tax,
    deduct_product_stock_and_batches,
    generate_next_invoice_number,
    resolve_active_open_shift,
)
from .pricing_service import (
    check_qr_reference_reused_48h,
    resolve_line_price,
    resolve_line_unit_and_qty,
    resolve_payment_splits_and_qr,
    sanitize_qr_reference,
)


def verify_manager_approver(
    shop: Shop,
    approver_username: str | None = None,
    approver_password: str | None = None,
    approver_pin: str | None = None,
) -> User:
    """
    Verify inline OWNER or MANAGER approval credentials (`username` + `password` or `PIN`)
    for cashier-initiated returns and return-window overrides.
    """
    username = (approver_username or '').strip()
    password = approver_password or ''
    pin = (approver_pin or '').strip()

    if not username or (not password and not pin):
        raise PermissionDenied(
            "Manager or Owner approval (username + password or PIN) is required to authorize this return."
        )

    approver = (
        User.objects.filter(
            shop=shop,
            username__iexact=username,
            is_active=True,
            role__in=[User.Role.OWNER, User.Role.MANAGER],
        )
        .order_by('id')
        .first()
    )
    if not approver:
        raise PermissionDenied("Invalid Owner or Manager approval credentials.")

    if pin:
        if not approver.check_manager_approval_pin(pin):
            raise PermissionDenied("Invalid Owner or Manager approval PIN.")
    elif not approver.check_password(password):
        raise PermissionDenied("Invalid Owner or Manager approval password.")

    return approver


def generate_credit_note_number(shop: Shop) -> str:
    """
    Generate sequential per-shop Credit Note identifier (`CN-00001`).
    Caller must hold a row lock inside `transaction.atomic()`.
    """
    existing_numbers = (
        SalesReturn.objects.filter(shop=shop)
        .values_list('credit_note_number', 'return_number')
    )
    max_seq = 0
    for cn_num, ret_num in existing_numbers:
        for candidate in (cn_num, ret_num):
            if not candidate:
                continue
            match = re.match(r'^CN-(\d+)$', candidate.strip())
            if match:
                max_seq = max(max_seq, int(match.group(1)))
    next_seq = max_seq + 1
    if next_seq == 1:
        # Preserve clean offset above any legacy RET-* returns
        next_seq = SalesReturn.objects.filter(shop=shop).count() + 1
    return f"CN-{next_seq:05d}"


def compute_net_refund_unit_and_line(
    invoice: Invoice,
    inv_item: InvoiceItem,
    return_qty: Decimal,
    *,
    return_qty_in_unit: Decimal | None = None,
) -> tuple[Decimal, Decimal]:
    """
    Allocate invoice-level discount proportionally across line items so
    returned unit and line refund amounts reflect the actual net price paid.
    `return_qty` MUST be expressed in BASE units; `return_qty_in_unit` (if provided)
    computes the displayed refund per returned packaging unit.
    """
    subtotal = invoice.subtotal or Decimal('0.00')
    discount = invoice.discount or Decimal('0.00')

    if inv_item.quantity <= Decimal('0.000'):
        return Decimal('0.00'), Decimal('0.00')

    if discount > Decimal('0.00') and subtotal > Decimal('0.00'):
        effective_discount = min(discount, subtotal)
        net_ratio = (subtotal - effective_discount) / subtotal
    else:
        net_ratio = Decimal('1')

    line_refund_amount = (
        inv_item.line_total * net_ratio * (return_qty / inv_item.quantity)
    ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)

    divisor_qty = return_qty_in_unit if (return_qty_in_unit and return_qty_in_unit > Decimal('0.000')) else return_qty
    unit_refund_price = (line_refund_amount / divisor_qty).quantize(
        Decimal('0.01'), rounding=ROUND_HALF_UP
    )
    return unit_refund_price, line_refund_amount


def _create_exchange_invoice(
    *,
    shop: Shop,
    actor: User,
    original_invoice: Invoice,
    shift,
    shop_settings: ShopSettings | None,
    total_refund_credit: Decimal,
    exchange_items_payload: list[dict],
    exchange_payment_method: str,
    exchange_amount_paid: Decimal | None,
    exchange_payment_reference: str = '',
    exchange_qr_provider: str = '',
) -> tuple[Invoice, Decimal, Decimal]:
    """
    Create a replacement Invoice atomically for `refund_method == 'EXCHANGE'`,
    applying the return credit note value against the replacement total.
    Returns `(exchange_invoice, credit_applied, extra_cash_refund)`.
    """
    if not exchange_items_payload:
        raise ValidationError({"exchange_items": "Select at least one replacement item for an exchange."})

    unique_pids = list({entry['product_id'] for entry in exchange_items_payload})
    products_by_id = {
        p.id: p
        for p in Product.objects.select_for_update().filter(
            id__in=unique_pids,
            shop=shop,
            is_deleted=False,
        )
    }
    if len(products_by_id) != len(unique_pids):
        raise ValidationError({"exchange_items": "One or more replacement products are invalid or unavailable."})

    prepared_lines = []
    base_qty_by_product: dict[int, Decimal] = {}
    for entry in exchange_items_payload:
        product = products_by_id[entry['product_id']]
        unit_info = resolve_line_unit_and_qty(
            shop,
            product,
            raw_unit_ref=entry.get('unit_id') or entry.get('unit'),
            qty=entry['quantity'],
        )
        base_qty_by_product[product.id] = (
            base_qty_by_product.get(product.id, Decimal('0.000')) + unit_info['base_qty']
        )
        price_res = resolve_line_price(
            shop,
            product,
            unit_info['unit'],
            unit_info['qty_in_unit'],
            original_invoice.customer,
            explicit_price_list=None,
        )
        line_total = (unit_info['qty_in_unit'] * price_res['unit_price']).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
        prepared_lines.append({
            'product': product,
            'unit': unit_info['unit'],
            'unit_name_snapshot': unit_info['unit_name'],
            'unit_factor_snapshot': unit_info['factor'],
            'qty_in_unit': unit_info['qty_in_unit'],
            'quantity': unit_info['base_qty'],
            'unit_price': price_res['unit_price'],
            'cost_price_at_sale': product.cost_price,
            'line_total': line_total,
        })

    for pid, total_base_qty in base_qty_by_product.items():
        deduct_product_stock_and_batches(shop, products_by_id[pid], total_base_qty)

    subtotal = sum((item['line_total'] for item in prepared_lines), Decimal('0.00')).quantize(
        Decimal('0.01'), rounding=ROUND_HALF_UP
    )
    line_items_to_create = prepared_lines

    tax_mode, tax_rate_pct, tax_label, tax_amount, exchange_total = compute_invoice_tax(
        shop_settings, subtotal
    )

    credit_applied = min(total_refund_credit, exchange_total)
    net_due = (exchange_total - credit_applied).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    extra_cash_refund = (total_refund_credit - credit_applied).quantize(
        Decimal('0.01'), rounding=ROUND_HALF_UP
    )

    if net_due > Decimal('0.00'):
        paid = net_due if exchange_amount_paid is None else exchange_amount_paid
        if paid < net_due:
            raise ValidationError({
                "exchange_amount_paid": (
                    f"Additional exchange payment of at least Rs. {net_due:.2f} is required."
                )
            })
        credit_amount = Decimal('0.00')
    else:
        paid = Decimal('0.00')
        credit_amount = Decimal('0.00')

    payment_method = (
        exchange_payment_method
        if exchange_payment_method
        in (Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.CARD, Invoice.PaymentMethod.QR)
        else Invoice.PaymentMethod.CASH
    )
    payment_ref = ''
    qr_prov = ''
    confirmed_by_cashier = False
    qr_reused_match = None
    sync_flags: list[str] = []
    sync_review_status = Invoice.SyncReviewStatus.NONE
    sync_flag_details = ''

    if net_due > Decimal('0.00'):
        payment_info = resolve_payment_splits_and_qr(
            shop_settings=shop_settings,
            payment_method=payment_method,
            amount_paid=paid,
            total_amount=exchange_total,
            exchange_credit_applied=credit_applied,
            payment_reference=exchange_payment_reference,
            qr_provider=exchange_qr_provider,
            confirmed_by_cashier=True,
            strict=True,
        )
        cash_paid = payment_info['cash_paid_amount']
        card_paid = payment_info['card_paid_amount']
        qr_paid = payment_info['qr_paid_amount']
        payment_ref = payment_info['payment_reference']
        qr_prov = payment_info['qr_provider']
        confirmed_by_cashier = payment_info['confirmed_by_cashier']
        if payment_info['uses_qr'] and payment_ref:
            qr_reused_match = check_qr_reference_reused_48h(shop, payment_ref)
            if qr_reused_match is not None:
                sync_flags.append('QR_REFERENCE_REUSED')
                sync_review_status = Invoice.SyncReviewStatus.FLAGGED
                sync_flag_details = (
                    f"QR reference '{payment_ref}' was already used on invoice "
                    f"{qr_reused_match.invoice_number} within 48 hours."
                )
    else:
        cash_paid = Decimal('0.00')
        card_paid = Decimal('0.00')
        qr_paid = Decimal('0.00')

    exchange_invoice = Invoice.objects.create(
        shop=shop,
        invoice_number=generate_next_invoice_number(shop),
        customer=original_invoice.customer,
        customer_phone=original_invoice.customer_phone,
        cashier=actor,
        shift=shift,
        subtotal=subtotal,
        discount=Decimal('0.00'),
        tax_mode=tax_mode,
        tax_rate_pct=tax_rate_pct,
        tax_label=tax_label,
        tax_amount=tax_amount,
        total_amount=exchange_total,
        payment_method=payment_method,
        amount_paid=paid,
        cash_paid_amount=cash_paid,
        card_paid_amount=card_paid,
        qr_paid_amount=qr_paid,
        payment_reference=payment_ref,
        qr_provider=qr_prov,
        confirmed_by_cashier=confirmed_by_cashier,
        credit_amount=credit_amount,
        exchange_credit_applied=credit_applied,
        sync_review_status=sync_review_status,
        sync_flags=sync_flags,
        sync_flag_details=sync_flag_details,
        notes=f"Replacement exchange for invoice {original_invoice.invoice_number}",
    )
    if qr_reused_match is not None:
        log_audit_event(
            action='QR_REFERENCE_REUSED',
            target_model='Invoice',
            target_id=str(exchange_invoice.public_id),
            shop=shop,
            actor=actor,
            after_state={
                'invoice_number': exchange_invoice.invoice_number,
                'payment_reference': payment_ref,
                'previous_invoice_number': qr_reused_match.invoice_number,
                'originating_invoice': original_invoice.invoice_number,
                'is_exchange': True,
            },
        )

    for item_data in line_items_to_create:
        InvoiceItem.objects.create(
            shop=shop,
            invoice=exchange_invoice,
            product=item_data['product'],
            unit=item_data.get('unit'),
            unit_name_snapshot=item_data.get('unit_name_snapshot', ''),
            unit_factor_snapshot=item_data.get('unit_factor_snapshot', Decimal('1.000')),
            qty_in_unit=item_data.get('qty_in_unit'),
            quantity=item_data['quantity'],
            unit_price=item_data['unit_price'],
            cost_price_at_sale=item_data['cost_price_at_sale'],
            line_total=item_data['line_total'],
        )
        StockMovement.objects.create(
            shop=shop,
            product=item_data['product'],
            movement_type=StockMovement.MovementType.SALE,
            quantity_change=-item_data['quantity'],
            balance_after=item_data['product'].stock_quantity,
            reference_type='Invoice',
            reference_id=str(exchange_invoice.public_id),
            notes=f"Sold via exchange on {exchange_invoice.invoice_number}",
            performed_by=actor,
        )

    log_audit_event(
        action='INVOICE_CREATED',
        target_model='Invoice',
        target_id=str(exchange_invoice.public_id),
        shop=shop,
        actor=actor,
        after_state={
            'invoice_number': exchange_invoice.invoice_number,
            'total_amount': exchange_invoice.total_amount,
            'exchange_credit_applied': credit_applied,
            'amount_paid': paid,
            'originating_invoice': original_invoice.invoice_number,
        },
    )
    return exchange_invoice, credit_applied, extra_cash_refund


def process_sales_return(
    *,
    shop: Shop,
    actor: User,
    invoice: Invoice,
    validated_data: dict,
) -> SalesReturn:
    """
    Atomically validate and execute a Stage 9 partial/full sales return, credit note,
    and optional replacement item exchange with row-level locks (`select_for_update`).
    """
    refund_method = validated_data.get('refund_method', SalesReturn.RefundMethod.CASH)
    reason = (validated_data.get('reason') or '').strip()
    items_payload = validated_data['items']
    raw_shift_id = validated_data.get('shift_id')
    approver_username = validated_data.get('approver_username', '')
    approver_password = validated_data.get('approver_password', '')
    approver_pin = validated_data.get('approver_pin', '')
    exchange_items_payload = validated_data.get('exchange_items') or []
    exchange_payment_method = validated_data.get('exchange_payment_method', Invoice.PaymentMethod.CASH)
    exchange_amount_paid = validated_data.get('exchange_amount_paid')
    exchange_payment_reference = (
        validated_data.get('payment_reference') or validated_data.get('qr_reference') or ''
    ).strip()
    exchange_qr_provider = (validated_data.get('qr_provider') or '').strip()

    with transaction.atomic():
        # Lock Shop first for atomic credit note numbering & settings evaluation
        Shop.objects.select_for_update().get(pk=shop.pk)
        shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()

        locked_invoice = Invoice.objects.select_for_update().get(id=invoice.id, shop=shop)

        # Guard: Reject VOIDED, DRAFT, or already fully RETURNED invoices
        if locked_invoice.status == Invoice.Status.VOIDED or locked_invoice.status not in (
            Invoice.Status.COMPLETED,
            Invoice.Status.PARTIALLY_RETURNED,
        ):
            raise ValidationError(
                {"detail": f"Cannot process return for invoice in '{locked_invoice.status}' state."}
            )

        # Cashier Approval & Return Window Guards
        has_inline_approver_credentials = bool(
            (approver_username or '').strip() and (approver_password or (approver_pin or '').strip())
        )
        approved_by: User | None = None

        if actor.role in (User.Role.OWNER, User.Role.MANAGER):
            approved_by = actor
        elif actor.role == User.Role.CASHIER:
            require_approval = (
                shop_settings.require_manager_approval_for_returns
                if shop_settings
                else True
            )
            if require_approval or has_inline_approver_credentials:
                approved_by = verify_manager_approver(
                    shop=shop,
                    approver_username=approver_username,
                    approver_password=approver_password,
                    approver_pin=approver_pin,
                )

        days_since_sale = (
            timezone.localdate() - timezone.localdate(locked_invoice.created_at)
        ).days
        return_window = shop_settings.return_window_days if shop_settings else 14
        window_overridden = False
        if days_since_sale > return_window:
            if approved_by is None:
                raise ValidationError({
                    "detail": (
                        f"Return window expired ({days_since_sale} days since sale; limit is "
                        f"{return_window} days). Owner or Manager approval is required to override."
                    )
                })
            window_overridden = True

        # Lock all invoice line items and resolve requested items (supporting base or packaging units)
        locked_inv_items = list(
            InvoiceItem.objects.select_for_update()
            .select_related('product')
            .filter(invoice=locked_invoice, shop=shop)
        )
        inv_items_by_id = {item.id: item for item in locked_inv_items}
        inv_items_by_product = {item.product_id: item for item in locked_inv_items}

        # Merge duplicate item lines in payload before validating against remaining BASE quantity
        merged_requests: dict[int, dict] = {}
        for input_item in items_payload:
            inv_item = None
            if input_item.get('invoice_item_id'):
                inv_item = inv_items_by_id.get(input_item['invoice_item_id'])
            elif input_item.get('product_id'):
                inv_item = inv_items_by_product.get(input_item['product_id'])

            if not inv_item:
                raise ValidationError({"items": "One or more line items do not belong to this invoice."})

            raw_qty = input_item.get('return_qty') or input_item.get('quantity')
            raw_unit_ref = input_item.get('unit_id') or input_item.get('unit')
            unit_info = resolve_line_unit_and_qty(
                shop,
                inv_item.product,
                raw_unit_ref=raw_unit_ref,
                qty=raw_qty,
            )
            qty_to_return_base = unit_info['base_qty']
            condition = input_item.get('condition') or SalesReturnItem.Condition.RESTOCK

            existing_req = merged_requests.get(inv_item.id)
            if existing_req:
                if existing_req['condition'] != condition:
                    raise ValidationError({
                        "items": (
                            f"Conflicting return conditions specified for '{inv_item.product.name}'."
                        )
                    })
                existing_req['quantity'] += qty_to_return_base
                existing_unit_id = existing_req['unit'].id if existing_req['unit'] else None
                new_unit_id = unit_info['unit'].id if unit_info['unit'] else None
                if existing_unit_id == new_unit_id:
                    existing_req['qty_in_unit'] += unit_info['qty_in_unit']
                else:
                    existing_req['unit'] = None
                    existing_req['unit_name_snapshot'] = inv_item.product.unit_of_measure or 'pcs'
                    existing_req['unit_factor_snapshot'] = Decimal('1.000')
                    existing_req['qty_in_unit'] = existing_req['quantity']
            else:
                merged_requests[inv_item.id] = {
                    'invoice_item': inv_item,
                    'quantity': qty_to_return_base,
                    'unit': unit_info['unit'],
                    'unit_name_snapshot': unit_info['unit_name'],
                    'unit_factor_snapshot': unit_info['factor'],
                    'qty_in_unit': unit_info['qty_in_unit'],
                    'condition': condition,
                }

        resolved_returns = list(merged_requests.values())
        for req in resolved_returns:
            inv_item = req['invoice_item']
            qty_to_return = req['quantity']
            already_returned = (
                SalesReturnItem.objects.filter(invoice_item=inv_item)
                .aggregate(total=Coalesce(Sum('quantity'), Decimal('0.000')))['total']
            )
            available_to_return = inv_item.quantity - already_returned
            if qty_to_return <= Decimal('0.000') or qty_to_return > available_to_return:
                raise ValidationError({
                    "items": (
                        f"Cannot return {qty_to_return} for '{inv_item.product.name}'. "
                        f"Maximum returnable quantity is {available_to_return}."
                    )
                })

        # Calculate proportional net refund values and cost reversals
        total_refund_amount = Decimal('0.00')
        total_cost_reversed = Decimal('0.00')
        for req in resolved_returns:
            inv_item = req['invoice_item']
            qty = req['quantity']
            unit_refund_price, line_refund_amount = compute_net_refund_unit_and_line(
                locked_invoice,
                inv_item,
                qty,
                return_qty_in_unit=req['qty_in_unit'],
            )
            line_cost_reversed = (qty * inv_item.cost_price_at_sale).quantize(
                Decimal('0.01'), rounding=ROUND_HALF_UP
            )
            req['unit_refund_price'] = unit_refund_price
            req['line_refund_amount'] = line_refund_amount
            req['line_cost_reversed'] = line_cost_reversed
            total_refund_amount += line_refund_amount
            total_cost_reversed += line_cost_reversed

        # Enforce remaining refundable invoice cap
        prev_agg = locked_invoice.returns.aggregate(
            prev_total=Coalesce(Sum('total_refund_amount'), Decimal('0.00')),
            prev_cash=Coalesce(Sum('cash_refunded'), Decimal('0.00')),
            prev_qr=Coalesce(Sum('qr_refunded'), Decimal('0.00')),
        )
        previous_total_refunds = prev_agg['prev_total']
        previous_cash_refunds = prev_agg['prev_cash']
        previous_qr_refunds = prev_agg['prev_qr']
        max_invoice_refundable = max(
            Decimal('0.00'), locked_invoice.total_amount - previous_total_refunds
        )

        # Handle rounding edge case on final cent of full discounted returns
        if total_refund_amount > max_invoice_refundable:
            diff = total_refund_amount - max_invoice_refundable
            if diff <= Decimal('0.05') and resolved_returns:
                resolved_returns[-1]['line_refund_amount'] = max(
                    Decimal('0.00'),
                    resolved_returns[-1]['line_refund_amount'] - diff,
                )
                total_refund_amount = max_invoice_refundable
            else:
                raise ValidationError({
                    "items": (
                        f"Refund total (Rs. {total_refund_amount:.2f}) exceeds remaining "
                        f"refundable invoice balance (Rs. {max_invoice_refundable:.2f})."
                    )
                })

        # Resolve RegisterShift upfront (needed for CASH refund or EXCHANGE diff/invoice)
        shift_required = bool(shop_settings and shop_settings.require_pos_shift)
        shift = resolve_active_open_shift(
            shop=shop,
            user=actor,
            raw_shift_id=raw_shift_id,
            required=False,
        )

        # Handle refund settlement path
        exchange_invoice: Invoice | None = None
        credit_reversed = Decimal('0.00')
        cash_refunded = Decimal('0.00')
        qr_refunded = Decimal('0.00')
        cleaned_qr_refund_ref = ''

        invoice_net_paid_cap = min(locked_invoice.amount_paid, locked_invoice.total_amount)
        remaining_paid_cap = max(
            Decimal('0.00'),
            invoice_net_paid_cap - previous_cash_refunds - previous_qr_refunds,
        )

        if refund_method == SalesReturn.RefundMethod.CASH:
            if total_refund_amount > remaining_paid_cap:
                raise ValidationError({
                    "refund_method": (
                        f"Cash refund (Rs. {total_refund_amount:.2f}) exceeds net cash/paid amount "
                        f"on this invoice remaining for refund (Rs. {remaining_paid_cap:.2f}). "
                        "Use Customer Credit or Item Exchange instead."
                    )
                })
            cash_refunded = total_refund_amount

        elif refund_method == SalesReturn.RefundMethod.QR:
            if total_refund_amount > remaining_paid_cap:
                raise ValidationError({
                    "refund_method": (
                        f"QR refund (Rs. {total_refund_amount:.2f}) exceeds net paid amount "
                        f"remaining for refund (Rs. {remaining_paid_cap:.2f})."
                    )
                })
            qr_refunded = total_refund_amount
            cleaned_qr_refund_ref = sanitize_qr_reference(
                validated_data.get('qr_reference'),
                required=False,
                strict=True,
            )

        elif refund_method == SalesReturn.RefundMethod.CUSTOMER_CREDIT:
            if not locked_invoice.customer_id:
                raise ValidationError({
                    "refund_method": "A registered customer on the invoice is required for Customer Credit refunds."
                })
            locked_customer = Customer.objects.select_for_update().get(
                id=locked_invoice.customer_id,
                shop=shop,
            )
            if locked_customer.total_credit_balance < total_refund_amount:
                raise ValidationError({
                    "refund_method": (
                        f"Customer '{locked_customer.name}' has an outstanding balance of "
                        f"Rs. {locked_customer.total_credit_balance:.2f}, which is less than the "
                        f"refund amount (Rs. {total_refund_amount:.2f}). Choose Cash Refund or Exchange instead."
                    )
                })
            locked_customer.total_credit_balance = (
                locked_customer.total_credit_balance - total_refund_amount
            ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
            locked_customer.save(update_fields=['total_credit_balance', 'updated_at'])
            credit_reversed = total_refund_amount

        elif refund_method == SalesReturn.RefundMethod.EXCHANGE:
            exchange_invoice, _, cash_refunded = _create_exchange_invoice(
                shop=shop,
                actor=actor,
                original_invoice=locked_invoice,
                shift=shift,
                shop_settings=shop_settings,
                total_refund_credit=total_refund_amount,
                exchange_items_payload=exchange_items_payload,
                exchange_payment_method=exchange_payment_method,
                exchange_amount_paid=exchange_amount_paid,
                exchange_payment_reference=exchange_payment_reference,
                exchange_qr_provider=exchange_qr_provider,
            )

        if cash_refunded > Decimal('0.00') and shift is None and shift_required:
            raise ValidationError({
                "detail": "An open cash register shift is required before issuing a cash refund."
            })

        # Lock returned products & update inventory according to item condition
        product_ids = [req['invoice_item'].product_id for req in resolved_returns]
        locked_products = {
            p.id: p
            for p in Product.objects.select_for_update().filter(id__in=product_ids, shop=shop)
        }

        cn_number = generate_credit_note_number(shop)
        sales_return = SalesReturn.objects.create(
            shop=shop,
            return_number=cn_number,
            credit_note_number=cn_number,
            invoice=locked_invoice,
            shift=shift,
            refund_method=refund_method,
            exchange_invoice=exchange_invoice,
            reason=reason,
            total_refund_amount=total_refund_amount,
            total_cost_reversed=total_cost_reversed,
            credit_reversed=credit_reversed,
            cash_refunded=cash_refunded,
            qr_refunded=qr_refunded,
            qr_reference=cleaned_qr_refund_ref,
            processed_by=actor,
            approved_by=approved_by,
        )

        condition_counts = {'RESTOCK': 0, 'DAMAGED': 0}
        for req in resolved_returns:
            inv_item = req['invoice_item']
            qty = req['quantity']
            condition = req['condition']
            condition_counts[condition] = condition_counts.get(condition, 0) + 1
            product = locked_products[inv_item.product_id]

            if condition == SalesReturnItem.Condition.RESTOCK:
                product.stock_quantity += qty
                product.save(update_fields=['stock_quantity', 'updated_at'])
                movement_type = StockMovement.MovementType.RETURN_RESTOCK
                qty_delta = qty
                movement_notes = (
                    f"Restocked from return {cn_number} on invoice {locked_invoice.invoice_number}"
                )
            else:
                movement_type = StockMovement.MovementType.DAMAGED_WRITEOFF
                qty_delta = Decimal('0.000')
                movement_notes = (
                    f"Damaged write-off from return {cn_number} on invoice {locked_invoice.invoice_number}"
                )

            SalesReturnItem.objects.create(
                shop=shop,
                sales_return=sales_return,
                invoice_item=inv_item,
                product=product,
                unit=req.get('unit'),
                unit_name_snapshot=req.get('unit_name_snapshot', ''),
                unit_factor_snapshot=req.get('unit_factor_snapshot', Decimal('1.000')),
                qty_in_unit=req.get('qty_in_unit'),
                quantity=qty,
                condition=condition,
                unit_price=req['unit_refund_price'],
                cost_price_at_sale=inv_item.cost_price_at_sale,
                line_total=req['line_refund_amount'],
            )

            StockMovement.objects.create(
                shop=shop,
                product=product,
                movement_type=movement_type,
                quantity_change=qty_delta,
                balance_after=product.stock_quantity,
                reference_type='SalesReturn',
                reference_id=str(sales_return.public_id),
                notes=movement_notes,
                performed_by=actor,
            )

        # Recompute Invoice status (PARTIALLY_RETURNED vs RETURNED)
        all_fully_returned = True
        for inv_item in locked_inv_items:
            returned_for_item = (
                SalesReturnItem.objects.filter(invoice_item=inv_item)
                .aggregate(total=Coalesce(Sum('quantity'), Decimal('0.000')))['total']
            )
            if returned_for_item < inv_item.quantity:
                all_fully_returned = False
                break

        locked_invoice.status = (
            Invoice.Status.RETURNED
            if all_fully_returned
            else Invoice.Status.PARTIALLY_RETURNED
        )
        locked_invoice.save(update_fields=['status', 'updated_at'])

        log_audit_event(
            action='SALES_RETURN_CREATED',
            target_model='SalesReturn',
            target_id=str(sales_return.public_id),
            shop=shop,
            actor=actor,
            after_state={
                'credit_note_number': cn_number,
                'invoice_number': locked_invoice.invoice_number,
                'refund_method': refund_method,
                'total_refund_amount': total_refund_amount,
                'total_cost_reversed': total_cost_reversed,
                'cash_refunded': cash_refunded,
                'qr_refunded': qr_refunded,
                'credit_reversed': credit_reversed,
                'exchange_invoice_number': (
                    exchange_invoice.invoice_number if exchange_invoice else None
                ),
                'condition_breakdown': condition_counts,
                'approved_by': approved_by.username if approved_by else None,
                'window_overridden': window_overridden,
                'invoice_status': locked_invoice.status,
            },
        )

    return sales_return
