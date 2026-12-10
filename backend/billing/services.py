from __future__ import annotations

import calendar
import secrets
import uuid
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.db.models import Count, Exists, OuterRef, Q, Sum
from django.db.models.functions import TruncMonth
from django.utils import timezone
from rest_framework import serializers

from core.audit import log_audit_event
from core.models import PromoCoupon, Shop, ShopSettings, User

from .models import Plan, Referral, RenewalReminderLog, SubscriptionInvoice, SubscriptionPayment
from .providers import build_billing_whatsapp_url, get_bank_transfer_details

TWO_PLACES = Decimal('0.01')
ALLOWED_SLIP_EXTENSIONS = {'.png', '.jpg', '.jpeg', '.webp'}


def add_months(dt, months: int):
    """
    Adds exact calendar months cleanly (clamping end-of-month e.g. Jan 31 + 1m -> Feb 28/29).
    """
    month_index = dt.month - 1 + months
    year = dt.year + month_index // 12
    month = month_index % 12 + 1
    last_day = calendar.monthrange(year, month)[1]
    day = min(dt.day, last_day)
    return dt.replace(year=year, month=month, day=day)


def validate_slip_file(uploaded_file) -> str:
    """
    Validates uploaded payment slip size (<= 5 MB), extension, and binary magic bytes.
    Returns sanitized lowercase extension (e.g. '.jpg').
    """
    if not uploaded_file:
        return ''

    max_bytes = getattr(settings, 'MAX_UPLOAD_SLIP_BYTES', 5 * 1024 * 1024)
    size = getattr(uploaded_file, 'size', None)
    if size is not None:
        if size < 8:
            raise serializers.ValidationError({'slip_image': 'Uploaded slip file is empty or invalid.'})
        if size > max_bytes:
            raise serializers.ValidationError({
                'slip_image': f'Transfer slip must be smaller than {max_bytes // (1024 * 1024)} MB.'
            })

    ext = Path(getattr(uploaded_file, 'name', '')).suffix.lower()
    if ext not in ALLOWED_SLIP_EXTENSIONS:
        raise serializers.ValidationError({
            'slip_image': 'Only PNG, JPG, JPEG, or WEBP payment slips are allowed.'
        })

    pos = uploaded_file.tell() if hasattr(uploaded_file, 'tell') else 0
    try:
        if hasattr(uploaded_file, 'seek'):
            uploaded_file.seek(0)
        header = uploaded_file.read(16)
    finally:
        if hasattr(uploaded_file, 'seek'):
            uploaded_file.seek(pos)

    is_png = header.startswith(b'\x89PNG\r\n\x1a\n')
    is_jpeg = header.startswith(b'\xff\xd8\xff')
    is_webp = len(header) >= 12 and header[:4] == b'RIFF' and header[8:12] == b'WEBP'

    if not (is_png or is_jpeg or is_webp):
        raise serializers.ValidationError({
            'slip_image': 'File content does not match a valid PNG, JPEG, or WEBP image.'
        })

    # Normalize stored filename to a random UUID to strip untrusted path/filenames
    uploaded_file.name = f"{uuid.uuid4().hex}{ext}"
    return ext


def generate_payment_reference_code(shop: Shop) -> str:
    """
    Generates a unique, human-readable bank remark code scoped to a shop (e.g. ML-12-8F3K9A).
    """
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    for _ in range(20):
        suffix = ''.join(secrets.choice(alphabet) for _ in range(6))
        candidate = f"ML-{shop.id}-{suffix}"
        if not SubscriptionPayment.objects.filter(shop=shop, reference_code=candidate).exists():
            return candidate
    return f"ML-{shop.id}-{uuid.uuid4().hex[:6].upper()}"


