import uuid
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from core.audit import log_audit_event
from core.mixins import validate_tenant_fk
from core.models import Shop
from inventory.models import (
    Product,
    ProductBatch,
    ProductUnit,
    StockMovement,
    is_base_unit_integer_only,
)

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
from .services import (
    ZERO_MONEY,
    auto_apply_open_advances_to_grn,
    generate_sequential_code,
    get_grn_remaining_unpaid,
    record_supplier_payment,
    record_supplier_return,
)


class SupplierSerializer(serializers.ModelSerializer):
    """
    Serializer for Supplier accounts with ledger-derived payable & advance balances.
    """

    total_payable_balance = serializers.SerializerMethodField()
    advance_credit_balance = serializers.SerializerMethodField()

    class Meta:
        model = Supplier
        fields = (
            'id',
            'public_id',
            'name',
            'contact_person',
            'phone',
            'email',
            'address',
            'total_payable_balance',
            'advance_credit_balance',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'total_payable_balance',
            'advance_credit_balance',
            'created_at',
            'updated_at',
        )

    def _net_balance(self, obj: Supplier) -> Decimal:
        if hasattr(obj, 'derived_net_balance') and obj.derived_net_balance is not None:
            return Decimal(obj.derived_net_balance).quantize(Decimal('0.01'))
        return obj.net_ledger_balance

    def get_total_payable_balance(self, obj: Supplier) -> str:
        val = max(ZERO_MONEY, self._net_balance(obj))
        return f'{val:.2f}'

    def get_advance_credit_balance(self, obj: Supplier) -> str:
        val = max(ZERO_MONEY, -self._net_balance(obj))
        return f'{val:.2f}'


class GRNItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_barcode = serializers.CharField(source='product.barcode', read_only=True, default='')
    unit_public_id = serializers.UUIDField(source='unit.public_id', read_only=True, default=None)

    class Meta:
        model = GRNItem
        fields = (
            'id',
            'public_id',
            'product',
            'product_name',
            'product_barcode',
            'unit',
            'unit_public_id',
            'unit_name_snapshot',
            'unit_factor_snapshot',
            'qty_in_unit',
            'unit_cost_in_unit',
            'quantity',
            'unit_cost',
            'line_total',
        )
        read_only_fields = fields


class GRNSerializer(serializers.ModelSerializer):
    items = GRNItemSerializer(many=True, read_only=True)
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    supplier_public_id = serializers.UUIDField(source='supplier.public_id', read_only=True)
    received_by_name = serializers.CharField(source='received_by.username', read_only=True)
    allocated_paid_amount = serializers.SerializerMethodField()
    returned_credit_amount = serializers.SerializerMethodField()
    remaining_unpaid = serializers.SerializerMethodField()

    class Meta:
        model = GRN
        fields = (
            'id',
            'public_id',
            'grn_number',
            'supplier',
            'supplier_public_id',
            'supplier_name',
            'supplier_invoice_number',
            'received_by',
            'received_by_name',
            'received_date',
            'total_amount',
            'amount_paid',
            'credit_amount',
            'allocated_paid_amount',
            'returned_credit_amount',
            'remaining_unpaid',
            'payment_method',
            'notes',
            'items',
            'created_at',
            'updated_at',
        )
        read_only_fields = fields

    def _get_alloc_and_ret(self, obj: GRN) -> tuple[Decimal, Decimal]:
        if hasattr(obj, 'allocated_paid_agg') and hasattr(obj, 'returned_credit_agg'):
            alloc = Decimal(obj.allocated_paid_agg or ZERO_MONEY).quantize(Decimal('0.01'))
            ret = Decimal(obj.returned_credit_agg or ZERO_MONEY).quantize(Decimal('0.01'))
            return alloc, ret
        remaining = get_grn_remaining_unpaid(obj)
        paid_plus_alloc_plus_ret = max(ZERO_MONEY, obj.total_amount - obj.amount_paid - remaining)
        return paid_plus_alloc_plus_ret, ZERO_MONEY

    def get_allocated_paid_amount(self, obj: GRN) -> str:
        if hasattr(obj, 'allocated_paid_agg'):
            return f'{Decimal(obj.allocated_paid_agg or ZERO_MONEY):.2f}'
        alloc, _ = self._get_alloc_and_ret(obj)
        return f'{alloc:.2f}'

    def get_returned_credit_amount(self, obj: GRN) -> str:
        if hasattr(obj, 'returned_credit_agg'):
            return f'{Decimal(obj.returned_credit_agg or ZERO_MONEY):.2f}'
        return '0.00'

    def get_remaining_unpaid(self, obj: GRN) -> str:
        if hasattr(obj, 'allocated_paid_agg') and hasattr(obj, 'returned_credit_agg'):
            alloc = Decimal(obj.allocated_paid_agg or ZERO_MONEY)
            ret = Decimal(obj.returned_credit_agg or ZERO_MONEY)
            rem = max(ZERO_MONEY, (obj.total_amount - obj.amount_paid - alloc - ret).quantize(Decimal('0.01')))
            return f'{rem:.2f}'
        return f'{get_grn_remaining_unpaid(obj):.2f}'


