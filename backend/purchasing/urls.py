from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import (
    GRNViewSet,
    PayablesAgingReportView,
    SupplierLedgerEntryViewSet,
    SupplierPaymentViewSet,
    SupplierReturnViewSet,
    SupplierViewSet,
)

router = DefaultRouter()
router.register('suppliers', SupplierViewSet, basename='supplier')
router.register('grns', GRNViewSet, basename='grn')
router.register('payments', SupplierPaymentViewSet, basename='supplier-payment')
router.register('returns', SupplierReturnViewSet, basename='supplier-return')
router.register('ledger', SupplierLedgerEntryViewSet, basename='supplier-ledger')

urlpatterns = [
    path(
        'reports/payables-aging/',
        PayablesAgingReportView.as_view(),
        name='purchasing-payables-aging',
    ),
    path('', include(router.urls)),
]