def calculate_subscription_quote(
    *,
    plan: Plan,
    billing_period: str,
    shop: Shop | None = None,
    coupon_code: str = '',
    now=None,
) -> dict[str, Any]:
    """
    Server-side pricing and promo discount calculation from Plan DB records.
    Never trusts client-supplied amounts.
    """
    current_time = now or timezone.now()
    subtotal = plan.get_price_for_period(billing_period)
    discount_pct = 0
    resolved_coupon_code = ''

    cleaned_code = (coupon_code or '').strip().upper()
    if cleaned_code:
        # Check if shop already holds this coupon legitimately within duration
        if (
            shop
            and shop.applied_coupon
            and shop.applied_coupon.code.upper() == cleaned_code
            and shop.discount_percent > 0
            and (shop.discount_ends_at is None or shop.discount_ends_at > current_time)
        ):
            discount_pct = int(shop.discount_percent)
            resolved_coupon_code = shop.applied_coupon.code
        else:
            coupon = PromoCoupon.objects.filter(code__iexact=cleaned_code).first()
            if not coupon or not coupon.is_active:
                raise serializers.ValidationError({'coupon_code': 'Invalid or inactive promo code.'})
            if coupon.redeemed_count >= coupon.max_redemptions:
                raise serializers.ValidationError({
                    'coupon_code': 'All 50 Founders Launch Offer spots have been claimed.'
                })
            discount_pct = int(coupon.discount_percent)
            resolved_coupon_code = coupon.code
    elif (
        shop
        and shop.applied_coupon
        and shop.discount_percent > 0
        and (shop.discount_ends_at is None or shop.discount_ends_at > current_time)
    ):
        discount_pct = int(shop.discount_percent)
        resolved_coupon_code = shop.applied_coupon.code

    if discount_pct > 0 and subtotal > Decimal('0.00'):
        discount_lkr = (subtotal * Decimal(discount_pct) / Decimal('100')).quantize(
            TWO_PLACES, rounding=ROUND_HALF_UP
        )
    else:
        discount_lkr = Decimal('0.00')

    amount_lkr = max(Decimal('0.00'), subtotal - discount_lkr).quantize(
        TWO_PLACES, rounding=ROUND_HALF_UP
    )

    return {
        'subtotal_lkr': subtotal,
        'discount_percent': discount_pct,
        'discount_lkr': discount_lkr,
        'amount_lkr': amount_lkr,
        'coupon_code': resolved_coupon_code,
    }


def create_subscription_payment(
    *,
    shop: Shop,
    submitted_by: User,
    plan_code: str,
    billing_period: str = SubscriptionPayment.BillingPeriod.MONTHLY,
    method: str = SubscriptionPayment.Method.BANK_TRANSFER,
    coupon_code: str = '',
    bank_reference: str = '',
    slip_image=None,
) -> SubscriptionPayment:
    """
    Creates a PENDING SubscriptionPayment for `shop` with server-computed amount_lkr
    and unique reference_code. Never modifies shop status until approved/verified.
    """
    plan = Plan.objects.filter(code=plan_code, is_active=True, is_trial=False).first()
    if not plan:
        raise serializers.ValidationError({
            'plan_code': 'Selected subscription plan is not available.'
        })

    if slip_image is not None:
        validate_slip_file(slip_image)

    with transaction.atomic():
        locked_shop = Shop.objects.select_for_update().get(pk=shop.pk)
        quote = calculate_subscription_quote(
            plan=plan,
            billing_period=billing_period,
            shop=locked_shop,
            coupon_code=coupon_code,
        )
        ref_code = generate_payment_reference_code(locked_shop)

        payment = SubscriptionPayment.objects.create(
            shop=locked_shop,
            plan=plan,
            billing_period=billing_period,
            subtotal_lkr=quote['subtotal_lkr'],
            discount_lkr=quote['discount_lkr'],
            amount_lkr=quote['amount_lkr'],
            method=method,
            status=SubscriptionPayment.Status.PENDING,
            reference_code=ref_code,
            bank_reference=(bank_reference or '').strip()[:100],
            slip_image=slip_image,
            submitted_by=submitted_by,
            coupon_code=quote['coupon_code'],
        )

        # Keep Shop.requested_plan synced for visibility in Platform Admin directory
        locked_shop.requested_plan = plan.code
        locked_shop.billing_cycle = billing_period
        if payment.bank_reference:
            locked_shop.payment_reference = payment.bank_reference
        else:
            locked_shop.payment_reference = payment.reference_code
        locked_shop.save(update_fields=['requested_plan', 'billing_cycle', 'payment_reference', 'updated_at'])

        log_audit_event(
            action='SUBSCRIPTION_PAYMENT_CREATED',
            target_model='SubscriptionPayment',
            target_id=str(payment.public_id),
            shop=locked_shop,
            actor=submitted_by,
            actor_username=submitted_by.username,
            after_state={
                'reference_code': payment.reference_code,
                'plan_code': plan.code,
                'billing_period': payment.billing_period,
                'amount_lkr': str(payment.amount_lkr),
                'method': payment.method,
                'coupon_code': payment.coupon_code,
            },
        )

    return payment


