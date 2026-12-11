from datetime import timedelta
from decimal import Decimal

from django.contrib.auth.password_validation import validate_password
from django.db import transaction
from django.utils import timezone
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer

from .models import AuditLog, PosDevice, PromoCoupon, Shop, ShopSettings, User
from .rbac import ACTIVE_PERMISSIONS, get_effective_permissions


class AuditLogSerializer(serializers.ModelSerializer):
    """
    Read-only serializer for Immutable AuditLog records.
    """
    class Meta:
        model = AuditLog
        fields = (
            'id',
            'public_id',
            'actor_username',
            'action',
            'target_model',
            'target_id',
            'before_state',
            'after_state',
            'ip_address',
            'user_agent',
            'created_at',
        )
        read_only_fields = fields


def _get_shop_tax_payload(shop: Shop | None) -> dict[str, str | bool | int]:
    """
    Safely resolves shop POS tax, shift, return policy, offline POS, UI mode & phone config from ShopSettings.
    """
    settings_obj = getattr(shop, 'settings', None) if shop else None
    if not settings_obj:
        return {
            'tax_mode': ShopSettings.TaxMode.NONE,
            'tax_rate_pct': '0.00',
            'tax_label': 'VAT',
            'require_pos_shift': False,
            'enable_pos_customer_phone': True,
            'return_window_days': 14,
            'require_manager_approval_for_returns': True,
            'whatsapp_supplier_alerts_enabled': False,
            'offline_mode_enabled': False,
            'allow_offline_credit_sales': False,
            'lock_device_after_broken_chain': 2,
            'multi_unit_enabled': False,
            'price_lists_enabled': False,
            'qr_payments_enabled': True,
            'require_qr_reference': True,
            'block_sale_below_cost': ShopSettings.BelowCostPolicy.OFF,
            'business_type': ShopSettings.BusinessType.OTHER_RETAIL,
            'ui_mode': ShopSettings.UIMode.SIMPLE,
            'onboarding_completed': False,
            'enable_batch_expiry': False,
            'receipt_footer': '',
        }
    return {
        'tax_mode': settings_obj.tax_mode,
        'tax_rate_pct': f"{settings_obj.tax_rate_pct:.2f}",
        'tax_label': settings_obj.tax_label,
        'require_pos_shift': bool(settings_obj.require_pos_shift),
        'enable_pos_customer_phone': bool(settings_obj.enable_pos_customer_phone),
        'return_window_days': int(settings_obj.return_window_days),
        'require_manager_approval_for_returns': bool(settings_obj.require_manager_approval_for_returns),
        'whatsapp_supplier_alerts_enabled': bool(settings_obj.whatsapp_supplier_alerts_enabled),
        'offline_mode_enabled': bool(settings_obj.offline_mode_enabled),
        'allow_offline_credit_sales': bool(settings_obj.allow_offline_credit_sales),
        'lock_device_after_broken_chain': int(settings_obj.lock_device_after_broken_chain),
        'multi_unit_enabled': bool(settings_obj.multi_unit_enabled),
        'price_lists_enabled': bool(settings_obj.price_lists_enabled),
        'qr_payments_enabled': bool(settings_obj.qr_payments_enabled),
        'require_qr_reference': bool(settings_obj.require_qr_reference),
        'block_sale_below_cost': settings_obj.block_sale_below_cost,
        'business_type': settings_obj.business_type,
        'ui_mode': settings_obj.ui_mode,
        'onboarding_completed': bool(settings_obj.onboarding_completed),
        'enable_batch_expiry': bool(settings_obj.enable_batch_expiry),
        'receipt_footer': settings_obj.receipt_footer or '',
    }


