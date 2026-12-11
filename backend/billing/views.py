from __future__ import annotations

from dataclasses import asdict
from decimal import Decimal
from pathlib import Path

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_exempt
from drf_spectacular.utils import extend_schema
from rest_framework import permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from core.audit import log_audit_event
from core.models import User
from core.permissions import EnforcePasswordChange, IsPlatformSuperAdmin, IsShopOwner

from .models import Plan, Referral, RenewalReminderLog, SubscriptionInvoice, SubscriptionPayment
from .providers import (
    PayHereProvider,
    build_billing_whatsapp_url,
    get_bank_transfer_details,
    get_bank_transfer_public_payload,
    get_payment_provider,
    is_bank_details_configured,
)
from .receipts import generate_subscription_invoice_pdf
from .serializers import (
    BillingQuoteRequestSerializer,
    PlanSerializer,
    ReferralSerializer,
    SubscriptionInvoiceSerializer,
    SubscriptionPaymentCreateSerializer,
    SubscriptionPaymentReviewSerializer,
    SubscriptionPaymentSerializer,
    SubscriptionPaymentUpdateSlipSerializer,
)
from .services import (
    approve_subscription_payment,
    calculate_subscription_quote,
    create_subscription_payment,
    get_platform_revenue_metrics,
    reject_subscription_payment,
    validate_slip_file,
)


class IsOwnerOrPlatformSuperAdmin(permissions.BasePermission):
    """
    Grants access to a shop OWNER for their own tenant's billing resources, or
    a Platform SuperAdmin (`is_superuser=True`).
    """

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if user.is_superuser:
            return True
        return bool(getattr(user, 'shop_id', None) and user.role == User.Role.OWNER)


def _get_owner_shop(request):
    shop = getattr(request.user, 'shop', None)
    if not shop or not shop.is_active:
        raise PermissionDenied("Active shop membership required.")
    return shop


class BillingPlansView(APIView):
    """
    Publicly readable plan catalog & payment provider configuration (`GET /api/billing/plans/`).
    """

    permission_classes = [permissions.AllowAny]

    @extend_schema(responses={200: dict}, summary="List SaaS subscription plans and bank transfer config")
    def get(self, request, *args, **kwargs):
        plans = Plan.objects.filter(is_active=True).order_by('sort_order', 'id')
        details = get_bank_transfer_details()
        return Response(
            {
                'plans': PlanSerializer(plans, many=True).data,
                'configured': is_bank_details_configured(details),
                'bank_details': details,
                'payhere_enabled': PayHereProvider().is_enabled,
            },
            status=status.HTTP_200_OK,
        )


class BankDetailsView(APIView):
    """
    Publicly readable single source of truth for settlement bank details
    (`GET /api/billing/bank-details/`). Returns `"configured": false` when env vars
    are missing or still using placeholder defaults.
    """

    permission_classes = [permissions.AllowAny]

    @extend_schema(responses={200: dict}, summary="Get configured bank transfer details")
    def get(self, request, *args, **kwargs):
        return Response(get_bank_transfer_public_payload(), status=status.HTTP_200_OK)