def _next_invoice_number() -> str:
    """
    Generates next sequential SUB-000001 invoice number under active row/table lock.
    """
    latest = SubscriptionInvoice.objects.select_for_update().order_by('-id').first()
    if not latest:
        return 'SUB-000001'
    try:
        seq = int(latest.invoice_number.split('-')[-1])
    except (ValueError, IndexError):
        seq = latest.id
    return f"SUB-{seq + 1:06d}"


def _extend_shop_for_referral_reward(shop: Shop, reward_days: int, now) -> None:
    """
    Adds `reward_days` (+30d) cleanly to a locked Shop based on its current status.
    """
    if shop.subscription_status == Shop.SubscriptionStatus.ACTIVE:
        base = shop.subscription_ends_at if shop.subscription_ends_at and shop.subscription_ends_at > now else now
        shop.subscription_ends_at = base + timedelta(days=reward_days)
        shop.is_active = True
        shop.save(update_fields=['subscription_ends_at', 'is_active', 'updated_at'])
    elif shop.subscription_status == Shop.SubscriptionStatus.TRIAL:
        base = shop.trial_ends_at if shop.trial_ends_at and shop.trial_ends_at > now else now
        shop.trial_ends_at = base + timedelta(days=reward_days)
        shop.is_active = True
        shop.save(update_fields=['trial_ends_at', 'is_active', 'updated_at'])
    else:
        shop.subscription_status = Shop.SubscriptionStatus.ACTIVE
        shop.is_active = True
        shop.subscription_ends_at = now + timedelta(days=reward_days)
        shop.save(update_fields=['subscription_status', 'subscription_ends_at', 'is_active', 'updated_at'])