def _get_shop_subscription_payload(shop: Shop | None) -> dict[str, object]:
    """
    Serializes SaaS subscription lifecycle metadata and active staff count for a Shop.
    """
    if not shop:
        return {}
    effective_status = (
        Shop.SubscriptionStatus.EXPIRED
        if not shop.is_subscription_valid and shop.subscription_status != Shop.SubscriptionStatus.SUSPENDED
        else shop.subscription_status
    )
    return {
        'plan_tier': shop.plan_tier,
        'billing_cycle': shop.billing_cycle,
        'requested_plan': shop.requested_plan,
        'applied_coupon': shop.applied_coupon.code if shop.applied_coupon else None,
        'discount_percent': shop.discount_percent,
        'discount_ends_at': shop.discount_ends_at,
        'payment_reference': shop.payment_reference,
        'subscription_status': shop.subscription_status,
        'effective_subscription_status': effective_status,
        'trial_ends_at': shop.trial_ends_at,
        'subscription_ends_at': shop.subscription_ends_at,
        'days_remaining': shop.days_remaining,
        'days_until_expiry': shop.days_remaining,
        'is_subscription_valid': shop.is_subscription_valid,
        'max_staff': shop.max_staff,
        'staff_count': shop.users.filter(is_active=True).count(),
        'referral_code': shop.referral_code or '',
    }


class ShopSerializer(serializers.ModelSerializer):
    """
    Serializer for the Shop (Tenant) model.
    """
    tax_mode = serializers.SerializerMethodField()
    tax_rate_pct = serializers.SerializerMethodField()
    tax_label = serializers.SerializerMethodField()
    require_pos_shift = serializers.SerializerMethodField()
    enable_pos_customer_phone = serializers.SerializerMethodField()
    return_window_days = serializers.SerializerMethodField()
    require_manager_approval_for_returns = serializers.SerializerMethodField()
    whatsapp_supplier_alerts_enabled = serializers.SerializerMethodField()
    offline_mode_enabled = serializers.SerializerMethodField()
    allow_offline_credit_sales = serializers.SerializerMethodField()
    lock_device_after_broken_chain = serializers.SerializerMethodField()
    multi_unit_enabled = serializers.SerializerMethodField()
    price_lists_enabled = serializers.SerializerMethodField()
    qr_payments_enabled = serializers.SerializerMethodField()
    require_qr_reference = serializers.SerializerMethodField()
    block_sale_below_cost = serializers.SerializerMethodField()
    business_type = serializers.SerializerMethodField()
    ui_mode = serializers.SerializerMethodField()
    onboarding_completed = serializers.SerializerMethodField()
    enable_batch_expiry = serializers.SerializerMethodField()
    receipt_footer = serializers.SerializerMethodField()
    days_remaining = serializers.SerializerMethodField()
    days_until_expiry = serializers.SerializerMethodField()
    effective_subscription_status = serializers.SerializerMethodField()
    is_subscription_valid = serializers.SerializerMethodField()
    staff_count = serializers.SerializerMethodField()
    applied_coupon = serializers.SerializerMethodField()

    class Meta:
        model = Shop
        fields = (
            'id',
            'public_id',
            'name',
            'address',
            'phone',
            'is_active',
            'enable_credit_module',
            'enable_whatsapp_alerts',
            'plan_tier',
            'billing_cycle',
            'requested_plan',
            'applied_coupon',
            'discount_percent',
            'discount_ends_at',
            'payment_reference',
            'subscription_status',
            'effective_subscription_status',
            'trial_ends_at',
            'subscription_ends_at',
            'days_remaining',
            'days_until_expiry',
            'is_subscription_valid',
            'max_staff',
            'staff_count',
            'referral_code',
            'tax_mode',
            'tax_rate_pct',
            'tax_label',
            'require_pos_shift',
            'enable_pos_customer_phone',
            'return_window_days',
            'require_manager_approval_for_returns',
            'whatsapp_supplier_alerts_enabled',
            'offline_mode_enabled',
            'allow_offline_credit_sales',
            'lock_device_after_broken_chain',
            'multi_unit_enabled',
            'price_lists_enabled',
            'qr_payments_enabled',
            'require_qr_reference',
            'block_sale_below_cost',
            'business_type',
            'ui_mode',
            'onboarding_completed',
            'enable_batch_expiry',
            'receipt_footer',
            'created_at',
            'updated_at',
        )
        read_only_fields = (
            'id',
            'public_id',
            'plan_tier',
            'billing_cycle',
            'requested_plan',
            'applied_coupon',
            'discount_percent',
            'discount_ends_at',
            'payment_reference',
            'subscription_status',
            'effective_subscription_status',
            'trial_ends_at',
            'subscription_ends_at',
            'days_remaining',
            'days_until_expiry',
            'is_subscription_valid',
            'max_staff',
            'staff_count',
            'referral_code',
            'tax_mode',
            'tax_rate_pct',
            'tax_label',
            'require_pos_shift',
            'enable_pos_customer_phone',
            'return_window_days',
            'require_manager_approval_for_returns',
            'whatsapp_supplier_alerts_enabled',
            'offline_mode_enabled',
            'allow_offline_credit_sales',
            'lock_device_after_broken_chain',
            'multi_unit_enabled',
            'price_lists_enabled',
            'qr_payments_enabled',
            'require_qr_reference',
            'block_sale_below_cost',
            'business_type',
            'ui_mode',
            'onboarding_completed',
            'enable_batch_expiry',
            'receipt_footer',
            'created_at',
            'updated_at',
        )

    def get_applied_coupon(self, obj) -> str | None:
        return obj.applied_coupon.code if obj.applied_coupon else None

    def get_days_remaining(self, obj) -> int | None:
        return obj.days_remaining

    def get_days_until_expiry(self, obj) -> int | None:
        return obj.days_remaining

    def get_effective_subscription_status(self, obj) -> str:
        if not obj.is_subscription_valid and obj.subscription_status != Shop.SubscriptionStatus.SUSPENDED:
            return Shop.SubscriptionStatus.EXPIRED
        return obj.subscription_status

    def get_is_subscription_valid(self, obj) -> bool:
        return obj.is_subscription_valid

    def get_staff_count(self, obj) -> int:
        return obj.users.filter(is_active=True).count()

    def get_tax_mode(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['tax_mode'])

    def get_tax_rate_pct(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['tax_rate_pct'])

    def get_tax_label(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['tax_label'])

    def get_require_pos_shift(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['require_pos_shift'])

    def get_enable_pos_customer_phone(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['enable_pos_customer_phone'])

    def get_return_window_days(self, obj) -> int:
        return int(_get_shop_tax_payload(obj)['return_window_days'])

    def get_require_manager_approval_for_returns(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['require_manager_approval_for_returns'])

    def get_whatsapp_supplier_alerts_enabled(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['whatsapp_supplier_alerts_enabled'])

    def get_offline_mode_enabled(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['offline_mode_enabled'])

    def get_allow_offline_credit_sales(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['allow_offline_credit_sales'])

    def get_lock_device_after_broken_chain(self, obj) -> int:
        return int(_get_shop_tax_payload(obj)['lock_device_after_broken_chain'])

    def get_multi_unit_enabled(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['multi_unit_enabled'])

    def get_price_lists_enabled(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['price_lists_enabled'])

    def get_qr_payments_enabled(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['qr_payments_enabled'])

    def get_require_qr_reference(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['require_qr_reference'])

    def get_block_sale_below_cost(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['block_sale_below_cost'])

    def get_business_type(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['business_type'])

    def get_ui_mode(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['ui_mode'])

    def get_onboarding_completed(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['onboarding_completed'])

    def get_enable_batch_expiry(self, obj) -> bool:
        return bool(_get_shop_tax_payload(obj)['enable_batch_expiry'])

    def get_receipt_footer(self, obj) -> str:
        return str(_get_shop_tax_payload(obj)['receipt_footer'])


