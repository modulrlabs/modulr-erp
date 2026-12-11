import re
import urllib.parse
import uuid
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.db.models import Case, Count, F, OuterRef, Q, Subquery, Sum, When
from django.db.models.functions import Coalesce, Least
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from core.audit import log_audit_event
from core.mixins import validate_tenant_fk
from core.models import ShopSettings, User
from core.rbac import get_request_permissions
from inventory.models import Product, StockMovement

from .models import (
    CreditPayment,
    Customer,
    Invoice,
    InvoiceItem,
    PDCheque,
    PriceList,
    PriceListItem,
    RegisterShift,
    SalesReturn,
    SalesReturnItem,
    StoreExpense,
)
from .pos_helpers import (
    compute_invoice_tax,
    deduct_product_stock_and_batches,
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
from .returns_service import verify_manager_approver


class PriceListSerializer(serializers.ModelSerializer):
    """
    Serializer for shop-scoped PriceList headers (RETAIL, WHOLESALE, CUSTOM).
    Enforces at most one active default PriceList per shop.
    """

    kind_display = serializers.CharField(source='get_kind_display', read_only=True)
    item_count = serializers.SerializerMethodField()

    class Meta:
        model = PriceList
        fields = (
            'id',
            'public_id',
            'name',
            'kind',
            'kind_display',
            'is_default',
            'is_active',
            'item_count',
            'created_at',
            'updated_at',
        )
        read_only_fields = ('id', 'public_id', 'kind_display', 'item_count', 'created_at', 'updated_at')

    def get_item_count(self, obj) -> int:
        if hasattr(obj, 'item_count_agg') and obj.item_count_agg is not None:
            return int(obj.item_count_agg)
        return obj.items.count()

    def validate_name(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            raise serializers.ValidationError('Price list name is required.')
        return cleaned

    def validate(self, attrs):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        name = attrs.get('name', getattr(self.instance, 'name', '')).strip()
        is_default = attrs.get('is_default', getattr(self.instance, 'is_default', False))
        is_active = attrs.get('is_active', getattr(self.instance, 'is_active', True))

        if is_default and not is_active:
            raise serializers.ValidationError({
                'is_active': 'The default price list must remain active.'
            })

        if self.instance and self.instance.is_default and attrs.get('is_default') is False:
            raise serializers.ValidationError({
                'is_default': (
                    'Cannot unset the default price list directly; '
                    'mark another price list as default instead.'
                )
            })

        if shop and name:
            dup = PriceList.objects.filter(shop=shop, name__iexact=name)
            if self.instance:
                dup = dup.exclude(pk=self.instance.pk)
            if dup.exists():
                raise serializers.ValidationError({
                    'name': f"A price list named '{name}' already exists in your shop."
                })
        return attrs

    def create(self, validated_data):
        request = self.context.get('request')
        shop = validated_data.get('shop') or getattr(getattr(request, 'user', None), 'shop', None)
        with transaction.atomic():
            if validated_data.get('is_default'):
                PriceList.objects.select_for_update().filter(shop=shop, is_default=True).update(
                    is_default=False
                )
            return super().create(validated_data)

    def update(self, instance, validated_data):
        with transaction.atomic():
            if validated_data.get('is_default') and not instance.is_default:
                PriceList.objects.select_for_update().filter(
                    shop=instance.shop, is_default=True
                ).exclude(pk=instance.pk).update(is_default=False)
            return super().update(instance, validated_data)


class PriceListItemSerializer(serializers.ModelSerializer):
    """
    Serializer for PriceListItem rules (`price_list`, `product`, optional `unit`, `min_qty`, `price`).
    """

    price_list_public_id = serializers.UUIDField(source='price_list.public_id', read_only=True)
    price_list_name = serializers.CharField(source='price_list.name', read_only=True)
    product_public_id = serializers.UUIDField(source='product.public_id', read_only=True)
    product_name = serializers.CharField(source='product.name', read_only=True)
    unit_public_id = serializers.UUIDField(source='unit.public_id', read_only=True, default=None)
    unit_name = serializers.CharField(source='unit.name', read_only=True, default=None)

    class Meta:
        model = PriceListItem
        fields = (
            'id',
            'public_id',
            'price_list',
            'price_list_public_id',
            'price_list_name',
            'product',
            'product_public_id',
            'product_name',
            'unit',
            'unit_public_id',
            'unit_name',
            'min_qty',
            'price',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'price_list_public_id',
            'price_list_name',
            'product_public_id',
            'product_name',
            'unit_public_id',
            'unit_name',
            'created_at',
            'updated_at',
        )

    def validate_price_list(self, value):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name='price_list')

    def validate_product(self, value):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        product = validate_tenant_fk(value, shop, field_name='product')
        if product.is_deleted:
            raise serializers.ValidationError('Selected product has been deleted.')
        return product

    def validate_unit(self, value):
        if value is None:
            return None
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name='unit')

    def validate_min_qty(self, value):
        if value is None or value <= Decimal('0.000'):
            raise serializers.ValidationError('Minimum quantity must be greater than zero.')
        return value

    def validate_price(self, value):
        if value is None or value < Decimal('0.00'):
            raise serializers.ValidationError('Price cannot be negative.')
        return value

    def validate(self, attrs):
        price_list = attrs.get('price_list', getattr(self.instance, 'price_list', None))
        product = attrs.get('product', getattr(self.instance, 'product', None))
        unit = attrs.get('unit', getattr(self.instance, 'unit', None))
        min_qty = attrs.get('min_qty', getattr(self.instance, 'min_qty', Decimal('1.000')))

        if unit is not None and product is not None and unit.product_id != product.id:
            raise serializers.ValidationError({
                'unit': 'Selected packaging unit does not belong to the chosen product.'
            })

        if price_list is not None and product is not None:
            dup = PriceListItem.objects.filter(
                price_list=price_list,
                product=product,
                min_qty=min_qty,
            )
            if unit is not None:
                dup = dup.filter(unit=unit)
            else:
                dup = dup.filter(unit__isnull=True)
            if self.instance:
                dup = dup.exclude(pk=self.instance.pk)
            if dup.exists():
                raise serializers.ValidationError({
                    'min_qty': 'A price rule already exists for this product, unit, and min_qty tier.'
                })
        return attrs


class CustomerSerializer(serializers.ModelSerializer):
    """
    Serializer for Customer details and Credit Ledger balance.
    """
    price_list_public_id = serializers.UUIDField(
        source='price_list.public_id', read_only=True, default=None
    )
    price_list_name = serializers.CharField(
        source='price_list.name', read_only=True, default=None
    )

    class Meta:
        model = Customer
        fields = (
            'id',
            'public_id',
            'name',
            'phone',
            'address',
            'total_credit_balance',
            'credit_limit',
            'price_list',
            'price_list_public_id',
            'price_list_name',
            'created_at',
            'updated_at',
        )
        # WHY total_credit_balance is read_only:
        # A user must NEVER directly overwrite a customer's credit balance via PUT/PATCH!
        # Balance must ONLY change via authenticated sales (invoices) or audited credit settlements.
        read_only_fields = (
            'id',
            'public_id',
            'total_credit_balance',
            'price_list_public_id',
            'price_list_name',
            'created_at',
            'updated_at',
        )

    def validate_price_list(self, value):
        if value is None:
            return None
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name='price_list')


class InvoiceItemSerializer(serializers.ModelSerializer):
    """
    Serializer for line items within an invoice.
    """
    product_name = serializers.CharField(source='product.name', read_only=True)
    unit_public_id = serializers.UUIDField(source='unit.public_id', read_only=True, default=None)
    display_line = serializers.SerializerMethodField()

    class Meta:
        model = InvoiceItem
        fields = (
            'id',
            'product',
            'product_name',
            'unit',
            'unit_public_id',
            'unit_name_snapshot',
            'unit_factor_snapshot',
            'qty_in_unit',
            'quantity',
            'unit_price',
            'cost_price_at_sale',
            'line_total',
            'display_line',
        )
        read_only_fields = fields

    def __init__(self, *args, **kwargs):
        """
        WHY: Maintain security consistency.
        Cashiers must not see wholesale cost price snapshots.
        """
        super().__init__(*args, **kwargs)
        request = self.context.get('request')
        if request and 'inventory.view_cost_price' not in get_request_permissions(request):
            self.fields.pop('cost_price_at_sale', None)

    def get_display_line(self, obj) -> str:
        qty = obj.qty_in_unit if obj.qty_in_unit is not None else obj.quantity
        qty_str = f'{qty.normalize():f}' if qty == qty.to_integral_value() else f'{qty:.3f}'.rstrip('0').rstrip('.')
        unit_label = obj.unit_name_snapshot or getattr(obj.product, 'unit_of_measure', '') or 'pcs'
        return f"{qty_str} {unit_label} @ Rs. {obj.unit_price:.2f}"