def approve_subscription_payment(
    *,
    payment_id,
    actor: User | None = None,
    review_note: str = '',
    provider_txn_id: str | None = None,
) -> tuple[SubscriptionPayment, SubscriptionInvoice, bool]:
    """
    Atomically approves a SubscriptionPayment:
    - Idempotent: re-approving an already APPROVED payment is a safe no-op.
    - Extends subscription_ends_at from current end date if active, else from now.
    - Reactivates EXPIRED shops, updates max_staff & feature flags from Plan.
    - Atomically redeems promo coupon without double redemption.
    - Grants Referral reward (+30 days to BOTH referrer and referred shop) once
      upon the referred shop's first real approved paid payment.
    - Creates immutable SubscriptionInvoice (SUB-XXXXXX) and writes AuditLog.
    """
    now = timezone.now()

    with transaction.atomic():
        if isinstance(payment_id, SubscriptionPayment):
            payment = SubscriptionPayment.objects.select_for_update().select_related(
                'plan', 'shop'
            ).get(pk=payment_id.pk)
        else:
            payment = SubscriptionPayment.objects.select_for_update().select_related(
                'plan', 'shop'
            ).get(public_id=payment_id)

        # Idempotent short-circuit for already approved payments
        if payment.status == SubscriptionPayment.Status.APPROVED:
            existing_inv = SubscriptionInvoice.objects.filter(payment=payment).first()
            return payment, existing_inv, False

        if payment.status in (
            SubscriptionPayment.Status.REJECTED,
            SubscriptionPayment.Status.REFUNDED,
        ):
            raise serializers.ValidationError({
                'detail': f"Cannot approve payment in '{payment.status}' status."
            })

        # Determine referral relation before locking shops so both shops lock in deterministic PK order
        referral_meta = Referral.objects.filter(referred_shop_id=payment.shop_id).values(
            'id', 'referrer_shop_id', 'status'
        ).first()

        shop_ids_to_lock = {payment.shop_id}
        if referral_meta and referral_meta['status'] != Referral.Status.REWARDED:
            shop_ids_to_lock.add(referral_meta['referrer_shop_id'])

        locked_shops = {
            s.pk: s
            for s in Shop.objects.select_for_update()
            .filter(pk__in=sorted(shop_ids_to_lock))
            .order_by('pk')
        }
        shop = locked_shops[payment.shop_id]
        settings_obj, _ = ShopSettings.objects.select_for_update().get_or_create(shop=shop)

        before_state = {
            'plan_tier': shop.plan_tier,
            'subscription_status': shop.subscription_status,
            'subscription_ends_at': shop.subscription_ends_at.isoformat() if shop.subscription_ends_at else None,
        }

        # Calculate coverage dates (extend from current end date if still ACTIVE and unexpired)
        if (
            shop.subscription_status == Shop.SubscriptionStatus.ACTIVE
            and shop.subscription_ends_at
            and shop.subscription_ends_at > now
        ):
            period_start = shop.subscription_ends_at
        else:
            period_start = now

        months_to_add = 12 if payment.billing_period == SubscriptionPayment.BillingPeriod.ANNUAL else 1
        period_end = add_months(period_start, months_to_add)

        # Coupon redemption (prevent double redemption if shop already claimed same coupon)
        if payment.coupon_code:
            already_applied = (
                shop.applied_coupon_id is not None
                and shop.applied_coupon
                and shop.applied_coupon.code.upper() == payment.coupon_code.upper()
            )
            if not already_applied:
                coupon = PromoCoupon.objects.select_for_update().filter(
                    code__iexact=payment.coupon_code
                ).first()
                if not coupon or not coupon.is_active:
                    raise serializers.ValidationError({
                        'coupon_code': 'Applied promo coupon is no longer active.'
                    })
                if coupon.redeemed_count >= coupon.max_redemptions:
                    raise serializers.ValidationError({
                        'coupon_code': 'Promo coupon redemption cap has already been reached.'
                    })
                coupon.redeemed_count += 1
                coupon.save(update_fields=['redeemed_count'])
                shop.applied_coupon = coupon
                shop.discount_percent = coupon.discount_percent
                shop.discount_ends_at = now + timedelta(days=coupon.duration_months * 30)

        # Apply plan tier, expiry, staff quota & module feature flags
        plan = payment.plan
        flags = (plan.features_json or {}).get('flags', {})

        shop.plan_tier = plan.code
        shop.billing_cycle = payment.billing_period
        shop.subscription_status = Shop.SubscriptionStatus.ACTIVE
        shop.is_active = True
        shop.subscription_ends_at = period_end
        shop.max_staff = plan.max_staff
        shop.requested_plan = ''
        shop.payment_reference = ''

        if 'enable_credit_module' in flags:
            shop.enable_credit_module = bool(flags['enable_credit_module'])
        if 'enable_whatsapp_alerts' in flags:
            shop.enable_whatsapp_alerts = bool(flags['enable_whatsapp_alerts'])

        shop.save()

        settings_updates: list[str] = []
        if flags.get('offline_mode_enabled') and not settings_obj.offline_mode_enabled:
            settings_obj.offline_mode_enabled = True
            settings_updates.append('offline_mode_enabled')
        if flags.get('whatsapp_supplier_alerts_enabled') and not settings_obj.whatsapp_supplier_alerts_enabled:
            settings_obj.whatsapp_supplier_alerts_enabled = True
            settings_updates.append('whatsapp_supplier_alerts_enabled')
        if settings_updates:
            settings_updates.append('updated_at')
            settings_obj.save(update_fields=settings_updates)

        # Finalize payment record
        payment.status = SubscriptionPayment.Status.APPROVED
        payment.reviewed_by = actor
        payment.reviewed_at = now
        if review_note:
            payment.review_note = review_note
        payment.period_start = period_start
        payment.period_end = period_end
        if provider_txn_id:
            payment.provider_txn_id = provider_txn_id
        payment.save()

        # Issue sequential immutable SubscriptionInvoice
        invoice_number = _next_invoice_number()
        invoice = SubscriptionInvoice.objects.create(
            invoice_number=invoice_number,
            payment=payment,
            shop=shop,
            shop_name=shop.name,
            shop_address=shop.address or '',
            shop_phone=shop.phone or '',
            plan_code=plan.code,
            plan_name=plan.name,
            billing_period=payment.billing_period,
            period_start=period_start,
            period_end=period_end,
            subtotal_lkr=payment.subtotal_lkr,
            discount_lkr=payment.discount_lkr,
            total_lkr=payment.amount_lkr,
            coupon_code=payment.coupon_code,
            payment_method=payment.method,
            reference_code=payment.reference_code,
        )

        # Grant Referral Reward ONLY on first real APPROVED paid payment
        if (
            referral_meta
            and referral_meta['status'] != Referral.Status.REWARDED
            and payment.amount_lkr > Decimal('0.00')
            and not plan.is_trial
            and payment.method != SubscriptionPayment.Method.COMPLIMENTARY
        ):
            referral = Referral.objects.select_for_update().get(pk=referral_meta['id'])
            if referral.status != Referral.Status.REWARDED:
                reward_days = referral.reward_days or 30
                referrer_shop = locked_shops[referral.referrer_shop_id]
                _extend_shop_for_referral_reward(shop, reward_days, now)
                _extend_shop_for_referral_reward(referrer_shop, reward_days, now)

                referral.status = Referral.Status.REWARDED
                referral.reward_applied_at = now
                referral.save(update_fields=['status', 'reward_applied_at'])

                log_audit_event(
                    action='REFERRAL_REWARD_APPLIED',
                    target_model='Referral',
                    target_id=str(referral.public_id),
                    shop=referrer_shop,
                    actor=actor,
                    actor_username=actor.username if actor else 'System',
                    after_state={
                        'reward_days': reward_days,
                        'referred_shop': str(shop.public_id),
                        'referrer_shop': str(referrer_shop.public_id),
                    },
                )

        log_audit_event(
            action='SUBSCRIPTION_PAYMENT_APPROVED',
            target_model='SubscriptionPayment',
            target_id=str(payment.public_id),
            shop=shop,
            actor=actor,
            actor_username=actor.username if actor else 'Webhook',
            before_state=before_state,
            after_state={
                'payment_reference': payment.reference_code,
                'invoice_number': invoice.invoice_number,
                'plan_tier': shop.plan_tier,
                'subscription_status': shop.subscription_status,
                'subscription_ends_at': shop.subscription_ends_at.isoformat() if shop.subscription_ends_at else None,
            },
        )

        return payment, invoice, True


