import re
import uuid
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from core.models import Shop, ShopSettings, User
from inventory.models import Product, ProductUnit, is_base_unit_integer_only

from .models import Customer, Invoice, PriceList, PriceListItem

ZERO_MONEY = Decimal('0.00')
ZERO_QTY = Decimal('0.000')


def sanitize_qr_reference(raw_ref: str | None, *, required: bool = False, strict: bool = True) -> str:
    """
    Sanitize and validate a merchant QR payment reference (4-40 chars when required/present).
    Never verifies payment with any external bank — stores cashier-recorded reference safely.
    """
    cleaned = re.sub(r'[\x00-\x1f\x7f]', '', str(raw_ref or '')).strip()
    cleaned = re.sub(r'\s+', ' ', cleaned)

    if cleaned and cleaned[0] in ('=', '@'):
        if strict:
            raise ValidationError({
                'payment_reference': 'Payment reference contains invalid leading characters.'
            })
        cleaned = cleaned.lstrip('=@').strip()

    if not cleaned:
        if required and strict:
            raise ValidationError({
                'payment_reference': 'A 4 to 40 character payment reference is required for QR payments.'
            })
        return ''

    if len(cleaned) < 4 or len(cleaned) > 40:
        if strict:
            raise ValidationError({
                'payment_reference': 'QR payment reference must be between 4 and 40 characters.'
            })
        cleaned = cleaned[:40]

    return cleaned


def resolve_product_unit(shop: Shop, product: Product, raw_unit_ref) -> ProductUnit | None:
    """
    Resolve an optional ProductUnit ID or UUID strictly scoped to `(shop, product, is_active=True)`.
    """
    if raw_unit_ref is None:
        return None
    ref_str = str(raw_unit_ref).strip()
    if not ref_str:
        return None

    qs = ProductUnit.objects.filter(shop=shop, product=product, is_active=True)
    matched = None
    if ref_str.isdigit():
        matched = qs.filter(id=int(ref_str)).first()
    else:
        try:
            parsed_uuid = uuid.UUID(ref_str)
            matched = qs.filter(public_id=parsed_uuid).first()
        except ValueError:
            matched = None

    if matched is None:
        raise ValidationError({
            'unit_id': f"Packaging unit '{ref_str}' is invalid or inactive for '{product.name}'."
        })
    return matched


def resolve_line_unit_and_qty(
    shop: Shop,
    product: Product,
    *,
    raw_unit_ref=None,
    qty: Decimal,
) -> dict:
    """
    Validate requested unit & convert quantity in sold unit -> exact BASE unit quantity.
    Rejects fractional base quantities when the product base unit is integer-only.
    """
    qty_dec = Decimal(str(qty)).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
    if qty_dec <= ZERO_QTY:
        raise ValidationError({'items': f"Quantity for '{product.name}' must be greater than zero."})

    unit = resolve_product_unit(shop, product, raw_unit_ref)
    factor = unit.conversion_factor if unit is not None else Decimal('1.000')
    base_qty = (qty_dec * factor).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)
    if base_qty <= ZERO_QTY:
        raise ValidationError({'items': f"Converted base quantity for '{product.name}' must be > 0."})

    if unit is not None and is_base_unit_integer_only(product) and (base_qty % Decimal('1')) != Decimal('0'):
        raise ValidationError({
            'items': (
                f"{qty_dec} {unit.name} of '{product.name}' resolves to {base_qty} "
                f"{product.unit_of_measure}, which is invalid for an integer-only base unit."
            )
        })

    return {
        'unit': unit,
        'qty_in_unit': qty_dec,
        'factor': factor,
        'base_qty': base_qty,
        'unit_name': unit.name if unit is not None else (product.unit_of_measure or 'pcs'),
    }