class BillingQuoteView(APIView):
    """
    Server-side pricing preview for a shop OWNER (`POST /api/billing/quote/`).
    Exempt from HasActiveSubscription so expired owners can inspect renewal totals.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwner]

    @extend_schema(
        request=BillingQuoteRequestSerializer,
        responses={200: dict},
        summary="Calculate server-side subscription quote with coupon validation",
    )
    def post(self, request, *args, **kwargs):
        shop = _get_owner_shop(request)
        serializer = BillingQuoteRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        plan = Plan.objects.filter(code=data['plan_code'], is_active=True, is_trial=False).first()
        if not plan:
            raise ValidationError({'plan_code': 'Selected subscription plan is not available.'})

        quote = calculate_subscription_quote(
            plan=plan,
            billing_period=data.get('billing_period', SubscriptionPayment.BillingPeriod.MONTHLY),
            shop=shop,
            coupon_code=data.get('coupon_code', ''),
        )
        return Response(
            {
                'plan': PlanSerializer(plan).data,
                'billing_period': data.get('billing_period', SubscriptionPayment.BillingPeriod.MONTHLY),
                'subtotal_lkr': f"{quote['subtotal_lkr']:.2f}",
                'discount_percent': quote['discount_percent'],
                'discount_lkr': f"{quote['discount_lkr']:.2f}",
                'amount_lkr': f"{quote['amount_lkr']:.2f}",
                'coupon_code': quote['coupon_code'],
            },
            status=status.HTTP_200_OK,
        )


class OwnerPaymentListCreateView(APIView):
    """
    GET /api/billing/payments/ — List caller's own shop subscription payments.
    POST /api/billing/payments/ — Create a new PENDING payment & checkout payload.
    Note: Deliberately accessible even when `shop.is_subscription_valid` is False
    so expired shops can submit renewals and unlock their account.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwner]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    @extend_schema(responses={200: SubscriptionPaymentSerializer(many=True)}, summary="List shop subscription payments")
    def get(self, request, *args, **kwargs):
        shop = _get_owner_shop(request)
        qs = (
            SubscriptionPayment.objects.filter(shop=shop)
            .select_related('shop', 'plan', 'submitted_by', 'reviewed_by', 'invoice')
            .order_by('-created_at', '-id')
        )
        return Response({'results': SubscriptionPaymentSerializer(qs, many=True).data}, status=status.HTTP_200_OK)

    @extend_schema(
        request=SubscriptionPaymentCreateSerializer,
        responses={201: dict},
        summary="Create pending subscription payment and return checkout instructions",
    )
    def post(self, request, *args, **kwargs):
        shop = _get_owner_shop(request)
        serializer = SubscriptionPaymentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        method = data.get('method', SubscriptionPayment.Method.BANK_TRANSFER)
        if method == SubscriptionPayment.Method.PAYHERE and not PayHereProvider().is_enabled:
            raise ValidationError({
                'method': 'Online PayHere checkout is not currently enabled. Please use Bank Transfer.'
            })

        payment = create_subscription_payment(
            shop=shop,
            submitted_by=request.user,
            plan_code=data['plan_code'],
            billing_period=data.get('billing_period', SubscriptionPayment.BillingPeriod.MONTHLY),
            method=method,
            coupon_code=data.get('coupon_code', ''),
            bank_reference=data.get('bank_reference', ''),
            slip_image=data.get('slip_image'),
        )

        base_url = getattr(settings, 'PLATFORM_BASE_URL', 'https://app.modulrlabs.com').rstrip('/')
        notify_url = request.build_absolute_uri('/api/billing/webhooks/payhere/')
        checkout = get_payment_provider(payment.method).create_checkout(
            payment=payment,
            shop=shop,
            owner_user=request.user,
            notify_url=notify_url,
            return_url=f"{base_url}/settings?tab=billing&payment=success",
            cancel_url=f"{base_url}/settings?tab=billing&payment=cancelled",
        )
        checkout_dict = asdict(checkout)
        checkout_dict['amount_lkr'] = f"{checkout.amount_lkr:.2f}"

        refreshed = SubscriptionPayment.objects.select_related(
            'shop', 'plan', 'submitted_by', 'reviewed_by'
        ).get(pk=payment.pk)

        return Response(
            {
                'payment': SubscriptionPaymentSerializer(refreshed).data,
                'checkout': checkout_dict,
            },
            status=status.HTTP_201_CREATED,
        )


