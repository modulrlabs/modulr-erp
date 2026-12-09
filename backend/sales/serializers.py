import re
import urllib.parse
import uuid
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.db.models import Count, F, OuterRef, Q, Subquery, Sum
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


class CustomerSerializer(serializers.ModelSerializer):
    """
    Serializer for Customer details and Credit Ledger balance.
    """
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
            'created_at',
            'updated_at',
        )
        # WHY total_credit_balance is read_only:
        # A user must NEVER directly overwrite a customer's credit balance via PUT/PATCH!
        # Balance must ONLY change via authenticated sales (invoices) or audited credit settlements.
        read_only_fields = ('id', 'public_id', 'total_credit_balance', 'created_at', 'updated_at')


class InvoiceItemSerializer(serializers.ModelSerializer):
    """
    Serializer for line items within an invoice.
    """
    product_name = serializers.CharField(source='product.name', read_only=True)

    class Meta:
        model = InvoiceItem
        fields = (
            'id',
            'product',
            'product_name',
            'quantity',
            'unit_price',
            'cost_price_at_sale',
            'line_total',
        )
        read_only_fields = ('id', 'product_name', 'unit_price', 'cost_price_at_sale', 'line_total')

    def __init__(self, *args, **kwargs):
        """
        WHY: Maintain security consistency.
        Cashiers must not see wholesale cost price snapshots.
        """
        super().__init__(*args, **kwargs)
        request = self.context.get('request')
        if request and 'inventory.view_cost_price' not in get_request_permissions(request):
            self.fields.pop('cost_price_at_sale', None)