def resolve_explicit_price_list(
    *,
    shop: Shop,
    actor: User,
    raw_price_list_ref,
    shop_settings: ShopSettings | None,
    approver_username: str = '',
    approver_password: str = '',
    approver_pin: str = '',
    strict_role: bool = True,
) -> tuple[PriceList | None, User | None]:
    """
    Resolve an explicit PriceList ID/UUID belonging to `shop`.
    Enforces that `price_lists_enabled` is ON and that picking a non-default list
    manually at POS requires OWNER/MANAGER role or Stage 9 manager approval.
    """
    if raw_price_list_ref is None:
        return None, None
    ref_str = str(raw_price_list_ref).strip()
    if not ref_str:
        return None, None

    if not (shop_settings and shop_settings.price_lists_enabled):
        raise ValidationError({
            'price_list_id': 'Price lists are disabled for your shop in Shop Settings.'
        })

    qs = PriceList.objects.filter(shop=shop, is_active=True)
    matched = None
    if ref_str.isdigit():
        matched = qs.filter(id=int(ref_str)).first()
    else:
        try:
            parsed_uuid = uuid.UUID(ref_str)
            matched = qs.filter(public_id=parsed_uuid).first()
        except ValueError:
            matched = None

    if matched is None:
        raise ValidationError({'price_list_id': 'Selected price list was not found or is inactive.'})

    approver: User | None = None
    if strict_role and not matched.is_default:
        if getattr(actor, 'role', None) in (User.Role.OWNER, User.Role.MANAGER):
            approver = actor
        else:
            has_creds = bool(
                (approver_username or '').strip()
                and (approver_password or (approver_pin or '').strip())
            )
            if not has_creds:
                raise PermissionDenied(
                    'Selecting a non-default price list manually requires Owner/Manager role '
                    'or manager approval.'
                )
            from .returns_service import verify_manager_approver

            approver = verify_manager_approver(
                shop=shop,
                approver_username=approver_username,
                approver_password=approver_password,
                approver_pin=approver_pin,
            )

    return matched, approver


def resolve_line_price(
    shop: Shop,
    product: Product,
    unit: ProductUnit | None,
    qty: Decimal,
    customer: Customer | None,
    explicit_price_list: PriceList | None = None,
) -> dict:
    """
    Canonical single source of truth for line pricing across checkout, offline sync,
    price preview, and future modules (quotations / weighing).

    Resolution order:
    1. `explicit_price_list` (chosen by authorized user / manager override)
    2. `customer.price_list` (when linked and active)
    3. Shop default `PriceList` (`is_default=True`, `is_active=True`)
    4. `ProductUnit.effective_selling_price` (explicit unit price or base * factor)
       or `Product.selling_price`
    Within a PriceList, picks highest qualifying `min_qty <= qty`.
    """
    if shop is not None and 'settings' in shop._state.fields_cache:
        shop_settings = shop._state.fields_cache['settings']
    else:
        shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()
    price_lists_enabled = bool(shop_settings and shop_settings.price_lists_enabled)
    factor = unit.conversion_factor if unit is not None else Decimal('1.000')
    qty_dec = Decimal(str(qty)).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)

    if price_lists_enabled:
        candidates: list[tuple[str, PriceList]] = []
        seen_ids: set[int] = set()

        def _push(source_label: str, pl: PriceList | None) -> None:
            if pl is not None and pl.shop_id == shop.id and pl.is_active and pl.id not in seen_ids:
                seen_ids.add(pl.id)
                candidates.append((source_label, pl))

        _push('EXPLICIT_PRICE_LIST', explicit_price_list)
        if customer is not None and getattr(customer, 'price_list_id', None):
            _push('CUSTOMER_PRICE_LIST', customer.price_list)

        default_pl = PriceList.objects.filter(shop=shop, is_active=True, is_default=True).first()
        _push('DEFAULT_PRICE_LIST', default_pl)

        for source_label, pl in candidates:
            item_qs = PriceListItem.objects.filter(
                shop=shop,
                price_list=pl,
                product=product,
                min_qty__lte=qty_dec,
            )
            if unit is not None:
                item_qs = item_qs.filter(unit=unit)
            else:
                item_qs = item_qs.filter(unit__isnull=True)

            matched_item = item_qs.order_by('-min_qty', '-id').first()
            if matched_item is not None:
                return {
                    'unit_price': matched_item.price.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP),
                    'source': source_label,
                    'price_list': pl,
                    'price_list_item': matched_item,
                    'factor': factor,
                }

    if unit is not None:
        return {
            'unit_price': unit.effective_selling_price,
            'source': 'PRODUCT_UNIT',
            'price_list': None,
            'price_list_item': None,
            'factor': factor,
        }

    return {
        'unit_price': product.selling_price.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP),
        'source': 'PRODUCT_BASE',
        'price_list': None,
        'price_list_item': None,
        'factor': Decimal('1.000'),
    }


