from __future__ import annotations

import hashlib
import hmac
from abc import ABC, abstractmethod
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote

from django.conf import settings

from .models import SubscriptionPayment


@dataclass(frozen=True)
class CheckoutResult:
    provider: str
    mode: str  # 'MANUAL_BANK_TRANSFER' | 'GATEWAY_FORM' | 'DISABLED'
    payment_public_id: str
    reference_code: str
    amount_lkr: Decimal
    currency: str
    instructions: dict[str, Any]
    redirect_url: str | None = None
    form_fields: dict[str, str] | None = None


@dataclass(frozen=True)
class WebhookVerificationResult:
    verified: bool
    order_id: str
    provider_txn_id: str
    amount_lkr: Decimal
    currency: str
    status_code: str
    is_paid: bool
    raw_status: str
    message: str = ''


PLACEHOLDER_ACCOUNT_NUMBERS = frozenset({
    '',
    '8001234567',
    '1000-XXXX-XXXX',
})


def get_bank_transfer_details() -> dict[str, str]:
    """
    Reads configured settlement bank account and billing WhatsApp support info from settings.
    """
    return {
        'bank_name': (getattr(settings, 'BILLING_BANK_NAME', '') or '').strip(),
        'branch': (getattr(settings, 'BILLING_BANK_BRANCH', '') or '').strip(),
        'account_name': (getattr(settings, 'BILLING_BANK_ACCOUNT_NAME', '') or '').strip(),
        'account_number': (getattr(settings, 'BILLING_BANK_ACCOUNT_NUMBER', '') or '').strip(),
        'whatsapp_intl': (getattr(settings, 'BILLING_WHATSAPP_INTL', '') or '').strip(),
        'whatsapp_display': (getattr(settings, 'BILLING_WHATSAPP_DISPLAY', '') or '').strip(),
    }


def is_bank_details_configured(details: dict[str, str] | None = None) -> bool:
    """
    Returns True only when bank settlement fields are populated with non-placeholder values.
    """
    info = details or get_bank_transfer_details()
    bank_name = (info.get('bank_name') or '').strip()
    branch = (info.get('branch') or '').strip()
    account_name = (info.get('account_name') or '').strip()
    account_number = (info.get('account_number') or '').strip()

    if not all((bank_name, branch, account_name, account_number)):
        return False
    if account_number in PLACEHOLDER_ACCOUNT_NUMBERS or 'xxxx' in account_number.lower():
        return False
    if 'placeholder' in bank_name.lower() or 'placeholder' in account_name.lower():
        return False
    return True


def get_bank_transfer_public_payload() -> dict[str, object]:
    """
    Returns `{configured: bool, bank_details: ...}` for public & checkout bank info endpoints.
    Never returns unconfigured/placeholder account numbers when `configured` is False.
    """
    details = get_bank_transfer_details()
    configured = is_bank_details_configured(details)
    return {
        'configured': configured,
        'bank_details': details if configured else None,
        'whatsapp_intl': details['whatsapp_intl'],
        'whatsapp_display': details['whatsapp_display'],
    }


def build_billing_whatsapp_url(message: str) -> str:
    details = get_bank_transfer_details()
    intl = details['whatsapp_intl']
    return f"https://wa.me/{intl}?text={quote(message)}"


def _md5_upper(value: str) -> str:
    # PayHere API v1 requires MD5 for md5sig parameter verification (non-password protocol token).
    return hashlib.md5(value.encode('utf-8'), usedforsecurity=False).hexdigest().upper()


class PaymentProvider(ABC):
    """
    Provider-agnostic subscription checkout and webhook verification contract.
    """

    provider_code: str

    @abstractmethod
    def create_checkout(
        self,
        *,
        payment: SubscriptionPayment,
        shop,
        owner_user,
        notify_url: str = '',
        return_url: str = '',
        cancel_url: str = '',
    ) -> CheckoutResult:
        """
        Prepares checkout data for the given PENDING SubscriptionPayment.
        """

    @abstractmethod
    def verify_webhook(self, payload: dict[str, Any]) -> WebhookVerificationResult:
        """
        Verifies an inbound server-to-server gateway notification payload.
        """


