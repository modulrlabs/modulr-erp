from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import models

from core.models import ShopAwareModel, SoftDeleteModelMixin, User
from inventory.models import Product, ProductUnit


class PriceList(ShopAwareModel):
    """
    Shop-scoped selling price list (Retail, Wholesale, or Custom tier).
    At most one active default PriceList per shop is enforced at the DB level.
    """

    class Kind(models.TextChoices):
        RETAIL = 'RETAIL', 'Retail'
        WHOLESALE = 'WHOLESALE', 'Wholesale'
        CUSTOM = 'CUSTOM', 'Custom'

    name = models.CharField(
        max_length=100,
        help_text="Display name of the price list (e.g., Retail, Wholesale Tier A).",
    )
    kind = models.CharField(
        max_length=16,
        choices=Kind.choices,
        default=Kind.CUSTOM,
        db_index=True,
    )
    is_default = models.BooleanField(
        default=False,
        help_text="If True, automatically applies as fallback list for walk-in customers.",
    )
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name = 'Price List'
        verbose_name_plural = 'Price Lists'
        ordering = ['-is_default', 'name', 'id']
        indexes = [
            models.Index(
                fields=['shop', 'is_active', 'is_default'],
                name='sales_pl_shop_act_def_idx',
            ),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'name'],
                name='uniq_shop_pricelist_name',
            ),
            models.UniqueConstraint(
                fields=['shop'],
                condition=models.Q(is_default=True),
                name='uniq_default_pricelist_per_shop',
            ),
        ]

    def __str__(self):
        suffix = ' [Default]' if self.is_default else ''
        return f"{self.name} ({self.get_kind_display()}){suffix}"

    def clean(self):
        super().clean()
        self.name = (self.name or '').strip()
        if not self.name:
            raise DjangoValidationError({'name': 'Price list name is required.'})
        if self.is_default and not self.is_active:
            raise DjangoValidationError(
                {'is_active': 'Default price list must remain active.'}
            )
        if self.shop_id:
            dup_name = (
                PriceList.objects.filter(shop_id=self.shop_id, name__iexact=self.name)
                .exclude(pk=self.pk)
                .exists()
            )
            if dup_name:
                raise DjangoValidationError(
                    {'name': f"Price list '{self.name}' already exists in your shop."}
                )


class PriceListItem(ShopAwareModel):
    """
    Item-level price rule within a PriceList, optionally scoped to a specific ProductUnit
    and minimum quantity threshold (`min_qty`) for quantity-break pricing.
    When `unit` is null, the rule applies to the product's BASE unit.
    """

    price_list = models.ForeignKey(
        PriceList,
        on_delete=models.CASCADE,
        related_name='items',
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.CASCADE,
        related_name='price_list_items',
    )
    unit = models.ForeignKey(
        ProductUnit,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='price_list_items',
        help_text="Null applies to the product BASE unit; otherwise applies to this packaging unit.",
    )
    min_qty = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('1.000'),
        help_text="Minimum quantity (in the target unit) required for this tier price.",
    )
    price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text="Override selling price per target unit when min_qty is met.",
    )

    class Meta:
        verbose_name = 'Price List Item'
        verbose_name_plural = 'Price List Items'
        ordering = ['product__name', 'unit_id', 'min_qty', 'id']
        indexes = [
            models.Index(
                fields=['shop', 'price_list', 'product', 'unit', 'min_qty'],
                name='sales_pli_lookup_idx',
            ),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['price_list', 'product', 'min_qty'],
                condition=models.Q(unit__isnull=True),
                name='uniq_pli_list_prod_base_minqty',
            ),
            models.UniqueConstraint(
                fields=['price_list', 'product', 'unit', 'min_qty'],
                condition=models.Q(unit__isnull=False),
                name='uniq_pli_list_prod_unit_minqty',
            ),
        ]

    def __str__(self):
        unit_label = self.unit.name if self.unit_id else self.product.unit_of_measure
        return f"{self.price_list.name}: {self.product.name} ({unit_label} >= {self.min_qty}) = Rs. {self.price}"

    def clean(self):
        super().clean()
        if self.min_qty is None or self.min_qty <= Decimal('0.000'):
            raise DjangoValidationError({'min_qty': 'Minimum quantity must be greater than zero.'})
        if self.price is None or self.price < Decimal('0.00'):
            raise DjangoValidationError({'price': 'Price cannot be negative.'})
        if self.price_list_id and not self.shop_id:
            self.shop_id = self.price_list.shop_id
        if self.shop_id:
            if self.price_list_id and self.price_list.shop_id != self.shop_id:
                raise DjangoValidationError({'price_list': 'Price list belongs to a different shop.'})
            if self.product_id and self.product.shop_id != self.shop_id:
                raise DjangoValidationError({'product': 'Product belongs to a different shop.'})
            if self.unit_id:
                if self.unit.shop_id != self.shop_id:
                    raise DjangoValidationError({'unit': 'Unit belongs to a different shop.'})
                if self.product_id and self.unit.product_id != self.product_id:
                    raise DjangoValidationError({'unit': 'Selected unit does not belong to this product.'})


