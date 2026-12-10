from decimal import ROUND_HALF_UP, Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import models

from core.models import ShopAwareModel, SoftDeleteModelMixin, User

from .utils import format_internal_ean13

INTEGER_ONLY_UOM_SYMBOLS: frozenset[str] = frozenset({
    'pcs',
    'piece',
    'pieces',
    'unit',
    'units',
    'bottle',
    'pack',
    'box',
    'bag',
    'set',
    'pair',
    'bundle',
    'carton',
    'dozen',
    'can',
    'tin',
    'jar',
})


def is_base_unit_integer_only(product: 'Product') -> bool:
    """
    Returns True if the product's base unit of measure forbids fractional quantities
    (e.g., pcs, bottle, pack). Checks shop UnitOfMeasure records first, falling back
    to known integer-only UoM symbols.
    """
    symbol = (getattr(product, 'unit_of_measure', '') or 'pcs').strip()
    if not symbol:
        return True
    uom = (
        UnitOfMeasure.objects.filter(
            shop_id=product.shop_id,
            is_deleted=False,
            symbol__iexact=symbol,
        )
        .only('allow_decimal')
        .first()
    )
    if uom is not None:
        return not bool(uom.allow_decimal)
    return symbol.lower() in INTEGER_ONLY_UOM_SYMBOLS


class UnitOfMeasure(SoftDeleteModelMixin, ShopAwareModel):
    """
    Shop-scoped unit of measure (e.g., pcs, kg, g, L, box) used by onboarding templates and bulk imports.
    """
    symbol = models.CharField(max_length=20, help_text="Short UoM code (e.g., pcs, kg, L).")
    name = models.CharField(max_length=60, help_text="Descriptive unit name (e.g., Pieces, Kilogram).")
    allow_decimal = models.BooleanField(default=True, help_text="Whether fractional quantities are common.")

    class Meta:
        verbose_name = 'Unit of Measure'
        verbose_name_plural = 'Units of Measure'
        ordering = ['symbol']
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'symbol'],
                condition=models.Q(is_deleted=False),
                name='unique_active_uom_symbol_per_shop',
            )
        ]

    def __str__(self):
        return f"{self.symbol} ({self.name})"


class Category(SoftDeleteModelMixin, ShopAwareModel):
    """
    Categorizes products for a shop (e.g., 'Groceries', 'Beverages', 'Electronics').

    WHY ShopAwareModel:
    Every shop organizes their inventory differently. By inheriting from ShopAwareModel,
    categories are isolated to the tenant. Two different shops can each have a category
    named 'Beverages' without name collision in the database.
    """
    name = models.CharField(
        max_length=150,
        help_text="Category name (e.g. Dairy, Beverages, Snacks)."
    )
    description = models.TextField(
        blank=True,
        help_text="Optional description of the category."
    )

    class Meta:
        verbose_name = 'Category'
        verbose_name_plural = 'Categories'
        ordering = ['name']
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'name'],
                condition=models.Q(is_deleted=False),
                name='unique_active_category_name_per_shop',
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.shop.name})"