class InvoiceItemInputSerializer(serializers.Serializer):
    """
    Input serializer for each item being rung up at checkout.
    Supports fractional quantities (e.g., 1.250 kg).
    """
    product_id = serializers.IntegerField(required=True)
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

        customer = validated_data.get('customer')
        payment_method = validated_data.get('payment_method')
        discount = validated_data.get('discount', Decimal('0.00'))
        if discount > Decimal('0.00') and 'sales.apply_discount' not in get_request_permissions(request):
            raise PermissionDenied("You do not have permission to apply invoice discounts.")
        amount_paid = validated_data.get('amount_paid', Decimal('0.00'))
        notes = validated_data.get('notes', '')
        customer_phone = (validated_data.get('customer_phone') or '').strip()
        if not customer_phone and customer and getattr(customer, 'phone', ''):
            customer_phone = re.sub(r'[\s\-()]', '', customer.phone.strip()).lstrip('+')[:20]
        raw_shift_id = (validated_data.get('shift_id') or '').strip()
        idempotency_key = validated_data.get('idempotency_key')
        items_data = validated_data.get('items', [])

        product_ids = [item['product_id'] for item in items_data]
        unique_product_ids = set(product_ids)
        qty_map = {item['product_id']: item['quantity'] for item in items_data}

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

            # WHY select_for_update():
            # In a busy supermarket, two cashiers at register 1 and register 2 might
            # ring up the last carton of milk at the exact same millisecond.
            # select_for_update() places an exclusive PostgreSQL row lock on these product
            # rows until this checkout commits, preventing overselling / race conditions.
            products = list(
                Product.objects.select_for_update()
                .filter(id__in=unique_product_ids, shop=shop, is_deleted=False)
            )

            # Validate that all requested products were found in this tenant
            if len(products) != len(unique_product_ids):
                raise serializers.ValidationError(
                    {"items": "One or more products are invalid or unavailable."}
                )

            # Check stock and calculate subtotal
            subtotal = Decimal('0.00')
            line_items_to_create = []

            for product in products:
                quantity = qty_map[product.id]
                deduct_product_stock_and_batches(shop, product, quantity)

                line_total = (product.selling_price * quantity).quantize(Decimal('0.01'))
                subtotal += line_total

                line_items_to_create.append({
                    'product': product,
                    'quantity': quantity,
                    'unit_price': product.selling_price,
                    # WHY snapshot: Cost prices change over time; snapshotting freezes historical profit.
                    'cost_price_at_sale': product.cost_price,
                    'line_total': line_total,
                })

            # Validate discount range & enforce Cashier Discount Cap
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

            # Authoritative Tax Calculation (NONE / EXCLUSIVE / INCLUSIVE)
            taxable_base = subtotal - discount
            tax_mode, tax_rate_pct, tax_label, tax_amount, total_amount = compute_invoice_tax(
                shop_settings, taxable_base
            )

            # If amount_paid wasn't specified for CASH/CARD, assume fully paid
            is_cash_or_card = payment_method in (Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.CARD)
            if is_cash_or_card and amount_paid == Decimal('0.00'):
                amount_paid = total_amount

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
                credit_amount=credit_amount,
                notes=notes,
                idempotency_key=idempotency_key,
            )

            # Create Invoice Line Items and StockMovement ledger records
            for item_data in line_items_to_create:
                InvoiceItem.objects.create(
                    shop=shop,
                    invoice=invoice,
                    product=item_data['product'],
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

            return invoice


class SalesReturnItemSerializer(serializers.ModelSerializer):
    """
    Serializer for line items in a SalesReturn transaction.
    """
    product_name = serializers.CharField(source='product.name', read_only=True)
    condition_display = serializers.CharField(source='get_condition_display', read_only=True)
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

    class Meta:
        model = SalesReturnItem
        fields = (
            'id',
            'public_id',
            'product',
            'product_name',
            'invoice_item',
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
        )
        read_only_fields = fields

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
            'amount_paid',
            'credit_amount',
            'exchange_credit_applied',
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
            'sync_flag_details',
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
            lines.append(f"• {item.product.name} x {item.quantity} = Rs. {item.line_total:.2f}")

        lines.extend([
            "----------------------------",
            f"*Total:* Rs. {obj.total_amount:.2f}",
            f"*Paid:* Rs. {obj.amount_paid:.2f} ({obj.get_payment_method_display()})",
        ])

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
        choices=[Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.CARD],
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
    (excluding VOIDED invoices), and cash drawer expenses via Subquery (zero JOIN inflation).
    """
    from django.db import models as django_models

    zero = Decimal('0.00')
    money_field = django_models.DecimalField(max_digits=14, decimal_places=2)
    active_filter = ~Q(invoices__status=Invoice.Status.VOIDED) & Q(invoices__isnull=False)
    net_paid = Least(
        F('invoices__amount_paid'),
        F('invoices__total_amount') - F('invoices__exchange_credit_applied'),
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

    return queryset.select_related('opened_by', 'closed_by').annotate(
        invoice_count_agg=Count('invoices', filter=active_filter, distinct=True),
        cash_sales_agg=Coalesce(
            Sum(
                net_paid,
                filter=active_filter
                & Q(invoices__payment_method__in=[Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.MIXED]),
                output_field=money_field,
            ),
            zero,
            output_field=money_field,
        ),
        card_sales_agg=Coalesce(
            Sum(
                net_paid,
                filter=active_filter & Q(invoices__payment_method=Invoice.PaymentMethod.CARD),
                output_field=money_field,
            ),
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
    )


def compute_shift_totals(shift: RegisterShift) -> dict[str, Decimal | int]:
    """
    Compute live shift payment, cash drawer expense, & cash refund aggregations inside atomic lock or fallback paths.
    """
    from django.db import models as django_models

    zero = Decimal('0.00')
    money_field = django_models.DecimalField(max_digits=14, decimal_places=2)
    net_paid = Least(
        F('amount_paid'),
        F('total_amount') - F('exchange_credit_applied'),
    )

    agg = (
        Invoice.objects.filter(shop=shift.shop, shift=shift)
        .exclude(status=Invoice.Status.VOIDED)
        .aggregate(
            invoice_count=Count('id'),
            cash_sales_total=Coalesce(
                Sum(
                    net_paid,
                    filter=Q(payment_method__in=[Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.MIXED]),
                    output_field=money_field,
                ),
                zero,
                output_field=money_field,
            ),
            card_sales_total=Coalesce(
                Sum(
                    net_paid,
                    filter=Q(payment_method=Invoice.PaymentMethod.CARD),
                    output_field=money_field,
                ),
                zero,
                output_field=money_field,
            ),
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
        )
    )
    return {
        'invoice_count': int(agg['invoice_count'] or 0),
        'cash_sales_total': (agg['cash_sales_total'] or zero).quantize(Decimal('0.01')),
        'card_sales_total': (agg['card_sales_total'] or zero).quantize(Decimal('0.01')),
        'credit_sales_total': (agg['credit_sales_total'] or zero).quantize(Decimal('0.01')),
        'cash_expenses_total': (expense_agg['cash_expenses_total'] or zero).quantize(Decimal('0.01')),
        'cash_refunds_total': (refund_agg['cash_refunds_total'] or zero).quantize(Decimal('0.01')),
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
    credit_sales_total = serializers.SerializerMethodField()
    cash_expenses_total = serializers.SerializerMethodField()
    cash_refunds_total = serializers.SerializerMethodField()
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
            'credit_sales_total',
            'cash_expenses_total',
            'cash_refunds_total',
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
                'credit_sales_total': Decimal(
                    getattr(obj, 'credit_sales_agg', zero)
                ).quantize(Decimal('0.01')),
                'cash_expenses_total': Decimal(
                    getattr(obj, 'cash_expenses_agg', zero)
                ).quantize(Decimal('0.01')),
                'cash_refunds_total': Decimal(
                    getattr(obj, 'cash_refunds_agg', zero)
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

    def get_credit_sales_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['credit_sales_total']:.2f}"

    def get_cash_expenses_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['cash_expenses_total']:.2f}"

    def get_cash_refunds_total(self, obj: RegisterShift) -> str:
        return f"{self._get_totals(obj)['cash_refunds_total']:.2f}"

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
