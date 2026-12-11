import math
import secrets
import uuid
from decimal import Decimal

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.auth.models import AbstractUser
from django.db import models
from django.utils import timezone


class PromoCoupon(models.Model):
    """
    Promotional launch coupon (e.g., FOUNDER50 — 50% OFF for 6 months, max 50 shops).
    Atomic `select_for_update()` locking during registration enforces the cap strictly.
    """
    code = models.CharField(max_length=32, unique=True)
    discount_percent = models.PositiveIntegerField(default=50)
    duration_months = models.PositiveIntegerField(default=6)
    max_redemptions = models.PositiveIntegerField(default=50)
    redeemed_count = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['code']
        verbose_name = 'Promo Coupon'
        verbose_name_plural = 'Promo Coupons'

    def __str__(self):
        return f"{self.code} ({self.discount_percent}% OFF, {self.redeemed_count}/{self.max_redemptions})"

    def save(self, *args, **kwargs):
        self.code = self.code.strip().upper()
        super().save(*args, **kwargs)

    @property
    def spots_remaining(self) -> int:
        return max(0, self.max_redemptions - self.redeemed_count)

    @property
    def is_valid(self) -> bool:
        return self.is_active and self.redeemed_count < self.max_redemptions


class Shop(models.Model):
    """
    Tenant model representing an individual shop or business entity.

    WHY:
    In a row-level multi-tenant SaaS architecture, the Shop is the root boundary
    of data isolation. Every transaction, product, customer, and staff member
    belongs to a specific Shop.
    """
    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
        help_text="Public-facing immutable UUID for API exposure and secure references."
    )
    name = models.CharField(
        max_length=255,
        help_text="The trading name or business name of the shop."
    )
    address = models.TextField(
        blank=True,
        help_text="Physical location of the shop (displayed on printed POS receipts)."
    )
    phone = models.CharField(
        max_length=20,
        blank=True,
        help_text="Contact number for customer queries and official communication."
    )
    is_active = models.BooleanField(
        default=True,
        help_text="Designates whether this shop subscription is active. Inactive shops cannot access the POS."
    )

    # --------------------------------------------------------------------------
    # Modular Feature Flags
    # WHY:
    # Instead of maintaining separate codebases or custom deployments for different
    # clients, boolean flags on the Shop model let us toggle ERP modules on/off dynamically.
    # --------------------------------------------------------------------------
    enable_credit_module = models.BooleanField(
        default=False,
        help_text="Feature flag: Enables customer credit accounts, ledger balances, and pay-later terms."
    )
    enable_whatsapp_alerts = models.BooleanField(
        default=False,
        help_text="Feature flag: Enables automated WhatsApp PDF receipts and notification alerts."
    )

    # --------------------------------------------------------------------------
    # SaaS Plan & Subscription Lifecycle
    # --------------------------------------------------------------------------
    class PlanTier(models.TextChoices):
        TRIAL = 'TRIAL', '14-Day Free Trial'
        STARTER = 'STARTER', 'Starter Plan — Rs. 1,490/mo'
        GROWTH = 'GROWTH', 'Growth Plan — Rs. 3,490/mo'
        BUSINESS_PRO = 'BUSINESS_PRO', 'Business Pro — Rs. 7,990/mo'

    class SubscriptionStatus(models.TextChoices):
        TRIAL = 'TRIAL', 'Trial'
        ACTIVE = 'ACTIVE', 'Active'
        EXPIRED = 'EXPIRED', 'Expired'
        SUSPENDED = 'SUSPENDED', 'Suspended'

    class BillingCycle(models.TextChoices):
        MONTHLY = 'MONTHLY', 'Monthly'
        ANNUAL = 'ANNUAL', 'Annual (2 Months Free)'

    plan_tier = models.CharField(
        max_length=16,
        choices=PlanTier.choices,
        default=PlanTier.TRIAL,
        help_text="Current SaaS subscription tier for this shop.",
    )
    billing_cycle = models.CharField(
        max_length=10,
        choices=BillingCycle.choices,
        default=BillingCycle.MONTHLY,
        help_text="Selected billing cadence (Monthly or Annual with 2 months free).",
    )
    requested_plan = models.CharField(
        max_length=16,
        blank=True,
        default='',
        help_text="Target paid plan requested by the owner during signup or bank transfer upgrade.",
    )
    applied_coupon = models.ForeignKey(
        PromoCoupon,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='shops',
        help_text="Promotional coupon locked in by this shop at onboarding or upgrade.",
    )
    discount_percent = models.PositiveIntegerField(
        default=0,
        help_text="Locked promotional discount percentage (e.g., 50 for FOUNDER50).",
    )
    discount_ends_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="Timestamp when introductory promotional pricing ends and standard pricing resumes.",
    )
    payment_reference = models.CharField(
        max_length=100,
        blank=True,
        default='',
        help_text="Bank transfer slip or payment reference submitted by the shop owner.",
    )
    subscription_status = models.CharField(
        max_length=16,
        choices=SubscriptionStatus.choices,
        default=SubscriptionStatus.TRIAL,
        help_text="Lifecycle status controlling read-only vs full write access.",
    )
    trial_ends_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="UTC timestamp when the 14-day free trial expires.",
    )
    subscription_ends_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="UTC timestamp when the paid subscription period expires.",
    )
    max_staff = models.PositiveIntegerField(
        default=5,
        help_text="Maximum number of active staff accounts permitted for this shop.",
    )
    referral_code = models.CharField(
        max_length=16,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
        help_text="Unique referral code assigned to this shop for referral rewards.",
    )
    is_demo = models.BooleanField(
        default=False,
        db_index=True,
        help_text="Marks demo/internal shops excluded from SaaS MRR & conversion analytics.",
    )

    # Audit timestamps
    created_at = models.DateTimeField(
        auto_now_add=True,
        help_text="Timestamp when the shop was registered."
    )
    updated_at = models.DateTimeField(
        auto_now=True,
        help_text="Timestamp when shop details were last modified."
    )

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['subscription_status', '-created_at'], name='core_shop_sub_dt_idx'),
        ]
        verbose_name = 'Shop'
        verbose_name_plural = 'Shops'

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if not self.referral_code:
            self.referral_code = self.generate_referral_code()
        else:
            self.referral_code = self.referral_code.strip().upper()
        super().save(*args, **kwargs)

    @property
    def is_subscription_valid(self) -> bool:
        """
        Determines whether the shop may perform write operations.
        Expired/suspended subscriptions enter non-destructive read-only mode.
        """
        if not self.is_active:
            return False
        if self.subscription_status in (
            self.SubscriptionStatus.EXPIRED,
            self.SubscriptionStatus.SUSPENDED,
        ):
            return False
        now = timezone.now()
        if (
            self.subscription_status == self.SubscriptionStatus.TRIAL
            and self.trial_ends_at is not None
            and self.trial_ends_at <= now
        ):
            return False
        if (
            self.subscription_status == self.SubscriptionStatus.ACTIVE
            and self.subscription_ends_at is not None
            and self.subscription_ends_at <= now
        ):
            return False
        return True

    @property
    def days_remaining(self) -> int | None:
        """
        Whole days remaining (rounded up) in the active trial or subscription period.
        Returns 0 when expired/suspended, or None when no end timestamp is set.
        """
        if not self.is_subscription_valid:
            return 0
        target = (
            self.trial_ends_at
            if self.subscription_status == self.SubscriptionStatus.TRIAL
            else self.subscription_ends_at
        )
        if target is None:
            return None
        delta_seconds = (target - timezone.now()).total_seconds()
        if delta_seconds <= 0:
            return 0
        return math.ceil(delta_seconds / 86400)

    @staticmethod
    def generate_referral_code() -> str:
        alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        for _ in range(25):
            candidate = 'ML' + ''.join(secrets.choice(alphabet) for _ in range(6))
            if not Shop.objects.filter(referral_code=candidate).exists():
                return candidate
        return f"ML{uuid.uuid4().hex[:6].upper()}"


