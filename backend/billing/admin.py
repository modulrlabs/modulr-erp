from django.contrib import admin

from .models import Plan, Referral, RenewalReminderLog, SubscriptionInvoice, SubscriptionPayment


@admin.register(Plan)
class PlanAdmin(admin.ModelAdmin):
    list_display = ('code', 'name', 'monthly_price_lkr', 'annual_price_lkr', 'max_staff', 'is_active')
    ordering = ('sort_order',)


@admin.register(SubscriptionPayment)
class SubscriptionPaymentAdmin(admin.ModelAdmin):
    list_display = ('reference_code', 'shop', 'plan', 'billing_period', 'amount_lkr', 'method', 'status', 'created_at')
    list_filter = ('status', 'method', 'billing_period')
    search_fields = ('reference_code', 'bank_reference', 'shop__name', 'provider_txn_id')


@admin.register(SubscriptionInvoice)
class SubscriptionInvoiceAdmin(admin.ModelAdmin):
    list_display = ('invoice_number', 'shop_name', 'plan_code', 'billing_period', 'total_lkr', 'issued_at')
    search_fields = ('invoice_number', 'shop_name', 'reference_code')


@admin.register(RenewalReminderLog)
class RenewalReminderLogAdmin(admin.ModelAdmin):
    list_display = ('shop', 'kind', 'channel', 'period_key', 'sent_at')
    list_filter = ('kind', 'channel')


@admin.register(Referral)
class ReferralAdmin(admin.ModelAdmin):
    list_display = ('referrer_shop', 'referred_shop', 'code', 'status', 'reward_days', 'is_flagged_abuse')
    list_filter = ('status', 'is_flagged_abuse')
