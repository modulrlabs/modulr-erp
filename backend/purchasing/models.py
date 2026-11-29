from decimal import Decimal

from django.db import models
from django.utils import timezone

from core.models import ShopAwareModel, SoftDeleteModelMixin, User
from inventory.models import Product


class Supplier(SoftDeleteModelMixin, ShopAwareModel):
    """
    Supplier / vendor entity from whom the shop purchases inventory.
    Uses soft deletion so historical GRN and payment references remain intact.
    """

    name = models.CharField(max_length=255)
    contact_person = models.CharField(max_length=150, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    address = models.TextField(blank=True)
    total_payable_balance = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Outstanding balance owed to this supplier.',
    )

    class Meta:
        verbose_name = 'Supplier'
        verbose_name_plural = 'Suppliers'
        ordering = ['name']

    def __str__(self):
        return f'{self.name} (Payable: Rs. {self.total_payable_balance})'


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
    Immutable settlement payment recorded against a supplier's payable balance.
    """

    class PaymentMethod(models.TextChoices):
        CASH = 'CASH', 'Cash'
        BANK_TRANSFER = 'BANK_TRANSFER', 'Bank Transfer'
        CHEQUE = 'CHEQUE', 'Cheque'

    supplier = models.ForeignKey(
        Supplier,
        on_delete=models.PROTECT,
        related_name='payments',
    )
    amount_paid = models.DecimalField(max_digits=12, decimal_places=2)
    payment_method = models.CharField(
        max_length=20,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH,
    )
    reference_number = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    paid_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='supplier_payments',
    )

    class Meta:
        verbose_name = 'Supplier Payment'
        verbose_name_plural = 'Supplier Payments'
        ordering = ['-created_at']

    def __str__(self):
        return f'Payment of Rs. {self.amount_paid} to {self.supplier.name}'

    def delete(self, *args, **kwargs):
        raise ValueError('Supplier payments are immutable financial records and cannot be deleted.')
