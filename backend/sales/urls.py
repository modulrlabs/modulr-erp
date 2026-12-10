from django.urls import include, path
from rest_framework.routers import DefaultRouter

from core.bulk_import import make_import_views

from .offline_sync import (
    OfflineSyncResolveView,
    OfflineSyncReviewQueueView,
    OfflineSyncView,
)
from .reports import (
    ProfitReportView,
    ReportExportView,
    ReturnsByCashierReportView,
    SalesSummaryReportView,
)
from .views import (
    CreditPaymentViewSet,
    CustomerViewSet,
    DashboardAnalyticsView,
    InvoiceViewSet,
    PDChequeViewSet,
    RegisterShiftViewSet,
    SalesReturnViewSet,
    StoreExpenseViewSet,
)

CustomerImportTemplateView, CustomerImportValidateView, CustomerImportCommitView = make_import_views('customers')

router = DefaultRouter()
router.register('customers', CustomerViewSet, basename='customer')
router.register('invoices', InvoiceViewSet, basename='invoice')
router.register('returns', SalesReturnViewSet, basename='sales-return')
router.register('credit-payments', CreditPaymentViewSet, basename='credit-payment')
router.register('pd-cheques', PDChequeViewSet, basename='pd-cheque')
router.register('shifts', RegisterShiftViewSet, basename='register-shift')
router.register('expenses', StoreExpenseViewSet, basename='store-expense')

urlpatterns = [
    path('customers/import/template/', CustomerImportTemplateView.as_view(), name='customers-import-template'),
    path('customers/import/validate/', CustomerImportValidateView.as_view(), name='customers-import-validate'),
    path('customers/import/commit/', CustomerImportCommitView.as_view(), name='customers-import-commit'),
    path('import/template/', CustomerImportTemplateView.as_view(), name='sales-import-template'),
    path('import/validate/', CustomerImportValidateView.as_view(), name='sales-import-validate'),
    path('import/commit/', CustomerImportCommitView.as_view(), name='sales-import-commit'),
    path('dashboard/', DashboardAnalyticsView.as_view(), name='dashboard'),
    path('reports/summary/', SalesSummaryReportView.as_view(), name='sales-report-summary'),
    path('reports/profit/', ProfitReportView.as_view(), name='sales-report-profit'),
    path(
        'reports/returns-by-cashier/',
        ReturnsByCashierReportView.as_view(),
        name='sales-report-returns-by-cashier',
    ),
    path('reports/export/', ReportExportView.as_view(), name='sales-report-export'),
    path('offline-sync/', OfflineSyncView.as_view(), name='sales-offline-sync'),
    path(
        'offline-sync/review-queue/',
        OfflineSyncReviewQueueView.as_view(),
        name='sales-offline-review-queue',
    ),
    path(
        'offline-sync/<uuid:public_id>/resolve/',
        OfflineSyncResolveView.as_view(),
        name='sales-offline-resolve',
    ),
    path('', include(router.urls)),
]
