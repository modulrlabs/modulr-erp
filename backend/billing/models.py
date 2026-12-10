import uuid
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import F, Q


class Plan(models.Model):
    """
    Catalog of SaaS subscription plans.
    Pricing and limits live in the database rather than hard-coded view constants.
    """

    code = models.CharField(
        max_length=16,
        unique=True,
        help_text="Plan code matching Shop.PlanTier (TRIAL, STARTER, GROWTH, BUSINESS_PRO).",
    )
    name = models.CharField(max_length=64)
    tagline = models.CharField(max_length=160, blank=True, default='')
    monthly_price_lkr = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    annual_price_lkr = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Annual billing total in LKR (defaults to monthly_price_lkr * 10 for 2 months free).",
    )
    max_staff = models.PositiveIntegerField(default=5)
    features_json = models.JSONField(
        default=dict,
        blank=True,
        help_text="Structured plan feature flags (flags) and marketing feature bullets (highlights).",
    )
    is_trial = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True, db_index=True)
    sort_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['sort_order', 'monthly_price_lkr', 'id']
        verbose_name = 'Subscription Plan'
        verbose_name_plural = 'Subscription Plans'

    def __str__(self):
        return f"{self.name} ({self.code})"

    def get_price_for_period(self, billing_period: str) -> Decimal:
        if billing_period == SubscriptionPayment.BillingPeriod.ANNUAL:
            if self.annual_price_lkr > Decimal('0.00') or self.monthly_price_lkr == Decimal('0.00'):
                return Decimal(self.annual_price_lkr).quantize(Decimal('0.01'))
            return (Decimal(self.monthly_price_lkr) * Decimal('10')).quantize(Decimal('0.01'))
        return Decimal(self.monthly_price_lkr).quantize(Decimal('0.01'))


class SubscriptionPayment(models.Model):
    """
    Tracks SaaS subscription payment submissions across Manual Bank Transfer and payment gateways.
    """

    class BillingPeriod(models.TextChoices):
        MONTHLY = 'MONTHLY', 'Monthly (30 Days)'
        ANNUAL = 'ANNUAL', 'Annual (12 Months)'

    class Method(models.TextChoices):
        BANK_TRANSFER = 'BANK_TRANSFER', 'Bank Transfer'
        PAYHERE = 'PAYHERE', 'PayHere Gateway'
        CASH_AGENT = 'CASH_AGENT', 'Cash / Field Agent'
        COMPLIMENTARY = 'COMPLIMENTARY', 'Complimentary'

    class Status(models.TextChoices):
        PENDING = 'PENDING', 'Pending Review'
        APPROVED = 'APPROVED', 'Approved'
        REJECTED = 'REJECTED', 'Rejected'
        REFUNDED = 'REFUNDED', 'Refunded'

    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
    )
    shop = models.ForeignKey(
        'core.Shop',
        on_delete=models.CASCADE,
        related_name='subscription_payments',
    )
    plan = models.ForeignKey(
        Plan,
        on_delete=models.PROTECT,
        related_name='payments',
    )
    billing_period = models.CharField(
        max_length=10,
        choices=BillingPeriod.choices,
        default=BillingPeriod.MONTHLY,
    )
    subtotal_lkr = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    discount_lkr = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal('0.00'),
    )
    amount_lkr = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        help_text="Server-computed net amount payable in LKR after promo discounts.",
    )
    method = models.CharField(
        max_length=20,
        choices=Method.choices,
        default=Method.BANK_TRANSFER,
    )
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.PENDING,
        db_index=True,
    )
    reference_code = models.CharField(
        max_length=64,
        db_index=True,
        help_text="Unique bank remark / tracking code generated for this payment request.",
    )
    bank_reference = models.CharField(
        max_length=100,
        blank=True,
        default='',
        help_text="Optional bank receipt / transaction reference entered by the shop owner.",
    )
    slip_image = models.FileField(
        upload_to='billing_slips/%Y/%m/',
        null=True,
        blank=True,
        help_text="Validated PNG/JPEG/WEBP transfer slip stored under protected media.",
    )
    submitted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='submitted_subscription_payments',
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='reviewed_subscription_payments',
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True, default='')
    coupon_code = models.CharField(max_length=32, blank=True, default='')
    period_start = models.DateTimeField(null=True, blank=True)
    period_end = models.DateTimeField(null=True, blank=True)
    provider_txn_id = models.CharField(
        max_length=128,
        blank=True,
        default='',
        help_text="Gateway transaction ID (idempotent unique key when present).",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'Subscription Payment'
        verbose_name_plural = 'Subscription Payments'
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'reference_code'],
                name='uniq_billing_shop_ref_code',
            ),
            models.UniqueConstraint(
                fields=['provider_txn_id'],
                condition=~Q(provider_txn_id=''),
                name='uniq_billing_provider_txn_id',
            ),
        ]
        indexes = [
            models.Index(fields=['shop', 'status', '-created_at'], name='bill_pay_shop_st_idx'),
            models.Index(fields=['status', '-created_at'], name='bill_pay_st_dt_idx'),
        ]

    def __str__(self):
        return f"{self.reference_code} ({self.shop.name}) - Rs. {self.amount_lkr} [{self.status}]"