class Product(SoftDeleteModelMixin, ShopAwareModel):
    """
    Represents an inventory item sold at the POS.

    WHY ShopAwareModel:
    Ensures complete data isolation between tenants. Product prices, barcodes,
    and stock counts are strictly bound to the authenticated user's shop.
    """
    category = models.ForeignKey(
        Category,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='products',
        help_text="Product category. If a category is deleted, product remains uncategorized (SET_NULL)."
    )
    name = models.CharField(
        max_length=255,
        help_text="Product name (e.g., 'Anchor Full Cream Milk 400g')."
    )
    # null=True is necessary for unique_together ('shop', 'barcode') so multiple barcode-less items don't collide
    barcode = models.CharField(  # noqa: DJ001
        max_length=100,
        blank=True,
        null=True,
        db_index=True,
        help_text="Barcode / EAN / UPC for fast POS scanning. Indexed for millisecond lookups.",
    )
    sku = models.CharField(
        max_length=64,
        blank=True,
        default='',
        db_index=True,
        help_text="Optional internal Stock Keeping Unit code, unique per shop when provided.",
    )
    unit_of_measure = models.CharField(
        max_length=20,
        blank=True,
        default='pcs',
        help_text="Selling unit code (e.g., pcs, kg, L, pack).",
    )
    cost_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=0.00,
        help_text="Purchase cost from supplier. Sensitive business information: hidden from Cashiers."
    )
    selling_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text="Retail selling price charged to customers at POS checkout."
    )
    stock_quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('0.000'),
        help_text="Current available inventory quantity in store (supports fractional units like kg/liters)."
    )
    reorder_level = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('5.000'),
        help_text="Minimum stock threshold. When stock_quantity <= reorder_level, low-stock alert triggers."
    )
    needs_label_reprint = models.BooleanField(
        default=False,
        help_text="Flagged True automatically whenever selling_price changes until labels are reprinted.",
    )
    is_sample = models.BooleanField(
        default=False,
        help_text="True if created automatically as a sample starter product during onboarding.",
    )

    class Meta:
        verbose_name = 'Product'
        verbose_name_plural = 'Products'
        ordering = ['name']
        indexes = [
            models.Index(fields=['shop', 'is_deleted', 'name'], name='inv_prod_shop_del_name_idx'),
            models.Index(fields=['shop', 'is_deleted', 'barcode'], name='inv_prod_shop_del_barc_idx'),
            models.Index(fields=['shop', 'is_deleted', 'sku'], name='inv_prod_shop_del_sku_idx'),
            models.Index(fields=['shop', 'is_deleted', 'category'], name='inv_prod_shop_del_cat_idx'),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'barcode'],
                condition=models.Q(is_deleted=False, barcode__isnull=False),
                name='unique_active_product_barcode_per_shop',
            ),
            models.UniqueConstraint(
                fields=['shop', 'sku'],
                condition=models.Q(is_deleted=False) & ~models.Q(sku=''),
                name='unique_active_product_sku_per_shop',
            ),
        ]

    def __str__(self):
        return f"{self.name} ({self.barcode or 'No Barcode'}) - Stock: {self.stock_quantity}"

    @property
    def is_low_stock(self) -> bool:
        """
        WHY: Handy helper for POS dashboards to visually highlight items needing reorder.
        """
        return self.stock_quantity <= self.reorder_level

    @classmethod
    def generate_unique_barcode(
        cls,
        shop_id: int,
        seed_seq: int,
        exclude_product_id: int | None = None,
    ) -> str:
        """
        Generates a shop-unique 13-digit internal EAN-13 barcode ('20' prefix),
        checking both active Product rows and active ProductUnit rows.
        """
        seq = max(1, int(seed_seq))
        for offset in range(1000):
            candidate = format_internal_ean13(shop_id=shop_id, sequence=seq + offset)
            qs = cls.objects.filter(shop_id=shop_id, is_deleted=False, barcode=candidate)
            if exclude_product_id is not None:
                qs = qs.exclude(pk=exclude_product_id)
            unit_exists = ProductUnit.objects.filter(
                shop_id=shop_id,
                is_active=True,
                barcode=candidate,
            ).exists()
            if not qs.exists() and not unit_exists:
                return candidate
        raise RuntimeError("Unable to allocate a unique internal EAN-13 barcode.")

    def save(self, *args, **kwargs):
        update_fields = kwargs.get('update_fields')
        should_check_barcode = update_fields is None or 'barcode' in update_fields

        if should_check_barcode:
            cleaned = (self.barcode or '').strip()
            self.barcode = cleaned or None

            if self.barcode is not None and not self.is_deleted and self.shop_id:
                if ProductUnit.objects.filter(
                    shop_id=self.shop_id,
                    is_active=True,
                    barcode=self.barcode,
                ).exists():
                    raise DjangoValidationError(
                        {'barcode': f"Barcode '{self.barcode}' is already assigned to a product packaging unit."}
                    )

            if self.barcode is None:
                if self.pk is None:
                    # Insert with barcode=None first to obtain an atomic primary key sequence
                    super().save(*args, **kwargs)
                    generated = self.generate_unique_barcode(
                        shop_id=self.shop_id,
                        seed_seq=self.pk,
                        exclude_product_id=self.pk,
                    )
                    self.barcode = generated
                    Product.objects.filter(pk=self.pk).update(barcode=generated)
                    return

                self.barcode = self.generate_unique_barcode(
                    shop_id=self.shop_id,
                    seed_seq=self.pk,
                    exclude_product_id=self.pk,
                )

        super().save(*args, **kwargs)

    def clean(self):
        super().clean()
        cleaned_barcode = (self.barcode or '').strip() or None
        if cleaned_barcode and not self.is_deleted and self.shop_id:
            if ProductUnit.objects.filter(
                shop_id=self.shop_id,
                is_active=True,
                barcode=cleaned_barcode,
            ).exists():
                raise DjangoValidationError(
                    {'barcode': f"Barcode '{cleaned_barcode}' is already assigned to a product packaging unit."}
                )