class InvoiceItemInputSerializer(serializers.Serializer):
    """
    Input serializer for each item being rung up at checkout.
    Supports optional packaging unit (`unit_id` or `unit`) and fractional quantities.
    """
    product_id = serializers.IntegerField(required=True)
    unit_id = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    unit = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=True,
        min_value=Decimal('0.001')
    )


class InvoiceCheckoutSerializer(serializers.Serializer):
    """
    Handles Atomic POS Checkout: POST /api/sales/invoices/

    WHY:
    A POS sale involves 5 distinct, interdependent database actions:
    1. Stock check & deduction with select_for_update() row locks.
    2. Generating the invoice header with auto-sequenced numbering.
    3. Creating line items with cost-price snapshots.
    4. Recording immutable StockMovement ledger entries.
    5. Updating customer debt ledger if payment is credit / pay-later.
    All 5 MUST execute inside transaction.atomic() to guarantee financial integrity.
    """
    customer = serializers.PrimaryKeyRelatedField(
        queryset=Customer.objects.all(),
        required=False,
        allow_null=True,
        default=None,
        help_text="Customer ID. Required only if payment involves store credit."
    )
    payment_method = serializers.ChoiceField(
        choices=Invoice.PaymentMethod.choices,
        default=Invoice.PaymentMethod.CASH
    )
    discount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        min_value=Decimal('0.00')
    )
    amount_paid = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        default=Decimal('0.00'),
        min_value=Decimal('0.00')
    )
    notes = serializers.CharField(
        required=False,
        allow_blank=True,
        default=""
    )
    customer_phone = serializers.CharField(
        max_length=20,
        required=False,
        allow_blank=True,
        allow_null=True,
        default=""
    )
    shift_id = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        default=None,
        help_text="Optional active RegisterShift public_id (UUID) or integer ID."
    )
    items = InvoiceItemInputSerializer(
        many=True,
        allow_empty=False,
        help_text="List of products and quantities purchased."
    )
    price_list_id = serializers.CharField(
        required=False,
        allow_null=True,
        allow_blank=True,
        default=None,
        help_text="Optional explicit PriceList ID/UUID (non-default requires OWNER/MANAGER or approval PIN).",
    )
    approver_username = serializers.CharField(required=False, allow_blank=True, default='')
    approver_password = serializers.CharField(required=False, allow_blank=True, default='', write_only=True)
    approver_pin = serializers.CharField(required=False, allow_blank=True, default='', write_only=True)
    payment_reference = serializers.CharField(
        max_length=40,
        required=False,
        allow_blank=True,
        allow_null=True,
        default='',
    )
    qr_provider = serializers.CharField(
        max_length=16,
        required=False,
        allow_blank=True,
        allow_null=True,
        default='',
    )
    confirmed_by_cashier = serializers.BooleanField(required=False, default=True)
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

    def validate_customer(self, value):
        """
        WHY: Prevent Cross-Tenant IDOR attacks (ARCHITECTURE.md Rule B).
        Customer must belong to the active shop.
        """
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name="customer")

    def validate_customer_phone(self, value):
        cleaned = re.sub(r'[\s\-()]', '', (value or '').strip())
        if not cleaned:
            return ''
        if not re.match(r'^(0\d{9}|\+?94\d{9})$', cleaned):
            raise serializers.ValidationError(
                "Enter a valid Sri Lankan phone number (e.g. 0771234567 or +94771234567)."
            )
        return cleaned.lstrip('+')

    def create(self, validated_data):
        request = self.context['request']
        shop = request.user.shop
        cashier = request.user
        user_perms = get_request_permissions(request)

        customer = validated_data.get('customer')
        payment_method = validated_data.get('payment_method')
        discount = validated_data.get('discount', Decimal('0.00'))
        if discount > Decimal('0.00') and 'sales.apply_discount' not in user_perms:
            raise PermissionDenied("You do not have permission to apply invoice discounts.")
        amount_paid = validated_data.get('amount_paid', Decimal('0.00'))
        notes = validated_data.get('notes', '')
        customer_phone = (validated_data.get('customer_phone') or '').strip()
        if not customer_phone and customer and getattr(customer, 'phone', ''):
            customer_phone = re.sub(r'[\s\-()]', '', customer.phone.strip()).lstrip('+')[:20]
        raw_shift_id = (validated_data.get('shift_id') or '').strip()
        idempotency_key = validated_data.get('idempotency_key')
        items_data = validated_data.get('items', [])

        raw_price_list_id = validated_data.get('price_list_id')
        approver_username = validated_data.get('approver_username', '')
        approver_password = validated_data.get('approver_password', '')
        approver_pin = validated_data.get('approver_pin', '')

        split_payments = validated_data.get('split_payments')
        if split_payments is None and any(
            validated_data.get(k) is not None for k in ('cash_amount', 'card_amount', 'qr_amount')
        ):
            split_payments = {
                'cash': validated_data.get('cash_amount'),
                'card': validated_data.get('card_amount'),
                'qr': validated_data.get('qr_amount'),
            }

        product_ids = [item['product_id'] for item in items_data]
        unique_product_ids = set(product_ids)

        # ----------------------------------------------------------------------
        # ATOMIC TRANSACTION BLOCK WITH ROW-LEVEL CONCURRENCY LOCKS
        # ----------------------------------------------------------------------
        with transaction.atomic():
            shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()

            shift = resolve_active_open_shift(
                shop=shop,
                user=cashier,
                raw_shift_id=raw_shift_id,
                required=bool(shop_settings and shop_settings.require_pos_shift),
                required_message="An open cash register shift is required before billing.",
            )

            explicit_price_list, list_override_approver = resolve_explicit_price_list(
                shop=shop,
                actor=cashier,
                raw_price_list_ref=raw_price_list_id,
                shop_settings=shop_settings,
                approver_username=approver_username,
                approver_password=approver_password,
                approver_pin=approver_pin,
                strict_role=True,
            )

            products_qs = (
                Product.objects.select_for_update()
                .filter(id__in=unique_product_ids, shop=shop, is_deleted=False)
            )
            products_by_id = {p.id: p for p in products_qs}

            # Validate that all requested products were found in this tenant
            if len(products_by_id) != len(unique_product_ids):
                raise serializers.ValidationError(
                    {"items": "One or more products are invalid or unavailable."}
                )

            # Resolve unit conversions per line while aggregating BASE stock deduction per product
            subtotal = Decimal('0.00')
            base_qty_by_product: dict[int, Decimal] = {}
            line_items_to_create = []
            matched_price_lists: list[PriceList] = []

            for item in items_data:
                product = products_by_id[item['product_id']]
                raw_unit_ref = item.get('unit_id') or item.get('unit')
                unit_info = resolve_line_unit_and_qty(
                    shop,
                    product,
                    raw_unit_ref=raw_unit_ref,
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
                    explicit_price_list=explicit_price_list,
                )
                unit_price = price_res['unit_price']
                if price_res['price_list'] is not None:
                    matched_price_lists.append(price_res['price_list'])

                line_total = (qty_in_unit * unit_price).quantize(
                    Decimal('0.01'), rounding=ROUND_HALF_UP
                )
                subtotal += line_total

                line_items_to_create.append({
                    'product': product,
                    'unit': unit,
                    'unit_name_snapshot': unit_info['unit_name'],
                    'unit_factor_snapshot': unit_info['factor'],
                    'qty_in_unit': qty_in_unit,
                    'quantity': base_qty,
                    'base_qty': base_qty,
                    'unit_price': unit_price,
                    'cost_price_at_sale': product.cost_price,
                    'line_total': line_total,
                })

            # Deduct BASE quantities and FEFO batches once per locked product
            for pid, total_base_qty in base_qty_by_product.items():
                deduct_product_stock_and_batches(shop, products_by_id[pid], total_base_qty)

            # Validate discount range & enforce Cashier Discount Cap AFTER price resolution
            if discount < Decimal('0.00') or discount > subtotal:
                raise serializers.ValidationError({
                    'discount': 'Discount must be between 0.00 and the invoice subtotal.'
                })

            if cashier.role == User.Role.CASHIER:
                max_cap_pct = (
                    shop_settings.cashier_max_discount_pct
                    if shop_settings
                    else Decimal('0.00')
                )
                max_allowed_discount = (
                    subtotal * max_cap_pct / Decimal('100.00')
                ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                if discount > max_allowed_discount:
                    raise serializers.ValidationError({
                        'discount': (
                            f'Discount exceeds the maximum allowed cap of '
                            f'{max_cap_pct}% (Rs. {max_allowed_discount}).'
                        )
                    })

            # Evaluate below-cost policy (OFF / WARN / BLOCK)
            below_cost_policy = (
                shop_settings.block_sale_below_cost
                if shop_settings
                else ShopSettings.BelowCostPolicy.OFF
            )
            below_cost_findings = evaluate_below_cost_lines(
                line_items=line_items_to_create,
                subtotal=subtotal,
                discount=discount,
                include_cost_values='inventory.view_cost_price' in user_perms,
            )
            below_cost_warning = False
            override_approver = list_override_approver

            if below_cost_findings:
                if below_cost_policy == ShopSettings.BelowCostPolicy.WARN:
                    below_cost_warning = True
                elif below_cost_policy == ShopSettings.BelowCostPolicy.BLOCK:
                    below_cost_warning = True
                    if getattr(cashier, 'role', None) in (User.Role.OWNER, User.Role.MANAGER):
                        override_approver = override_approver or cashier
                    else:
                        has_creds = bool(
                            (approver_username or '').strip()
                            and (approver_password or (approver_pin or '').strip())
                        )
                        if not has_creds:
                            raise PermissionDenied(
                                'Selling below wholesale cost is blocked. Owner or Manager approval is required.'
                            )
                        override_approver = verify_manager_approver(
                            shop=shop,
                            approver_username=approver_username,
                            approver_password=approver_password,
                            approver_pin=approver_pin,
                        )

            # Authoritative Tax Calculation (NONE / EXCLUSIVE / INCLUSIVE)
            taxable_base = subtotal - discount
            tax_mode, tax_rate_pct, tax_label, tax_amount, total_amount = compute_invoice_tax(
                shop_settings, taxable_base
            )

            payment_info = resolve_payment_splits_and_qr(
                shop_settings=shop_settings,
                payment_method=payment_method,
                amount_paid=amount_paid,
                total_amount=total_amount,
                exchange_credit_applied=Decimal('0.00'),
                split_payments=split_payments,
                payment_reference=validated_data.get('payment_reference', ''),
                qr_provider=validated_data.get('qr_provider', ''),
                confirmed_by_cashier=validated_data.get('confirmed_by_cashier', True),
                strict=True,
            )
            amount_paid = payment_info['amount_paid']

            # Calculate remaining credit (debt)
            credit_amount = max(Decimal('0.00'), total_amount - amount_paid)

            # ------------------------------------------------------------------
            # MODULAR FEATURE FLAG CHECK (Credit Module)
            # ------------------------------------------------------------------
            if credit_amount > Decimal('0.00') or payment_method == Invoice.PaymentMethod.CREDIT:
                if not shop.enable_credit_module:
                    raise serializers.ValidationError(
                        "Credit sales are disabled for your shop subscription. "
                        "Payment must cover the full total amount."
                    )
                if not customer:
                    raise serializers.ValidationError(
                        "A registered customer is required when selling on credit (Pay Later)."
                    )

                # Atomically update customer credit ledger
                customer.total_credit_balance += credit_amount
                customer.save(update_fields=['total_credit_balance', 'updated_at'])

            # Check 48h QR reference reuse (still saves bill, flags for OWNER/MANAGER review)
            qr_reused_match = None
            sync_flags: list[str] = []
            sync_review_status = Invoice.SyncReviewStatus.NONE
            sync_flag_details = ''
            if payment_info['uses_qr'] and payment_info['payment_reference']:
                qr_reused_match = check_qr_reference_reused_48h(
                    shop, payment_info['payment_reference']
                )
                if qr_reused_match is not None:
                    sync_flags.append('QR_REFERENCE_REUSED')
                    sync_review_status = Invoice.SyncReviewStatus.FLAGGED
                    sync_flag_details = (
                        f"QR reference '{payment_info['payment_reference']}' was already used on "
                        f"invoice {qr_reused_match.invoice_number} within the last 48 hours."
                    )

            resolved_header_price_list = (
                explicit_price_list
                or (matched_price_lists[0] if matched_price_lists else None)
            )

            # ------------------------------------------------------------------
            # GENERATE SEQUENTIAL INVOICE NUMBER
            # Format: INV-<YYYYMMDD>-<0001>
            # ------------------------------------------------------------------
            invoice_number = generate_next_invoice_number(shop)

            # Create Invoice Header
            invoice = Invoice.objects.create(
                shop=shop,
                invoice_number=invoice_number,
                customer=customer,
                customer_phone=customer_phone,
                cashier=cashier,
                shift=shift,
                subtotal=subtotal,
                discount=discount,
                tax_mode=tax_mode,
                tax_rate_pct=tax_rate_pct,
                tax_label=tax_label,
                tax_amount=tax_amount,
                total_amount=total_amount,
                payment_method=payment_method,
                amount_paid=amount_paid,
                cash_paid_amount=payment_info['cash_paid_amount'],
                card_paid_amount=payment_info['card_paid_amount'],
                qr_paid_amount=payment_info['qr_paid_amount'],
                payment_reference=payment_info['payment_reference'],
                qr_provider=payment_info['qr_provider'],
                confirmed_by_cashier=payment_info['confirmed_by_cashier'],
                credit_amount=credit_amount,
                price_list_used=resolved_header_price_list,
                below_cost_warning=below_cost_warning,
                price_override_approved_by=override_approver,
                sync_review_status=sync_review_status,
                sync_flags=sync_flags,
                sync_flag_details=sync_flag_details,
                notes=notes,
                idempotency_key=idempotency_key,
            )

            # Create Invoice Line Items and StockMovement ledger records
            for item_data in line_items_to_create:
                InvoiceItem.objects.create(
                    shop=shop,
                    invoice=invoice,
                    product=item_data['product'],
                    unit=item_data['unit'],
                    unit_name_snapshot=item_data['unit_name_snapshot'],
                    unit_factor_snapshot=item_data['unit_factor_snapshot'],
                    qty_in_unit=item_data['qty_in_unit'],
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
                    reference_id=str(invoice.public_id),
                    notes=f"Sold on invoice {invoice.invoice_number}",
                    performed_by=cashier,
                )

            # Record audit event for invoice creation
            log_audit_event(
                action='INVOICE_CREATED',
                target_model='Invoice',
                target_id=str(invoice.public_id),
                shop=shop,
                actor=cashier,
                after_state={
                    'invoice_number': invoice.invoice_number,
                    'total_amount': invoice.total_amount,
                    'payment_method': invoice.payment_method,
                    'amount_paid': invoice.amount_paid,
                    'credit_amount': invoice.credit_amount,
                    'item_count': len(line_items_to_create),
                    'qr_paid_amount': payment_info['qr_paid_amount'],
                    'payment_reference': payment_info['payment_reference'],
                }
            )

            # Record audit event if discount was applied
            if discount > Decimal('0.00'):
                log_audit_event(
                    action='DISCOUNT_APPLIED',
                    target_model='Invoice',
                    target_id=str(invoice.public_id),
                    shop=shop,
                    actor=cashier,
                    after_state={
                        'invoice_number': invoice.invoice_number,
                        'subtotal': subtotal,
                        'discount': discount,
                        'total_amount': total_amount,
                    }
                )

            if explicit_price_list and not explicit_price_list.is_default:
                log_audit_event(
                    action='PRICE_LIST_OVERRIDE',
                    target_model='Invoice',
                    target_id=str(invoice.public_id),
                    shop=shop,
                    actor=cashier,
                    after_state={
                        'invoice_number': invoice.invoice_number,
                        'price_list': explicit_price_list.name,
                        'approved_by': override_approver.username if override_approver else None,
                    },
                )

            if below_cost_warning and below_cost_findings:
                log_audit_event(
                    action='BELOW_COST_SALE',
                    target_model='Invoice',
                    target_id=str(invoice.public_id),
                    shop=shop,
                    actor=cashier,
                    after_state={
                        'invoice_number': invoice.invoice_number,
                        'policy': below_cost_policy,
                        'approved_by': override_approver.username if override_approver else None,
                        'products': [f['product_name'] for f in below_cost_findings],
                    },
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
                    },
                )

            return invoice


