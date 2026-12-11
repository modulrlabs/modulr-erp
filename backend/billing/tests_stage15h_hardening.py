from django.core.checks import Warning as CheckWarning
from django.core.checks import run_checks
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APIClient, APITestCase


class Stage15HBillingBankDetailsHardeningTests(APITestCase):
    def setUp(self):
        self.client = APIClient()

    def test_public_bank_details_endpoint_configured_and_unconfigured_states(self):
        """
        Fix 7a: GET /api/billing/bank-details/ is publicly readable and explicitly reports
        `configured: false` when env settings are empty or still placeholders, and `configured: true`
        when real production bank details are supplied.
        """
        with override_settings(
            BILLING_BANK_NAME='',
            BILLING_BANK_BRANCH='',
            BILLING_BANK_ACCOUNT_NAME='',
            BILLING_BANK_ACCOUNT_NUMBER='',
            BILLING_WHATSAPP_INTL='',
            BILLING_WHATSAPP_DISPLAY='',
        ):
            res_empty = self.client.get('/api/billing/bank-details/')
            self.assertEqual(res_empty.status_code, status.HTTP_200_OK)
            self.assertFalse(res_empty.data['configured'])

        with override_settings(
            BILLING_BANK_NAME='Commercial Bank of Ceylon PLC',
            BILLING_BANK_BRANCH='Colombo Head Office',
            BILLING_BANK_ACCOUNT_NAME='Modulrlabs (Pvt) Ltd',
            BILLING_BANK_ACCOUNT_NUMBER='8001234567',
        ):
            res_placeholder = self.client.get('/api/billing/bank-details/')
            self.assertEqual(res_placeholder.status_code, status.HTTP_200_OK)
            self.assertFalse(res_placeholder.data['configured'])

        with override_settings(
            BILLING_BANK_NAME='Sampath Bank PLC',
            BILLING_BANK_BRANCH='Kandy City Branch',
            BILLING_BANK_ACCOUNT_NAME='Lanka Retail Pvt Ltd',
            BILLING_BANK_ACCOUNT_NUMBER='001290098765',
            BILLING_WHATSAPP_INTL='94771112222',
            BILLING_WHATSAPP_DISPLAY='077 111 2222',
        ):
            res_live = self.client.get('/api/billing/bank-details/')
            self.assertEqual(res_live.status_code, status.HTTP_200_OK)
            self.assertTrue(res_live.data['configured'])
            self.assertEqual(res_live.data['bank_details']['bank_name'], 'Sampath Bank PLC')
            self.assertEqual(res_live.data['bank_details']['account_number'], '001290098765')

    def test_django_system_check_warns_when_production_bank_details_unconfigured(self):
        """
        Fix 7b: `manage.py check` emits a system Warning when DEBUG=False and bank details
        are unset or still using placeholder defaults.
        """
        with override_settings(
            DEBUG=False,
            BILLING_BANK_ACCOUNT_NUMBER='8001234567',
        ):
            warnings = [
                w
                for w in run_checks()
                if isinstance(w, CheckWarning) and w.id == 'billing.W001'
            ]
            self.assertEqual(len(warnings), 1)

        with override_settings(
            DEBUG=False,
            BILLING_BANK_NAME='Sampath Bank PLC',
            BILLING_BANK_BRANCH='Kandy Branch',
            BILLING_BANK_ACCOUNT_NAME='Lanka Retail Pvt Ltd',
            BILLING_BANK_ACCOUNT_NUMBER='001290098765',
            BILLING_WHATSAPP_INTL='94771112222',
            BILLING_WHATSAPP_DISPLAY='077 111 2222',
        ):
            warnings = [
                w
                for w in run_checks()
                if isinstance(w, CheckWarning) and w.id == 'billing.W001'
            ]
            self.assertEqual(len(warnings), 0)