class Customer(SoftDeleteModelMixin, ShopAwareModel):
    """
    Represents a client or wholesale customer of a shop.

    WHY:
    Tracks individual customer details and their cumulative credit balance.
    Walk-in retail customers don't require a record, but anyone taking items on
    credit (Pay Later) MUST be registered as a Customer.
    """
    name = models.CharField(
        max_length=255,
        help_text="Full name of customer or client business."
    )
    phone = models.CharField(
        max_length=20,
        blank=True,
        help_text="Contact number for SMS/WhatsApp invoice delivery and credit reminders."
    )
    address = models.TextField(
        blank=True,
        help_text="Billing or delivery address."
    )
    total_credit_balance = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=0.00,
        help_text="Current outstanding debt owed by the customer to this shop."
    )
    credit_limit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Optional maximum credit limit allowed for this customer."
    )
    price_list = models.ForeignKey(
        PriceList,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='customers',
        help_text="Optional default price list assigned to this customer (e.g., Wholesale)."
    )

    class Meta:
        verbose_name = 'Customer'
        verbose_name_plural = 'Customers'
        ordering = ['name']
        indexes = [
            models.Index(fields=['shop', 'is_deleted', 'phone'], name='sales_cust_shop_del_ph_idx'),
            models.Index(fields=['shop', 'is_deleted', 'name'], name='sales_cust_shop_del_nm_idx'),
            models.Index(fields=['shop', 'is_deleted', 'total_credit_balance'], name='sales_cust_shop_del_cr_idx'),
        ]

    def __str__(self):
        return f"{self.name} ({self.phone or 'No Phone'}) - Debt: Rs. {self.total_credit_balance}"


class RegisterShift(ShopAwareModel):
    """
    Represents a cash register session (e.g., Counter #1 morning or night shift).
    Supports 24/7 back-to-back shifts on the same counter and multi-counter terminals.
    """
    class Status(models.TextChoices):
        OPEN = 'OPEN', 'Open'
        CLOSED = 'CLOSED', 'Closed'

    counter_name = models.CharField(
        max_length=64,
        default='Counter #1',
        help_text="Register/counter identifier (e.g., Counter #1, Counter #2)."
    )
    opened_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='opened_shifts',
        help_text="Authenticated staff user who opened the shift."
    )
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='closed_shifts',
        help_text="Authenticated staff user who closed the shift."
    )
    cashier_name = models.CharField(
        max_length=120,
        help_text="Cashier display name on shift (editable for shared terminals)."
    )
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.OPEN,
        db_index=True,
        help_text="Current register session status (OPEN or CLOSED)."
    )
    opening_float = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Starting cash float placed in drawer at shift open."
    )
    closing_cash_actual = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Physical cash counted in drawer at shift close."
    )
    expected_cash = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="System-calculated expected drawer cash (opening_float + cash_sales)."
    )
    variance = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Drawer variance (closing_cash_actual - expected_cash)."
    )
    notes = models.TextField(
        blank=True,
        default='',
        help_text="Optional shift opening or closing handover notes."
    )
    opened_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,
        help_text="Timestamp when the shift was opened."
    )
    closed_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="Timestamp when the shift was closed."
    )

    class Meta:
        verbose_name = 'Register Shift'
        verbose_name_plural = 'Register Shifts'
        ordering = ['-opened_at']
        indexes = [
            models.Index(fields=['shop', 'status', '-opened_at']),
            models.Index(fields=['shop', 'counter_name', 'status']),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'counter_name'],
                condition=models.Q(status='OPEN'),
                name='unique_open_shift_per_shop_counter',
            ),
        ]

    def __str__(self):
        return f"{self.counter_name} ({self.cashier_name}) [{self.status}]"