class SubscriptionInvoice(models.Model):
    """
    Immutable tax/billing invoice & receipt snapshot issued automatically on APPROVED payment.
    """

    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
    )
    invoice_number = models.CharField(
        max_length=32,
        unique=True,
        db_index=True,
        help_text="Sequential SaaS billing invoice number (e.g., SUB-000001).",
    )
    payment = models.OneToOneField(
        SubscriptionPayment,
        on_delete=models.PROTECT,
        related_name='invoice',
    )
    shop = models.ForeignKey(
        'core.Shop',
        on_delete=models.CASCADE,
        related_name='subscription_invoices',
    )
    shop_name = models.CharField(max_length=255)
    shop_address = models.TextField(blank=True, default='')
    shop_phone = models.CharField(max_length=30, blank=True, default='')
    plan_code = models.CharField(max_length=16)
    plan_name = models.CharField(max_length=64)
    billing_period = models.CharField(max_length=10)
    period_start = models.DateTimeField()
    period_end = models.DateTimeField()
    subtotal_lkr = models.DecimalField(max_digits=12, decimal_places=2)
    discount_lkr = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    total_lkr = models.DecimalField(max_digits=12, decimal_places=2)
    coupon_code = models.CharField(max_length=32, blank=True, default='')
    payment_method = models.CharField(max_length=20, default='BANK_TRANSFER')
    reference_code = models.CharField(max_length=64, blank=True, default='')
    issued_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-issued_at', '-id']
        verbose_name = 'Subscription Invoice'
        verbose_name_plural = 'Subscription Invoices'
        indexes = [
            models.Index(fields=['shop', '-issued_at'], name='bill_inv_shop_dt_idx'),
        ]

    def __str__(self):
        return f"{self.invoice_number} — {self.shop_name} (Rs. {self.total_lkr})"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("SubscriptionInvoice records are immutable and cannot be modified.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("SubscriptionInvoice records are immutable and cannot be deleted.")


class RenewalReminderLog(models.Model):
    """
    Idempotent audit log ensuring each D7/D3/D1/EXPIRED reminder is sent at most once
    per shop per expiry boundary period and channel.
    """

    class Kind(models.TextChoices):
        D7 = 'D7', '7 Days Before Expiry'
        D3 = 'D3', '3 Days Before Expiry'
        D1 = 'D1', '1 Day Before Expiry'
        EXPIRED = 'EXPIRED', 'Expired Notice'

    class Channel(models.TextChoices):
        WHATSAPP_LINK = 'WHATSAPP_LINK', 'WhatsApp Link Queue'
        EMAIL = 'EMAIL', 'Email Notice'

    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
    )
    shop = models.ForeignKey(
        'core.Shop',
        on_delete=models.CASCADE,
        related_name='renewal_reminders',
    )
    kind = models.CharField(max_length=16, choices=Kind.choices)
    channel = models.CharField(max_length=20, choices=Channel.choices)
    period_key = models.CharField(
        max_length=32,
        help_text="Expiry date bucket (YYYY-MM-DD) preventing duplicate sends in the same period.",
    )
    recipient = models.CharField(max_length=160, blank=True, default='')
    message_preview = models.TextField(blank=True, default='')
    whatsapp_url = models.TextField(blank=True, default='')
    sent_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-sent_at', '-id']
        verbose_name = 'Renewal Reminder Log'
        verbose_name_plural = 'Renewal Reminder Logs'
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'kind', 'channel', 'period_key'],
                name='uniq_billing_reminder_per_period',
            ),
        ]

    def __str__(self):
        return f"{self.shop.name} [{self.kind} / {self.channel} @ {self.period_key}]"


class Referral(models.Model):
    """
    Tracks shop-to-shop referrals. Rewards (+30 days for both shops) are granted atomically
    only once when the referred shop's first real subscription payment is APPROVED.
    """

    class Status(models.TextChoices):
        PENDING = 'PENDING', 'Pending First Payment'
        QUALIFIED = 'QUALIFIED', 'Qualified'
        REWARDED = 'REWARDED', 'Rewarded (+30 Days)'

    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
    )
    referrer_shop = models.ForeignKey(
        'core.Shop',
        on_delete=models.CASCADE,
        related_name='referrals_sent',
    )
    referred_shop = models.OneToOneField(
        'core.Shop',
        on_delete=models.CASCADE,
        related_name='referral_received',
        help_text="Strictly one referrer per newly registered shop.",
    )
    code = models.CharField(max_length=16, db_index=True)
    status = models.CharField(
        max_length=16,
        choices=Status.choices,
        default=Status.PENDING,
        db_index=True,
    )
    reward_days = models.PositiveIntegerField(default=30)
    reward_applied_at = models.DateTimeField(null=True, blank=True)
    is_flagged_abuse = models.BooleanField(default=False, db_index=True)
    flagged_reason = models.CharField(max_length=255, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'Shop Referral'
        verbose_name_plural = 'Shop Referrals'
        constraints = [
            models.CheckConstraint(
                condition=~Q(referrer_shop=F('referred_shop')),
                name='chk_billing_no_self_referral',
            ),
        ]

    def __str__(self):
        return f"{self.referrer_shop.name} -> {self.referred_shop.name} [{self.status}]"

    def clean(self):
        if self.referrer_shop_id and self.referrer_shop_id == self.referred_shop_id:
            raise ValidationError("A shop cannot refer itself.")