def reject_subscription_payment(
    *,
    payment_id,
    actor: User,
    review_note: str = '',
) -> SubscriptionPayment:
    """
    Rejects a PENDING SubscriptionPayment atomically and records an AuditLog entry.
    """
    now = timezone.now()
    with transaction.atomic():
        payment = SubscriptionPayment.objects.select_for_update().select_related('shop').get(
            public_id=payment_id
        )
        if payment.status == SubscriptionPayment.Status.APPROVED:
            raise serializers.ValidationError({'detail': 'Approved payments cannot be rejected.'})
        if payment.status == SubscriptionPayment.Status.REJECTED:
            return payment

        shop = Shop.objects.select_for_update().get(pk=payment.shop_id)
        payment.status = SubscriptionPayment.Status.REJECTED
        payment.reviewed_by = actor
        payment.reviewed_at = now
        payment.review_note = (review_note or '').strip()
        payment.save(update_fields=['status', 'reviewed_by', 'reviewed_at', 'review_note', 'updated_at'])

        if shop.payment_reference in (payment.reference_code, payment.bank_reference):
            shop.requested_plan = ''
            shop.payment_reference = ''
            shop.save(update_fields=['requested_plan', 'payment_reference', 'updated_at'])

        log_audit_event(
            action='SUBSCRIPTION_PAYMENT_REJECTED',
            target_model='SubscriptionPayment',
            target_id=str(payment.public_id),
            shop=shop,
            actor=actor,
            actor_username=actor.username,
            after_state={
                'reference_code': payment.reference_code,
                'review_note': payment.review_note,
            },
        )
        return payment