class Invoice(ShopAwareModel):
    """
    Header record for a POS sale / transaction.

    WHY IMMUTABILITY:
    Invoices are legal and fiscal financial records. Once finalized, an invoice cannot be deleted.
    Corrections must follow accounting standards: either voiding the invoice (reversing stock
    and credit) or issuing a Sales Return (Credit Note).
    """
    class PaymentMethod(models.TextChoices):
        CASH = 'CASH', 'Cash'
        CARD = 'CARD', 'Card'
        QR = 'QR', 'QR Payment'
        CREDIT = 'CREDIT', 'Store Credit (Pay Later)'
        MIXED = 'MIXED', 'Split / Mixed Payment'

    class QrProvider(models.TextChoices):
        LANKAQR = 'LANKAQR', 'LankaQR'
        BANK_APP = 'BANK_APP', 'Bank App'
        WALLET = 'WALLET', 'Mobile Wallet'
        OTHER = 'OTHER', 'Other'

    class Status(models.TextChoices):
        COMPLETED = 'COMPLETED', 'Completed'
        VOIDED = 'VOIDED', 'Voided'
        PARTIALLY_RETURNED = 'PARTIALLY_RETURNED', 'Partially Returned'
        RETURNED = 'RETURNED', 'Fully Returned'

    class SyncReviewStatus(models.TextChoices):
        NONE = 'NONE', 'None'
        PENDING_REVIEW = 'PENDING_REVIEW', 'Pending Review'
        FLAGGED = 'FLAGGED', 'Flagged'
        STOCK_CONFLICT = 'STOCK_CONFLICT', 'Stock Conflict'
        RESOLVED = 'RESOLVED', 'Resolved'

    class OfflineCreditAction(models.TextChoices):
        APPROVE_AND_POST_CREDIT = 'APPROVE_AND_POST_CREDIT', 'Approved & Posted Credit'
        RECLASSIFY_AS_CASH = 'RECLASSIFY_AS_CASH', 'Reclassified as Cash'
        REJECT_FOR_MANUAL_HANDLING = 'REJECT_FOR_MANUAL_HANDLING', 'Rejected for Manual Handling'

    invoice_number = models.CharField(
        max_length=50,
        db_index=True,
        help_text="Sequential human-readable invoice identifier (unique per shop)."
    )
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.COMPLETED,
        db_index=True,
        help_text="Current lifecycle state of the invoice."
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='invoices',
        help_text="Customer receiving this invoice. Can be null for walk-in retail sales."
    )
    customer_phone = models.CharField(
        max_length=20,
        blank=True,
        default='',
        help_text="Optional customer phone for WhatsApp receipts."
    )
    cashier = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='sales_handled',
        help_text="Staff member who processed the checkout."
    )
    shift = models.ForeignKey(
        RegisterShift,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='invoices',
        help_text="Active cash register shift during which this invoice was issued."
    )
    subtotal = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=0.00,
        help_text="Gross total of all items before discounts."
    )
    discount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=0.00,
        help_text="Total discount deducted from the sale."
    )
    tax_mode = models.CharField(
        max_length=16,
        default='NONE',
        help_text="Snapshot of shop tax_mode at checkout time (NONE, INCLUSIVE, EXCLUSIVE)."
    )
    tax_rate_pct = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Snapshot of shop tax_rate_pct at checkout time."
    )
    tax_label = models.CharField(
        max_length=32,
        default='VAT',
        help_text="Snapshot of shop tax_label at checkout time."
    )
    tax_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Computed tax amount for this invoice."
    )
    total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=0.00,
        help_text="Net payable amount (subtotal - discount)."
    )
    payment_method = models.CharField(
        max_length=16,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH,
        help_text="Method used for settling the bill."
    )
    amount_paid = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=0.00,
        help_text="Amount received at checkout."
    )
    cash_paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Net cash component retained in drawer (separated for MIXED/QR shift Z-reports)."
    )
    card_paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Card tender component for split/card payments."
    )
    qr_paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="QR tender component (excluded from cash drawer expected cash)."
    )
    payment_reference = models.CharField(
        max_length=40,
        blank=True,
        default='',
        db_index=True,
        help_text="Sanitized merchant/QR transaction reference number (4-40 chars when present)."
    )
    qr_provider = models.CharField(
        max_length=16,
        choices=QrProvider.choices,
        blank=True,
        default='',
        help_text="QR network or app provider selected when recording a QR payment."
    )
    confirmed_by_cashier = models.BooleanField(
        default=False,
        help_text="True when cashier confirmed QR receipt on shop's own app/soundbox (unverified by gateway)."
    )
    credit_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=0.00,
        help_text="Unpaid balance added to customer's credit ledger (if applicable)."
    )
    exchange_credit_applied = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Credit value applied from a SalesReturn when issued as an exchange replacement invoice."
    )
    price_list_used = models.ForeignKey(
        PriceList,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='invoices',
        help_text="Explicit or primary price list applied during checkout (if any)."
    )
    below_cost_warning = models.BooleanField(
        default=False,
        help_text="True if any sold item net price fell below base cost_price."
    )
    price_override_approved_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='approved_price_overrides',
        help_text="Owner/Manager who approved a manual price list or below-cost override."
    )
    notes = models.TextField(
        blank=True,
        help_text="Optional remarks or customer notes."
    )
    void_reason = models.TextField(
        blank=True,
        help_text="Reason recorded when an invoice is voided."
    )
    voided_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="Timestamp when the invoice was voided."
    )
    voided_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='voided_invoices',
        help_text="Owner who voided the invoice."
    )
    idempotency_key = models.CharField(  # noqa: DJ001
        max_length=64,
        null=True,
        blank=True,
        db_index=True,
        help_text="Client-supplied key to prevent duplicate checkout transactions on network retry."
    )
    client_uuid = models.UUIDField(
        null=True,
        blank=True,
        db_index=True,
        help_text="Client-generated UUID for attack-resistant offline bill deduplication."
    )
    is_offline_synced = models.BooleanField(
        default=False,
        db_index=True,
        help_text="True if this invoice originated in an offline POS queue."
    )
    offline_device = models.ForeignKey(
        'core.PosDevice',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='offline_invoices',
        help_text="Registered POS device that issued this offline bill."
    )
    offline_sequence_no = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text="Monotonic sequence number issued by the offline device."
    )
    offline_bill_number = models.CharField(
        max_length=32,
        blank=True,
        default='',
        help_text="Provisional device-scoped offline bill number (e.g., DEV01-000123)."
    )
    offline_payload_hash = models.CharField(
        max_length=64,
        blank=True,
        default='',
        help_text="Client-computed chained SHA-256 hex digest at checkout time."
    )
    client_created_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="Device timestamp reported when offline bill was issued."
    )
    sync_review_status = models.CharField(
        max_length=20,
        choices=SyncReviewStatus.choices,
        default=SyncReviewStatus.NONE,
        db_index=True,
        help_text="Owner reconciliation queue status for flagged/conflicted offline syncs."
    )
    sync_flags = models.JSONField(
        default=list,
        blank=True,
        help_text="Anomaly flags raised during server verification of an offline bill."
    )
    sync_flag_details = models.TextField(
        blank=True,
        default='',
        help_text="Detailed diagnostic context for detected offline sync flags."
    )
    sync_resolved_by = models.ForeignKey(
        User,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='resolved_offline_invoices',
        help_text="Owner/Manager who marked this offline anomaly as resolved."
    )
    sync_resolved_at = models.DateTimeField(null=True, blank=True)
    sync_resolution_notes = models.TextField(blank=True, default='')
    offline_credit_posted = models.BooleanField(
        default=True,
        help_text="False when an offline credit/cheque sale is held in PENDING_REVIEW until approved.",
    )
    offline_credit_action = models.CharField(
        max_length=32,
        blank=True,
        default='',
        choices=OfflineCreditAction.choices,
        help_text="Explicit owner/manager decision applied to a held offline credit bill.",
    )
    resolved_flags = models.JSONField(
        default=list,
        blank=True,
        help_text="Anomaly flags from sync_flags that have been individually reconciled.",
    )

    class Meta:
        verbose_name = 'Invoice'
        verbose_name_plural = 'Invoices'
        ordering = ['-created_at']
        unique_together = ('shop', 'invoice_number')
        indexes = [
            models.Index(fields=['shop', '-created_at'], name='sales_inv_shop_created_idx'),
            models.Index(fields=['shop', 'status', '-created_at'], name='sales_inv_shop_stat_dt_idx'),
            models.Index(
                fields=['shop', 'is_offline_synced', 'sync_review_status', '-created_at'],
                name='sales_inv_shop_off_rev_idx',
            ),
            models.Index(
                fields=['shop', 'payment_reference', '-created_at'],
                name='sales_inv_shop_payref_idx',
            ),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'idempotency_key'],
                condition=models.Q(idempotency_key__isnull=False),
                name='unique_shop_idempotency_key'
            ),
            models.UniqueConstraint(
                fields=['shop', 'client_uuid'],
                condition=models.Q(client_uuid__isnull=False),
                name='uniq_shop_invoice_client_uuid'
            ),
        ]

    def __str__(self):
        return f"{self.invoice_number} [{self.get_status_display()}] - Rs. {self.total_amount}"

    def delete(self, *args, **kwargs):
        """
        WHY BLOCK HARD DELETES:
        Financial and tax compliance forbids deleting finalized invoices.
        Voiding or issuing credit notes/returns is the only sanctioned path.
        """
        raise ValueError(
            "Invoices are legally immutable financial records and cannot be deleted. "
            "Use the void or return workflow."
        )