def evaluate_below_cost_lines(
    *,
    line_items: list[dict],
    subtotal: Decimal,
    discount: Decimal,
    include_cost_values: bool = False,
) -> list[dict]:
    """
    Evaluate whether any line item's net effective base price (after proportional invoice discount)
    falls below `product.cost_price`. Keeps exact wholesale cost values hidden when caller
    lacks `inventory.view_cost_price`.
    """
    if subtotal > ZERO_MONEY and discount > ZERO_MONEY:
        effective_discount = min(discount, subtotal)
        net_ratio = (subtotal - effective_discount) / subtotal
    else:
        net_ratio = Decimal('1')

    findings: list[dict] = []
    for line in line_items:
        product: Product = line['product']
        cost_price = (product.cost_price or ZERO_MONEY).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        if cost_price <= ZERO_MONEY:
            continue
        base_qty = line['base_qty']
        if base_qty <= ZERO_QTY:
            continue
        net_line_rev = Decimal(line['line_total']) * net_ratio
        effective_base_sell = (net_line_rev / base_qty).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        if effective_base_sell < cost_price:
            entry = {
                'product_id': product.id,
                'product_public_id': str(product.public_id),
                'product_name': product.name,
                'effective_base_price': f'{effective_base_sell:.2f}',
                'message': (
                    f"'{product.name}' net price per {product.unit_of_measure} "
                    f"(Rs. {effective_base_sell:.2f}) is below cost."
                ),
            }
            if include_cost_values:
                entry['cost_price'] = f'{cost_price:.2f}'
            findings.append(entry)
    return findings


def check_qr_reference_reused_48h(
    shop: Shop,
    payment_reference: str,
    *,
    exclude_invoice_id: int | None = None,
    reference_time=None,
) -> Invoice | None:
    """
    Returns an existing non-voided invoice in the same shop sharing `payment_reference`
    within the preceding 48 hours, or None.
    """
    cleaned = (payment_reference or '').strip()
    if not cleaned:
        return None
    anchor = reference_time or timezone.now()
    cutoff = anchor - timedelta(hours=48)
    qs = Invoice.objects.filter(
        shop=shop,
        payment_reference__iexact=cleaned,
        created_at__gte=cutoff,
        created_at__lte=anchor,
    ).exclude(status=Invoice.Status.VOIDED)
    if exclude_invoice_id is not None:
        qs = qs.exclude(pk=exclude_invoice_id)
    return qs.order_by('-created_at', '-id').first()


