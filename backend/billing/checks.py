from django.conf import settings
from django.core.checks import Tags, register
from django.core.checks import Warning as CheckWarning

from .providers import is_bank_details_configured


@register(Tags.security)
def check_billing_bank_configuration(app_configs, **kwargs):
    """
    Emit a Django system check warning in production (`DEBUG=False`) when bank transfer
    settlement details are missing or still set to placeholder values.
    """
    if getattr(settings, 'DEBUG', True):
        return []
    if is_bank_details_configured():
        return []
    return [
        CheckWarning(
            'Production billing bank transfer details are unset or still using placeholder defaults.',
            hint=(
                'Configure BILLING_BANK_NAME, BILLING_BANK_BRANCH, BILLING_BANK_ACCOUNT_NAME, '
                'and BILLING_BANK_ACCOUNT_NUMBER in production environment variables.'
            ),
            id='billing.W001',
        )
    ]