class GRNItemInputSerializer(serializers.Serializer):
    product_id = serializers.IntegerField()
    unit_id = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    unit = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=False,
        allow_null=True,
        default=None,
        min_value=Decimal('0.001'),
    )
    qty_in_unit = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=False,
        allow_null=True,
        default=None,
        min_value=Decimal('0.001'),
    )
    unit_cost = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        min_value=Decimal('0.00'),
    )
    batch_number = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
        default='',
    )
    expiry_date = serializers.DateField(
        required=False,
        allow_null=True,
        default=None,
    )

    def validate(self, attrs):
        qty = attrs.get('qty_in_unit') if attrs.get('qty_in_unit') is not None else attrs.get('quantity')
        if qty is None or qty <= Decimal('0.000'):
            raise serializers.ValidationError({'quantity': 'A positive receiving quantity is required.'})
        attrs['resolved_input_qty'] = qty
        return attrs


def _resolve_product_unit_for_line(shop: Shop, product: Product, raw_unit_ref) -> ProductUnit | None:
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
        raise serializers.ValidationError({
            'unit_id': f"Packaging unit '{ref_str}' is invalid or inactive for product '{product.name}'."
        })
    return matched


class GRNCreateSerializer(serializers.Serializer):
    """
    Atomic Goods Received Note creation:
    - Increments Product.stock_quantity and updates Weighted Average Product.cost_price
    - Records StockMovement (PURCHASE) ledger entries
    - Posts immutable SupplierLedgerEntry records (`GRN_PURCHASE` debit + initial `PAYMENT` credit if paid)
    - Automatically applies any unallocated Supplier advance credit onto unpaid GRN balance
    - Logs GRN_CREATED to AuditLog
    """

    supplier = serializers.PrimaryKeyRelatedField(queryset=Supplier.objects.all())
    supplier_invoice_number = serializers.CharField(
        max_length=100, required=False, allow_blank=True, default=''
    )
    received_date = serializers.DateField(required=False, default=timezone.localdate)
    payment_method = serializers.ChoiceField(
        choices=GRN.PaymentMethod.choices,
        default=GRN.PaymentMethod.CASH,
    )
    amount_paid = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
        default=None,
        min_value=Decimal('0.00'),
    )
    notes = serializers.CharField(required=False, allow_blank=True, default='')
    items = GRNItemInputSerializer(many=True, allow_empty=False)

    def validate_supplier(self, value):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        supplier = validate_tenant_fk(value, shop, field_name='supplier')
        if supplier.is_deleted:
            raise serializers.ValidationError('Selected supplier has been deleted.')
        return supplier

    def create(self, validated_data):
        request = self.context['request']
        user = request.user
        shop = user.shop
        supplier = validated_data['supplier']
        items_input = validated_data['items']
        payment_method = validated_data['payment_method']
        raw_amount_paid = validated_data['amount_paid']

        with transaction.atomic():
            Shop.objects.select_for_update().get(id=shop.id)

            supplier_locked = Supplier.objects.select_for_update().filter(
                id=supplier.id,
                shop=shop,
                is_deleted=False,
            ).first()
            if not supplier_locked:
                raise serializers.ValidationError({'supplier': 'Supplier not found or unavailable.'})

            unique_product_ids = list({item['product_id'] for item in items_input})
            locked_products = {
                p.id: p
                for p in Product.objects.select_for_update().filter(
                    id__in=unique_product_ids,
                    shop=shop,
                    is_deleted=False,
                )
            }
            if len(locked_products) != len(unique_product_ids):
                raise serializers.ValidationError(
                    {'items': 'One or more products are invalid or unavailable.'}
                )

            computed_lines = []
            total_amount = Decimal('0.00')
            for item in items_input:
                product_obj = locked_products[item['product_id']]
                raw_unit_ref = item.get('unit_id') or item.get('unit')
                unit_obj = _resolve_product_unit_for_line(shop, product_obj, raw_unit_ref)
                factor = unit_obj.conversion_factor if unit_obj else Decimal('1.000')
                qty_in_unit = item['resolved_input_qty']
                base_qty = (qty_in_unit * factor).quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)

                if base_qty <= Decimal('0.000'):
                    raise serializers.ValidationError({'items': 'Converted base quantity must be greater than zero.'})
                if unit_obj is not None and is_base_unit_integer_only(product_obj):
                    if (base_qty % Decimal('1')) != Decimal('0'):
                        raise serializers.ValidationError({
                            'items': (
                                f"Receiving {qty_in_unit} {unit_obj.name} of '{product_obj.name}' "
                                f"produces fractional base quantity ({base_qty}) for integer-only unit "
                                f"'{product_obj.unit_of_measure}'."
                            )
                        })

                input_unit_cost = item['unit_cost']
                line_total = (qty_in_unit * input_unit_cost).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                cost_per_base = (line_total / base_qty).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                total_amount += line_total
                computed_lines.append({
                    'product_id': item['product_id'],
                    'unit': unit_obj,
                    'unit_name_snapshot': unit_obj.name if unit_obj else (product_obj.unit_of_measure or 'pcs'),
                    'unit_factor_snapshot': factor,
                    'qty_in_unit': qty_in_unit,
                    'unit_cost_in_unit': input_unit_cost,
                    'quantity': base_qty,
                    'unit_cost': cost_per_base,
                    'line_total': line_total,
                    'batch_number': (item.get('batch_number') or '').strip(),
                    'expiry_date': item.get('expiry_date'),
                })

            total_amount = total_amount.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)

            if raw_amount_paid is None:
                amount_paid = (
                    Decimal('0.00')
                    if payment_method == GRN.PaymentMethod.CREDIT
                    else total_amount
                )
            else:
                amount_paid = raw_amount_paid.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)

            if amount_paid < Decimal('0.00') or amount_paid > total_amount:
                raise serializers.ValidationError(
                    {'amount_paid': 'amount_paid must be between 0.00 and total_amount.'}
                )

            credit_amount = (total_amount - amount_paid).quantize(
                Decimal('0.01'), rounding=ROUND_HALF_UP
            )

            grn_number = generate_sequential_code(shop, GRN, 'grn_number', 'GRN', width=5)

            grn = GRN.objects.create(
                shop=shop,
                grn_number=grn_number,
                supplier=supplier_locked,
                supplier_invoice_number=validated_data.get('supplier_invoice_number', ''),
                received_by=user,
                received_date=validated_data.get('received_date') or timezone.localdate(),
                total_amount=total_amount,
                amount_paid=amount_paid,
                credit_amount=credit_amount,
                payment_method=payment_method,
                notes=validated_data.get('notes', ''),
            )

            for line in computed_lines:
                product = locked_products[line['product_id']]
                old_qty = product.stock_quantity
                old_cost = product.cost_price
                new_qty = line['quantity']
                new_cost = line['unit_cost']

                if old_qty > Decimal('0.000'):
                    weighted_cost = (
                        ((old_qty * old_cost) + (new_qty * new_cost)) / (old_qty + new_qty)
                    ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                else:
                    weighted_cost = new_cost.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)

                product.cost_price = weighted_cost
                product.stock_quantity = old_qty + new_qty
                product.save(update_fields=['cost_price', 'stock_quantity', 'updated_at'])

                grn_item = GRNItem.objects.create(
                    shop=shop,
                    grn=grn,
                    product=product,
                    unit=line['unit'],
                    unit_name_snapshot=line['unit_name_snapshot'],
                    unit_factor_snapshot=line['unit_factor_snapshot'],
                    qty_in_unit=line['qty_in_unit'],
                    unit_cost_in_unit=line['unit_cost_in_unit'],
                    quantity=new_qty,
                    unit_cost=new_cost,
                    line_total=line['line_total'],
                )

                batch_number = line['batch_number']
                expiry_date = line['expiry_date']
                if batch_number or expiry_date is not None:
                    resolved_batch = batch_number or f'{grn.grn_number}-{product.id}'
                    existing_batch = ProductBatch.objects.select_for_update().filter(
                        shop=shop,
                        product=product,
                        batch_number=resolved_batch,
                    ).first()
                    if existing_batch:
                        existing_batch.quantity_received += new_qty
                        existing_batch.quantity_remaining += new_qty
                        existing_batch.unit_cost = new_cost
                        if expiry_date is not None:
                            existing_batch.expiry_date = expiry_date
                        if existing_batch.grn_item is None:
                            existing_batch.grn_item = grn_item
                        existing_batch.save(
                            update_fields=[
                                'quantity_received',
                                'quantity_remaining',
                                'unit_cost',
                                'expiry_date',
                                'grn_item',
                                'updated_at',
                            ]
                        )
                    else:
                        ProductBatch.objects.create(
                            shop=shop,
                            product=product,
                            batch_number=resolved_batch,
                            expiry_date=expiry_date,
                            quantity_received=new_qty,
                            quantity_remaining=new_qty,
                            unit_cost=new_cost,
                            grn_item=grn_item,
                        )

                StockMovement.objects.create(
                    shop=shop,
                    product=product,
                    movement_type=StockMovement.MovementType.PURCHASE,
                    quantity_change=new_qty,
                    balance_after=product.stock_quantity,
                    reference_type='GRN',
                    reference_id=str(grn.public_id),
                    notes=f'Stock received via {grn.grn_number}',
                    performed_by=user,
                )

            # Capture existing advance credit BEFORE posting new GRN debit
            has_prior_advance = supplier_locked.advance_credit_balance > ZERO_MONEY

            SupplierLedgerEntry.objects.create(
                shop=shop,
                supplier=supplier_locked,
                entry_type=SupplierLedgerEntry.EntryType.GRN_PURCHASE,
                reference_number=grn.grn_number,
                grn=grn,
                debit_amount=total_amount,
                credit_amount=ZERO_MONEY,
                notes=validated_data.get('notes', '') or f'Goods received via {grn.grn_number}',
                created_by=user,
            )

            if amount_paid > ZERO_MONEY:
                SupplierLedgerEntry.objects.create(
                    shop=shop,
                    supplier=supplier_locked,
                    entry_type=SupplierLedgerEntry.EntryType.PAYMENT,
                    reference_number=f'{grn.grn_number}-INIT',
                    grn=grn,
                    debit_amount=ZERO_MONEY,
                    credit_amount=amount_paid,
                    notes=f'Initial {grn.get_payment_method_display()} payment on {grn.grn_number}',
                    created_by=user,
                )

            advance_applied = ZERO_MONEY
            if has_prior_advance and credit_amount > ZERO_MONEY:
                # Recompute available advance before the GRN debit landed
                advance_applied = _apply_prior_advance_if_available(
                    shop=shop,
                    supplier=supplier_locked,
                    grn=grn,
                    user=user,
                    new_grn_debit=credit_amount,
                )

            log_audit_event(
                action='GRN_CREATED',
                target_model='GRN',
                target_id=str(grn.public_id),
                shop=shop,
                actor=user,
                after_state={
                    'grn_number': grn.grn_number,
                    'supplier': supplier_locked.name,
                    'total_amount': grn.total_amount,
                    'amount_paid': grn.amount_paid,
                    'credit_amount': grn.credit_amount,
                    'advance_applied': advance_applied,
                    'items_count': len(computed_lines),
                },
            )

            return grn


