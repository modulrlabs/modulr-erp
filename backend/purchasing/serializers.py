from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from core.audit import log_audit_event
from core.mixins import validate_tenant_fk
from core.models import Shop
from inventory.models import Product, ProductBatch, StockMovement

from .models import GRN, GRNItem, Supplier, SupplierPayment


class SupplierSerializer(serializers.ModelSerializer):
    """
    Serializer for Supplier accounts and outstanding payable balance.
    """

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
            'created_at',
            'updated_at',
        )
        read_only_fields = ('id', 'public_id', 'total_payable_balance', 'created_at', 'updated_at')


class GRNItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_barcode = serializers.CharField(source='product.barcode', read_only=True, default='')

    class Meta:
        model = GRNItem
        fields = (
            'id',
            'public_id',
            'product',
            'product_name',
            'product_barcode',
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
            'payment_method',
            'notes',
            'items',
            'created_at',
            'updated_at',
        )
        read_only_fields = fields


class GRNItemInputSerializer(serializers.Serializer):
    product_id = serializers.IntegerField()
    quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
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


class GRNCreateSerializer(serializers.Serializer):
    """
    Atomic Goods Received Note creation:
    - Increments Product.stock_quantity and updates Weighted Average Product.cost_price
    - Records StockMovement (PURCHASE) ledger entries
    - Increments Supplier.total_payable_balance by unpaid credit_amount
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
            # Lock Shop row for race-safe sequential GRN number generation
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
                qty = item['quantity']
                unit_cost = item['unit_cost']
                line_total = (qty * unit_cost).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
                total_amount += line_total
                computed_lines.append({
                    'product_id': item['product_id'],
                    'quantity': qty,
                    'unit_cost': unit_cost,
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

            seq = GRN.objects.filter(shop=shop).count() + 1
            grn_number = f'GRN-{seq:05d}'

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

            if credit_amount > Decimal('0.00'):
                supplier_locked.total_payable_balance += credit_amount
                supplier_locked.save(update_fields=['total_payable_balance', 'updated_at'])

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
                    'items_count': len(computed_lines),
                },
            )

            return grn


class SupplierPaymentSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    supplier_public_id = serializers.UUIDField(source='supplier.public_id', read_only=True)
    paid_by_name = serializers.CharField(source='paid_by.username', read_only=True)

    class Meta:
        model = SupplierPayment
        fields = (
            'id',
            'public_id',
            'supplier',
            'supplier_public_id',
            'supplier_name',
            'amount_paid',
            'payment_method',
            'reference_number',
            'notes',
            'paid_by',
            'paid_by_name',
            'created_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'supplier_public_id',
            'supplier_name',
            'paid_by',
            'paid_by_name',
            'created_at',
        )

    def validate_supplier(self, value):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        supplier = validate_tenant_fk(value, shop, field_name='supplier')
        if supplier.is_deleted:
            raise serializers.ValidationError('Selected supplier has been deleted.')
        return supplier

    def validate_amount_paid(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError('Payment amount must be greater than zero.')
        return value

    def create(self, validated_data):
        request = self.context['request']
        user = request.user
        shop = user.shop
        supplier = validated_data['supplier']
        amount_paid = validated_data['amount_paid'].quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )

        with transaction.atomic():
            supplier_locked = Supplier.objects.select_for_update().filter(
                id=supplier.id,
                shop=shop,
                is_deleted=False,
            ).first()
            if not supplier_locked:
                raise serializers.ValidationError({'supplier': 'Supplier not found or unavailable.'})

            if amount_paid > supplier_locked.total_payable_balance:
                raise serializers.ValidationError({
                    'amount_paid': (
                        f'Payment amount (Rs. {amount_paid}) exceeds outstanding payable '
                        f'balance (Rs. {supplier_locked.total_payable_balance}).'
                    )
                })

            old_balance = supplier_locked.total_payable_balance
            supplier_locked.total_payable_balance = (
                old_balance - amount_paid
            ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
            supplier_locked.save(update_fields=['total_payable_balance', 'updated_at'])

            payment = SupplierPayment.objects.create(
                shop=shop,
                supplier=supplier_locked,
                amount_paid=amount_paid,
                payment_method=validated_data.get(
                    'payment_method', SupplierPayment.PaymentMethod.CASH
                ),
                reference_number=validated_data.get('reference_number', ''),
                notes=validated_data.get('notes', ''),
                paid_by=user,
            )

            log_audit_event(
                action='SUPPLIER_PAYMENT_RECORDED',
                target_model='SupplierPayment',
                target_id=str(payment.public_id),
                shop=shop,
                actor=user,
                before_state={
                    'supplier_id': str(supplier_locked.public_id),
                    'total_payable_balance': old_balance,
                },
                after_state={
                    'supplier_id': str(supplier_locked.public_id),
                    'amount_paid': amount_paid,
                    'total_payable_balance': supplier_locked.total_payable_balance,
                },
            )

            return payment