class UserMeSerializer(serializers.ModelSerializer):
    """
    Serializer to represent the currently authenticated user and their tenant shop.
    Used by the GET /api/auth/me/ endpoint.
    """
    shop = ShopSerializer(read_only=True)
    permissions = serializers.SerializerMethodField()
    has_manager_approval_pin = serializers.BooleanField(read_only=True)

    class Meta:
        model = User
        fields = (
            'id',
            'public_id',
            'username',
            'email',
            'first_name',
            'last_name',
            'role',
            'is_superuser',
            'must_change_password',
            'has_manager_approval_pin',
            'preferred_language',
            'is_owner',
            'is_cashier',
            'shop',
            'permissions',
        )
        read_only_fields = (
            'id',
            'public_id',
            'username',
            'email',
            'first_name',
            'last_name',
            'role',
            'is_superuser',
            'must_change_password',
            'has_manager_approval_pin',
            'is_owner',
            'is_cashier',
            'shop',
            'permissions',
        )

    @extend_schema_field(
        serializers.ListField(
            child=serializers.ChoiceField(choices=sorted(ACTIVE_PERMISSIONS))
        )
    )
    def get_permissions(self, obj) -> list[str]:
        return sorted(get_effective_permissions(obj))


class ShopSettingsSerializer(serializers.ModelSerializer):
    """
    Serializer for Owner-managed RBAC delegation toggles, cashier discount cap, and tax settings.
    """
    class Meta:
        model = ShopSettings
        fields = (
            'managers_can_edit_products',
            'managers_can_view_cost_price',
            'managers_can_view_profit',
            'managers_can_manage_purchasing',
            'managers_can_manage_cashiers',
            'cashier_max_discount_pct',
            'tax_mode',
            'tax_rate_pct',
            'tax_label',
            'require_pos_shift',
            'enable_pos_customer_phone',
            'return_window_days',
            'require_manager_approval_for_returns',
            'whatsapp_supplier_alerts_enabled',
            'offline_mode_enabled',
            'allow_offline_credit_sales',
            'lock_device_after_broken_chain',
            'multi_unit_enabled',
            'price_lists_enabled',
            'qr_payments_enabled',
            'require_qr_reference',
            'block_sale_below_cost',
            'business_type',
            'ui_mode',
            'onboarding_completed',
            'enable_batch_expiry',
            'receipt_footer',
        )

    def validate_lock_device_after_broken_chain(self, value):
        if value < 1 or value > 100:
            raise serializers.ValidationError(
                'Auto-lock threshold must be between 1 and 100 broken hash-chain events.'
            )
        return value

    def validate_return_window_days(self, value):
        if value < 0 or value > 3650:
            raise serializers.ValidationError(
                "Return window days must be between 0 and 3650."
            )
        return value

    def validate_cashier_max_discount_pct(self, value):
        if value < Decimal('0.00') or value > Decimal('100.00'):
            raise serializers.ValidationError(
                "Cashier max discount percentage must be between 0.00 and 100.00."
            )
        return value

    def validate_tax_rate_pct(self, value):
        if value < Decimal('0.00') or value > Decimal('100.00'):
            raise serializers.ValidationError(
                "Tax rate percentage must be between 0.00 and 100.00."
            )
        return value

    def validate(self, attrs):
        tax_mode = attrs.get('tax_mode', getattr(self.instance, 'tax_mode', 'NONE'))
        tax_rate_pct = attrs.get(
            'tax_rate_pct',
            getattr(self.instance, 'tax_rate_pct', Decimal('0.00')),
        )
        if tax_mode in ('INCLUSIVE', 'EXCLUSIVE') and tax_rate_pct <= Decimal('0.00'):
            raise serializers.ValidationError({
                'tax_rate_pct': (
                    f"A positive tax rate (> 0.00%) is required when tax_mode is {tax_mode}."
                )
            })
        return attrs