class InvoiceItem(ShopAwareModel):
    """
    Individual line item in an Invoice.

    WHY cost_price_at_sale:
    Wholesale product costs change over time due to inflation or new supplier batches.
    We snapshot the exact cost price at the moment of checkout so historic gross margin
    reports remain 100% accurate forever, even if product.cost_price changes tomorrow.
    """
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.CASCADE,
        related_name='items',
        help_text="The parent invoice."
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name='sale_items',
        help_text="Product sold. PROTECT prevents accidental deletion of items with sales history."
    )
    unit = models.ForeignKey(
        ProductUnit,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='invoice_items',
        help_text="Optional packaging unit sold (null means base product unit)."
    )
    unit_name_snapshot = models.CharField(
        max_length=60,
        blank=True,
        default='',
        help_text="Snapshot of sold unit name at checkout time."
    )
    unit_factor_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('1.000'),
        help_text="Snapshot of unit conversion_factor at checkout time."
    )
    qty_in_unit = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        null=True,
        blank=True,
        help_text="Sold quantity expressed in the sold packaging unit."
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('1.000'),
        help_text="Quantity deducted from stock in BASE product units (qty_in_unit * conversion_factor)."
    )
    unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text="Selling price per sold unit at the time of checkout."
    )
    cost_price_at_sale = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text="Snapshot of wholesale cost per BASE unit at sale time for accurate profit calculation."
    )
    line_total = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        help_text="Total for this line item (qty_in_unit * unit_price)."
    )

    class Meta:
        verbose_name = 'Invoice Item'
        verbose_name_plural = 'Invoice Items'
        ordering = ['id']
        indexes = [
            models.Index(fields=['shop', 'invoice'], name='sales_invitem_shop_inv_idx'),
            models.Index(fields=['shop', 'product'], name='sales_invitem_shop_prod_idx'),
        ]

    def __str__(self):
        if self.unit_name_snapshot:
            display_qty = self.qty_in_unit if self.qty_in_unit is not None else self.quantity
            return f"{self.product.name} - {display_qty} {self.unit_name_snapshot} (@ Rs. {self.unit_price})"
        return f"{self.product.name} x {self.quantity} (@ Rs. {self.unit_price})"


