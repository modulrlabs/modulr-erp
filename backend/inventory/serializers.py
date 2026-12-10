from decimal import Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from core.audit import log_audit_event
from core.mixins import validate_tenant_fk
from core.rbac import get_request_permissions

from .models import (
    Category,
    Product,
    ProductBatch,
    ProductUnit,
    StockAdjustment,
    StockMovement,
    UnitOfMeasure,
    is_base_unit_integer_only,
)


class UnitOfMeasureSerializer(serializers.ModelSerializer):
    """
    Serializer for shop-scoped Units of Measure (pcs, kg, L, box, etc.).
    """
    class Meta:
        model = UnitOfMeasure
        fields = (
            'id',
            'public_id',
            'symbol',
            'name',
            'allow_decimal',
            'created_at',
            'updated_at',
        )
        read_only_fields = ('id', 'public_id', 'created_at', 'updated_at')

    def validate_symbol(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            raise serializers.ValidationError("Unit symbol is required.")
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        if shop:
            qs = UnitOfMeasure.objects.filter(shop=shop, symbol__iexact=cleaned, is_deleted=False)
            if self.instance:
                qs = qs.exclude(id=self.instance.id)
            if qs.exists():
                raise serializers.ValidationError(f"Unit '{cleaned}' already exists in your shop.")
        return cleaned


class CategorySerializer(serializers.ModelSerializer):
    """
    Serializer for Product Categories.
    """
    product_count = serializers.SerializerMethodField(
        help_text="Number of active products assigned to this category."
    )

    class Meta:
        model = Category
        fields = (
            'id',
            'public_id',
            'name',
            'description',
            'product_count',
            'created_at',
            'updated_at',
        )
        read_only_fields = ('id', 'public_id', 'created_at', 'updated_at', 'product_count')

    def get_product_count(self, obj) -> int:
        if hasattr(obj, 'product_count_agg') and obj.product_count_agg is not None:
            return int(obj.product_count_agg)
        return obj.products.filter(is_deleted=False).count()

    def validate_name(self, value):
        """
        WHY:
        Enforce case-insensitive category name uniqueness within the same shop.
        """
        request = self.context.get('request')
        if not request or not request.user or not request.user.shop:
            return value

        shop = request.user.shop
        queryset = Category.objects.filter(shop=shop, name__iexact=value.strip(), is_deleted=False)

        # When updating an existing category, exclude itself from duplicate check
        if self.instance:
            queryset = queryset.exclude(id=self.instance.id)

        if queryset.exists():
            raise serializers.ValidationError("A category with this name already exists in your shop.")

        return value.strip()


class ProductUnitSerializer(serializers.ModelSerializer):
    """
    Serializer for packaging units over a Product's BASE unit_of_measure.
    """

    product_public_id = serializers.UUIDField(source='product.public_id', read_only=True)
    effective_selling_price = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        read_only=True,
    )

    class Meta:
        model = ProductUnit
        fields = (
            'id',
            'public_id',
            'product',
            'product_public_id',
            'name',
            'conversion_factor',
            'barcode',
            'selling_price',
            'effective_selling_price',
            'is_active',
            'sort_order',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'product',
            'product_public_id',
            'effective_selling_price',
            'created_at',
            'updated_at',
        )

    def _get_shop_and_product(self):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        product = self.context.get('product') or getattr(self.instance, 'product', None)
        if not shop and product is not None:
            shop = product.shop
        return shop, product

    def validate_name(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            raise serializers.ValidationError('Unit name is required.')
        return cleaned

    def validate_conversion_factor(self, value):
        if value is None or value <= Decimal('0.000'):
            raise serializers.ValidationError('Conversion factor must be greater than zero.')
        return value

    def validate_selling_price(self, value):
        if value is not None and value < Decimal('0.00'):
            raise serializers.ValidationError('Selling price cannot be negative.')
        return value

    def validate_barcode(self, value):
        if not value:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        return cleaned

    def validate(self, attrs):
        shop, product = self._get_shop_and_product()
        if product is None or shop is None:
            raise serializers.ValidationError({'product': 'Valid parent product is required.'})

        name = attrs.get('name', getattr(self.instance, 'name', '')).strip()
        factor = attrs.get(
            'conversion_factor',
            getattr(self.instance, 'conversion_factor', None),
        )
        barcode = attrs.get('barcode', getattr(self.instance, 'barcode', None))
        is_active = attrs.get('is_active', getattr(self.instance, 'is_active', True))

        if factor is not None and is_base_unit_integer_only(product):
            if (factor % Decimal('1')) != Decimal('0'):
                raise serializers.ValidationError({
                    'conversion_factor': (
                        f"Conversion factor ({factor}) would produce fractional base quantities "
                        f"for integer-only unit '{product.unit_of_measure}'."
                    )
                })

        dup_name_qs = ProductUnit.objects.filter(
            shop=shop,
            product=product,
            name__iexact=name,
        )
        if self.instance:
            dup_name_qs = dup_name_qs.exclude(pk=self.instance.pk)
        if dup_name_qs.exists():
            raise serializers.ValidationError({
                'name': f"Unit '{name}' already exists for this product."
            })

        if barcode and is_active:
            if Product.objects.filter(shop=shop, is_deleted=False, barcode=barcode).exists():
                raise serializers.ValidationError({
                    'barcode': f"Barcode '{barcode}' is already assigned to a product in your shop."
                })
            dup_unit_qs = ProductUnit.objects.filter(
                shop=shop,
                is_active=True,
                barcode=barcode,
            )
            if self.instance:
                dup_unit_qs = dup_unit_qs.exclude(pk=self.instance.pk)
            if dup_unit_qs.exists():
                raise serializers.ValidationError({
                    'barcode': f"Barcode '{barcode}' is already assigned to another packaging unit."
                })

        return attrs

    def create(self, validated_data):
        try:
            return super().create(validated_data)
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, 'message_dict') else exc.messages
            raise serializers.ValidationError(detail) from exc

    def update(self, instance, validated_data):
        try:
            return super().update(instance, validated_data)
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, 'message_dict') else exc.messages
            raise serializers.ValidationError(detail) from exc


