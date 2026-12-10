from rest_framework import serializers

from core.models import User

from .models import Plan, Referral, SubscriptionInvoice, SubscriptionPayment


class PlanSerializer(serializers.ModelSerializer):
    class Meta:
        model = Plan
        fields = (
            'code',
            'name',
            'tagline',
            'monthly_price_lkr',
            'annual_price_lkr',
            'max_staff',
            'features_json',
            'is_trial',
            'is_active',
            'sort_order',
        )
        read_only_fields = fields


class BillingQuoteRequestSerializer(serializers.Serializer):
    plan_code = serializers.ChoiceField(
        choices=('STARTER', 'GROWTH', 'BUSINESS_PRO'),
        required=True,
    )
    billing_period = serializers.ChoiceField(
        choices=SubscriptionPayment.BillingPeriod.choices,
        required=False,
        default=SubscriptionPayment.BillingPeriod.MONTHLY,
    )
    coupon_code = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        default='',
    )


class SubscriptionPaymentCreateSerializer(serializers.Serializer):
    plan_code = serializers.ChoiceField(
        choices=('STARTER', 'GROWTH', 'BUSINESS_PRO'),
        required=True,
    )
    billing_period = serializers.ChoiceField(
        choices=SubscriptionPayment.BillingPeriod.choices,
        required=False,
        default=SubscriptionPayment.BillingPeriod.MONTHLY,
    )
    method = serializers.ChoiceField(
        choices=(
            SubscriptionPayment.Method.BANK_TRANSFER,
            SubscriptionPayment.Method.PAYHERE,
        ),
        required=False,
        default=SubscriptionPayment.Method.BANK_TRANSFER,
    )
    coupon_code = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        default='',
    )
    bank_reference = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
        default='',
    )
    slip_image = serializers.FileField(required=False, allow_null=True)


class SubscriptionPaymentUpdateSlipSerializer(serializers.Serializer):
    bank_reference = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
    )
    slip_image = serializers.FileField(required=False, allow_null=True)


class SubscriptionPaymentReviewSerializer(serializers.Serializer):
    review_note = serializers.CharField(
        max_length=500,
        required=False,
        allow_blank=True,
        default='',
    )


class SubscriptionPaymentSerializer(serializers.ModelSerializer):
    shop_public_id = serializers.UUIDField(source='shop.public_id', read_only=True)
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    shop_phone = serializers.CharField(source='shop.phone', read_only=True)
    owner_name = serializers.SerializerMethodField()
    plan_code = serializers.CharField(source='plan.code', read_only=True)
    plan_name = serializers.CharField(source='plan.name', read_only=True)
    submitted_by_name = serializers.SerializerMethodField()
    reviewed_by_name = serializers.SerializerMethodField()
    has_slip_image = serializers.SerializerMethodField()
    slip_image_url = serializers.SerializerMethodField()
    invoice_public_id = serializers.SerializerMethodField()
    invoice_number = serializers.SerializerMethodField()

    class Meta:
        model = SubscriptionPayment
        fields = (
            'public_id',
            'shop_public_id',
            'shop_name',
            'shop_phone',
            'owner_name',
            'plan_code',
            'plan_name',
            'billing_period',
            'subtotal_lkr',
            'discount_lkr',
            'amount_lkr',
            'method',
            'status',
            'reference_code',
            'bank_reference',
            'has_slip_image',
            'slip_image_url',
            'submitted_by_name',
            'reviewed_by_name',
            'reviewed_at',
            'review_note',
            'coupon_code',
            'period_start',
            'period_end',
            'provider_txn_id',
            'invoice_public_id',
            'invoice_number',
            'created_at',
        )
        read_only_fields = fields

    def get_owner_name(self, obj) -> str:
        owner = obj.shop.users.filter(role=User.Role.OWNER).order_by('id').first()
        if not owner:
            return ''
        return f"{owner.first_name} {owner.last_name}".strip() or owner.username

    def get_submitted_by_name(self, obj) -> str:
        if not obj.submitted_by:
            return ''
        return (
            f"{obj.submitted_by.first_name} {obj.submitted_by.last_name}".strip()
            or obj.submitted_by.username
        )

    def get_reviewed_by_name(self, obj) -> str:
        if not obj.reviewed_by:
            return ''
        return (
            f"{obj.reviewed_by.first_name} {obj.reviewed_by.last_name}".strip()
            or obj.reviewed_by.username
        )

    def get_has_slip_image(self, obj) -> bool:
        return bool(obj.slip_image)

    def get_slip_image_url(self, obj) -> str | None:
        if not obj.slip_image:
            return None
        return f"/api/billing/payments/{obj.public_id}/slip/"

    def get_invoice_public_id(self, obj) -> str | None:
        inv = getattr(obj, 'invoice', None)
        return str(inv.public_id) if inv else None

    def get_invoice_number(self, obj) -> str | None:
        inv = getattr(obj, 'invoice', None)
        return inv.invoice_number if inv else None


class SubscriptionInvoiceSerializer(serializers.ModelSerializer):
    shop_public_id = serializers.UUIDField(source='shop.public_id', read_only=True)
    payment_public_id = serializers.UUIDField(source='payment.public_id', read_only=True)
    pdf_url = serializers.SerializerMethodField()

    class Meta:
        model = SubscriptionInvoice
        fields = (
            'public_id',
            'invoice_number',
            'shop_public_id',
            'payment_public_id',
            'shop_name',
            'shop_address',
            'shop_phone',
            'plan_code',
            'plan_name',
            'billing_period',
            'period_start',
            'period_end',
            'subtotal_lkr',
            'discount_lkr',
            'total_lkr',
            'coupon_code',
            'payment_method',
            'reference_code',
            'issued_at',
            'pdf_url',
        )
        read_only_fields = fields

    def get_pdf_url(self, obj) -> str:
        return f"/api/billing/invoices/{obj.public_id}/receipt/"


class ReferralSerializer(serializers.ModelSerializer):
    referrer_shop_name = serializers.CharField(source='referrer_shop.name', read_only=True)
    referred_shop_name = serializers.CharField(source='referred_shop.name', read_only=True)

    class Meta:
        model = Referral
        fields = (
            'public_id',
            'referrer_shop_name',
            'referred_shop_name',
            'code',
            'status',
            'reward_days',
            'reward_applied_at',
            'is_flagged_abuse',
            'flagged_reason',
            'created_at',
        )
        read_only_fields = fields