class SalesReturn(ShopAwareModel):
    """
    Records a returned merchandise transaction and associated refund, credit, or exchange.

    WHY:
    Retail compliance & accounting require an explicit return receipt (Credit Note)
    rather than silently overwriting original invoice numbers or line items.
    """
    class RefundMethod(models.TextChoices):
        CASH = 'CASH', 'Cash Refund'
        QR = 'QR', 'QR Refund'
        CUSTOMER_CREDIT = 'CUSTOMER_CREDIT', 'Customer Credit'
        EXCHANGE = 'EXCHANGE', 'Item Exchange'

    return_number = models.CharField(
        max_length=50,
        db_index=True,
        help_text="Sequential return / credit note identifier (unique per shop)."
    )
    credit_note_number = models.CharField(
        max_length=50,
        db_index=True,
        blank=True,
        default='',
        help_text="Sequential credit note identifier (e.g., CN-00001)."
    )
    invoice = models.ForeignKey(
        Invoice,
        on_delete=models.PROTECT,
        related_name='returns',
        help_text="The original sales invoice being returned."
    )
    shift = models.ForeignKey(
        RegisterShift,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='returns',
        help_text="Active cash register shift during which this return was processed."
    )
    refund_method = models.CharField(
        max_length=20,
        choices=RefundMethod.choices,
        default=RefundMethod.CASH,
        db_index=True,
        help_text="How the return value was settled (CASH, CUSTOMER_CREDIT, EXCHANGE)."
    )
    exchange_invoice = models.OneToOneField(
        Invoice,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='originating_return',
        help_text="Replacement invoice linked when refund_method is EXCHANGE."
    )
    reason = models.TextField(
        blank=True,
        default='',
        help_text="Explanation for the merchandise return (e.g. damaged goods, wrong item)."
    )
    total_refund_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Total net value of goods accepted for return."
    )
    total_cost_reversed = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Total wholesale COGS reversed by returned items."
    )
    credit_reversed = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Portion of refund amount applied to reduce outstanding customer debt."
    )
    cash_refunded = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Portion of refund amount disbursed back in cash."
    )
    qr_refunded = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Portion of refund amount transferred back via QR / bank app (excluded from drawer cash)."
    )
    qr_reference = models.CharField(
        max_length=40,
        blank=True,
        default='',
        help_text="Optional QR refund transaction reference."
    )
    processed_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='processed_returns',
        help_text="Staff member who accepted the return."
    )
    approved_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='approved_returns',
        help_text="Owner/Manager who approved a cashier-initiated return or override."
    )

    class Meta:
        verbose_name = 'Sales Return'
        verbose_name_plural = 'Sales Returns'
        ordering = ['-created_at']
        unique_together = ('shop', 'return_number')
        indexes = [
            models.Index(fields=['shop', 'created_at']),
            models.Index(fields=['shop', 'processed_by', 'created_at']),
        ]

    def __str__(self):
        label = self.credit_note_number or self.return_number
        return f"{label} for {self.invoice.invoice_number} - Rs. {self.total_refund_amount}"

    def delete(self, *args, **kwargs):
        raise ValueError(
            "Sales returns and credit notes are immutable fiscal records and cannot be deleted."
        )