def resolve_payment_splits_and_qr(
    *,
    shop_settings: ShopSettings | None,
    payment_method: str,
    amount_paid: Decimal,
    total_amount: Decimal,
    exchange_credit_applied: Decimal = ZERO_MONEY,
    split_payments: dict | None = None,
    payment_reference: str | None = '',
    qr_provider: str | None = '',
    confirmed_by_cashier: bool | None = True,
    strict: bool = True,
) -> dict:
    """
    Normalize single or MIXED tender splits (`cash_paid_amount`, `card_paid_amount`, `qr_paid_amount`)
    and validate QR tender fields cleanly.
    Preserves legacy MIXED behavior when no explicit split amounts are sent.
    """
    qr_enabled = bool(shop_settings.qr_payments_enabled) if shop_settings else True
    require_qr_ref = bool(shop_settings.require_qr_reference) if shop_settings else True

    split_data = split_payments if isinstance(split_payments, dict) else {}
    has_split_keys = any(
        split_data.get(k) is not None for k in ('cash', 'card', 'qr')
    )

    cash_input = ZERO_MONEY
    card_input = ZERO_MONEY
    qr_input = ZERO_MONEY
    if has_split_keys:
        cash_input = Decimal(str(split_data.get('cash') or '0.00')).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
        card_input = Decimal(str(split_data.get('card') or '0.00')).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
        qr_input = Decimal(str(split_data.get('qr') or '0.00')).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
        if cash_input < ZERO_MONEY or card_input < ZERO_MONEY or qr_input < ZERO_MONEY:
            if strict:
                raise ValidationError({'split_payments': 'Split payment amounts cannot be negative.'})
            cash_input = max(ZERO_MONEY, cash_input)
            card_input = max(ZERO_MONEY, card_input)
            qr_input = max(ZERO_MONEY, qr_input)

        split_sum = (cash_input + card_input + qr_input).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        if strict and amount_paid > ZERO_MONEY and split_sum != amount_paid:
            raise ValidationError({
                'split_payments': (
                    f'Split amounts (Rs. {split_sum:.2f}) must match amount_paid (Rs. {amount_paid:.2f}).'
                )
            })
        if split_sum > ZERO_MONEY and amount_paid == ZERO_MONEY:
            amount_paid = split_sum

    if payment_method in (Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.CARD, Invoice.PaymentMethod.QR):
        if amount_paid == ZERO_MONEY and total_amount > ZERO_MONEY:
            amount_paid = total_amount

    net_collectible = max(ZERO_MONEY, total_amount - exchange_credit_applied)
    net_paid_cap = min(amount_paid, net_collectible)
    uses_qr = payment_method == Invoice.PaymentMethod.QR or (
        payment_method == Invoice.PaymentMethod.MIXED and qr_input > ZERO_MONEY
    )

    qr_flags: list[str] = []
    qr_notes: list[str] = []

    if uses_qr:
        if not qr_enabled:
            if strict:
                raise ValidationError({
                    'payment_method': 'QR payments are disabled for your shop in Shop Settings.'
                })
            qr_flags.append('REVOKED_OR_EXPIRED_GRANT')
            qr_notes.append('QR bill synced while qr_payments_enabled is turned off.')

        if confirmed_by_cashier is False:
            if strict:
                raise ValidationError({
                    'confirmed_by_cashier': (
                        'Confirm QR receipt on your shop bank app or soundbox before completing checkout.'
                    )
                })
        cleaned_ref = sanitize_qr_reference(
            payment_reference,
            required=require_qr_ref,
            strict=strict,
        )
        if require_qr_ref and not cleaned_ref and not strict:
            qr_flags.append('QR_REFERENCE_MISSING')
            qr_notes.append('Offline QR payment was synced without a required transaction reference.')

        cleaned_provider = (qr_provider or '').strip().upper()
        if cleaned_provider and cleaned_provider not in Invoice.QrProvider.values:
            if strict:
                raise ValidationError({
                    'qr_provider': f"Invalid QR provider '{cleaned_provider}'."
                })
            cleaned_provider = Invoice.QrProvider.OTHER
        if not cleaned_provider:
            cleaned_provider = Invoice.QrProvider.LANKAQR
        final_confirmed = True
    else:
        cleaned_ref = sanitize_qr_reference(payment_reference, required=False, strict=False)
        cleaned_provider = ''
        final_confirmed = False

    if payment_method == Invoice.PaymentMethod.CASH:
        cash_paid = net_paid_cap
        card_paid = ZERO_MONEY
        qr_paid = ZERO_MONEY
    elif payment_method == Invoice.PaymentMethod.CARD:
        cash_paid = ZERO_MONEY
        card_paid = net_paid_cap
        qr_paid = ZERO_MONEY
    elif payment_method == Invoice.PaymentMethod.QR:
        cash_paid = ZERO_MONEY
        card_paid = ZERO_MONEY
        qr_paid = net_paid_cap
    elif payment_method == Invoice.PaymentMethod.MIXED:
        if has_split_keys:
            change_given = max(ZERO_MONEY, amount_paid - net_paid_cap)
            cash_paid = max(ZERO_MONEY, cash_input - change_given)
            rem_cap = max(ZERO_MONEY, net_paid_cap - cash_paid)
            card_paid = min(card_input, rem_cap)
            rem_cap = max(ZERO_MONEY, rem_cap - card_paid)
            qr_paid = min(qr_input, rem_cap)
        else:
            # Preserve Stage 5A legacy MIXED behavior when no split breakdown was provided
            cash_paid = net_paid_cap
            card_paid = ZERO_MONEY
            qr_paid = ZERO_MONEY
    else:
        # CREDIT (optionally with upfront cash deposit)
        cash_paid = net_paid_cap
        card_paid = ZERO_MONEY
        qr_paid = ZERO_MONEY

    return {
        'amount_paid': amount_paid,
        'cash_paid_amount': cash_paid.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP),
        'card_paid_amount': card_paid.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP),
        'qr_paid_amount': qr_paid.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP),
        'payment_reference': cleaned_ref,
        'qr_provider': cleaned_provider,
        'confirmed_by_cashier': final_confirmed,
        'uses_qr': uses_qr,
        'flags': qr_flags,
        'flag_details': qr_notes,
    }