def attach_referral_on_registration(*, referred_shop: Shop, owner_user: User, referral_code: str) -> Referral | None:
    """
    Validates and links a shop referral during signup.
    Flags suspicious same-phone / same-owner patterns for SuperAdmin review.
    Does NOT apply reward days yet (rewards only trigger on first APPROVED paid payment).
    """
    cleaned = (referral_code or '').strip().upper()
    if not cleaned:
        return None

    referrer_shop = Shop.objects.filter(referral_code__iexact=cleaned, is_active=True).first()
    if not referrer_shop:
        raise serializers.ValidationError({'referral_code': 'Invalid referral code.'})

    if referrer_shop.pk == referred_shop.pk:
        raise serializers.ValidationError({'referral_code': 'A shop cannot refer itself.'})

    # Abuse / self-dealing heuristics (same normalized phone or same owner email)
    flagged_reasons: list[str] = []
    norm_new_phone = ''.join(ch for ch in (referred_shop.phone or '') if ch.isdigit())[-9:]
    norm_ref_phone = ''.join(ch for ch in (referrer_shop.phone or '') if ch.isdigit())[-9:]
    if norm_new_phone and norm_ref_phone and norm_new_phone == norm_ref_phone:
        flagged_reasons.append('Matching shop phone number with referrer')

    owner_email = (owner_user.email or '').strip().lower()
    if owner_email:
        if referrer_shop.users.filter(role=User.Role.OWNER, email__iexact=owner_email).exists():
            flagged_reasons.append('Matching owner email with referrer')

    try:
        referral = Referral(
            referrer_shop=referrer_shop,
            referred_shop=referred_shop,
            code=referrer_shop.referral_code or cleaned,
            status=Referral.Status.PENDING,
            reward_days=30,
            is_flagged_abuse=bool(flagged_reasons),
            flagged_reason='; '.join(flagged_reasons),
        )
        referral.full_clean()
        referral.save()
        return referral
    except (DjangoValidationError, IntegrityError) as exc:
        raise serializers.ValidationError({'referral_code': 'Unable to link referral code.'}) from exc