class ChangePasswordSerializer(serializers.Serializer):
    """
    Validates current_password and new_password for POST /api/auth/change-password/.
    """
    current_password = serializers.CharField(write_only=True, required=True)
    new_password = serializers.CharField(write_only=True, required=True, min_length=8)

    def validate_current_password(self, value):
        user = self.context['request'].user
        if not user.check_password(value):
            raise serializers.ValidationError("Current password is incorrect.")
        return value

    def validate_new_password(self, value):
        user = self.context['request'].user
        validate_password(value, user=user)
        return value


class ManagerApprovalPinSerializer(serializers.Serializer):
    """
    Validates optional 4-8 digit manager/owner approval PIN for POS return overrides.
    Passing blank string clears the existing PIN.
    """
    pin = serializers.CharField(
        write_only=True,
        required=True,
        allow_blank=True,
        trim_whitespace=True,
    )

    def validate_pin(self, value):
        cleaned = (value or '').strip()
        if cleaned and (not cleaned.isdigit() or not (4 <= len(cleaned) <= 8)):
            raise serializers.ValidationError(
                "Approval PIN must be 4 to 8 numeric digits (or empty to clear)."
            )
        return cleaned


class StaffSerializer(serializers.ModelSerializer):
    """
    Read serializer for shop staff accounts exposed at /api/staff/.
    """
    class Meta:
        model = User
        fields = (
            'id',
            'public_id',
            'username',
            'email',
            'first_name',
            'last_name',
            'role',
            'is_active',
            'must_change_password',
            'date_joined',
        )
        read_only_fields = fields