class PricePreviewRequestSerializer(serializers.Serializer):
    """
    Read-only POS price preview serializer (`POST /api/sales/price-preview/`).
    """

    customer = serializers.PrimaryKeyRelatedField(
        queryset=Customer.objects.all(),
        required=False,
        allow_null=True,
        default=None,
    )
    price_list_id = serializers.CharField(
        required=False,
        allow_null=True,
        allow_blank=True,
        default=None,
    )
    discount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        default=Decimal('0.00'),
        min_value=Decimal('0.00'),
    )
    items = InvoiceItemInputSerializer(many=True, allow_empty=False)

    def validate_customer(self, value):
        if value is None:
            return None
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name='customer')


class SalesReturnItemSerializer(serializers.ModelSerializer):
    """
    Serializer for line items in a SalesReturn transaction.
    """
    product_name = serializers.CharField(source='product.name', read_only=True)
    condition_display = serializers.CharField(source='get_condition_display', read_only=True)
    unit_public_id = serializers.UUIDField(source='unit.public_id', read_only=True, default=None)
    return_qty = serializers.DecimalField(
        source='quantity', max_digits=12, decimal_places=3, read_only=True
    )
    unit_refund_price = serializers.DecimalField(
        source='unit_price', max_digits=10, decimal_places=2, read_only=True
    )
    line_refund_amount = serializers.DecimalField(
        source='line_total', max_digits=12, decimal_places=2, read_only=True
    )
    unit_cost_snapshot = serializers.DecimalField(
        source='cost_price_at_sale', max_digits=10, decimal_places=2, read_only=True
    )
    display_line = serializers.SerializerMethodField()

    class Meta:
        model = SalesReturnItem
        fields = (
            'id',
            'public_id',
            'product',
            'product_name',
            'invoice_item',
            'unit',
            'unit_public_id',
            'unit_name_snapshot',
            'unit_factor_snapshot',
            'qty_in_unit',
            'quantity',
            'return_qty',
            'condition',
            'condition_display',
            'unit_price',
            'unit_refund_price',
            'cost_price_at_sale',
            'unit_cost_snapshot',
            'line_total',
            'line_refund_amount',
            'display_line',
        )
        read_only_fields = fields

    def get_display_line(self, obj) -> str:
        qty = obj.qty_in_unit if obj.qty_in_unit is not None else obj.quantity
        qty_str = f'{qty.normalize():f}' if qty == qty.to_integral_value() else f'{qty:.3f}'.rstrip('0').rstrip('.')
        unit_label = obj.unit_name_snapshot or getattr(obj.product, 'unit_of_measure', '') or 'pcs'
        return f"{qty_str} {unit_label} @ Rs. {obj.unit_price:.2f}"

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get('request')
        if request and 'inventory.view_cost_price' not in get_request_permissions(request):
            data.pop('cost_price_at_sale', None)
            data.pop('unit_cost_snapshot', None)
        return data