class OwnerPaymentDetailView(APIView):
    """
    GET/PATCH /api/billing/payments/<uuid:public_id>/
    Allows a shop OWNER to inspect their own payment or attach bank_reference / slip_image while PENDING.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwner]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def _get_payment(self, request, public_id):
        shop = _get_owner_shop(request)
        return get_object_or_404(
            SubscriptionPayment.objects.select_related(
                'shop', 'plan', 'submitted_by', 'reviewed_by', 'invoice'
            ),
            public_id=public_id,
            shop=shop,
        )

    @extend_schema(responses={200: SubscriptionPaymentSerializer}, summary="Get own shop subscription payment")
    def get(self, request, public_id, *args, **kwargs):
        payment = self._get_payment(request, public_id)
        return Response(SubscriptionPaymentSerializer(payment).data, status=status.HTTP_200_OK)

    @extend_schema(
        request=SubscriptionPaymentUpdateSlipSerializer,
        responses={200: SubscriptionPaymentSerializer},
        summary="Attach or update transfer slip & bank reference on a PENDING payment",
    )
    def patch(self, request, public_id, *args, **kwargs):
        serializer = SubscriptionPaymentUpdateSlipSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        shop = _get_owner_shop(request)
        with transaction.atomic():
            payment = get_object_or_404(
                SubscriptionPayment.objects.select_for_update(),
                public_id=public_id,
                shop=shop,
            )
            if payment.status != SubscriptionPayment.Status.PENDING:
                raise ValidationError({'detail': 'Only PENDING payments can be updated.'})

            update_fields = ['updated_at']
            if 'bank_reference' in data:
                payment.bank_reference = (data['bank_reference'] or '').strip()[:100]
                update_fields.append('bank_reference')
                if payment.bank_reference:
                    shop.payment_reference = payment.bank_reference
                    shop.save(update_fields=['payment_reference', 'updated_at'])

            if 'slip_image' in data and data['slip_image'] is not None:
                validate_slip_file(data['slip_image'])
                payment.slip_image = data['slip_image']
                update_fields.append('slip_image')

            payment.save(update_fields=update_fields)
            log_audit_event(
                action='SUBSCRIPTION_PAYMENT_SLIP_UPDATED',
                target_model='SubscriptionPayment',
                target_id=str(payment.public_id),
                shop=shop,
                actor=request.user,
                actor_username=request.user.username,
                after_state={
                    'reference_code': payment.reference_code,
                    'bank_reference': payment.bank_reference,
                    'has_slip_image': bool(payment.slip_image),
                },
            )

        refreshed = self._get_payment(request, public_id)
        return Response(SubscriptionPaymentSerializer(refreshed).data, status=status.HTTP_200_OK)


class PaymentSlipDownloadView(APIView):
    """
    Authenticated binary slip preview/download endpoint:
    GET /api/billing/payments/<uuid:public_id>/slip/
    Strictly checks `shop=request.user.shop` (for OWNER) or `is_superuser=True`.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsOwnerOrPlatformSuperAdmin]

    def get(self, request, public_id, *args, **kwargs):
        if request.user.is_superuser:
            payment = get_object_or_404(SubscriptionPayment, public_id=public_id)
        else:
            payment = get_object_or_404(
                SubscriptionPayment,
                public_id=public_id,
                shop=request.user.shop,
            )

        if not payment.slip_image or not payment.slip_image.storage.exists(payment.slip_image.name):
            return Response(
                {'detail': 'No transfer slip uploaded for this payment.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        ext = Path(payment.slip_image.name).suffix.lower()
        safe_mime_map = {
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.webp': 'image/webp',
        }
        content_type = safe_mime_map.get(ext, 'application/octet-stream')
        file_handle = payment.slip_image.open('rb')
        response = FileResponse(file_handle, content_type=content_type)
        response['X-Content-Type-Options'] = 'nosniff'
        return response


class OwnerInvoiceListView(APIView):
    """
    GET /api/billing/invoices/ — Shop-scoped list of SubscriptionInvoices for OWNER.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwner]

    @extend_schema(responses={200: SubscriptionInvoiceSerializer(many=True)}, summary="List shop subscription invoices")
    def get(self, request, *args, **kwargs):
        shop = _get_owner_shop(request)
        invoices = (
            SubscriptionInvoice.objects.filter(shop=shop)
            .select_related('shop', 'payment')
            .order_by('-issued_at', '-id')
        )
        return Response(
            {'results': SubscriptionInvoiceSerializer(invoices, many=True).data},
            status=status.HTTP_200_OK,
        )


class OwnerInvoiceDetailView(APIView):
    """
    GET /api/billing/invoices/<uuid:public_id>/ — Retrieve single shop subscription invoice.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsOwnerOrPlatformSuperAdmin]

    @extend_schema(responses={200: SubscriptionInvoiceSerializer}, summary="Get subscription invoice detail")
    def get(self, request, public_id, *args, **kwargs):
        if request.user.is_superuser:
            invoice = get_object_or_404(
                SubscriptionInvoice.objects.select_related('shop', 'payment'),
                public_id=public_id,
            )
        else:
            invoice = get_object_or_404(
                SubscriptionInvoice.objects.select_related('shop', 'payment'),
                public_id=public_id,
                shop=_get_owner_shop(request),
            )
        return Response(SubscriptionInvoiceSerializer(invoice).data, status=status.HTTP_200_OK)


class SubscriptionInvoiceReceiptPdfView(APIView):
    """
    GET /api/billing/invoices/<uuid:public_id>/receipt/
    Returns generated PDF receipt for an approved SubscriptionInvoice.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsOwnerOrPlatformSuperAdmin]

    def get(self, request, public_id, *args, **kwargs):
        if request.user.is_superuser:
            invoice = get_object_or_404(SubscriptionInvoice, public_id=public_id)
        else:
            invoice = get_object_or_404(
                SubscriptionInvoice,
                public_id=public_id,
                shop=_get_owner_shop(request),
            )

        pdf_bytes = generate_subscription_invoice_pdf(invoice)
        from django.http import HttpResponse

        response = HttpResponse(pdf_bytes, content_type='application/pdf')
        disposition = 'attachment' if request.query_params.get('download') == '1' else 'inline'
        response['Content-Disposition'] = f'{disposition}; filename="{invoice.invoice_number}.pdf"'
        return response


class OwnerReferralSummaryView(APIView):
    """
    GET /api/billing/referral/ — Returns caller shop's referral code, invite links,
    and referred shops status/rewards.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwner]

    @extend_schema(responses={200: dict}, summary="Get shop referral code, stats, and referred shops")
    def get(self, request, *args, **kwargs):
        shop = _get_owner_shop(request)
        if not shop.referral_code:
            shop.save()

        referrals = list(
            Referral.objects.filter(referrer_shop=shop)
            .select_related('referrer_shop', 'referred_shop')
            .order_by('-created_at')
        )

        rewarded = [r for r in referrals if r.status == Referral.Status.REWARDED]
        pending = [r for r in referrals if r.status != Referral.Status.REWARDED]
        total_days_earned = sum(int(r.reward_days or 0) for r in rewarded)

        base_url = getattr(settings, 'PLATFORM_BASE_URL', 'https://app.modulrlabs.com').rstrip('/')
        share_url = f"{base_url}/register?ref={shop.referral_code}"
        wa_message = (
            f"Try Modulr ERP + POS for your shop! Register using my referral code {shop.referral_code} "
            f"and we BOTH get 30 FREE bonus days when you activate a plan: {share_url}"
        )

        return Response(
            {
                'referral_code': shop.referral_code,
                'share_url': share_url,
                'whatsapp_share_url': build_billing_whatsapp_url(wa_message).replace(
                    f"https://wa.me/{get_bank_transfer_details()['whatsapp_intl']}",
                    'https://wa.me/',
                ),
                'share_message': wa_message,
                'stats': {
                    'total_referred': len(referrals),
                    'pending_count': len(pending),
                    'rewarded_count': len(rewarded),
                    'total_reward_days_earned': total_days_earned,
                },
                'referrals': ReferralSerializer(referrals, many=True).data,
            },
            status=status.HTTP_200_OK,
        )