class ManualBankTransferProvider(PaymentProvider):
    """
    Immediate zero-gateway settlement via Sri Lankan bank transfer + optional slip image upload.
    """

    provider_code = SubscriptionPayment.Method.BANK_TRANSFER

    def create_checkout(
        self,
        *,
        payment: SubscriptionPayment,
        shop,
        owner_user,
        notify_url: str = '',
        return_url: str = '',
        cancel_url: str = '',
    ) -> CheckoutResult:
        bank = get_bank_transfer_details()
        wa_message = (
            f"Hello Modulr Support! I am submitting bank transfer payment "
            f"(Ref: {payment.reference_code}) for {shop.name} — "
            f"{payment.plan.name} ({payment.billing_period}), Rs. {payment.amount_lkr:.2f}."
        )
        return CheckoutResult(
            provider=self.provider_code,
            mode='MANUAL_BANK_TRANSFER',
            payment_public_id=str(payment.public_id),
            reference_code=payment.reference_code,
            amount_lkr=payment.amount_lkr,
            currency='LKR',
            instructions={
                'bank_details': bank,
                'transfer_remark': payment.reference_code,
                'whatsapp_url': build_billing_whatsapp_url(wa_message),
            },
        )

    def verify_webhook(self, payload: dict[str, Any]) -> WebhookVerificationResult:
        return WebhookVerificationResult(
            verified=False,
            order_id='',
            provider_txn_id='',
            amount_lkr=Decimal('0.00'),
            currency='LKR',
            status_code='INVALID',
            is_paid=False,
            raw_status='UNSUPPORTED',
            message='Manual bank transfer provider does not accept gateway webhooks.',
        )