def _apply_prior_advance_if_available(
    *,
    shop: Shop,
    supplier: Supplier,
    grn: GRN,
    user,
    new_grn_debit: Decimal,
) -> Decimal:
    """
    Auto-allocates unallocated prior advance from POSTED payments onto `grn`.
    Since GRN debit already reduced `advance_credit_balance`, budget is `min(new_grn_debit, unallocated_sum)`.
    """
    from django.db.models import Sum
    from django.db.models.functions import Coalesce

    # Check total unallocated advance on earlier posted payments
    posted_payments = list(
        SupplierPayment.objects.select_for_update()
        .filter(shop=shop, supplier=supplier, status=SupplierPayment.Status.POSTED)
        .order_by('payment_date', 'created_at', 'id')
    )
    unallocated_total = ZERO_MONEY
    for p in posted_payments:
        alloc = p.allocations.aggregate(total=Coalesce(Sum('allocated_amount'), ZERO_MONEY))['total']
        unallocated_total += max(ZERO_MONEY, p.amount_paid - alloc)

    if unallocated_total <= ZERO_MONEY:
        return ZERO_MONEY

    budget = min(new_grn_debit, unallocated_total)
    total_applied = ZERO_MONEY

    for p in posted_payments:
        if budget <= ZERO_MONEY:
            break
        alloc = p.allocations.aggregate(total=Coalesce(Sum('allocated_amount'), ZERO_MONEY))['total']
        unallocated = max(ZERO_MONEY, p.amount_paid - alloc)
        if unallocated <= ZERO_MONEY:
            continue

        take = min(budget, unallocated)
        SupplierPaymentAllocation.objects.create(
            shop=shop,
            payment=p,
            grn=grn,
            allocated_amount=take,
        )
        SupplierLedgerEntry.objects.create(
            shop=shop,
            supplier=supplier,
            entry_type=SupplierLedgerEntry.EntryType.ADVANCE_ADJUSTMENT,
            reference_number=p.voucher_number or f'PAY-{p.pk}',
            grn=grn,
            payment=p,
            debit_amount=ZERO_MONEY,
            credit_amount=ZERO_MONEY,
            notes=(
                f'Applied Rs. {take:.2f} advance from {p.voucher_number or p.public_id} '
                f'to {grn.grn_number}'
            ),
            created_by=user,
        )
        total_applied += take
        budget -= take

    return total_applied.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