class ProductUnit(ShopAwareModel):
    """
    Alternative selling/receiving packaging unit over a Product's BASE unit_of_measure
    (e.g. Box = 12 pcs, Dozen = 12 pcs, 100g = 0.100 kg, 50kg Bag = 50 kg).
    Inventory stock & cost_price are ALWAYS tracked in the product's BASE unit.
    """

    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='units',
        help_text="Base product this packaging unit sells or receives.",
    )
    name = models.CharField(
        max_length=60,
        help_text="Display packaging unit name (e.g. Box, Dozen, Carton, 50kg Bag, 100g).",
    )
    conversion_factor = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        help_text="Number of product BASE units contained in 1 of this unit (must be > 0).",
    )
    # null=True allows multiple barcode-less packaging units without colliding on shop+barcode
    barcode = models.CharField(  # noqa: DJ001
        max_length=100,
        blank=True,
        null=True,
        db_index=True,
        help_text="Optional unit-specific barcode; unique across products and units within the shop.",
    )
    selling_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Optional explicit unit selling price; if blank, derived as base selling_price * conversion_factor.",
    )
    is_active = models.BooleanField(default=True)
    sort_order = models.PositiveIntegerField(default=0)

    class Meta:
        verbose_name = 'Product Unit'
        verbose_name_plural = 'Product Units'
        ordering = ['sort_order', 'name', 'id']
        indexes = [
            models.Index(
                fields=['shop', 'product', 'is_active', 'sort_order'],
                name='inv_unit_shop_prod_act_idx',
            ),
            models.Index(
                fields=['shop', 'is_active', 'barcode'],
                name='inv_unit_shop_act_barc_idx',
            ),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'product', 'name'],
                name='uniq_shop_product_unit_name',
            ),
            models.UniqueConstraint(
                fields=['shop', 'barcode'],
                condition=models.Q(is_active=True, barcode__isnull=False),
                name='uniq_active_product_unit_barcode_per_shop',
            ),
        ]

    def __str__(self):
        return f"{self.product.name} - {self.name} (x{self.conversion_factor})"

    def save(self, *args, **kwargs):
        if not self.shop_id and self.product_id:
            self.shop_id = self.product.shop_id
        self.clean()
        super().save(*args, **kwargs)

    def clean(self):
        super().clean()
        self.name = (self.name or '').strip()
        if not self.name:
            raise DjangoValidationError({'name': 'Unit name is required.'})

        cleaned_barcode = (self.barcode or '').strip()
        self.barcode = cleaned_barcode or None

        if self.conversion_factor is None or self.conversion_factor <= Decimal('0.000'):
            raise DjangoValidationError(
                {'conversion_factor': 'Conversion factor must be greater than zero.'}
            )

        if self.selling_price is not None and self.selling_price < Decimal('0.00'):
            raise DjangoValidationError({'selling_price': 'Selling price cannot be negative.'})

        if self.product_id:
            if not self.shop_id:
                self.shop_id = self.product.shop_id
            elif self.shop_id != self.product.shop_id:
                raise DjangoValidationError({'product': 'Product belongs to a different shop.'})

            if is_base_unit_integer_only(self.product) and (
                self.conversion_factor % Decimal('1') != Decimal('0')
            ):
                raise DjangoValidationError({
                    'conversion_factor': (
                        f"Conversion factor ({self.conversion_factor}) would produce fractional base "
                        f"quantities for integer-only unit '{self.product.unit_of_measure}'."
                    )
                })

            dup_name = (
                ProductUnit.objects.filter(
                    shop_id=self.shop_id,
                    product_id=self.product_id,
                    name__iexact=self.name,
                )
                .exclude(pk=self.pk)
                .exists()
            )
            if dup_name:
                raise DjangoValidationError({
                    'name': f"Unit '{self.name}' already exists for this product."
                })

        if self.barcode and self.is_active and self.shop_id:
            if Product.objects.filter(
                shop_id=self.shop_id,
                is_deleted=False,
                barcode=self.barcode,
            ).exists():
                raise DjangoValidationError({
                    'barcode': f"Barcode '{self.barcode}' is already assigned to a product in your shop."
                })
            if (
                ProductUnit.objects.filter(
                    shop_id=self.shop_id,
                    is_active=True,
                    barcode=self.barcode,
                )
                .exclude(pk=self.pk)
                .exists()
            ):
                raise DjangoValidationError({
                    'barcode': f"Barcode '{self.barcode}' is already assigned to another packaging unit."
                })

    @property
    def effective_selling_price(self) -> Decimal:
        """
        Returns explicit unit selling_price if configured; otherwise computes base price * conversion_factor.
        """
        if self.selling_price is not None:
            return self.selling_price.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        base_price = self.product.selling_price if self.product_id else Decimal('0.00')
        return (base_price * self.conversion_factor).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


