from decimal import Decimal

from django.db import models
from django.db.models import Q, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone

from core.models import ShopAwareModel, SoftDeleteModelMixin, User
from inventory.models import Product, ProductBatch, ProductUnit


class Supplier(SoftDeleteModelMixin, ShopAwareModel):
    """
    Supplier / vendor entity from whom the shop purchases inventory.
    Uses soft deletion so historical GRN, payment, and ledger entries remain intact.
    Balances are derived dynamically from immutable SupplierLedgerEntry records
    (zero mutable balance columns stored on Supplier).
    """

    name = models.CharField(max_length=255)
    contact_person = models.CharField(max_length=150, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    address = models.TextField(blank=True)

    class Meta:
        verbose_name = 'Supplier'
        verbose_name_plural = 'Suppliers'
        ordering = ['name']

    def __str__(self):
        return f'{self.name} (Payable: Rs. {self.total_payable_balance})'

    @property
    def net_ledger_balance(self) -> Decimal:
        """
        Net balance computed strictly from immutable ledger entries:
        SUM(debit_amount) - SUM(credit_amount).
        Positive = owed TO supplier (Accounts Payable).
        Negative = Supplier Advance / Debit Note credit in shop's favor.
        """
        agg = self.ledger_entries.aggregate(
            debits=Coalesce(Sum('debit_amount'), Decimal('0.00')),
            credits=Coalesce(Sum('credit_amount'), Decimal('0.00')),
        )
        return (agg['debits'] - agg['credits']).quantize(Decimal('0.01'))

    @property
    def total_payable_balance(self) -> Decimal:
        """Outstanding payable owed to the supplier (clamped >= 0.00)."""
        return max(Decimal('0.00'), self.net_ledger_balance)

    @property
    def advance_credit_balance(self) -> Decimal:
        """Available supplier advance / debit-note credit balance (clamped >= 0.00)."""
        return max(Decimal('0.00'), -self.net_ledger_balance)


class GRN(ShopAwareModel):
    """
    Immutable Goods Received Note (GRN) recording stock intake from a supplier.
    """

    class PaymentMethod(models.TextChoices):
        CASH = 'CASH', 'Cash'
        BANK_TRANSFER = 'BANK_TRANSFER', 'Bank Transfer'
        CHEQUE = 'CHEQUE', 'Cheque'
        CREDIT = 'CREDIT', 'Credit'

    grn_number = models.CharField(
        max_length=50,
        db_index=True,
        help_text='Sequential GRN identifier unique per shop (e.g., GRN-00001).',
    )
    supplier = models.ForeignKey(
        Supplier,
        on_delete=models.PROTECT,
        related_name='grns',
    )
    supplier_invoice_number = models.CharField(max_length=100, blank=True)
    received_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='received_grns',
    )
    received_date = models.DateField(default=timezone.localdate)
    total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    amount_paid = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    credit_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    payment_method = models.CharField(
        max_length=20,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH,
    )
    notes = models.TextField(blank=True)

    class Meta:
        verbose_name = 'Goods Received Note'
        verbose_name_plural = 'Goods Received Notes'
        ordering = ['-created_at']
        unique_together = ('shop', 'grn_number')
        indexes = [
            models.Index(fields=['shop', '-received_date', '-created_at'], name='purch_grn_shop_recv_idx'),
            models.Index(fields=['shop', 'supplier', 'received_date'], name='purch_grn_shop_sup_recv_idx'),
        ]

    def __str__(self):
        return f'{self.grn_number} - {self.supplier.name} (Rs. {self.total_amount})'

    def delete(self, *args, **kwargs):
        raise ValueError('GRNs are immutable financial records and cannot be deleted.')


class GRNItem(ShopAwareModel):
    """
    Individual product line received under a Goods Received Note (GRN).
    """

    grn = models.ForeignKey(
        GRN,
        on_delete=models.CASCADE,
        related_name='items',
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name='grn_items',
    )
    unit = models.ForeignKey(
        ProductUnit,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='grn_items',
    )
    unit_name_snapshot = models.CharField(max_length=60, blank=True, default='')
    unit_factor_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal('1.000'),
    )
    qty_in_unit = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        null=True,
        blank=True,
    )
    unit_cost_in_unit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
    )
    quantity = models.DecimalField(max_digits=12, decimal_places=3)
    unit_cost = models.DecimalField(max_digits=10, decimal_places=2)
    line_total = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        verbose_name = 'GRN Item'
        verbose_name_plural = 'GRN Items'
        ordering = ['id']

    def __str__(self):
        return f'{self.product.name} x {self.quantity} (@ Rs. {self.unit_cost})'