class StaffCreateSerializer(serializers.Serializer):
    """
    Input serializer for POST /api/staff/.
    Username and temporary password are generated server-side.
    """
    first_name = serializers.CharField(max_length=150, required=True)
    last_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default='')
    email = serializers.EmailField(required=False, allow_blank=True, default='')
    role = serializers.ChoiceField(choices=User.Role.choices, default=User.Role.CASHIER)


class StaffUpdateSerializer(serializers.ModelSerializer):
    """
    Input serializer for PATCH /api/staff/{public_id}/.
    `username` is strictly read-only and cannot be changed.
    """
    class Meta:
        model = User
        fields = (
            'username',
            'first_name',
            'last_name',
            'email',
            'role',
        )
        read_only_fields = ('username',)


class ShopRegisterSerializer(serializers.Serializer):
    """
    Serializer for registering a brand-new Shop and its founding Owner User.

    WHY:
    A SaaS shop onboarding process requires creating two distinct database entities:
    1. The Shop (tenant)
    2. The User (first user with role='OWNER')
    Both must be created together, or neither should be created (All-or-Nothing).
    """
    # Shop fields
    shop_name = serializers.CharField(
        max_length=255,
        required=True,
        help_text="The trading name of the shop."
    )
    address = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
        help_text="Physical location of the shop."
    )
    phone = serializers.CharField(
        max_length=20,
        required=False,
        allow_blank=True,
        default="",
        help_text="Contact telephone number."
    )

    # Owner User fields
    username = serializers.CharField(
        max_length=150,
        required=True,
        help_text="Unique login username for the shop owner."
    )
    email = serializers.EmailField(
        required=False,
        allow_blank=True,
        default="",
        help_text="Owner email address."
    )
    password = serializers.CharField(
        write_only=True,
        required=True,
        min_length=8,
        style={'input_type': 'password'},
        help_text="Secure password (minimum 8 characters)."
    )
    first_name = serializers.CharField(required=False, allow_blank=True, default="")
    last_name = serializers.CharField(required=False, allow_blank=True, default="")

    # Stage 7A Plan & Promo Selection
    selected_plan = serializers.ChoiceField(
        choices=Shop.PlanTier.choices,
        required=False,
        default=Shop.PlanTier.TRIAL,
    )
    billing_cycle = serializers.ChoiceField(
        choices=Shop.BillingCycle.choices,
        required=False,
        default=Shop.BillingCycle.MONTHLY,
    )
    coupon_code = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        default="",
    )
    referral_code = serializers.CharField(
        max_length=16,
        required=False,
        allow_blank=True,
        default="",
    )

    def validate_username(self, value):
        """
        WHY: Ensure username uniqueness before entering the database transaction.
        """
        if User.objects.filter(username__iexact=value).exists():
            raise serializers.ValidationError("A user with this username already exists.")
        return value

    def validate_password(self, value):
        """
        WHY: Leverage Django's configured auth password validators to ensure security.
        """
        validate_password(value)
        return value

    def create(self, validated_data):
        """
        Creates the Shop and Owner User in a single atomic database transaction.

        WHY transaction.atomic():
        If the shop is created but user creation fails (e.g. database constraint or invalid field),
        the database automatically ROLLS BACK, deleting the orphaned Shop.
        This guarantees database consistency and prevents 'ghost tenants' with no owners.
        """
        shop_name = validated_data['shop_name']
        address = validated_data.get('address', '')
        phone = validated_data.get('phone', '')

        username = validated_data['username']
        email = validated_data.get('email', '')
        password = validated_data['password']
        first_name = validated_data.get('first_name', '')
        last_name = validated_data.get('last_name', '')
        selected_plan = validated_data.get('selected_plan', Shop.PlanTier.TRIAL)
        billing_cycle = validated_data.get('billing_cycle', Shop.BillingCycle.MONTHLY)
        coupon_code = (validated_data.get('coupon_code') or '').strip().upper()
        referral_code = (validated_data.get('referral_code') or '').strip().upper()

        with transaction.atomic():
            applied_coupon = None
            discount_percent = 0
            discount_ends_at = None

            if coupon_code:
                coupon = (
                    PromoCoupon.objects.select_for_update()
                    .filter(code__iexact=coupon_code)
                    .first()
                )
                if not coupon or not coupon.is_active:
                    raise serializers.ValidationError({
                        'coupon_code': 'Invalid or inactive promo code.'
                    })
                if coupon.redeemed_count >= coupon.max_redemptions:
                    raise serializers.ValidationError({
                        'coupon_code': 'All 50 Founders Launch Offer spots have been claimed.'
                    })
                coupon.redeemed_count += 1
                coupon.save(update_fields=['redeemed_count'])
                applied_coupon = coupon
                discount_percent = coupon.discount_percent
                discount_ends_at = timezone.now() + timedelta(days=coupon.duration_months * 30)

            # 1. Create the tenant Shop with Zero-Gateway 14-day full-feature trial
            shop = Shop.objects.create(
                name=shop_name,
                address=address,
                phone=phone,
                is_active=True,
                enable_credit_module=True,
                enable_whatsapp_alerts=False,
                plan_tier=Shop.PlanTier.TRIAL,
                billing_cycle=billing_cycle,
                requested_plan='' if selected_plan == Shop.PlanTier.TRIAL else selected_plan,
                applied_coupon=applied_coupon,
                discount_percent=discount_percent,
                discount_ends_at=discount_ends_at,
                subscription_status=Shop.SubscriptionStatus.TRIAL,
                trial_ends_at=timezone.now() + timedelta(days=14),
                max_staff=10,
            )
            ShopSettings.objects.get_or_create(shop=shop)

            # 2. Create the founding User with OWNER role attached to this Shop
            # WHY create_user(): It automatically hashes passwords with PBKDF2/Argon2.
            # Never use User.objects.create(password=raw_password) which stores plain text!
            user = User.objects.create_user(
                username=username,
                email=email,
                password=password,
                first_name=first_name,
                last_name=last_name,
                shop=shop,
                role=User.Role.OWNER,
            )

            if referral_code:
                from billing.services import attach_referral_on_registration

                attach_referral_on_registration(
                    referred_shop=shop,
                    owner_user=user,
                    referral_code=referral_code,
                )

            return user


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    """
    Custom JWT login serializer that enriches the login response with tenant shop details,
    staff role, and modular feature flags.

    WHY:
    By including the shop details, role, and feature flags directly in the login response,
    the React frontend receives everything it needs to configure UI navigation, permissions,
    and feature switches in one single network roundtrip, without needing extra API calls.
    """

    @classmethod
    def get_token(cls, user):
        """
        WHY: Custom claims embedded in the JWT payload allow downstream microservices
        or client decoders to read the tenant id and role directly from the token.
        """
        token = super().get_token(user)

        token['username'] = user.username
        token['role'] = user.role
        token['shop_id'] = user.shop.id if user.shop else None
        token['shop_name'] = user.shop.name if user.shop else None

        return token

    def validate(self, attrs):
        """
        Validates user credentials and enforces tenant-level access restrictions.
        """
        # super().validate verifies username and password against Django's auth backend
        data = super().validate(attrs)
        user = self.user

        # WHY: Check if the individual user account is active
        if not user.is_active:
            raise serializers.ValidationError({"detail": "This user account is inactive."})

        # WHY: Multi-Tenant Suspension Check.
        # If a shop owner hasn't paid their SaaS invoice, the shop is marked is_active=False.
        # Cashiers and staff belonging to an inactive shop must be blocked from logging in.
        if user.shop and not user.shop.is_active:
            raise serializers.ValidationError({
                "detail": "This shop subscription is inactive or suspended. Please contact support."
            })

        # Inject user and tenant details into the response payload
        data['user'] = {
            'id': user.id,
            'public_id': str(user.public_id),
            'username': user.username,
            'email': user.email,
            'first_name': user.first_name,
            'last_name': user.last_name,
            'role': user.role,
            'is_superuser': bool(user.is_superuser),
            'preferred_language': user.preferred_language,
        }
        data['must_change_password'] = user.must_change_password
        data['permissions'] = sorted(get_effective_permissions(user))

        if user.shop:
            tax_payload = _get_shop_tax_payload(user.shop)
            sub_payload = _get_shop_subscription_payload(user.shop)
            # JSON-serialize datetime values cleanly in TokenObtainPair response
            if sub_payload.get('trial_ends_at'):
                sub_payload['trial_ends_at'] = sub_payload['trial_ends_at'].isoformat()
            if sub_payload.get('subscription_ends_at'):
                sub_payload['subscription_ends_at'] = sub_payload['subscription_ends_at'].isoformat()
            if sub_payload.get('discount_ends_at'):
                sub_payload['discount_ends_at'] = sub_payload['discount_ends_at'].isoformat()
            data['shop'] = {
                'id': user.shop.id,
                'public_id': str(user.shop.public_id),
                'name': user.shop.name,
                'address': user.shop.address,
                'phone': user.shop.phone,
                'is_active': user.shop.is_active,
                'enable_credit_module': user.shop.enable_credit_module,
                'enable_whatsapp_alerts': user.shop.enable_whatsapp_alerts,
                **sub_payload,
                **tax_payload,
                'features': {
                    'enable_credit_module': user.shop.enable_credit_module,
                    'enable_whatsapp_alerts': user.shop.enable_whatsapp_alerts,
                }
            }
        else:
            data['shop'] = None

        return data