class SalesReturnSerializer(serializers.ModelSerializer):
    """
    Serializer for SalesReturn / Credit Note records.
    """
    items = SalesReturnItemSerializer(many=True, read_only=True)
    processed_by_name = serializers.CharField(source='processed_by.username', read_only=True)
    approved_by_name = serializers.CharField(
        source='approved_by.username', read_only=True, default=None
    )
    invoice_number = serializers.CharField(source='invoice.invoice_number', read_only=True)
    original_invoice_public_id = serializers.UUIDField(source='invoice.public_id', read_only=True)
    credit_note_number = serializers.SerializerMethodField()
    refund_method_display = serializers.CharField(
        source='get_refund_method_display', read_only=True
    )
    shift_public_id = serializers.UUIDField(source='shift.public_id', read_only=True, default=None)
    exchange_invoice_public_id = serializers.UUIDField(
        source='exchange_invoice.public_id', read_only=True, default=None
    )
    exchange_invoice_number = serializers.CharField(
        source='exchange_invoice.invoice_number', read_only=True, default=None
    )
    exchange_invoice_total = serializers.DecimalField(
        source='exchange_invoice.total_amount',
        max_digits=12,
        decimal_places=2,
        read_only=True,
        default=None,
    )
    exchange_invoice_amount_paid = serializers.DecimalField(
        source='exchange_invoice.amount_paid',
        max_digits=12,
        decimal_places=2,
        read_only=True,
        default=None,
    )

    class Meta:
        model = SalesReturn
        fields = (
            'id',
            'public_id',
            'return_number',
            'credit_note_number',
            'invoice',
            'original_invoice_public_id',
            'invoice_number',
            'shift_public_id',
            'refund_method',
            'refund_method_display',
            'exchange_invoice',
            'exchange_invoice_public_id',
            'exchange_invoice_number',
            'exchange_invoice_total',
            'exchange_invoice_amount_paid',
            'reason',
            'total_refund_amount',
            'total_cost_reversed',
            'credit_reversed',
            'cash_refunded',
            'qr_refunded',
            'qr_reference',
            'processed_by',
            'processed_by_name',
            'approved_by',
            'approved_by_name',
            'items',
            'created_at',
        )
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get('request')
        if request and 'inventory.view_cost_price' not in get_request_permissions(request):
            data.pop('total_cost_reversed', None)
        return data

    def get_credit_note_number(self, obj: SalesReturn) -> str:
        return obj.credit_note_number or obj.return_number