class SupplierPayment(ShopAwareModel):
    """
    Immutable settlement payment voucher recorded against a supplier's payable balance
    and allocated across open GRNs (FIFO or manual). Corrections require reversal.
    """

    class PaymentMethod(models.TextChoices):
        CASH = 'CASH', 'Cash'
        BANK_TRANSFER = 'BANK_TRANSFER', 'Bank Transfer'
        CHEQUE = 'CHEQUE', 'Cheque'

    class Status(models.TextChoices):
        POSTED = 'POSTED', 'Posted'
        REVERSED = 'REVERSED', 'Reversed'

    voucher_number = models.CharField(
        max_length=50,
        db_index=True,
        blank=True,
        default='',
        help_text='Sequential supplier payment voucher identifier (e.g., SP-00001).',
    )
    supplier = models.ForeignKey(
        Supplier,
        on_delete=models.PROTECT,
        related_name='payments',
    )
    payment_date = models.DateField(default=timezone.localdate)
    amount_paid = models.DecimalField(max_digits=12, decimal_places=2)
    advance_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Excess amount above open payables held as Supplier Advance Credit.',
    )
    payment_method = models.CharField(
        max_length=20,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH,
    )
    reference_number = models.CharField(max_length=100, blank=True, default='')
    cheque_record = models.ForeignKey(
        'sales.PDCheque',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='supplier_payments',
        help_text='Linked Outgoing PDCheque when payment_method is CHEQUE.',
    )
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.POSTED,
        db_index=True,
    )
    notes = models.TextField(blank=True, default='')
    paid_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='supplier_payments',
    )
    reversed_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='reversed_supplier_payments',
    )
    reversed_at = models.DateTimeField(null=True, blank=True)
    reversal_reason = models.TextField(blank=True, default='')

    class Meta:
        verbose_name = 'Supplier Payment'
        verbose_name_plural = 'Supplier Payments'
        ordering = ['-created_at']
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'voucher_number'],
                condition=Q(voucher_number__gt=''),
                name='unique_supplier_payment_voucher_per_shop',
            ),
        ]

    def __str__(self):
        prefix = self.voucher_number or f'PAY-{self.pk}'
        return f'{prefix}: Rs. {self.amount_paid} to {self.supplier.name} [{self.status}]'

    def delete(self, *args, **kwargs):
        raise ValueError(
            'Supplier payments are immutable financial records and cannot be deleted. '
            'Use the payment reversal workflow.'
        )


class SupplierPaymentAllocation(ShopAwareModel):
    """
    Maps a SupplierPayment voucher onto specific open GRN balances.
    """

    payment = models.ForeignKey(
        SupplierPayment,
        on_delete=models.CASCADE,
        related_name='allocations',
    )
    grn = models.ForeignKey(
        GRN,
        on_delete=models.PROTECT,
        related_name='payment_allocations',
    )
    allocated_amount = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        verbose_name = 'Supplier Payment Allocation'
        verbose_name_plural = 'Supplier Payment Allocations'
        ordering = ['id']

    def __str__(self):
        return f'{self.payment.voucher_number} -> {self.grn.grn_number}: Rs. {self.allocated_amount}'