# Preserve import reference to auto_apply_open_advances_to_grn cleanly
__all_helpers__ = (auto_apply_open_advances_to_grn,)


class SupplierPaymentAllocationSerializer(serializers.ModelSerializer):
    grn_public_id = serializers.UUIDField(source='grn.public_id', read_only=True)
    grn_number = serializers.CharField(source='grn.grn_number', read_only=True)
    grn_total_amount = serializers.DecimalField(
        source='grn.total_amount', max_digits=12, decimal_places=2, read_only=True
    )

    class Meta:
        model = SupplierPaymentAllocation
        fields = (
            'id',
            'public_id',
            'grn',
            'grn_public_id',
            'grn_number',
            'grn_total_amount',
            'allocated_amount',
        )
        read_only_fields = fields


class SupplierPaymentSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    supplier_public_id = serializers.UUIDField(source='supplier.public_id', read_only=True)
    paid_by_name = serializers.CharField(source='paid_by.username', read_only=True)
    reversed_by_name = serializers.CharField(
        source='reversed_by.username', read_only=True, default=None
    )
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    amount = serializers.DecimalField(
        source='amount_paid', max_digits=12, decimal_places=2, read_only=True
    )
    reference_no = serializers.CharField(source='reference_number', read_only=True)
    cheque_public_id = serializers.UUIDField(
        source='cheque_record.public_id', read_only=True, default=None
    )
    cheque_status = serializers.CharField(
        source='cheque_record.status', read_only=True, default=None
    )
    cheque_due_date = serializers.DateField(
        source='cheque_record.due_date', read_only=True, default=None
    )
    allocations = SupplierPaymentAllocationSerializer(many=True, read_only=True)

    class Meta:
        model = SupplierPayment
        fields = (
            'id',
            'public_id',
            'voucher_number',
            'supplier',
            'supplier_public_id',
            'supplier_name',
            'payment_date',
            'amount_paid',
            'amount',
            'advance_amount',
            'payment_method',
            'reference_number',
            'reference_no',
            'cheque_record',
            'cheque_public_id',
            'cheque_status',
            'cheque_due_date',
            'status',
            'status_display',
            'notes',
            'paid_by',
            'paid_by_name',
            'reversed_by',
            'reversed_by_name',
            'reversed_at',
            'reversal_reason',
            'allocations',
            'created_at',
        )
        read_only_fields = fields