class LoginResponseSerializer(serializers.Serializer):
    """
    OpenAPI schema serializer for POST /api/auth/login/ exposing typed permission enum.
    """
    access = serializers.CharField()
    refresh = serializers.CharField(required=False)
    user = serializers.DictField()
    shop = serializers.DictField(allow_null=True)
    must_change_password = serializers.BooleanField()
    permissions = serializers.ListField(
        child=serializers.ChoiceField(choices=sorted(ACTIVE_PERMISSIONS))
    )


class PlatformShopSerializer(serializers.ModelSerializer):
    """
    Platform SuperAdmin read-only serializer for monitoring all SaaS tenant shops.
    """
    owner_name = serializers.SerializerMethodField()
    owner_email = serializers.SerializerMethodField()
    days_remaining = serializers.SerializerMethodField()
    is_subscription_valid = serializers.SerializerMethodField()
    has_credit_module = serializers.BooleanField(source='enable_credit_module', read_only=True)
    require_pos_shift = serializers.SerializerMethodField()
    staff_count = serializers.IntegerField(read_only=True)
    invoice_count = serializers.IntegerField(read_only=True)
    applied_coupon = serializers.SerializerMethodField()

    class Meta:
        model = Shop
        fields = (
            'id',
            'public_id',
            'name',
            'phone',
            'is_active',
            'owner_name',
            'owner_email',
            'plan_tier',
            'billing_cycle',
            'requested_plan',
            'applied_coupon',
            'discount_percent',
            'discount_ends_at',
            'payment_reference',
            'subscription_status',
            'trial_ends_at',
            'subscription_ends_at',
            'days_remaining',
            'is_subscription_valid',
            'max_staff',
            'has_credit_module',
            'require_pos_shift',
            'staff_count',
            'invoice_count',
            'referral_code',
            'is_demo',
            'created_at',
        )
        read_only_fields = fields

    def get_applied_coupon(self, obj) -> str | None:
        return obj.applied_coupon.code if obj.applied_coupon else None

    def _get_owner(self, obj):
        prefetched = getattr(obj, 'owner_users', None)
        if prefetched is not None:
            return prefetched[0] if prefetched else None
        return obj.users.filter(role=User.Role.OWNER).order_by('id').first()

    def get_owner_name(self, obj) -> str:
        owner = self._get_owner(obj)
        if not owner:
            return ''
        full_name = f"{owner.first_name} {owner.last_name}".strip()
        return full_name or owner.username

    def get_owner_email(self, obj) -> str:
        owner = self._get_owner(obj)
        return owner.email if owner else ''

    def get_days_remaining(self, obj) -> int | None:
        return obj.days_remaining

    def get_days_until_expiry(self, obj) -> int | None:
        return obj.days_remaining

    def get_effective_subscription_status(self, obj) -> str:
        if not obj.is_subscription_valid and obj.subscription_status != Shop.SubscriptionStatus.SUSPENDED:
            return Shop.SubscriptionStatus.EXPIRED
        return obj.subscription_status

    def get_is_subscription_valid(self, obj) -> bool:
        return obj.is_subscription_valid

    def get_require_pos_shift(self, obj) -> bool:
        settings_obj = getattr(obj, 'settings', None)
        return bool(settings_obj.require_pos_shift) if settings_obj else False