class StockMovementQuerySet(models.QuerySet):
    """
    QuerySet that blocks bulk updates and bulk deletes to preserve immutable stock history.
    """
    def update(self, **kwargs):
        raise RuntimeError("StockMovement ledger entries are immutable and cannot be updated.")

    def delete(self):
        raise RuntimeError("StockMovement ledger entries are immutable and cannot be deleted.")


class StockMovementManager(models.Manager.from_queryset(StockMovementQuerySet)):
    """
    Manager enforcing immutable stock movements on all queries.
    """
    pass


class StockMovement(ShopAwareModel):
    """
    Append-only, immutable inventory ledger recording every stock fluctuation.

    WHY IMMUTABLE STOCK LEDGER:
    Directly mutating product.stock_quantity without an audit trail leads to untraceable
    shrinkage, theft, and discrepancy. Every single stock change (sale, void, return, restock,
    damage, or CSV import) MUST record an immutable StockMovement entry with balance_after.
    """
    class MovementType(models.TextChoices):
        SALE = 'SALE', 'Sale'
        VOID_RESTORE = 'VOID_RESTORE', 'Void Restoration'
        SALES_RETURN = 'SALES_RETURN', 'Sales Return'
        RETURN_RESTOCK = 'RETURN_RESTOCK', 'Sales Return (Restocked)'
        DAMAGED_WRITEOFF = 'DAMAGED_WRITEOFF', 'Damaged Return Write-off'
        PURCHASE = 'PURCHASE', 'Purchase (GRN)'
        SUPPLIER_RETURN = 'SUPPLIER_RETURN', 'Supplier Return (Debit Note)'
        CSV_IMPORT = 'CSV_IMPORT', 'CSV Import'
        INITIAL_STOCK = 'INITIAL_STOCK', 'Initial Stock'
        ADJUSTMENT = 'ADJUSTMENT', 'Stock Adjustment'

    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name='stock_movements',
        help_text="The product whose stock level changed."
    )
    movement_type = models.CharField(
        max_length=30,
        choices=MovementType.choices,
        db_index=True,
        help_text="Category of stock transaction."
    )
    quantity_change = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        help_text="Delta quantity (+ for stock added/restored, - for stock sold/deducted)."
    )
    balance_after = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        help_text="Product stock_quantity immediately following this movement."
    )
    reference_type = models.CharField(
        max_length=50,
        blank=True,
        help_text="Model name associated with this transaction (e.g., 'Invoice', 'SalesReturn')."
    )
    reference_id = models.CharField(
        max_length=64,
        blank=True,
        help_text="Public UUID string or ID of the originating document."
    )
    notes = models.CharField(
        max_length=255,
        blank=True,
        help_text="Human-readable context or explanation for this stock change."
    )
    performed_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stock_movements',
        help_text="Staff member who executed or authorized this inventory action."
    )

    objects = StockMovementManager()

    class Meta:
        verbose_name = 'Stock Movement'
        verbose_name_plural = 'Stock Movements'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['shop', 'product', 'created_at']),
            models.Index(fields=['shop', '-created_at'], name='inv_mov_shop_created_idx'),
            models.Index(fields=['reference_type', 'reference_id']),
        ]

    def __str__(self):
        sign = "+" if self.quantity_change > 0 else ""
        return (
            f"[{self.get_movement_type_display()}] {self.product.name}: "
            f"{sign}{self.quantity_change} -> Balance: {self.balance_after}"
        )

    def save(self, *args, **kwargs):
        """
        Prevent updating existing stock ledger rows.
        """
        if self.pk is not None:
            raise RuntimeError("StockMovement ledger entries are immutable and cannot be updated.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        """
        Prevent deleting stock ledger rows.
        """
        raise RuntimeError("StockMovement ledger entries are immutable and cannot be deleted.")


class ProductBatch(ShopAwareModel):
    """
    Tracks inventory lots/batches with optional expiry dates for FEFO deduction.
    """

    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='batches',
    )
    batch_number = models.CharField(max_length=100, db_index=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    quantity_received = models.DecimalField(max_digits=12, decimal_places=3)
    quantity_remaining = models.DecimalField(max_digits=12, decimal_places=3)
    unit_cost = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    grn_item = models.ForeignKey(
        'purchasing.GRNItem',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='batches',
    )

    class Meta:
        verbose_name = 'Product Batch'
        verbose_name_plural = 'Product Batches'
        ordering = [models.F('expiry_date').asc(nulls_last=True), 'created_at']
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'product', 'batch_number'],
                name='unique_product_batch_per_shop',
            )
        ]
        indexes = [
            models.Index(fields=['shop', 'product', 'expiry_date', 'created_at']),
            models.Index(fields=['shop', 'expiry_date', 'quantity_remaining'], name='inv_batch_shop_exp_rem_idx'),
        ]

    def __str__(self):
        return f"{self.product.name} [{self.batch_number}] (Rem: {self.quantity_remaining})"


class StockAdjustment(ShopAwareModel):
    """
    Immutable stock adjustment record capturing damage, expiry, theft/loss,
    audit corrections, and supplier returns.
    """

    class AdjustmentType(models.TextChoices):
        DAMAGE = 'DAMAGE', 'Damage'
        EXPIRED = 'EXPIRED', 'Expired'
        THEFT_LOSS = 'THEFT_LOSS', 'Theft / Loss'
        AUDIT_CORRECTION = 'AUDIT_CORRECTION', 'Audit Correction'
        RETURN_TO_SUPPLIER = 'RETURN_TO_SUPPLIER', 'Return to Supplier'

    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name='stock_adjustments',
    )
    batch = models.ForeignKey(
        ProductBatch,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stock_adjustments',
    )
    adjustment_type = models.CharField(
        max_length=30,
        choices=AdjustmentType.choices,
        db_index=True,
    )
    quantity_change = models.DecimalField(max_digits=12, decimal_places=3)
    reason = models.TextField()
    adjusted_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='stock_adjustments',
    )

    class Meta:
        verbose_name = 'Stock Adjustment'
        verbose_name_plural = 'Stock Adjustments'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['shop', '-created_at'], name='inv_adj_shop_created_idx'),
        ]

    def __str__(self):
        return f"{self.adjustment_type}: {self.product.name} ({self.quantity_change})"

    def delete(self, *args, **kwargs):
        raise ValueError("StockAdjustment records are immutable and cannot be deleted.")