class SupplierPaymentAllocationInputSerializer(serializers.Serializer):
    grn_id = serializers.CharField(required=True)
    amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        min_value=Decimal('0.01'),
    )


class SupplierPaymentCreateSerializer(serializers.Serializer):
    """
    Validates Stage 10 SupplierPayment creation (FIFO auto or manual GRN allocations,
    advance guard, and Outgoing PDCheque linkage).
    """

    supplier = serializers.CharField(required=True)
    amount_paid = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        min_value=Decimal('0.01'),
    )
    amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        min_value=Decimal('0.01'),
    )
    payment_date = serializers.DateField(required=False, default=timezone.localdate)
    payment_method = serializers.ChoiceField(
        choices=SupplierPayment.PaymentMethod.choices,
        default=SupplierPayment.PaymentMethod.CASH,
    )
    reference_number = serializers.CharField(
        max_length=100, required=False, allow_blank=True, default=''
    )
    reference_no = serializers.CharField(
        max_length=100, required=False, allow_blank=True, default=''
    )
    notes = serializers.CharField(required=False, allow_blank=True, default='')
    allow_advance = serializers.BooleanField(required=False, default=False)
    allocations = SupplierPaymentAllocationInputSerializer(many=True, required=False, default=list)
    cheque_number = serializers.CharField(
        max_length=50, required=False, allow_blank=True, default=''
    )
    bank_name = serializers.CharField(
        max_length=100, required=False, allow_blank=True, default=''
    )
    due_date = serializers.DateField(required=False, allow_null=True, default=None)

    def validate(self, attrs):
        amt = attrs.get('amount_paid') if attrs.get('amount_paid') is not None else attrs.get('amount')
        if amt is None:
            raise serializers.ValidationError({'amount_paid': 'Payment amount is required.'})
        attrs['resolved_amount'] = amt
        attrs['resolved_reference'] = (
            attrs.get('reference_number') or attrs.get('reference_no') or ''
        )
        return attrs

    def create(self, validated_data):
        request = self.context['request']
        return record_supplier_payment(
            shop=request.user.shop,
            actor=request.user,
            supplier_ref=validated_data['supplier'],
            validated_data=validated_data,
        )