class PlatformShopSubscriptionUpdateSerializer(serializers.Serializer):
    """
    Platform SuperAdmin payload for updating tenant SaaS subscription & feature flags.
    """
    plan_tier = serializers.ChoiceField(choices=Shop.PlanTier.choices, required=False)
    billing_cycle = serializers.ChoiceField(choices=Shop.BillingCycle.choices, required=False)
    subscription_status = serializers.ChoiceField(
        choices=Shop.SubscriptionStatus.choices,
        required=False,
    )
    trial_ends_at = serializers.DateTimeField(required=False, allow_null=True)
    subscription_ends_at = serializers.DateTimeField(required=False, allow_null=True)
    extend_trial_days = serializers.IntegerField(min_value=1, max_value=3650, required=False)
    extend_subscription_days = serializers.IntegerField(min_value=1, max_value=3650, required=False)
    max_staff = serializers.IntegerField(min_value=1, max_value=1000, required=False)
    has_credit_module = serializers.BooleanField(required=False)
    require_pos_shift = serializers.BooleanField(required=False)
    is_demo = serializers.BooleanField(required=False)
    clear_payment_request = serializers.BooleanField(required=False, default=False)


class SubmitSubscriptionPaymentSerializer(serializers.Serializer):
    """
    Payload for shop OWNERs to submit a bank transfer reference for plan activation.
    """
    requested_plan = serializers.ChoiceField(
        choices=[
            (c, label)
            for c, label in Shop.PlanTier.choices
            if c != Shop.PlanTier.TRIAL
        ],
        required=True,
    )
    billing_cycle = serializers.ChoiceField(
        choices=Shop.BillingCycle.choices,
        required=False,
        default=Shop.BillingCycle.MONTHLY,
    )
    payment_reference = serializers.CharField(max_length=100, required=True)
    coupon_code = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        default="",
    )

    def validate_payment_reference(self, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("Please enter a valid bank slip or transfer reference.")
        return cleaned


class PosDeviceSerializer(serializers.ModelSerializer):
    """
    Serializer for authorized Offline POS terminals (`PosDevice`).
    """
    registered_by_name = serializers.CharField(
        source='registered_by.username',
        read_only=True,
    )
    revoked_by_name = serializers.CharField(
        source='revoked_by.username',
        read_only=True,
        default=None,
    )

    class Meta:
        model = PosDevice
        fields = (
            'id',
            'public_id',
            'device_code',
            'client_device_uuid',
            'device_name',
            'registered_by',
            'registered_by_name',
            'is_active',
            'revoked_by',
            'revoked_by_name',
            'revoked_at',
            'offline_grant_expires_at',
            'last_seen_at',
            'last_sequence_number',
            'last_bill_hash',
            'broken_chain_count',
            'created_at',
        )
        read_only_fields = fields


class PosDeviceRegisterSerializer(serializers.Serializer):
    """
    Input serializer for POST /api/core/pos-devices/register/.
    """
    client_device_uuid = serializers.UUIDField(required=True)
    device_name = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
        default='Counter Terminal',
    )

    def validate_device_name(self, value: str) -> str:
        cleaned = (value or '').strip()
        return cleaned[:100] or 'Counter Terminal'


class UserLanguageSerializer(serializers.Serializer):
    """
    Input serializer for PATCH /api/auth/me/ to persist the signed-in user's UI language.
    """
    preferred_language = serializers.ChoiceField(choices=User.Language.choices, required=True)


class OnboardingApplySerializer(serializers.Serializer):
    """
    Input serializer for POST /api/core/onboarding/apply/ (OWNER only).
    """
    business_type = serializers.ChoiceField(choices=ShopSettings.BusinessType.choices, required=True)
    include_samples = serializers.BooleanField(required=False, default=False)
    apply_recommended_flags = serializers.BooleanField(required=False, default=True)
    mark_completed = serializers.BooleanField(required=False, default=True)