def get_platform_revenue_metrics(now=None) -> dict[str, Any]:
    """
    Computes SuperAdmin SaaS revenue & growth KPIs via SQL aggregates (excluding demo shops):
    - MRR / ARR estimate
    - Active paid, free trial, expired counts
    - Trial-to-paid conversion rate (30d and 90d cohorts)
    - 30-day churn & churn rate
    - 12-month approved revenue breakdown
    - FOUNDER50 utilization & flagged referral count
    """
    current_time = now or timezone.now()
    plans_by_code = {p.code: p for p in Plan.objects.all()}

    non_demo_shops = Shop.objects.filter(is_demo=False)
    active_paid_qs = non_demo_shops.filter(
        is_active=True,
        subscription_status=Shop.SubscriptionStatus.ACTIVE,
    ).filter(Q(subscription_ends_at__isnull=True) | Q(subscription_ends_at__gt=current_time))

    active_paid_rows = list(
        active_paid_qs.values('plan_tier', 'billing_cycle', 'discount_percent', 'discount_ends_at')
    )
    mrr_lkr = Decimal('0.00')
    for row in active_paid_rows:
        plan = plans_by_code.get(row['plan_tier'])
        if not plan or plan.is_trial:
            continue
        if row['billing_cycle'] == Shop.BillingCycle.ANNUAL:
            base_monthly = (plan.get_price_for_period('ANNUAL') / Decimal('12')).quantize(
                TWO_PLACES, rounding=ROUND_HALF_UP
            )
        else:
            base_monthly = plan.get_price_for_period('MONTHLY')

        discount_pct = int(row['discount_percent'] or 0)
        discount_active = discount_pct > 0 and (
            row['discount_ends_at'] is None or row['discount_ends_at'] > current_time
        )
        if discount_active:
            net_monthly = (base_monthly * (Decimal('100') - Decimal(discount_pct)) / Decimal('100')).quantize(
                TWO_PLACES, rounding=ROUND_HALF_UP
            )
        else:
            net_monthly = base_monthly
        mrr_lkr += net_monthly

    arr_estimate_lkr = (mrr_lkr * Decimal('12')).quantize(TWO_PLACES, rounding=ROUND_HALF_UP)

    trial_shops = non_demo_shops.filter(
        is_active=True,
        subscription_status=Shop.SubscriptionStatus.TRIAL,
    ).filter(Q(trial_ends_at__isnull=True) | Q(trial_ends_at__gt=current_time)).count()

    active_paid_count = len(active_paid_rows)
    total_shops = non_demo_shops.count()
    expired_shops = max(0, total_shops - active_paid_count - trial_shops)

    # Conversion rate over 30d & 90d cohorts (via Exists subquery -> no per-shop Python loop)
    paid_payment_exists = SubscriptionPayment.objects.filter(
        shop_id=OuterRef('pk'),
        status=SubscriptionPayment.Status.APPROVED,
        amount_lkr__gt=Decimal('0.00'),
    )

    def _cohort_conversion(days: int) -> float:
        since = current_time - timedelta(days=days)
        stats = (
            non_demo_shops.filter(created_at__gte=since)
            .annotate(converted=Exists(paid_payment_exists))
            .aggregate(
                total=Count('id'),
                converted_count=Count('id', filter=Q(converted=True)),
            )
        )
        cohort_total = stats['total'] or 0
        if cohort_total == 0:
            return 0.0
        return round((stats['converted_count'] / cohort_total) * 100.0, 1)

    conversion_rate_30d_pct = _cohort_conversion(30)
    conversion_rate_90d_pct = _cohort_conversion(90)

    # Churned paid shops (had an approved paid payment, now expired/suspended or past subscription_ends_at)
    since_30d = current_time - timedelta(days=30)
    ever_paid_qs = non_demo_shops.annotate(has_paid=Exists(paid_payment_exists)).filter(has_paid=True)
    ever_paid_count = ever_paid_qs.count()
    churned_total = ever_paid_qs.filter(
        Q(is_active=False)
        | Q(subscription_status__in=[Shop.SubscriptionStatus.EXPIRED, Shop.SubscriptionStatus.SUSPENDED])
        | Q(subscription_ends_at__lte=current_time)
    ).count()
    churned_30d = ever_paid_qs.filter(
        subscription_ends_at__gte=since_30d,
        subscription_ends_at__lte=current_time,
    ).filter(~Q(subscription_status=Shop.SubscriptionStatus.ACTIVE) | Q(subscription_ends_at__lte=current_time)).count()

    churn_denom = active_paid_count + churned_30d
    churn_rate_pct = round((churned_30d / churn_denom) * 100.0, 1) if churn_denom > 0 else 0.0

    # Revenue by month for last 12 months
    twelve_months_ago = add_months(current_time.replace(day=1, hour=0, minute=0, second=0, microsecond=0), -11)
    monthly_qs = (
        SubscriptionPayment.objects.filter(
            status=SubscriptionPayment.Status.APPROVED,
            shop__is_demo=False,
            created_at__gte=twelve_months_ago,
        )
        .annotate(month=TruncMonth('created_at'))
        .values('month')
        .annotate(
            revenue_lkr=Sum('amount_lkr'),
            payment_count=Count('id'),
        )
        .order_by('month')
    )
    revenue_by_month = [
        {
            'month': row['month'].strftime('%Y-%m') if row['month'] else '',
            'label': row['month'].strftime('%b %Y') if row['month'] else '',
            'revenue_lkr': f"{(row['revenue_lkr'] or Decimal('0.00')):.2f}",
            'payment_count': row['payment_count'],
        }
        for row in monthly_qs
    ]

    total_collected = (
        SubscriptionPayment.objects.filter(
            status=SubscriptionPayment.Status.APPROVED,
            shop__is_demo=False,
        ).aggregate(total=Sum('amount_lkr'))['total']
        or Decimal('0.00')
    )

    founder_coupon = PromoCoupon.objects.filter(code='FOUNDER50').first()
    pending_payments_count = SubscriptionPayment.objects.filter(
        status=SubscriptionPayment.Status.PENDING
    ).count()
    referral_agg = Referral.objects.aggregate(
        total=Count('id'),
        rewarded=Count('id', filter=Q(status=Referral.Status.REWARDED)),
        flagged=Count('id', filter=Q(is_flagged_abuse=True)),
    )

    return {
        'mrr_lkr': f"{mrr_lkr:.2f}",
        'arr_estimate_lkr': f"{arr_estimate_lkr:.2f}",
        'total_revenue_lkr': f"{total_collected:.2f}",
        'total_shops': total_shops,
        'active_paid_shops': active_paid_count,
        'trial_shops': trial_shops,
        'expired_shops': expired_shops,
        'ever_paid_shops': ever_paid_count,
        'conversion_rate_30d_pct': conversion_rate_30d_pct,
        'conversion_rate_90d_pct': conversion_rate_90d_pct,
        'churn_count_30d': churned_30d,
        'churn_total_count': churned_total,
        'churn_rate_pct': churn_rate_pct,
        'pending_payments_count': pending_payments_count,
        'founder50_redeemed': founder_coupon.redeemed_count if founder_coupon else 0,
        'founder50_max': founder_coupon.max_redemptions if founder_coupon else 50,
        'referral_total': referral_agg['total'] or 0,
        'referral_rewarded': referral_agg['rewarded'] or 0,
        'referral_flagged_count': referral_agg['flagged'] or 0,
        'revenue_by_month': revenue_by_month,
        'bank_details': get_bank_transfer_details(),
    }