class SupplierReturn(ShopAwareModel):
    """
    Immutable Debit Note (DN-00001) returning unsold stock back to a supplier
    and reducing the shop's Accounts Payable balance.
    """

    debit_note_number = models.CharField(
        max_length=50,
        db_index=True,
        help_text='Sequential supplier debit note identifier (e.g., DN-00001).',
    )
    supplier = models.ForeignKey(
        Supplier,
        on_delete=models.PROTECT,
        related_name='supplier_returns',
    )
    grn = models.ForeignKey(
        GRN,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='supplier_returns',
        help_text='Optional GRN against which this debit note applies.',
    )
    total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    reason = models.TextField(blank=True, default='')
    created_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='created_supplier_returns',
    )

    class Meta:
        verbose_name = 'Supplier Return'
        verbose_name_plural = 'Supplier Returns'
        ordering = ['-created_at']
        unique_together = ('shop', 'debit_note_number')

    def __str__(self):
        return f'{self.debit_note_number} - {self.supplier.name} (Rs. {self.total_amount})'

    def delete(self, *args, **kwargs):
        raise ValueError('Supplier returns / debit notes are immutable records and cannot be deleted.')


class SupplierReturnItem(ShopAwareModel):
    """
    Line item returned under a Supplier Return Debit Note.
    """

    supplier_return = models.ForeignKey(
        SupplierReturn,
        on_delete=models.CASCADE,
        related_name='items',
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name='supplier_return_items',
    )
    batch = models.ForeignKey(
        ProductBatch,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='supplier_return_items',
    )
    return_qty = models.DecimalField(max_digits=12, decimal_places=3)
    unit_cost = models.DecimalField(max_digits=10, decimal_places=2)
    line_total = models.DecimalField(max_digits=12, decimal_places=2)

    class Meta:
        verbose_name = 'Supplier Return Item'
        verbose_name_plural = 'Supplier Return Items'
        ordering = ['id']

    def __str__(self):
        return f'Return: {self.product.name} x {self.return_qty} (@ Rs. {self.unit_cost})'


class SupplierLedgerQuerySet(models.QuerySet):
    def update(self, *args, **kwargs):
        raise ValueError('SupplierLedgerEntry records are immutable and cannot be modified.')

    def delete(self):
        raise ValueError('SupplierLedgerEntry records are immutable and cannot be deleted.')


class SupplierLedgerManager(models.Manager.from_queryset(SupplierLedgerQuerySet)):
    pass


class SupplierLedgerEntry(ShopAwareModel):
    """
    Append-only Accounts Payable sub-ledger entry per Supplier.
    """

    class EntryType(models.TextChoices):
        GRN_PURCHASE = 'GRN_PURCHASE', 'GRN Purchase'
        PAYMENT = 'PAYMENT', 'Payment'
        PAYMENT_REVERSAL = 'PAYMENT_REVERSAL', 'Payment Reversal'
        SUPPLIER_RETURN = 'SUPPLIER_RETURN', 'Supplier Return (Debit Note)'
        ADVANCE_ADJUSTMENT = 'ADVANCE_ADJUSTMENT', 'Advance Adjustment'

    supplier = models.ForeignKey(
        Supplier,
        on_delete=models.PROTECT,
        related_name='ledger_entries',
    )
    entry_type = models.CharField(
        max_length=24,
        choices=EntryType.choices,
        db_index=True,
    )
    reference_number = models.CharField(max_length=100, db_index=True)
    grn = models.ForeignKey(
        GRN,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='ledger_entries',
    )
    payment = models.ForeignKey(
        SupplierPayment,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='ledger_entries',
    )
    supplier_return = models.ForeignKey(
        SupplierReturn,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='ledger_entries',
    )
    debit_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Increases amount owed to supplier.',
    )
    credit_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Reduces amount owed to supplier.',
    )
    notes = models.TextField(blank=True, default='')
    created_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name='supplier_ledger_entries',
    )

    objects = SupplierLedgerManager()

    class Meta:
        verbose_name = 'Supplier Ledger Entry'
        verbose_name_plural = 'Supplier Ledger Entries'
        ordering = ['created_at', 'id']
        indexes = [
            models.Index(fields=['shop', 'supplier', 'created_at', 'id']),
            models.Index(fields=['shop', '-created_at', '-id'], name='purch_led_shop_dt_idx'),
        ]

    def __str__(self):
        return (
            f'{self.supplier.name} [{self.entry_type}] {self.reference_number}: '
            f'+{self.debit_amount}/-{self.credit_amount}'
        )

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError('SupplierLedgerEntry records are immutable and cannot be modified.')
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError('SupplierLedgerEntry records are immutable and cannot be deleted.')
