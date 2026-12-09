from django.urls import include, path
from rest_framework.routers import DefaultRouter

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

router = DefaultRouter()
router.register('customers', CustomerViewSet, basename='customer')
router.register('invoices', InvoiceViewSet, basename='invoice')
router.register('returns', SalesReturnViewSet, basename='sales-return')
router.register('credit-payments', CreditPaymentViewSet, basename='credit-payment')
router.register('pd-cheques', PDChequeViewSet, basename='pd-cheque')
router.register('shifts', RegisterShiftViewSet, basename='register-shift')
router.register('expenses', StoreExpenseViewSet, basename='store-expense')

urlpatterns = [
    path('dashboard/', DashboardAnalyticsView.as_view(), name='dashboard'),
    path('reports/summary/', SalesSummaryReportView.as_view(), name='sales-report-summary'),
    path('reports/profit/', ProfitReportView.as_view(), name='sales-report-profit'),
    path(
        'reports/returns-by-cashier/',
        ReturnsByCashierReportView.as_view(),
        name='sales-report-returns-by-cashier',
    ),
    path('reports/export/', ReportExportView.as_view(), name='sales-report-export'),
    path('', include(router.urls)),
]