def record_renewal_reminder_if_due(*, shop: Shop, kind: str, target_date, now=None) -> list[RenewalReminderLog]:
    """
    Creates idempotent D7/D3/D1/EXPIRED reminder log entries (WhatsApp link + Email notice)
    for a shop if not already logged for that expiry boundary date.
    """
    current_time = now or timezone.now()
    period_key = target_date.strftime('%Y-%m-%d') if target_date else current_time.strftime('%Y-%m-%d')
    created_logs: list[RenewalReminderLog] = []

    base_url = getattr(settings, 'PLATFORM_BASE_URL', 'https://app.modulrlabs.com').rstrip('/')
    renew_url = f"{base_url}/settings?tab=billing"
    bank = get_bank_transfer_details()

    if kind == RenewalReminderLog.Kind.EXPIRED:
        msg_en = (
            f"Hi {shop.name}, your Modulr ERP subscription has expired and your shop is now in "
            f"read-only mode (all sales & stock data remain safe). Renew now: {renew_url} | "
            f"Support: {bank['whatsapp_display']}"
        )
    else:
        days_word = {'D7': '7 days', 'D3': '3 days', 'D1': '1 day'}.get(kind, 'soon')
        msg_en = (
            f"Reminder for {shop.name}: Your Modulr ERP plan expires in {days_word} ({period_key}). "
            f"Renew effortlessly via Bank Transfer to keep billing uninterrupted: {renew_url}"
        )

    owner = shop.users.filter(role=User.Role.OWNER, is_active=True).order_by('id').first()
    wa_url = build_billing_whatsapp_url(msg_en)

    # 1. WhatsApp Deep-Link Log
    wa_log, wa_created = RenewalReminderLog.objects.get_or_create(
        shop=shop,
        kind=kind,
        channel=RenewalReminderLog.Channel.WHATSAPP_LINK,
        period_key=period_key,
        defaults={
            'recipient': shop.phone or '',
            'message_preview': msg_en,
            'whatsapp_url': wa_url,
        },
    )
    if wa_created:
        created_logs.append(wa_log)

    # 2. Email Log (dispatched via configured Django mail backend if owner has an email)
    if owner and owner.email:
        email_log, email_created = RenewalReminderLog.objects.get_or_create(
            shop=shop,
            kind=kind,
            channel=RenewalReminderLog.Channel.EMAIL,
            period_key=period_key,
            defaults={
                'recipient': owner.email,
                'message_preview': msg_en,
                'whatsapp_url': '',
            },
        )
        if email_created:
            from django.core.mail import send_mail

            send_mail(
                subject=f"[Modulr ERP] Subscription Reminder for {shop.name}",
                message=msg_en,
                from_email=getattr(settings, 'DEFAULT_FROM_EMAIL', 'noreply@modulrlabs.com'),
                recipient_list=[owner.email],
                fail_silently=True,
            )
            created_logs.append(email_log)

    return created_logs
