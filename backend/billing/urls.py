from django.urls import path

from .views import (
    BankDetailsView,
    BillingPlansView,
    BillingQuoteView,
    OwnerInvoiceDetailView,
    OwnerInvoiceListView,
    OwnerPaymentDetailView,
    OwnerPaymentListCreateView,
    OwnerReferralSummaryView,
    PayHereWebhookView,
    PaymentSlipDownloadView,
    PlatformAdminPaymentApproveView,
    PlatformAdminPaymentListView,
    PlatformAdminPaymentRejectView,
    PlatformAdminRevenueView,
    SubscriptionInvoiceReceiptPdfView,
)

urlpatterns = [
    path('plans/', BillingPlansView.as_view(), name='billing-plans'),
    path('bank-details/', BankDetailsView.as_view(), name='billing-bank-details'),
    path('quote/', BillingQuoteView.as_view(), name='billing-quote'),
    path('payments/', OwnerPaymentListCreateView.as_view(), name='billing-payment-list'),
    path('payments/<uuid:public_id>/', OwnerPaymentDetailView.as_view(), name='billing-payment-detail'),
    path('payments/<uuid:public_id>/slip/', PaymentSlipDownloadView.as_view(), name='billing-payment-slip'),
    path('invoices/', OwnerInvoiceListView.as_view(), name='billing-invoice-list'),
    path('invoices/<uuid:public_id>/', OwnerInvoiceDetailView.as_view(), name='billing-invoice-detail'),
    path(
        'invoices/<uuid:public_id>/receipt/',
        SubscriptionInvoiceReceiptPdfView.as_view(),
        name='billing-invoice-receipt',
    ),
    path('referral/', OwnerReferralSummaryView.as_view(), name='billing-referral'),
    path('webhooks/payhere/', PayHereWebhookView.as_view(), name='billing-payhere-webhook'),
    path('admin/payments/', PlatformAdminPaymentListView.as_view(), name='billing-admin-payments'),
    path(
        'admin/payments/<uuid:public_id>/approve/',
        PlatformAdminPaymentApproveView.as_view(),
        name='billing-admin-payment-approve',
    ),
    path(
        'admin/payments/<uuid:public_id>/reject/',
        PlatformAdminPaymentRejectView.as_view(),
        name='billing-admin-payment-reject',
    ),
    path('admin/revenue/', PlatformAdminRevenueView.as_view(), name='billing-admin-revenue'),
]
