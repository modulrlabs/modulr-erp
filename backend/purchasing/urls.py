from django.urls import include, path
from rest_framework.routers import DefaultRouter

from core.bulk_import import make_import_views

from .views import (
    GRNViewSet,
    PayablesAgingReportView,
    SupplierLedgerEntryViewSet,
    SupplierPaymentViewSet,
    SupplierReturnViewSet,
    SupplierViewSet,
)

SupplierImportTemplateView, SupplierImportValidateView, SupplierImportCommitView = make_import_views('suppliers')

router = DefaultRouter()
router.register('suppliers', SupplierViewSet, basename='supplier')
router.register('grns', GRNViewSet, basename='grn')
router.register('payments', SupplierPaymentViewSet, basename='supplier-payment')
router.register('returns', SupplierReturnViewSet, basename='supplier-return')
router.register('ledger', SupplierLedgerEntryViewSet, basename='supplier-ledger')

urlpatterns = [
    path('suppliers/import/template/', SupplierImportTemplateView.as_view(), name='suppliers-import-template'),
    path('suppliers/import/validate/', SupplierImportValidateView.as_view(), name='suppliers-import-validate'),
    path('suppliers/import/commit/', SupplierImportCommitView.as_view(), name='suppliers-import-commit'),
    path('import/template/', SupplierImportTemplateView.as_view(), name='purchasing-import-template'),
    path('import/validate/', SupplierImportValidateView.as_view(), name='purchasing-import-validate'),
    path('import/commit/', SupplierImportCommitView.as_view(), name='purchasing-import-commit'),
    path(
        'reports/payables-aging/',
        PayablesAgingReportView.as_view(),
        name='purchasing-payables-aging',
    ),
    path('', include(router.urls)),
]