class ShopSettings(models.Model):
    """
    Per-shop RBAC delegation toggles and operational guardrails.

    WHY SEPARATE FROM Shop:
    Keeps Shop focused on tenant identity and SaaS subscription flags while
    allowing Owners to configure granular delegation rules for Managers and
    discount caps for Cashiers.
    """
    shop = models.OneToOneField(
        Shop,
        on_delete=models.CASCADE,
        related_name='settings',
        help_text="The tenant shop these RBAC and operational settings apply to."
    )
    managers_can_edit_products = models.BooleanField(
        default=False,
        help_text="Grants inventory.manage_products to MANAGER users."
    )
    managers_can_view_cost_price = models.BooleanField(
        default=False,
        help_text="Grants inventory.view_cost_price to MANAGER users."
    )
    managers_can_view_profit = models.BooleanField(
        default=False,
        help_text="Grants dashboard.view_profit to MANAGER users."
    )
    managers_can_manage_purchasing = models.BooleanField(
        default=False,
        help_text="Grants purchasing.manage to MANAGER users (Phase 2)."
    )
    managers_can_manage_cashiers = models.BooleanField(
        default=False,
        help_text="Grants staff.manage_cashiers_only to MANAGER users."
    )
    class TaxMode(models.TextChoices):
        NONE = 'NONE', 'No Tax'
        INCLUSIVE = 'INCLUSIVE', 'Tax Inclusive'
        EXCLUSIVE = 'EXCLUSIVE', 'Tax Exclusive'

    cashier_max_discount_pct = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Maximum invoice discount percentage a CASHIER may apply (0.00-100.00)."
    )
    tax_mode = models.CharField(
        max_length=16,
        choices=TaxMode.choices,
        default=TaxMode.NONE,
        help_text="Tax calculation mode applied at POS checkout."
    )
    tax_rate_pct = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text="Tax rate percentage (0.00-100.00)."
    )
    tax_label = models.CharField(
        max_length=32,
        default='VAT',
        help_text="Display label for tax on receipts (e.g., VAT, GST, SSCL)."
    )
    require_pos_shift = models.BooleanField(
        default=False,
        help_text="If enabled, cashiers must open a RegisterShift before processing POS checkouts."
    )
    enable_pos_customer_phone = models.BooleanField(
        default=True,
        help_text="If enabled, POS shows an optional Customer Phone input for WhatsApp receipt handoff."
    )
    return_window_days = models.PositiveIntegerField(
        default=14,
        help_text="Maximum number of days after invoice creation within which standard returns are allowed."
    )
    require_manager_approval_for_returns = models.BooleanField(
        default=True,
        help_text="If enabled, CASHIER users must supply active OWNER/MANAGER credentials or PIN to submit returns."
    )
    whatsapp_supplier_alerts_enabled = models.BooleanField(
        default=False,
        help_text="Feature flag: Enables WhatsApp due-date reminder links on upcoming supplier PD cheques."
    )
    class BusinessType(models.TextChoices):
        GROCERIES = 'GROCERIES', 'Groceries & Mini-Mart'
        FRUITS_VEGETABLES = 'FRUITS_VEGETABLES', 'Fruits & Vegetables'
        BAKERY_SWEETS = 'BAKERY_SWEETS', 'Bakery & Sweets'
        CLOTHING_FASHION = 'CLOTHING_FASHION', 'Clothing & Fashion'
        BEAUTY_COSMETICS = 'BEAUTY_COSMETICS', 'Beauty & Cosmetics'
        MOBILE_ACCESSORIES = 'MOBILE_ACCESSORIES', 'Mobile Phones & Accessories'
        ELECTRONICS_GADGETS = 'ELECTRONICS_GADGETS', 'Electronics & Gadgets'
        COMPUTERS_IT = 'COMPUTERS_IT', 'Computers & IT'
        HOME_FURNITURE = 'HOME_FURNITURE', 'Home & Furniture'
        HARDWARE_CONSTRUCTION = 'HARDWARE_CONSTRUCTION', 'Hardware & Construction'
        VEHICLE_SPARE_PARTS = 'VEHICLE_SPARE_PARTS', 'Vehicle Spare Parts'
        AGRICULTURE_FARMING = 'AGRICULTURE_FARMING', 'Agriculture & Farming'
        PETS_ANIMALS = 'PETS_ANIMALS', 'Pets & Animal Supplies'
        KIDS_BABY = 'KIDS_BABY', 'Kids & Baby Store'
        SPORTS_OUTDOOR = 'SPORTS_OUTDOOR', 'Sports & Outdoor'
        BOOKS_STATIONERY = 'BOOKS_STATIONERY', 'Books & Stationery'
        OTHER_RETAIL = 'OTHER_RETAIL', 'Other Retail'

    class UIMode(models.TextChoices):
        SIMPLE = 'SIMPLE', 'Simple Mode'
        ADVANCED = 'ADVANCED', 'Advanced Mode'

    class BelowCostPolicy(models.TextChoices):
        OFF = 'OFF', 'Allow (No Warning)'
        WARN = 'WARN', 'Warn Only'
        BLOCK = 'BLOCK', 'Block Unless Approved'

    offline_mode_enabled = models.BooleanField(
        default=False,
        help_text="Feature flag: Enables Offline-Resilient POS queueing & device binding."
    )
    allow_offline_credit_sales = models.BooleanField(
        default=False,
        help_text="Feature flag: Permits Credit/PD-Cheque sales while POS terminal is offline."
    )
    lock_device_after_broken_chain = models.PositiveSmallIntegerField(
        default=2,
        help_text="Number of SHA-256 chain mismatches before an offline POS device is automatically locked.",
    )
    multi_unit_enabled = models.BooleanField(
        default=False,
        help_text="Feature flag: Enables selling and receiving in multiple packaging units over a base unit."
    )
    price_lists_enabled = models.BooleanField(
        default=False,
        help_text="Feature flag: Enables Retail/Wholesale/Custom price lists and quantity-tier pricing."
    )
    qr_payments_enabled = models.BooleanField(
        default=True,
        help_text="Feature flag: Enables LankaQR / Bank App / Wallet QR payment tender at POS."
    )
    require_qr_reference = models.BooleanField(
        default=True,
        help_text="Requires a 4-40 character transaction reference for QR payments."
    )
    block_sale_below_cost = models.CharField(
        max_length=8,
        choices=BelowCostPolicy.choices,
        default=BelowCostPolicy.OFF,
        help_text="Policy when POS selling price falls below cost_price (OFF, WARN, BLOCK)."
    )
    business_type = models.CharField(
        max_length=32,
        choices=BusinessType.choices,
        default=BusinessType.OTHER_RETAIL,
        help_text="Primary retail vertical used to apply starter templates and sensible defaults."
    )
    ui_mode = models.CharField(
        max_length=16,
        choices=UIMode.choices,
        default=UIMode.SIMPLE,
        help_text="UI complexity level (SIMPLE hides advanced ERP modules; ADVANCED shows all modules)."
    )
    onboarding_completed = models.BooleanField(
        default=False,
        help_text="Tracks whether the shop owner has completed or dismissed the initial onboarding wizard."
    )
    enable_batch_expiry = models.BooleanField(
        default=False,
        help_text="Feature flag: Highlights batch/expiry workflows for perishable retail verticals."
    )
    receipt_footer = models.CharField(
        max_length=255,
        blank=True,
        default='',
        help_text="Custom bilingual receipt footer displayed on thermal & digital receipts."
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'Shop Settings'
        verbose_name_plural = 'Shop Settings'

    def __str__(self):
        return f"Settings for {self.shop.name}"


class User(AbstractUser):
    """
    Custom user model representing shop staff (Owners, Cashiers) and platform admins.

    WHY:
    Extending AbstractUser gives us full control over user fields (adding 'shop' and 'role')
    from the very beginning of the project, while retaining all built-in Django auth mechanisms
    (secure password hashing, password reset tokens, permissions, and session management).
    """

    class Role(models.TextChoices):
        OWNER = 'OWNER', 'Owner'
        MANAGER = 'MANAGER', 'Manager'
        CASHIER = 'CASHIER', 'Cashier'
        INVENTORY_MANAGER = 'INVENTORY_MANAGER', 'Inventory Manager'
        ACCOUNTANT = 'ACCOUNTANT', 'Accountant'

    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
        help_text="Public-facing immutable UUID for API exposure and secure references."
    )
    shop = models.ForeignKey(
        Shop,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='users',
        help_text=(
            "The shop/tenant this user works for. "
            "Can be null only for platform superusers/administrators who manage the entire SaaS."
        )
    )
    role = models.CharField(
        max_length=30,
        choices=Role.choices,
        default=Role.CASHIER,
        help_text=(
            "Defines the user's operational privileges "
            "(Owner has full store control; other roles are governed by RBAC v2)."
        ),
    )
    class Language(models.TextChoices):
        EN = 'en', 'English'
        SI = 'si', 'සිංහල'
        TA = 'ta', 'தமிழ்'

    must_change_password = models.BooleanField(
        default=False,
        help_text="Forces user to change password on next login (e.g., after owner reset or invite)."
    )
    manager_approval_pin = models.CharField(
        max_length=128,
        blank=True,
        default='',
        help_text="Hashed 4-8 digit approval PIN used by OWNER/MANAGER to authorize cashier returns."
    )
    preferred_language = models.CharField(
        max_length=8,
        choices=Language.choices,
        default=Language.EN,
        help_text="UI language preference (en=English, si=Sinhala, ta=Tamil)."
    )

    @property
    def is_owner(self) -> bool:
        """
        WHY: Reusable helper property for quick role checks in views, serializers, and permissions.
        """
        return self.role == self.Role.OWNER

    @property
    def is_cashier(self) -> bool:
        """
        WHY: Reusable helper property for cashier-specific UI limits and operational restrictions.
        """
        return self.role == self.Role.CASHIER

    def __str__(self):
        shop_name = self.shop.name if self.shop else "Platform Admin"
        return f"{self.username} ({self.get_role_display()}) - {shop_name}"

    @property
    def has_manager_approval_pin(self) -> bool:
        return bool(self.manager_approval_pin)

    def set_manager_approval_pin(self, raw_pin: str) -> None:
        cleaned = (raw_pin or '').strip()
        if not cleaned:
            self.manager_approval_pin = ''
            return
        if not cleaned.isdigit() or not (4 <= len(cleaned) <= 8):
            raise ValueError("Manager approval PIN must be 4 to 8 digits.")
        self.manager_approval_pin = make_password(cleaned)

    def check_manager_approval_pin(self, raw_pin: str) -> bool:
        cleaned = (raw_pin or '').strip()
        if not cleaned or not self.manager_approval_pin:
            return False
        return check_password(cleaned, self.manager_approval_pin)