class InvoiceSerializer(serializers.ModelSerializer):
    """
    Detailed read serializer for Invoices, including line items and WhatsApp receipt share link.
    """
    items = InvoiceItemSerializer(many=True, read_only=True)
    returns = SalesReturnSerializer(many=True, read_only=True)
    customer_name = serializers.CharField(source='customer.name', read_only=True, default="Walk-in Customer")
    customer_phone = serializers.SerializerMethodField()
    cashier_name = serializers.CharField(source='cashier.username', read_only=True)
    shift_public_id = serializers.UUIDField(source='shift.public_id', read_only=True, default=None)
    shift_counter_name = serializers.CharField(source='shift.counter_name', read_only=True, default=None)
    offline_device_code = serializers.CharField(
        source='offline_device.device_code',
        read_only=True,
        default=None,
    )
    sync_review_status_display = serializers.CharField(
        source='get_sync_review_status_display',
        read_only=True,
    )
    sync_resolved_by_name = serializers.CharField(
        source='sync_resolved_by.username',
        read_only=True,
        default=None,
    )
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    payment_method_display = serializers.SerializerMethodField()
    qr_provider_display = serializers.CharField(source='get_qr_provider_display', read_only=True)
    price_list_used_public_id = serializers.UUIDField(
        source='price_list_used.public_id', read_only=True, default=None
    )
    price_list_used_name = serializers.CharField(
        source='price_list_used.name', read_only=True, default=None
    )
    price_override_approved_by_name = serializers.CharField(
        source='price_override_approved_by.username', read_only=True, default=None
    )
    whatsapp_share_url = serializers.SerializerMethodField()

    class Meta:
        model = Invoice
        fields = (
            'id',
            'public_id',
            'invoice_number',
            'status',
            'status_display',
            'customer',
            'customer_name',
            'customer_phone',
            'cashier',
            'cashier_name',
            'shift_public_id',
            'shift_counter_name',
            'subtotal',
            'discount',
            'tax_mode',
            'tax_rate_pct',
            'tax_label',
            'tax_amount',
            'total_amount',
            'payment_method',
            'payment_method_display',
            'amount_paid',
            'cash_paid_amount',
            'card_paid_amount',
            'qr_paid_amount',
            'payment_reference',
            'qr_provider',
            'qr_provider_display',
            'confirmed_by_cashier',
            'credit_amount',
            'exchange_credit_applied',
            'price_list_used',
            'price_list_used_public_id',
            'price_list_used_name',
            'below_cost_warning',
            'price_override_approved_by',
            'price_override_approved_by_name',
            'notes',
            'void_reason',
            'voided_at',
            'voided_by',
            'idempotency_key',
            'client_uuid',
            'is_offline_synced',
            'offline_device',
            'offline_device_code',
            'offline_sequence_no',
            'offline_bill_number',
            'offline_payload_hash',
            'client_created_at',
            'sync_review_status',
            'sync_review_status_display',
            'sync_flags',
            'resolved_flags',
            'sync_flag_details',
            'offline_credit_posted',
            'offline_credit_action',
            'sync_resolved_by',
            'sync_resolved_by_name',
            'sync_resolved_at',
            'sync_resolution_notes',
            'items',
            'returns',
            'whatsapp_share_url',
            'created_at',
            'updated_at',
        )
        read_only_fields = fields

    def get_payment_method_display(self, obj) -> str:
        if obj.payment_method == Invoice.PaymentMethod.QR:
            return 'Paid by QR (confirmed by cashier)'
        if obj.payment_method == Invoice.PaymentMethod.MIXED and obj.qr_paid_amount > Decimal('0.00'):
            return 'Split Payment (includes QR confirmed by cashier)'
        return obj.get_payment_method_display()

    def get_customer_phone(self, obj) -> str:
        if getattr(obj, 'customer_phone', ''):
            return obj.customer_phone
        if obj.customer and obj.customer.phone:
            return obj.customer.phone
        return ""

    def get_whatsapp_share_url(self, obj) -> str:
        """
        Generates a direct WhatsApp click-to-chat URL with an automated receipt text:
        https://wa.me/<phone>?text=<encoded_receipt_text>

        WHY:
        Enables paperless POS receipts! Cashiers can click this link to instantly
        dispatch an itemized bill directly to the customer's WhatsApp.
        """
        phone = obj.customer_phone or (obj.customer.phone if obj.customer else "")
        # Clean phone number (strip whitespace, hyphens, and leading zero for international format)
        cleaned_phone = "".join(filter(str.isdigit, phone))
        if cleaned_phone.startswith('0'):
            cleaned_phone = '94' + cleaned_phone[1:]  # Default to Sri Lanka +94 if local 07x format

        lines = [
            f"🧾 *{obj.shop.name} - RECEIPT*",
            f"Invoice: {obj.invoice_number}",
            f"Status: {obj.get_status_display()}",
            f"Date: {obj.created_at.strftime('%Y-%m-%d %H:%M')}",
            "----------------------------",
        ]
        for item in obj.items.all():
            if item.unit_name_snapshot and item.qty_in_unit is not None:
                qty_val = item.qty_in_unit
                qty_str = (
                    f'{qty_val.normalize():f}'
                    if qty_val == qty_val.to_integral_value()
                    else f'{qty_val:.3f}'.rstrip('0').rstrip('.')
                )
                lines.append(
                    f"• {item.product.name} - {qty_str} {item.unit_name_snapshot} "
                    f"@ Rs. {item.unit_price:.2f} = Rs. {item.line_total:.2f}"
                )
            else:
                lines.append(f"• {item.product.name} x {item.quantity} = Rs. {item.line_total:.2f}")

        pay_label = self.get_payment_method_display(obj)
        lines.extend([
            "----------------------------",
            f"*Total:* Rs. {obj.total_amount:.2f}",
            f"*Paid:* Rs. {obj.amount_paid:.2f} ({pay_label})",
        ])
        if obj.payment_reference:
            lines.append(f"Ref: {obj.payment_reference}")

        if obj.credit_amount > 0:
            lines.append(f"*Balance Due (Credit):* Rs. {obj.credit_amount:.2f}")

        lines.extend([
            "----------------------------",
            "Thank you for shopping with us! 🙏",
        ])

        full_message = "\n".join(lines)
        encoded_message = urllib.parse.quote(full_message)

        if cleaned_phone:
            return f"https://wa.me/{cleaned_phone}?text={encoded_message}"
        return f"https://wa.me/?text={encoded_message}"


class InvoiceVoidSerializer(serializers.Serializer):
    """
    Input serializer for voiding an invoice.
    """
    reason = serializers.CharField(
        required=True,
        min_length=3,
        help_text="Reason for voiding the invoice."
    )


class SalesReturnItemInputSerializer(serializers.Serializer):
    """
    Input serializer for individual line items being returned.
    """
    invoice_item_id = serializers.IntegerField(
        required=False,
        help_text="Primary key (or public_id) of the InvoiceItem."
    )
    product_id = serializers.IntegerField(
        required=False,
        help_text="Product primary key if invoice_item_id is not supplied."
    )
    unit_id = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    unit = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=True,
        min_value=Decimal('0.001'),
        help_text="Quantity being returned."
    )

    def validate(self, attrs):
        if not attrs.get('invoice_item_id') and not attrs.get('product_id'):
            raise serializers.ValidationError("Either 'invoice_item_id' or 'product_id' is required.")
        return attrs


class SalesReturnCreateSerializer(serializers.Serializer):
    """
    Input serializer for processing a merchandise return / credit note.
    """
    reason = serializers.CharField(
        required=True,
        min_length=3,
        help_text="Reason for return."
    )
    items = SalesReturnItemInputSerializer(
        many=True,
        allow_empty=False,
        help_text="List of items and quantities being returned."
    )


class Stage9SalesReturnItemInputSerializer(serializers.Serializer):
    """
    Input serializer for individual line items in POST /api/sales/returns/.
    """
    invoice_item_id = serializers.IntegerField(required=False)
    product_id = serializers.IntegerField(required=False)
    unit_id = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    unit = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=False,
        min_value=Decimal('0.001'),
    )
    return_qty = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=False,
        min_value=Decimal('0.001'),
    )
    condition = serializers.ChoiceField(
        choices=SalesReturnItem.Condition.choices,
        required=False,
        default=SalesReturnItem.Condition.RESTOCK,
    )

    def validate(self, attrs):
        if not attrs.get('invoice_item_id') and not attrs.get('product_id'):
            raise serializers.ValidationError("Either 'invoice_item_id' or 'product_id' is required.")
        if attrs.get('return_qty') is None and attrs.get('quantity') is None:
            raise serializers.ValidationError("Either 'return_qty' or 'quantity' is required.")
        return attrs


class Stage9SalesReturnCreateSerializer(serializers.Serializer):
    """
    Input serializer for audit-safe returns, refunds, and exchanges: POST /api/sales/returns/.
    """
    original_invoice = serializers.CharField(required=False, allow_blank=True, default='')
    invoice = serializers.CharField(required=False, allow_blank=True, default='')
    refund_method = serializers.ChoiceField(
        choices=SalesReturn.RefundMethod.choices,
        required=False,
        default=SalesReturn.RefundMethod.CASH,
    )
    qr_reference = serializers.CharField(
        max_length=40, required=False, allow_blank=True, default=''
    )
    payment_reference = serializers.CharField(
        max_length=40, required=False, allow_blank=True, default=''
    )
    qr_provider = serializers.CharField(
        max_length=16, required=False, allow_blank=True, default=''
    )
    reason = serializers.CharField(required=False, allow_blank=True, default='')
    items = Stage9SalesReturnItemInputSerializer(many=True, allow_empty=False)
    shift_id = serializers.CharField(required=False, allow_blank=True, default='')
    approver_username = serializers.CharField(required=False, allow_blank=True, default='')
    approver_password = serializers.CharField(
        required=False, allow_blank=True, default='', write_only=True
    )
    approver_pin = serializers.CharField(
        required=False, allow_blank=True, default='', write_only=True
    )
    exchange_items = InvoiceItemInputSerializer(many=True, required=False, default=list)
    exchange_payment_method = serializers.ChoiceField(
        choices=[
            Invoice.PaymentMethod.CASH,
            Invoice.PaymentMethod.CARD,
            Invoice.PaymentMethod.QR,
        ],
        required=False,
        default=Invoice.PaymentMethod.CASH,
    )
    exchange_amount_paid = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
        min_value=Decimal('0.00'),
        default=None,
    )

    def validate(self, attrs):
        raw_inv = (attrs.get('original_invoice') or attrs.get('invoice') or '').strip()
        if not raw_inv:
            raise serializers.ValidationError({
                'original_invoice': "Either 'original_invoice' or 'invoice' ID/UUID is required."
            })
        attrs['resolved_invoice_ref'] = raw_inv
        if attrs.get('refund_method') == SalesReturn.RefundMethod.EXCHANGE:
            if not attrs.get('exchange_items'):
                raise serializers.ValidationError({
                    'exchange_items': "Select at least one replacement item when refund_method is EXCHANGE."
                })
        return attrs