class PayHereProvider(PaymentProvider):
    """
    PayHere Sri Lanka gateway integration (feature-flagged behind PAYHERE_ENABLED env var).
    All credentials are sourced strictly from environment-backed Django settings.
    """

    provider_code = SubscriptionPayment.Method.PAYHERE

    @property
    def is_enabled(self) -> bool:
        return bool(
            getattr(settings, 'PAYHERE_ENABLED', False)
            and getattr(settings, 'PAYHERE_MERCHANT_ID', '')
            and getattr(settings, 'PAYHERE_MERCHANT_SECRET', '')
        )

    @property
    def checkout_endpoint(self) -> str:
        if getattr(settings, 'PAYHERE_SANDBOX', True):
            return 'https://sandbox.payhere.lk/pay/checkout'
        return 'https://www.payhere.lk/pay/checkout'

    def generate_checkout_hash(self, order_id: str, amount_lkr: Decimal, currency: str = 'LKR') -> str:
        merchant_id = getattr(settings, 'PAYHERE_MERCHANT_ID', '')
        merchant_secret = getattr(settings, 'PAYHERE_MERCHANT_SECRET', '')
        secret_hash = _md5_upper(merchant_secret)
        amount_str = f"{Decimal(amount_lkr):.2f}"
        return _md5_upper(f"{merchant_id}{order_id}{amount_str}{currency}{secret_hash}")

    def create_checkout(
        self,
        *,
        payment: SubscriptionPayment,
        shop,
        owner_user,
        notify_url: str = '',
        return_url: str = '',
        cancel_url: str = '',
    ) -> CheckoutResult:
        if not self.is_enabled:
            return CheckoutResult(
                provider=self.provider_code,
                mode='DISABLED',
                payment_public_id=str(payment.public_id),
                reference_code=payment.reference_code,
                amount_lkr=payment.amount_lkr,
                currency='LKR',
                instructions={
                    'message': 'Online card payments via PayHere are not yet enabled. Please use Bank Transfer.',
                },
            )

        merchant_id = getattr(settings, 'PAYHERE_MERCHANT_ID', '')
        order_id = payment.reference_code
        amount_str = f"{payment.amount_lkr:.2f}"
        checkout_hash = self.generate_checkout_hash(order_id, payment.amount_lkr, 'LKR')

        form_fields = {
            'merchant_id': merchant_id,
            'return_url': return_url,
            'cancel_url': cancel_url,
            'notify_url': notify_url,
            'order_id': order_id,
            'items': f"{payment.plan.name} ({payment.billing_period}) - {shop.name}",
            'currency': 'LKR',
            'amount': amount_str,
            'first_name': getattr(owner_user, 'first_name', '') or shop.name,
            'last_name': getattr(owner_user, 'last_name', '') or 'Owner',
            'email': getattr(owner_user, 'email', '') or '',
            'phone': getattr(shop, 'phone', '') or '',
            'address': getattr(shop, 'address', '') or 'Sri Lanka',
            'city': 'Colombo',
            'country': 'Sri Lanka',
            'hash': checkout_hash,
        }

        return CheckoutResult(
            provider=self.provider_code,
            mode='GATEWAY_FORM',
            payment_public_id=str(payment.public_id),
            reference_code=order_id,
            amount_lkr=payment.amount_lkr,
            currency='LKR',
            instructions={'checkout_url': self.checkout_endpoint},
            redirect_url=self.checkout_endpoint,
            form_fields=form_fields,
        )

    def verify_webhook(self, payload: dict[str, Any]) -> WebhookVerificationResult:
        merchant_id = str(payload.get('merchant_id', '')).strip()
        order_id = str(payload.get('order_id', '')).strip()
        payhere_amount_raw = str(payload.get('payhere_amount', '')).strip()
        payhere_currency = str(payload.get('payhere_currency', '')).strip().upper()
        status_code = str(payload.get('status_code', '')).strip()
        md5sig = str(payload.get('md5sig', '')).strip().upper()
        payment_id = str(payload.get('payment_id', '')).strip()

        configured_merchant_id = getattr(settings, 'PAYHERE_MERCHANT_ID', '').strip()
        configured_secret = getattr(settings, 'PAYHERE_MERCHANT_SECRET', '').strip()

        if not self.is_enabled:
            return WebhookVerificationResult(
                verified=False,
                order_id=order_id,
                provider_txn_id=payment_id,
                amount_lkr=Decimal('0.00'),
                currency=payhere_currency,
                status_code=status_code,
                is_paid=False,
                raw_status='DISABLED',
                message='PayHere integration is disabled.',
            )

        if not merchant_id or not hmac.compare_digest(merchant_id, configured_merchant_id):
            return WebhookVerificationResult(
                verified=False,
                order_id=order_id,
                provider_txn_id=payment_id,
                amount_lkr=Decimal('0.00'),
                currency=payhere_currency,
                status_code=status_code,
                is_paid=False,
                raw_status='MERCHANT_MISMATCH',
                message='Invalid PayHere merchant_id.',
            )

        try:
            parsed_amount = Decimal(payhere_amount_raw).quantize(Decimal('0.01'))
        except (InvalidOperation, ValueError):
            return WebhookVerificationResult(
                verified=False,
                order_id=order_id,
                provider_txn_id=payment_id,
                amount_lkr=Decimal('0.00'),
                currency=payhere_currency,
                status_code=status_code,
                is_paid=False,
                raw_status='INVALID_AMOUNT',
                message='Malformed payhere_amount.',
            )

        secret_hash = _md5_upper(configured_secret)
        expected_sig = _md5_upper(
            f"{merchant_id}{order_id}{payhere_amount_raw}{payhere_currency}{status_code}{secret_hash}"
        )
        if not md5sig or not hmac.compare_digest(expected_sig, md5sig):
            return WebhookVerificationResult(
                verified=False,
                order_id=order_id,
                provider_txn_id=payment_id,
                amount_lkr=parsed_amount,
                currency=payhere_currency,
                status_code=status_code,
                is_paid=False,
                raw_status='SIGNATURE_INVALID',
                message='PayHere md5sig verification failed.',
            )

        return WebhookVerificationResult(
            verified=True,
            order_id=order_id,
            provider_txn_id=payment_id,
            amount_lkr=parsed_amount,
            currency=payhere_currency,
            status_code=status_code,
            is_paid=(status_code == '2'),
            raw_status=f"CODE_{status_code}",
            message='Verified PayHere notification.',
        )


def get_payment_provider(method: str) -> PaymentProvider:
    if method == SubscriptionPayment.Method.PAYHERE:
        return PayHereProvider()
    return ManualBankTransferProvider()