class ShopAwareModel(models.Model):
    """
    Abstract base model that enforces row-level multi-tenancy across all business models.

    WHY:
    Any future business entity (e.g., Product, Sale, Customer, Category) in other apps
    (like 'inventory' or 'sales') must inherit from this base class.
    This guarantees that every record in the database is automatically stamped with a
    'shop' foreign key and timestamp fields, adhering to our DRY architecture.
    """
    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
        help_text="Public-facing immutable UUID for API exposure and secure references."
    )
    shop = models.ForeignKey(
        Shop,
        on_delete=models.CASCADE,
        related_name="%(app_label)s_%(class)s_set",
        db_index=True,
        help_text="The tenant/shop that owns this record."
    )
    created_at = models.DateTimeField(
        auto_now_add=True,
        help_text="Timestamp when the record was created for audit trails."
    )
    updated_at = models.DateTimeField(
        auto_now=True,
        help_text="Timestamp when the record was last modified."
    )

    class Meta:
        abstract = True


class SoftDeleteModelMixin(models.Model):
    """
    Abstract mixin adding soft-delete tracking fields so historical InvoiceItem /
    StockMovement / CreditPayment foreign keys are never broken by deletions.
    """
    is_deleted = models.BooleanField(default=False, db_index=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
    )

    class Meta:
        abstract = True