class CreditPaymentSerializer(serializers.ModelSerializer):
    """
    Handles Credit Settlements: POST /api/sales/credit-payments/
    Atomically decreases customer.total_credit_balance.
    """
    customer_name = serializers.CharField(source='customer.name', read_only=True)
    received_by_name = serializers.CharField(source='received_by.username', read_only=True)

    class Meta:
        model = CreditPayment
        fields = (
            'id',
            'public_id',
            'customer',
            'customer_name',
            'amount_paid',
            'payment_method',
            'notes',
            'received_by',
            'received_by_name',
            'created_at',
        )
        read_only_fields = ('id', 'public_id', 'customer_name', 'received_by', 'received_by_name', 'created_at')

    def validate_customer(self, value):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name="customer")

    def validate_amount_paid(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError("Payment amount must be greater than zero.")
        return value

    def create(self, validated_data):
        request = self.context['request']
        shop = validated_data.get('shop') or request.user.shop
        customer = validated_data['customer']
        amount_paid = validated_data['amount_paid']

        with transaction.atomic():
            # Lock customer row to prevent concurrent settlement inconsistencies
            customer_locked = Customer.objects.select_for_update().get(id=customer.id, shop=shop)
            old_balance = customer_locked.total_credit_balance

            # Deduct paid amount from credit balance
            customer_locked.total_credit_balance = max(
                Decimal('0.00'),
                customer_locked.total_credit_balance - amount_paid
            )
            customer_locked.save(update_fields=['total_credit_balance', 'updated_at'])

            payment = CreditPayment.objects.create(
                shop=shop,
                customer=customer_locked,
                amount_paid=amount_paid,
                payment_method=validated_data.get('payment_method', CreditPayment.PaymentMethod.CASH),
                notes=validated_data.get('notes', ''),
                received_by=request.user,
            )

            log_audit_event(
                action='CREDIT_PAYMENT_RECORDED',
                target_model='CreditPayment',
                target_id=str(payment.public_id),
                shop=shop,
                actor=request.user,
                before_state={
                    'customer_id': str(customer_locked.public_id),
                    'total_credit_balance': old_balance,
                },
                after_state={
                    'customer_id': str(customer_locked.public_id),
                    'amount_paid': amount_paid,
                    'total_credit_balance': customer_locked.total_credit_balance,
                }
            )

            return payment


class PDChequeSerializer(serializers.ModelSerializer):
    """
    Serializer for Incoming (Customer) and Outgoing (Supplier) Post-Dated Cheques.
    """
    direction_display = serializers.CharField(source='get_direction_display', read_only=True)
    customer_name = serializers.CharField(source='customer.name', read_only=True, default=None)
    supplier_name = serializers.CharField(source='supplier.name', read_only=True, default=None)
    supplier_public_id = serializers.UUIDField(
        source='supplier.public_id', read_only=True, default=None
    )
    status_display = serializers.CharField(source='get_status_display', read_only=True)

    class Meta:
        model = PDCheque
        fields = (
            'id',
            'public_id',
            'direction',
            'direction_display',
            'customer',
            'customer_name',
            'supplier',
            'supplier_public_id',
            'supplier_name',
            'cheque_number',
            'bank_name',
            'amount',
            'due_date',
            'status',
            'status_display',
            'notes',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'direction_display',
            'customer_name',
            'supplier_public_id',
            'supplier_name',
            'status_display',
            'created_at',
            'updated_at',
        )

    def validate_customer(self, value):
        if value is None:
            return value
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name="customer")

    def validate_supplier(self, value):
        if value is None:
            return value
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name="supplier")

    def validate(self, attrs):
        direction = attrs.get(
            'direction',
            getattr(self.instance, 'direction', PDCheque.Direction.INCOMING),
        )
        customer = attrs.get('customer', getattr(self.instance, 'customer', None))
        supplier = attrs.get('supplier', getattr(self.instance, 'supplier', None))
        if direction == PDCheque.Direction.OUTGOING and customer is not None:
            raise serializers.ValidationError({
                'customer': 'Outgoing supplier cheques cannot reference a customer.'
            })
        if direction == PDCheque.Direction.INCOMING and supplier is not None:
            raise serializers.ValidationError({
                'supplier': 'Incoming customer cheques cannot reference a supplier.'
            })
        return attrs

    def validate_amount(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError("Cheque amount must be greater than zero.")
        return value


def annotate_register_shift_totals(queryset):
    """
    Annotate RegisterShift querysets with DB-level invoice counts, payment totals
    (excluding VOIDED invoices), QR totals separated from expected drawer cash,
    and cash drawer expenses via Subquery (zero JOIN inflation).
    """
    from django.db import models as django_models

    zero = Decimal('0.00')
    money_field = django_models.DecimalField(max_digits=14, decimal_places=2)
    active_filter = ~Q(invoices__status=Invoice.Status.VOIDED) & Q(invoices__isnull=False)
    net_paid = Least(
        F('invoices__amount_paid'),
        F('invoices__total_amount') - F('invoices__exchange_credit_applied'),
    )
    has_split = (
        Q(invoices__cash_paid_amount__gt=zero)
        | Q(invoices__card_paid_amount__gt=zero)
        | Q(invoices__qr_paid_amount__gt=zero)
    )

    cash_sales_expr = Case(
        When(invoices__payment_method=Invoice.PaymentMethod.CASH, then=net_paid),
        When(
            Q(invoices__payment_method=Invoice.PaymentMethod.MIXED) & has_split,
            then=F('invoices__cash_paid_amount'),
        ),
        When(
            Q(invoices__payment_method=Invoice.PaymentMethod.MIXED) & ~has_split,
            then=net_paid,
        ),
        default=zero,
        output_field=money_field,
    )
    card_sales_expr = Case(
        When(invoices__payment_method=Invoice.PaymentMethod.CARD, then=net_paid),
        When(
            Q(invoices__payment_method=Invoice.PaymentMethod.MIXED) & has_split,
            then=F('invoices__card_paid_amount'),
        ),
        default=zero,
        output_field=money_field,
    )
    qr_sales_expr = Case(
        When(invoices__payment_method=Invoice.PaymentMethod.QR, then=net_paid),
        When(
            Q(invoices__payment_method=Invoice.PaymentMethod.MIXED) & has_split,
            then=F('invoices__qr_paid_amount'),
        ),
        default=zero,
        output_field=money_field,
    )

    cash_expenses_subquery = (
        StoreExpense.objects.filter(
            shift=OuterRef('pk'),
            is_deleted=False,
            payment_method=StoreExpense.PaymentMethod.CASH,
        )
        .values('shift')
        .annotate(total=Sum('amount', output_field=money_field))
        .values('total')[:1]
    )
    cash_refunds_subquery = (
        SalesReturn.objects.filter(
            shift=OuterRef('pk'),
            cash_refunded__gt=zero,
        )
        .values('shift')
        .annotate(total=Sum('cash_refunded', output_field=money_field))
        .values('total')[:1]
    )
    qr_refunds_subquery = (
        SalesReturn.objects.filter(
            shift=OuterRef('pk'),
            qr_refunded__gt=zero,
        )
        .values('shift')
        .annotate(total=Sum('qr_refunded', output_field=money_field))
        .values('total')[:1]
    )

    return queryset.select_related('opened_by', 'closed_by').annotate(
        invoice_count_agg=Count('invoices', filter=active_filter, distinct=True),
        cash_sales_agg=Coalesce(
            Sum(cash_sales_expr, filter=active_filter, output_field=money_field),
            zero,
            output_field=money_field,
        ),
        card_sales_agg=Coalesce(
            Sum(card_sales_expr, filter=active_filter, output_field=money_field),
            zero,
            output_field=money_field,
        ),
        qr_sales_agg=Coalesce(
            Sum(qr_sales_expr, filter=active_filter, output_field=money_field),
            zero,
            output_field=money_field,
        ),
        credit_sales_agg=Coalesce(
            Sum(
                'invoices__credit_amount',
                filter=active_filter,
                output_field=money_field,
            ),
            zero,
            output_field=money_field,
        ),
        cash_expenses_agg=Coalesce(
            Subquery(cash_expenses_subquery, output_field=money_field),
            zero,
            output_field=money_field,
        ),
        cash_refunds_agg=Coalesce(
            Subquery(cash_refunds_subquery, output_field=money_field),
            zero,
            output_field=money_field,
        ),
        qr_refunds_agg=Coalesce(
            Subquery(qr_refunds_subquery, output_field=money_field),
            zero,
            output_field=money_field,
        ),
    )


def compute_shift_totals(shift: RegisterShift) -> dict[str, Decimal | int]:
    """
    Compute live shift payment, QR, cash drawer expense, & refund aggregations
    inside atomic lock or fallback paths. QR totals NEVER count as drawer cash.
    """
    from django.db import models as django_models

    zero = Decimal('0.00')
    money_field = django_models.DecimalField(max_digits=14, decimal_places=2)
    net_paid = Least(
        F('amount_paid'),
        F('total_amount') - F('exchange_credit_applied'),
    )
    has_split = (
        Q(cash_paid_amount__gt=zero)
        | Q(card_paid_amount__gt=zero)
        | Q(qr_paid_amount__gt=zero)
    )
    cash_sales_expr = Case(
        When(payment_method=Invoice.PaymentMethod.CASH, then=net_paid),
        When(Q(payment_method=Invoice.PaymentMethod.MIXED) & has_split, then=F('cash_paid_amount')),
        When(Q(payment_method=Invoice.PaymentMethod.MIXED) & ~has_split, then=net_paid),
        default=zero,
        output_field=money_field,
    )
    card_sales_expr = Case(
        When(payment_method=Invoice.PaymentMethod.CARD, then=net_paid),
        When(Q(payment_method=Invoice.PaymentMethod.MIXED) & has_split, then=F('card_paid_amount')),
        default=zero,
        output_field=money_field,
    )
    qr_sales_expr = Case(
        When(payment_method=Invoice.PaymentMethod.QR, then=net_paid),
        When(Q(payment_method=Invoice.PaymentMethod.MIXED) & has_split, then=F('qr_paid_amount')),
        default=zero,
        output_field=money_field,
    )

    agg = (
        Invoice.objects.filter(shop=shift.shop, shift=shift)
        .exclude(status=Invoice.Status.VOIDED)
        .aggregate(
            invoice_count=Count('id'),
            cash_sales_total=Coalesce(Sum(cash_sales_expr, output_field=money_field), zero, output_field=money_field),
            card_sales_total=Coalesce(Sum(card_sales_expr, output_field=money_field), zero, output_field=money_field),
            qr_sales_total=Coalesce(Sum(qr_sales_expr, output_field=money_field), zero, output_field=money_field),
            credit_sales_total=Coalesce(
                Sum('credit_amount', output_field=money_field),
                zero,
                output_field=money_field,
            ),
        )
    )
    expense_agg = StoreExpense.objects.filter(
        shop=shift.shop,
        shift=shift,
        is_deleted=False,
        payment_method=StoreExpense.PaymentMethod.CASH,
    ).aggregate(
        cash_expenses_total=Coalesce(Sum('amount', output_field=money_field), zero, output_field=money_field)
    )
    refund_agg = SalesReturn.objects.filter(
        shop=shift.shop,
        shift=shift,
    ).aggregate(
        cash_refunds_total=Coalesce(
            Sum('cash_refunded', output_field=money_field),
            zero,
            output_field=money_field,
        ),
        qr_refunds_total=Coalesce(
            Sum('qr_refunded', output_field=money_field),
            zero,
            output_field=money_field,
        ),
    )
    return {
        'invoice_count': int(agg['invoice_count'] or 0),
        'cash_sales_total': (agg['cash_sales_total'] or zero).quantize(Decimal('0.01')),
        'card_sales_total': (agg['card_sales_total'] or zero).quantize(Decimal('0.01')),
        'qr_sales_total': (agg['qr_sales_total'] or zero).quantize(Decimal('0.01')),
        'credit_sales_total': (agg['credit_sales_total'] or zero).quantize(Decimal('0.01')),
        'cash_expenses_total': (expense_agg['cash_expenses_total'] or zero).quantize(Decimal('0.01')),
        'cash_refunds_total': (refund_agg['cash_refunds_total'] or zero).quantize(Decimal('0.01')),
        'qr_refunds_total': (refund_agg['qr_refunds_total'] or zero).quantize(Decimal('0.01')),
    }


class RegisterShiftSerializer(serializers.ModelSerializer):
    """
    Read serializer for RegisterShift with live/snapshot cash drawer reconciliation totals.
    """
    opened_by_username = serializers.CharField(source='opened_by.username', read_only=True)
    closed_by_username = serializers.CharField(source='closed_by.username', read_only=True, default=None)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    invoice_count = serializers.SerializerMethodField()
    cash_sales_total = serializers.SerializerMethodField()
    card_sales_total = serializers.SerializerMethodField()
    qr_sales_total = serializers.SerializerMethodField()
    credit_sales_total = serializers.SerializerMethodField()
    cash_expenses_total = serializers.SerializerMethodField()
    cash_refunds_total = serializers.SerializerMethodField()
    qr_refunds_total = serializers.SerializerMethodField()
    total_cash_refunds = serializers.SerializerMethodField()
    expected_cash = serializers.SerializerMethodField()

    class Meta:
        model = RegisterShift
        fields = (
            'id',
            'public_id',
            'counter_name',
            'opened_by',
            'opened_by_username',
            'closed_by',
            'closed_by_username',
            'cashier_name',
            'status',
            'status_display',
            'opening_float',
            'closing_cash_actual',
            'expected_cash',
            'variance',
            'notes',
            'opened_at',
            'closed_at',
            'invoice_count',
            'cash_sales_total',
            'card_sales_total',
            'qr_sales_total',
            'credit_sales_total',
            'cash_expenses_total',
            'cash_refunds_total',
            'qr_refunds_total',
            'total_cash_refunds',
        )
        read_only_fields = fields

    def _get_totals(self, obj: RegisterShift) -> dict[str, Decimal | int]:
        cached = getattr(obj, '_cached_shift_totals', None)
        if cached is not None:
            return cached

        if hasattr(obj, 'cash_sales_agg'):
            zero = Decimal('0.00')
            totals = {
                'invoice_count': int(getattr(obj, 'invoice_count_agg', 0) or 0),
                'cash_sales_total': Decimal(getattr(obj, 'cash_sales_agg', zero)).quantize(Decimal('0.01')),
                'card_sales_total': Decimal(getattr(obj, 'card_sales_agg', zero)).quantize(Decimal('0.01')),
                'qr_sales_total': Decimal(getattr(obj, 'qr_sales_agg', zero)).quantize(Decimal('0.01')),
                'credit_sales_total': Decimal(
                    getattr(obj, 'credit_sales_agg', zero)
                ).quantize(Decimal('0.01')),
                'cash_expenses_total': Decimal(
                    getattr(obj, 'cash_expenses_agg', zero)
                ).quantize(Decimal('0.01')),
                'cash_refunds_total': Decimal(
                    getattr(obj, 'cash_refunds_agg', zero)
                ).quantize(Decimal('0.01')),
                'qr_refunds_total': Decimal(
                    getattr(obj, 'qr_refunds_agg', zero)
                ).quantize(Decimal('0.01')),
            }
        else:
            totals = compute_shift_totals(obj)

        obj._cached_shift_totals = totals
        return totals

    def get_invoice_count(self, obj: RegisterShift) -> int:
        return int(self._get_totals(obj)['invoice_count'])

    def get_cash_sales_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['cash_sales_total']:.2f}"

    def get_card_sales_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['card_sales_total']:.2f}"

    def get_qr_sales_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['qr_sales_total']:.2f}"

    def get_credit_sales_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['credit_sales_total']:.2f}"

    def get_cash_expenses_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['cash_expenses_total']:.2f}"

    def get_cash_refunds_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['cash_refunds_total']:.2f}"

    def get_qr_refunds_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['qr_refunds_total']:.2f}"

    def get_total_cash_refunds(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['cash_refunds_total']:.2f}"

    def get_expected_cash(self, obj: RegisterShift) -> str:
        if obj.status == RegisterShift.Status.CLOSED and obj.expected_cash is not None:
            return f"{obj.expected_cash:.2f}"
        totals = self._get_totals(obj)
        cash_sales = totals['cash_sales_total']
        cash_expenses = totals['cash_expenses_total']
        cash_refunds = totals['cash_refunds_total']
        expected = (
            obj.opening_float + cash_sales - cash_expenses - cash_refunds
        ).quantize(Decimal('0.01'))
        return f"{expected:.2f}"


