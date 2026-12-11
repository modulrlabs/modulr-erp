from django.apps import AppConfig


class BillingConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'billing'
    verbose_name = 'SaaS Subscription Billing'

    def ready(self):
        from . import checks  # noqa: F401