class AuditLogQuerySet(models.QuerySet):
    """
    QuerySet that blocks bulk update and delete operations on AuditLog.
    """
    def update(self, *args, **kwargs):
        raise ValueError("AuditLog entries are immutable and cannot be modified.")

    def delete(self):
        raise ValueError("AuditLog entries are immutable and cannot be deleted.")


class AuditLogManager(models.Manager.from_queryset(AuditLogQuerySet)):
    """
    Manager for immutable AuditLog entries.
    """
    pass


class AuditLog(models.Model):
    """
    Immutable audit log capturing critical security, financial, and inventory actions.

    WHY:
    In a SaaS ERP handling money, inventory adjustments, and multi-tenant user access,
    an immutable audit trail is an essential regulatory and operational requirement.
    It guarantees that every action (logins, price changes, discounts, credit payments)
    can be attributed to an actor, IP, timestamp, and state before/after.

    CRITICAL IMMUTABILITY ENFORCEMENT:
    - Overridden save() raises ValueError if self.pk is not None (cannot be edited).
    - Overridden delete() raises ValueError (cannot be deleted).
    - Custom QuerySet/Manager raises ValueError on bulk .update() and .delete().
    """
    public_id = models.UUIDField(
        default=uuid.uuid4,
        unique=True,
        db_index=True,
        editable=False,
        help_text="Public-facing immutable UUID for API exposure and secure references."
    )
    shop = models.ForeignKey(
        Shop,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='audit_logs',
        db_index=True,
        help_text="The tenant shop where this event occurred (null for platform/pre-auth events)."
    )
    actor = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='audit_logs',
        help_text="User who initiated this action (null if anonymous/system/unauthenticated)."
    )
    actor_username = models.CharField(
        max_length=150,
        blank=True,
        help_text="Snapshot of the username at action time (preserved even if User is deleted)."
    )
    action = models.CharField(
        max_length=64,
        db_index=True,
        help_text="Machine-readable action identifier (e.g., LOGIN_SUCCESS, PRODUCT_PRICE_CHANGED)."
    )
    target_model = models.CharField(
        max_length=100,
        db_index=True,
        help_text="Name of the model affected (e.g., Product, Invoice, User)."
    )
    target_id = models.CharField(
        max_length=64,
        blank=True,
        db_index=True,
        help_text="Identifier (public_id or ID) of the target entity affected."
    )
    before_state = models.JSONField(
        default=dict,
        blank=True,
        help_text="State snapshot before the action was performed."
    )
    after_state = models.JSONField(
        default=dict,
        blank=True,
        help_text="State snapshot after the action was performed."
    )
    ip_address = models.GenericIPAddressField(
        null=True,
        blank=True,
        help_text="Client IP address that initiated the request."
    )
    user_agent = models.CharField(
        max_length=255,
        blank=True,
        help_text="Client HTTP User-Agent string."
    )
    created_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,
        help_text="Timestamp when the audit log was recorded."
    )

    objects = AuditLogManager()

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['shop', '-created_at']),
            models.Index(fields=['shop', 'action', '-created_at'], name='core_audit_shop_act_dt_idx'),
        ]
        verbose_name = 'Audit Log'
        verbose_name_plural = 'Audit Logs'

    def __str__(self):
        shop_name = self.shop.name if self.shop else "System/Auth"
        ts = self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        actor = self.actor_username or 'System'
        return f"[{ts}] {shop_name} - {self.action} by {actor}"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("AuditLog entries are immutable and cannot be modified.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("AuditLog entries are immutable and cannot be deleted.")


class PosDevice(ShopAwareModel):
    """
    Authorized browser/terminal registered for Offline-Resilient POS queueing.
    Issues sequential device codes (DEV01, DEV02...) and tracks monotonic offline
    bill sequences + SHA-256 hash chain state across reconnect syncs.
    """
    device_code = models.CharField(
        max_length=16,
        db_index=True,
        help_text="Sequential shop-scoped terminal code (e.g., DEV01, DEV02)."
    )
    client_device_uuid = models.UUIDField(
        help_text="Client-generated browser installation UUID bound to this terminal."
    )
    device_name = models.CharField(
        max_length=100,
        default='POS Terminal',
        help_text="Human-readable label for this POS terminal (e.g., Counter 1 Chrome)."
    )
    registered_by = models.ForeignKey(
        User,
        on_delete=models.PROTECT,
        related_name='registered_pos_devices',
    )
    is_active = models.BooleanField(default=True, db_index=True)
    revoked_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='revoked_pos_devices',
    )
    revoked_at = models.DateTimeField(null=True, blank=True)
    offline_grant_expires_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="Server-issued expiration timestamp for the 72-hour offline operating grant."
    )
    last_seen_at = models.DateTimeField(auto_now=True)
    last_sequence_number = models.PositiveIntegerField(default=0)
    last_bill_hash = models.CharField(max_length=64, blank=True, default='')
    broken_chain_count = models.PositiveIntegerField(
        default=0,
        help_text="Cumulative number of broken SHA-256 hash-chain events detected for this device.",
    )

    class Meta:
        verbose_name = 'POS Device'
        verbose_name_plural = 'POS Devices'
        ordering = ['device_code', 'created_at']
        constraints = [
            models.UniqueConstraint(
                fields=['shop', 'client_device_uuid'],
                name='uniq_shop_pos_device',
            ),
            models.UniqueConstraint(
                fields=['shop', 'device_code'],
                name='uniq_shop_pos_device_code',
            ),
        ]

    def __str__(self):
        state = 'ACTIVE' if self.is_active else 'REVOKED'
        return f"{self.device_code} ({self.device_name}) [{state}]"