class ProductSerializer(serializers.ModelSerializer):
    """
    Serializer for Products with Multi-Tenant Validation and Role-Based Field Filtering.

    KEY ARCHITECTURAL HIGHLIGHT:
    Hides 'cost_price' dynamically from Cashiers while keeping it visible to Owners.
    """
    category_name = serializers.CharField(
        source='category.name',
        read_only=True,
        default=None,
        help_text="Display name of the category for POS UI."
    )
    is_low_stock = serializers.BooleanField(
        read_only=True,
        help_text="True if stock_quantity is at or below the reorder_level."
    )
    units = serializers.SerializerMethodField(
        help_text="Active packaging units available when multi_unit_enabled or prefetched."
    )

    class Meta:
        model = Product
        fields = (
            'id',
            'public_id',
            'category',
            'category_name',
            'name',
            'barcode',
            'sku',
            'unit_of_measure',
            'cost_price',
            'selling_price',
            'stock_quantity',
            'reorder_level',
            'is_low_stock',
            'needs_label_reprint',
            'is_sample',
            'units',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'is_low_stock',
            'needs_label_reprint',
            'is_sample',
            'units',
            'created_at',
            'updated_at',
        )

    def get_units(self, obj) -> list[dict]:
        prefetched = getattr(obj, '_prefetched_objects_cache', None)
        if prefetched and 'units' in prefetched:
            unit_objs = [u for u in prefetched['units'] if u.is_active]
            return ProductUnitSerializer(unit_objs, many=True).data
        if self.context.get('include_units'):
            unit_objs = obj.units.filter(is_active=True).order_by('sort_order', 'name', 'id')
            return ProductUnitSerializer(unit_objs, many=True).data
        return []

    def __init__(self, *args, **kwargs):
        """
        WHY DYNAMIC FIELD REMOVAL IN __init__:
        1. Security / Least Privilege: Cashiers only need to see retail 'selling_price'.
           Wholesale 'cost_price' and profit margins are confidential business metrics.
        2. Removing the field in __init__ prevents 'cost_price' from ever appearing
           in API output, and simultaneously prevents cashiers from injecting or altering
           cost prices via POST/PUT/PATCH payloads.
        """
        super().__init__(*args, **kwargs)
        request = self.context.get('request')

        # Strip cost_price completely if user lacks inventory.view_cost_price
        if request and 'inventory.view_cost_price' not in get_request_permissions(request):
            self.fields.pop('cost_price', None)

    def validate_category(self, value):
        """
        WHY CROSS-TENANT VALIDATION:
        Prevents IDOR / Foreign Key Spoofing (Rule B from ARCHITECTURE.md).
        A shop owner cannot attach a Category ID that belongs to another shop!
        """
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name="category")

    def validate_barcode(self, value):
        """
        WHY: Barcode must be unique within the current shop.
        Blank values normalize to None so Product.save() auto-generates an internal EAN-13.
        """
        if not value:
            return None

        barcode = value.strip()
        if not barcode:
            return None

        request = self.context.get('request')
        if not request or not request.user or not request.user.shop:
            return barcode

        shop = request.user.shop
        queryset = Product.objects.filter(shop=shop, barcode=barcode, is_deleted=False)

        # Exclude self when updating
        if self.instance:
            queryset = queryset.exclude(id=self.instance.id)

        if queryset.exists():
            raise serializers.ValidationError(
                f"Another product with barcode '{barcode}' already exists in your shop."
            )

        if ProductUnit.objects.filter(shop=shop, is_active=True, barcode=barcode).exists():
            raise serializers.ValidationError(
                f"Barcode '{barcode}' is already assigned to a product packaging unit in your shop."
            )

        return barcode

    def validate_sku(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            return ''
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        if shop:
            qs = Product.objects.filter(shop=shop, sku__iexact=cleaned, is_deleted=False)
            if self.instance:
                qs = qs.exclude(id=self.instance.id)
            if qs.exists():
                raise serializers.ValidationError(
                    f"Another product with SKU '{cleaned}' already exists in your shop."
                )
        return cleaned

    def validate_unit_of_measure(self, value):
        cleaned = (value or '').strip()
        return cleaned or 'pcs'

    def validate(self, attrs):
        """
        WHY: Business Logic Validations:
        - selling_price cannot be negative.
        - cost_price cannot be negative.
        - stock_quantity cannot be negative.
        - reorder_level cannot be negative.
        """
        selling_price = attrs.get('selling_price')
        if selling_price is not None and selling_price < Decimal('0.00'):
            raise serializers.ValidationError({"selling_price": "Selling price cannot be negative."})

        cost_price = attrs.get('cost_price')
        if cost_price is not None and cost_price < Decimal('0.00'):
            raise serializers.ValidationError({"cost_price": "Cost price cannot be negative."})

        stock_quantity = attrs.get('stock_quantity')
        if stock_quantity is not None and stock_quantity < Decimal('0.000'):
            raise serializers.ValidationError({"stock_quantity": "Stock quantity cannot be negative."})

        reorder_level = attrs.get('reorder_level')
        if reorder_level is not None and reorder_level < Decimal('0.000'):
            raise serializers.ValidationError({"reorder_level": "Reorder level cannot be negative."})

        return attrs


class ProductCSVUploadSerializer(serializers.Serializer):
    """
    Serializer to validate the uploaded CSV file for bulk product importing.
    """
    file = serializers.FileField(
        help_text="CSV file containing inventory products."
    )

    def validate_file(self, value):
        if not value.name.lower().endswith('.csv'):
            raise serializers.ValidationError("Only .csv files are supported.")
        # Optional: check file size (e.g., limit to 5MB)
        if value.size > 5 * 1024 * 1024:
            raise serializers.ValidationError("CSV file size must not exceed 5MB.")
        return value


class ProductBatchSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_public_id = serializers.UUIDField(source='product.public_id', read_only=True)
    is_expired = serializers.SerializerMethodField()

    class Meta:
        model = ProductBatch
        fields = (
            'id',
            'public_id',
            'product',
            'product_public_id',
            'product_name',
            'batch_number',
            'expiry_date',
            'is_expired',
            'quantity_received',
            'quantity_remaining',
            'unit_cost',
            'grn_item',
            'created_at',
            'updated_at',
        )
        read_only_fields = fields

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get('request')
        if request and 'inventory.view_cost_price' not in get_request_permissions(request):
            self.fields.pop('unit_cost', None)

    def get_is_expired(self, obj) -> bool:
        if not obj.expiry_date:
            return False
        return obj.expiry_date < timezone.localdate()


class StockAdjustmentSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_public_id = serializers.UUIDField(source='product.public_id', read_only=True)
    batch_number = serializers.CharField(source='batch.batch_number', read_only=True, default=None)
    batch_public_id = serializers.UUIDField(source='batch.public_id', read_only=True, default=None)
    adjusted_by_name = serializers.CharField(source='adjusted_by.username', read_only=True)
    adjustment_type_display = serializers.CharField(
        source='get_adjustment_type_display', read_only=True
    )

    class Meta:
        model = StockAdjustment
        fields = (
            'id',
            'public_id',
            'product',
            'product_public_id',
            'product_name',
            'batch',
            'batch_public_id',
            'batch_number',
            'adjustment_type',
            'adjustment_type_display',
            'quantity_change',
            'reason',
            'adjusted_by',
            'adjusted_by_name',
            'created_at',
        )
        read_only_fields = fields


class StockAdjustmentCreateSerializer(serializers.Serializer):
    """
    Atomic stock adjustment creation:
    - Validates adjustment_type sign constraints and non-zero quantity_change
    - Prevents Product.stock_quantity and ProductBatch.quantity_remaining from dropping below 0
    - Logs StockMovement (ADJUSTMENT) and AuditLog (STOCK_ADJUSTED)
    """

    NEGATIVE_ONLY_TYPES = frozenset({
        StockAdjustment.AdjustmentType.DAMAGE,
        StockAdjustment.AdjustmentType.EXPIRED,
        StockAdjustment.AdjustmentType.THEFT_LOSS,
        StockAdjustment.AdjustmentType.RETURN_TO_SUPPLIER,
    })

    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    batch = serializers.PrimaryKeyRelatedField(
        queryset=ProductBatch.objects.all(),
        required=False,
        allow_null=True,
        default=None,
    )
    adjustment_type = serializers.ChoiceField(choices=StockAdjustment.AdjustmentType.choices)
    quantity_change = serializers.DecimalField(max_digits=12, decimal_places=3)
    reason = serializers.CharField(required=True, allow_blank=False)

    def validate_product(self, value):
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        product = validate_tenant_fk(value, shop, field_name='product')
        if product.is_deleted:
            raise serializers.ValidationError('Selected product has been deleted.')
        return product

    def validate_batch(self, value):
        if value is None:
            return None
        request = self.context.get('request')
        shop = getattr(getattr(request, 'user', None), 'shop', None)
        return validate_tenant_fk(value, shop, field_name='batch')

    def validate_reason(self, value):
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError('Adjustment reason is required.')
        return cleaned

    def validate(self, attrs):
        product = attrs['product']
        batch = attrs.get('batch')
        adj_type = attrs['adjustment_type']
        qty_change = attrs['quantity_change']

        if qty_change == Decimal('0.000'):
            raise serializers.ValidationError(
                {'quantity_change': 'Quantity change cannot be zero.'}
            )

        if adj_type in self.NEGATIVE_ONLY_TYPES and qty_change > Decimal('0.000'):
            raise serializers.ValidationError(
                {'quantity_change': f'{adj_type} adjustments must have a negative quantity_change.'}
            )

        if batch is not None and batch.product_id != product.id:
            raise serializers.ValidationError(
                {'batch': 'Selected batch does not belong to the specified product.'}
            )

        return attrs

    def create(self, validated_data):
        request = self.context['request']
        user = request.user
        shop = user.shop
        product = validated_data['product']
        batch = validated_data.get('batch')
        adj_type = validated_data['adjustment_type']
        qty_change = validated_data['quantity_change']
        reason = validated_data['reason']

        with transaction.atomic():
            locked_product = Product.objects.select_for_update().filter(
                id=product.id,
                shop=shop,
                is_deleted=False,
            ).first()
            if not locked_product:
                raise serializers.ValidationError({'product': 'Product not found or unavailable.'})

            old_stock = locked_product.stock_quantity
            new_stock = old_stock + qty_change
            if new_stock < Decimal('0.000'):
                raise serializers.ValidationError({
                    'quantity_change': (
                        f'Insufficient stock for adjustment. '
                        f'Available: {old_stock}, Requested change: {qty_change}.'
                    )
                })

            locked_batch = None
            if batch is not None:
                locked_batch = ProductBatch.objects.select_for_update().filter(
                    id=batch.id,
                    shop=shop,
                    product=locked_product,
                ).first()
                if not locked_batch:
                    raise serializers.ValidationError({'batch': 'Batch not found for product.'})

                new_batch_remaining = locked_batch.quantity_remaining + qty_change
                if new_batch_remaining < Decimal('0.000'):
                    raise serializers.ValidationError({
                        'quantity_change': (
                            f'Insufficient batch stock for adjustment. '
                            f'Batch remaining: {locked_batch.quantity_remaining}, '
                            f'Requested change: {qty_change}.'
                        )
                    })
                locked_batch.quantity_remaining = new_batch_remaining
                locked_batch.save(update_fields=['quantity_remaining', 'updated_at'])

            locked_product.stock_quantity = new_stock
            locked_product.save(update_fields=['stock_quantity', 'updated_at'])

            adjustment = StockAdjustment.objects.create(
                shop=shop,
                product=locked_product,
                batch=locked_batch,
                adjustment_type=adj_type,
                quantity_change=qty_change,
                reason=reason,
                adjusted_by=user,
            )

            StockMovement.objects.create(
                shop=shop,
                product=locked_product,
                movement_type=StockMovement.MovementType.ADJUSTMENT,
                quantity_change=qty_change,
                balance_after=new_stock,
                reference_type='StockAdjustment',
                reference_id=str(adjustment.public_id),
                notes=f'[{adj_type}] {reason[:200]}',
                performed_by=user,
            )

            log_audit_event(
                action='STOCK_ADJUSTED',
                target_model='StockAdjustment',
                target_id=str(adjustment.public_id),
                shop=shop,
                actor=user,
                before_state={'stock_quantity': old_stock},
                after_state={
                    'stock_quantity': new_stock,
                    'quantity_change': qty_change,
                    'adjustment_type': adj_type,
                    'reason': reason,
                    'batch': locked_batch.batch_number if locked_batch else None,
                },
            )

            return adjustment