@method_decorator(csrf_exempt, name='dispatch')
class PayHereWebhookView(APIView):
    """
    Server-to-server webhook for PayHere notifications (`POST /api/billing/webhooks/payhere/`).
    CSRF-exempt ONLY on this webhook path; authenticates strictly via PayHere md5sig,
    validates amount/currency, and deduplicates by provider_txn_id.
    """

    authentication_classes = []
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'billing_webhook'
    parser_classes = [FormParser, MultiPartParser, JSONParser]

    def post(self, request, *args, **kwargs):
        provider = PayHereProvider()
        verification = provider.verify_webhook(request.data)
        if not verification.verified:
            return Response(
                {'detail': verification.message, 'status': verification.raw_status},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            if verification.provider_txn_id:
                existing_by_txn = SubscriptionPayment.objects.filter(
                    provider_txn_id=verification.provider_txn_id
                ).first()
                if existing_by_txn and existing_by_txn.status == SubscriptionPayment.Status.APPROVED:
                    return Response({'status': 'already_processed'}, status=status.HTTP_200_OK)

            payment = (
                SubscriptionPayment.objects.select_for_update()
                .select_related('shop', 'plan')
                .filter(reference_code=verification.order_id)
                .first()
            )
            if not payment:
                return Response({'detail': 'Payment order not found.'}, status=status.HTTP_404_NOT_FOUND)

            if payment.status == SubscriptionPayment.Status.APPROVED:
                return Response({'status': 'already_approved'}, status=status.HTTP_200_OK)

            if (
                verification.currency != 'LKR'
                or verification.amount_lkr != Decimal(payment.amount_lkr).quantize(Decimal('0.01'))
            ):
                log_audit_event(
                    action='PAYHERE_WEBHOOK_AMOUNT_MISMATCH',
                    target_model='SubscriptionPayment',
                    target_id=str(payment.public_id),
                    shop=payment.shop,
                    actor=None,
                    actor_username='PayHereWebhook',
                    after_state={
                        'expected_lkr': str(payment.amount_lkr),
                        'received_lkr': str(verification.amount_lkr),
                        'received_currency': verification.currency,
                        'provider_txn_id': verification.provider_txn_id,
                    },
                )
                return Response(
                    {'detail': 'Amount or currency mismatch.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if verification.is_paid:
                approve_subscription_payment(
                    payment_id=payment,
                    actor=None,
                    review_note=f'Verified via PayHere webhook ({verification.provider_txn_id})',
                    provider_txn_id=verification.provider_txn_id or None,
                )
                return Response({'status': 'approved'}, status=status.HTTP_200_OK)

            # Non-success webhook notification (pending=0, cancelled=-1, failed=-2, chargedback=-3)
            if verification.status_code in ('-1', '-2', '-3') and payment.status == SubscriptionPayment.Status.PENDING:
                payment.status = (
                    SubscriptionPayment.Status.REFUNDED
                    if verification.status_code == '-3'
                    else SubscriptionPayment.Status.REJECTED
                )
                payment.provider_txn_id = verification.provider_txn_id or payment.provider_txn_id
                payment.review_note = f'PayHere status_code={verification.status_code}'
                payment.save(update_fields=['status', 'provider_txn_id', 'review_note', 'updated_at'])

            return Response({'status': 'acknowledged'}, status=status.HTTP_200_OK)


class PlatformAdminPaymentListView(APIView):
    """
    GET /api/billing/admin/payments/ — Lists tenant SubscriptionPayment submissions for SuperAdmin review.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsPlatformSuperAdmin]

    @extend_schema(
        responses={200: SubscriptionPaymentSerializer(many=True)},
        summary="List subscription payments (SuperAdmin)",
    )
    def get(self, request, *args, **kwargs):
        qs = (
            SubscriptionPayment.objects.select_related(
                'shop', 'plan', 'submitted_by', 'reviewed_by', 'invoice'
            )
            .order_by('-created_at', '-id')
        )
        status_filter = (request.query_params.get('status') or '').strip().upper()
        if status_filter and status_filter != 'ALL':
            qs = qs.filter(status=status_filter)

        search = (request.query_params.get('search') or '').strip()
        if search:
            qs = qs.filter(
                Q(shop__name__icontains=search)
                | Q(reference_code__icontains=search)
                | Q(bank_reference__icontains=search)
            )

        rows = qs[:200]
        return Response({'results': SubscriptionPaymentSerializer(rows, many=True).data}, status=status.HTTP_200_OK)


class PlatformAdminPaymentApproveView(APIView):
    """
    POST /api/billing/admin/payments/<uuid:public_id>/approve/
    Atomically approves a payment, issues SUB-XXXXXX invoice, updates shop plan/dates,
    redeems coupon safely, and applies referral rewards once.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsPlatformSuperAdmin]

    @extend_schema(
        request=SubscriptionPaymentReviewSerializer,
        responses={200: dict},
        summary="Approve pending subscription payment (SuperAdmin)",
    )
    def post(self, request, public_id, *args, **kwargs):
        serializer = SubscriptionPaymentReviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        payment, invoice, newly_approved = approve_subscription_payment(
            payment_id=public_id,
            actor=request.user,
            review_note=serializer.validated_data.get('review_note', ''),
        )
        refreshed = SubscriptionPayment.objects.select_related(
            'shop', 'plan', 'submitted_by', 'reviewed_by', 'invoice'
        ).get(pk=payment.pk)

        return Response(
            {
                'already_approved': not newly_approved,
                'payment': SubscriptionPaymentSerializer(refreshed).data,
                'invoice': SubscriptionInvoiceSerializer(invoice).data if invoice else None,
            },
            status=status.HTTP_200_OK,
        )


class PlatformAdminPaymentRejectView(APIView):
    """
    POST /api/billing/admin/payments/<uuid:public_id>/reject/
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsPlatformSuperAdmin]

    @extend_schema(
        request=SubscriptionPaymentReviewSerializer,
        responses={200: SubscriptionPaymentSerializer},
        summary="Reject pending subscription payment (SuperAdmin)",
    )
    def post(self, request, public_id, *args, **kwargs):
        serializer = SubscriptionPaymentReviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        payment = reject_subscription_payment(
            payment_id=public_id,
            actor=request.user,
            review_note=serializer.validated_data.get('review_note', ''),
        )
        refreshed = SubscriptionPayment.objects.select_related(
            'shop', 'plan', 'submitted_by', 'reviewed_by', 'invoice'
        ).get(pk=payment.pk)
        return Response(SubscriptionPaymentSerializer(refreshed).data, status=status.HTTP_200_OK)


class PlatformAdminRevenueView(APIView):
    """
    GET /api/billing/admin/revenue/ — SaaS MRR, ARR, trial conversion, churn,
    12-month revenue series, FOUNDER50 usage, and flagged referrals (SuperAdmin only).
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsPlatformSuperAdmin]

    @extend_schema(responses={200: dict}, summary="Get SaaS revenue and growth metrics (SuperAdmin)")
    def get(self, request, *args, **kwargs):
        metrics = get_platform_revenue_metrics()
        flagged_referrals = (
            Referral.objects.filter(is_flagged_abuse=True)
            .select_related('referrer_shop', 'referred_shop')
            .order_by('-created_at')[:25]
        )
        reminders_count = RenewalReminderLog.objects.count()
        return Response(
            {
                'metrics': metrics,
                'flagged_referrals': ReferralSerializer(flagged_referrals, many=True).data,
                'reminders_logged_total': reminders_count,
            },
            status=status.HTTP_200_OK,
        )