class SupplierPaymentReverseSerializer(serializers.Serializer):
    reason = serializers.CharField(required=True, min_length=3)


class SupplierReturnItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    batch_number = serializers.CharField(source='batch.batch_number', read_only=True, default=None)

    class Meta:
        model = SupplierReturnItem
        fields = (
            'id',
            'public_id',
            'product',
            'product_name',
            'batch',
            'batch_number',
            'return_qty',
            'unit_cost',
            'line_total',
        )
        read_only_fields = fields


class SupplierReturnSerializer(serializers.ModelSerializer):
    items = SupplierReturnItemSerializer(many=True, read_only=True)
    supplier_public_id = serializers.UUIDField(source='supplier.public_id', read_only=True)
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    grn_public_id = serializers.UUIDField(source='grn.public_id', read_only=True, default=None)
    grn_number = serializers.CharField(source='grn.grn_number', read_only=True, default=None)
    created_by_name = serializers.CharField(source='created_by.username', read_only=True)

    class Meta:
        model = SupplierReturn
        fields = (
            'id',
            'public_id',
            'debit_note_number',
            'supplier',
            'supplier_public_id',
            'supplier_name',
            'grn',
            'grn_public_id',
            'grn_number',
            'total_amount',
            'reason',
            'created_by',
            'created_by_name',
            'items',
            'created_at',
        )
        read_only_fields = fields