class RegisterShiftOpenSerializer(serializers.Serializer):
    """
    Input serializer for POST /api/sales/shifts/open/.
    """
    counter_name = serializers.CharField(max_length=64, required=False, default='Counter #1')
    cashier_name = serializers.CharField(max_length=120, required=False, allow_blank=True, default='')
    opening_float = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        default=Decimal('0.00'),
        min_value=Decimal('0.00'),
    )
    notes = serializers.CharField(required=False, allow_blank=True, default='')


class RegisterShiftCloseSerializer(serializers.Serializer):
    """
    Input serializer for POST /api/sales/shifts/{public_id}/close/.
    """
    closing_cash_actual = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=True,
        min_value=Decimal('0.00'),
    )
    notes = serializers.CharField(required=False, allow_blank=True, default='')


class StoreExpenseSerializer(serializers.ModelSerializer):
    """
    Serializer for Store Operating Expenses (`/api/sales/expenses/`).
    Supports optional linkage to an active OPEN RegisterShift when paid from POS cash drawer.
    """
    category_display = serializers.CharField(source='get_category_display', read_only=True)
    payment_method_display = serializers.CharField(source='get_payment_method_display', read_only=True)
    recorded_by_name = serializers.CharField(source='recorded_by.username', read_only=True)
    shift_public_id = serializers.UUIDField(source='shift.public_id', read_only=True, default=None)
    shift_counter_name = serializers.CharField(source='shift.counter_name', read_only=True, default=None)
    paid_from_drawer = serializers.BooleanField(required=False, default=False)
    shift_id = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        write_only=True,
        default=None,
    )

    class Meta:
        model = StoreExpense
        fields = (
            'id',
            'public_id',
            'category',
            'category_display',
            'title',
            'amount',
            'payment_method',
            'payment_method_display',
            'expense_date',
            'paid_from_drawer',
            'shift_id',
            'shift_public_id',
            'shift_counter_name',
            'reference_no',
            'notes',
            'recorded_by',
            'recorded_by_name',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'category_display',
            'payment_method_display',
            'shift_public_id',
            'shift_counter_name',
            'recorded_by',
            'recorded_by_name',
            'created_at',
            'updated_at',
        )

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data['paid_from_drawer'] = bool(instance.shift_id)
        return data

    def validate_amount(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError("Expense amount must be greater than zero.")
        return value

    def validate(self, attrs):
        payment_method = attrs.get(
            'payment_method',
            getattr(self.instance, 'payment_method', StoreExpense.PaymentMethod.CASH),
        )
        paid_from_drawer = attrs.get(
            'paid_from_drawer',
            bool(getattr(self.instance, 'shift_id', None)),
        )
        raw_shift_id = (attrs.get('shift_id') or '').strip()
        if (paid_from_drawer or raw_shift_id) and payment_method != StoreExpense.PaymentMethod.CASH:
            raise serializers.ValidationError({
                'paid_from_drawer': 'Only CASH expenses can be linked to a POS cash register drawer.'
            })
        return attrs

    def _resolve_open_shift(self, shop, user, raw_shift_id: str | None) -> RegisterShift:
        open_qs = RegisterShift.objects.filter(shop=shop, status=RegisterShift.Status.OPEN)
        if raw_shift_id:
            try:
                parsed_uuid = uuid.UUID(raw_shift_id)
                matched = open_qs.filter(public_id=parsed_uuid).first()
            except ValueError:
                matched = open_qs.filter(id=int(raw_shift_id)).first() if raw_shift_id.isdigit() else None
            if not matched:
                raise serializers.ValidationError({
                    'shift_id': 'Selected register shift is invalid or already closed.'
                })
            return matched

        user_shift = open_qs.filter(opened_by=user).order_by('-opened_at').first()
        if user_shift:
            return user_shift

        open_shifts = list(open_qs.order_by('-opened_at')[:2])
        if len(open_shifts) == 1:
            return open_shifts[0]
        if len(open_shifts) > 1:
            raise serializers.ValidationError({
                'paid_from_drawer': 'Multiple shifts are currently open; please select a shift_id.'
            })
        raise serializers.ValidationError({
            'paid_from_drawer': 'No open cash register shift found to deduct drawer cash.'
        })

    def create(self, validated_data):
        request = self.context.get('request')
        shop = validated_data.pop('shop', None) or request.user.shop
        user = validated_data.pop('recorded_by', None) or request.user
        paid_from_drawer = validated_data.pop('paid_from_drawer', False)
        raw_shift_id = (validated_data.pop('shift_id', None) or '').strip()

        shift = None
        if paid_from_drawer or raw_shift_id:
            shift = self._resolve_open_shift(shop, user, raw_shift_id)

        expense = StoreExpense.objects.create(
            shop=shop,
            recorded_by=user,
            shift=shift,
            **validated_data,
        )
        log_audit_event(
            action='EXPENSE_CREATED',
            target_model='StoreExpense',
            target_id=str(expense.public_id),
            shop=shop,
            actor=user,
            after_state={
                'category': expense.category,
                'title': expense.title,
                'amount': expense.amount,
                'payment_method': expense.payment_method,
                'expense_date': expense.expense_date,
                'shift_public_id': str(shift.public_id) if shift else None,
            },
        )
        return expense

    def update(self, instance, validated_data):
        request = self.context.get('request')
        user = request.user
        shop = instance.shop

        if instance.shift and instance.shift.status == RegisterShift.Status.CLOSED:
            raise serializers.ValidationError(
                'Cannot modify an expense tied to a closed cash register shift.'
            )

        paid_from_drawer = validated_data.pop('paid_from_drawer', None)
        raw_shift_id = (validated_data.pop('shift_id', None) or '').strip()

        before_state = {
            'category': instance.category,
            'title': instance.title,
            'amount': instance.amount,
            'payment_method': instance.payment_method,
            'expense_date': instance.expense_date,
            'shift_public_id': str(instance.shift.public_id) if instance.shift else None,
        }

        next_method = validated_data.get('payment_method', instance.payment_method)
        if next_method != StoreExpense.PaymentMethod.CASH:
            instance.shift = None
        elif paid_from_drawer is True or raw_shift_id:
            if not instance.shift or raw_shift_id:
                instance.shift = self._resolve_open_shift(shop, user, raw_shift_id)
        elif paid_from_drawer is False:
            instance.shift = None

        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        instance.save()

        log_audit_event(
            action='EXPENSE_UPDATED',
            target_model='StoreExpense',
            target_id=str(instance.public_id),
            shop=shop,
            actor=user,
            before_state=before_state,
            after_state={
                'category': instance.category,
                'title': instance.title,
                'amount': instance.amount,
                'payment_method': instance.payment_method,
                'expense_date': instance.expense_date,
                'shift_public_id': str(instance.shift.public_id) if instance.shift else None,
            },
        )
        return instance