class SalesReturnItem(ShopAwareModel):
    """
    Line item for an individual product returned within a SalesReturn.
    """
    class Condition(models.TextChoices):
        RESTOCK = 'RESTOCK', 'Restock (Sellable)'
        DAMAGED = 'DAMAGED', 'Damaged / Write-off'

    sales_return = models.ForeignKey(
        SalesReturn,
        on_delete=models.CASCADE,
        related_name='items',
        help_text="Parent return transaction."
    )
    invoice_item = models.ForeignKey(
        InvoiceItem,
        on_delete=models.PROTECT,
        related_name='return_items',
        help_text="Original invoice line item being returned."
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name='return_items',
        help_text="Product returned."
    )
    unit = models.ForeignKey(
        ProductUnit,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='return_items',
        help_text="Packaging unit returned (null = product base unit)."
    )
    unit_name_snapshot = models.CharField(
        max_length=60,
        blank=True,
        default='',
        help_text="Snapshot of returned unit name."
    )
    unit_factor_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('1.000'),
        help_text="Snapshot of returned unit conversion factor."
    )
    qty_in_unit = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        null=True,
        blank=True,
        help_text="Returned quantity expressed in the returned unit."
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        help_text="Quantity returned in BASE product units."
    )
    condition = models.CharField(
        max_length=16,
        choices=Condition.choices,
        default=Condition.RESTOCK,
        help_text="Restock back into sellable inventory or write off as damaged."
    )
    unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text="Original selling price per unit."
    )
    cost_price_at_sale = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        help_text="Cost price snapshot from the original invoice item."
    )
    line_total = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        help_text="Total value returned for this line item (quantity * unit_price)."
    )

    class Meta:
        verbose_name = 'Sales Return Item'
        verbose_name_plural = 'Sales Return Items'
        ordering = ['id']

    def __str__(self):
        return f"Return: {self.product.name} x {self.quantity} (@ Rs. {self.unit_price})"