class SupplierReturnItemInputSerializer(serializers.Serializer):
    product_id = serializers.IntegerField()
    batch_id = serializers.IntegerField(required=False, allow_null=True, default=None)
    return_qty = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=False,
        min_value=Decimal('0.001'),
    )
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        required=False,
        min_value=Decimal('0.001'),
    )
    unit_cost = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        required=False,
        allow_null=True,
        min_value=Decimal('0.00'),
        default=None,
    )

    def validate(self, attrs):
        if attrs.get('return_qty') is None and attrs.get('quantity') is None:
            raise serializers.ValidationError("Either 'return_qty' or 'quantity' is required.")
        return attrs


class SupplierReturnCreateSerializer(serializers.Serializer):
    supplier = serializers.CharField(required=True)
    grn = serializers.CharField(required=False, allow_null=True, allow_blank=True, default=None)
    reason = serializers.CharField(required=False, allow_blank=True, default='')
    items = SupplierReturnItemInputSerializer(many=True, allow_empty=False)

    def create(self, validated_data):
        request = self.context['request']
        return record_supplier_return(
            shop=request.user.shop,
            actor=request.user,
            supplier_ref=validated_data['supplier'],
            validated_data=validated_data,
        )


class SupplierLedgerEntrySerializer(serializers.ModelSerializer):
    entry_type_display = serializers.CharField(source='get_entry_type_display', read_only=True)
    supplier_public_id = serializers.UUIDField(source='supplier.public_id', read_only=True)
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    grn_number = serializers.CharField(source='grn.grn_number', read_only=True, default=None)
    payment_voucher = serializers.CharField(
        source='payment.voucher_number', read_only=True, default=None
    )
    debit_note_number = serializers.CharField(
        source='supplier_return.debit_note_number', read_only=True, default=None
    )
    created_by_name = serializers.CharField(
        source='created_by.username', read_only=True, default=None
    )

    class Meta:
        model = SupplierLedgerEntry
        fields = (
            'id',
            'public_id',
            'supplier',
            'supplier_public_id',
            'supplier_name',
            'entry_type',
            'entry_type_display',
            'reference_number',
            'grn',
            'grn_number',
            'payment',
            'payment_voucher',
            'supplier_return',
            'debit_note_number',
            'debit_amount',
            'credit_amount',
            'notes',
            'created_by',
            'created_by_name',
            'created_at',
        )
        read_only_fields = fields