class CreditPayment(ShopAwareModel):
    """
    Represents a payment made by a customer to settle their outstanding store credit debt.
    """
    class PaymentMethod(models.TextChoices):
        CASH = 'CASH', 'Cash'
        BANK_TRANSFER = 'BANK_TRANSFER', 'Bank Transfer'
        CHEQUE = 'CHEQUE', 'Cheque'

    customer = models.ForeignKey(
        Customer,
        on_delete=models.CASCADE,
        related_name='credit_payments',
        help_text="Customer paying off their credit balance."
    )
    amount_paid = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        help_text="Amount paid towards settling credit debt."
    )
    payment_method = models.CharField(
        max_length=20,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH
    )
    notes = models.TextField(
        blank=True,
        help_text="Bank reference, deposit slip number, or notes."
    )
    received_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='credit_payments_received',
        help_text="Staff member who received the payment."
    )

    class Meta:
        verbose_name = 'Credit Payment'
        verbose_name_plural = 'Credit Payments'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['shop', 'customer', '-created_at'], name='sales_credpay_shop_cust_dt_idx'),
        ]

    def __str__(self):
        return f"Credit Payment: {self.customer.name} - Rs. {self.amount_paid}"


class PDCheque(ShopAwareModel):
    """
    Tracks Post-Dated (PD) Cheques received from customers (INCOMING) or issued to suppliers (OUTGOING).
    """
    class Direction(models.TextChoices):
        INCOMING = 'INCOMING', 'Incoming (Customer)'
        OUTGOING = 'OUTGOING', 'Outgoing (Supplier)'

    class Status(models.TextChoices):
        PENDING = 'PENDING', 'Pending Deposit'
        DEPOSITED = 'DEPOSITED', 'Deposited at Bank'
        CLEARED = 'CLEARED', 'Cleared (Funds Realized)'
        BOUNCED = 'BOUNCED', 'Bounced / Returned'
        CANCELLED = 'CANCELLED', 'Cancelled / Voided'

    direction = models.CharField(
        max_length=12,
        choices=Direction.choices,
        default=Direction.INCOMING,
        db_index=True,
        help_text="Cheque cash-flow direction (INCOMING from customer or OUTGOING to supplier)."
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='pd_cheques',
        help_text="Customer who issued the cheque (when direction=INCOMING)."
    )
    supplier = models.ForeignKey(
        'purchasing.Supplier',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='pd_cheques',
        help_text="Supplier receiving the cheque (when direction=OUTGOING)."
    )
    cheque_number = models.CharField(
        max_length=50,
        help_text="Cheque leaf number."
    )
    bank_name = models.CharField(
        max_length=100,
        help_text="Issuing bank & branch (e.g. Commercial Bank - Colombo 03)."
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        help_text="Face value amount of the cheque."
    )
    due_date = models.DateField(
        help_text="The date on which the cheque can be deposited at the bank."
    )
    status = models.CharField(
        max_length=10,
        choices=Status.choices,
        default=Status.PENDING,
        help_text="Current clearance status of the cheque."
    )
    notes = models.TextField(
        blank=True,
        help_text="Remarks regarding deposit date, clearance reference, or bounce reason."
    )

    class Meta:
        verbose_name = 'Post-Dated Cheque'
        verbose_name_plural = 'Post-Dated Cheques'
        ordering = ['due_date']
        indexes = [
            models.Index(fields=['shop', 'status', 'due_date'], name='sales_pdc_shop_stat_due_idx'),
            models.Index(fields=['shop', 'direction', 'due_date'], name='sales_pdc_shop_dir_due_idx'),
        ]

    def __str__(self):
        return f"Cheque #{self.cheque_number} ({self.bank_name}) - Rs. {self.amount} [{self.get_status_display()}]"


class StoreExpense(SoftDeleteModelMixin, ShopAwareModel):
    """
    Represents a store operating expense (rent, utilities, salaries, drawer payouts, etc.)
    scoped to the tenant shop, with optional link to an open RegisterShift for cash drawer reconciliation.
    """
    class Category(models.TextChoices):
        RENT = 'RENT', 'Shop Rent'
        UTILITIES = 'UTILITIES', 'Electricity, Water & Internet'
        SALARIES = 'SALARIES', 'Staff Salaries & Wages'
        TRANSPORT = 'TRANSPORT', 'Delivery & Transport'
        MAINTENANCE = 'MAINTENANCE', 'Repairs & Maintenance'
        PACKAGING = 'PACKAGING', 'Packaging & Store Supplies'
        MARKETING = 'MARKETING', 'Marketing & Promotions'
        OTHER = 'OTHER', 'Other Operating Expense'

    class PaymentMethod(models.TextChoices):
        CASH = 'CASH', 'Cash / Drawer'
        BANK = 'BANK', 'Bank Transfer / Card'
        CHEQUE = 'CHEQUE', 'Cheque'

    category = models.CharField(
        max_length=32,
        choices=Category.choices,
        db_index=True,
        help_text="Expense category."
    )
    title = models.CharField(
        max_length=160,
        help_text="Short expense description (e.g., CEB Electricity Bill - Nov)."
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        help_text="Operating expense amount in LKR (> 0.00)."
    )
    payment_method = models.CharField(
        max_length=16,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH,
        db_index=True,
        help_text="How the expense was settled."
    )
    expense_date = models.DateField(
        db_index=True,
        help_text="Accounting date of the expense."
    )
    shift = models.ForeignKey(
        RegisterShift,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='expenses',
        help_text="Optional RegisterShift linked when paid from an active cash drawer."
    )
    reference_no = models.CharField(
        max_length=80,
        blank=True,
        default='',
        help_text="Optional bill, voucher, or cheque reference number."
    )
    notes = models.TextField(
        blank=True,
        default='',
        help_text="Additional remarks."
    )
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='recorded_expenses',
        help_text="Staff member who recorded this expense."
    )

    class Meta:
        verbose_name = 'Store Expense'
        verbose_name_plural = 'Store Expenses'
        ordering = ['-expense_date', '-created_at']
        indexes = [
            models.Index(fields=['shop', 'expense_date']),
            models.Index(fields=['shop', 'category', 'expense_date']),
        ]

    def __str__(self):
        return f"[{self.get_category_display()}] {self.title} - Rs. {self.amount}"
