"""
URL configuration for config project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.1/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularRedocView,
    SpectacularSwaggerView,
)
from rest_framework.routers import DefaultRouter

from core.urls import router as core_router
from core.views import (
    OnboardingApplyView,
    OnboardingTemplatesView,
    PlatformShopListView,
    PlatformShopSubscriptionUpdateView,
    PublicPromoStatusView,
    ShopSettingsView,
    StaffViewSet,
    SubmitSubscriptionPaymentView,
)
from sales.views import DashboardSummaryView

from .health import HealthCheckView

staff_router = DefaultRouter()
staff_router.register(r'staff', StaffViewSet, basename='staff')


def api_root_view(request):
    """
    Root endpoint view providing API health status and available routes.
    """
    return JsonResponse({
        "status": "healthy",
        "project": "Businezz ERP + POS Multi-Tenant SaaS",
        "version": "1.0.0",
        "documentation": {
            "swagger_ui": "/api/docs/",
            "redoc": "/api/redoc/",
            "openapi_schema": "/api/schema/",
        },
        "endpoints": {
            "admin_panel": "/admin/",
            "auth": {
                "register": "/api/auth/register/",
                "login": "/api/auth/login/",
                "refresh": "/api/auth/token/refresh/",
                "logout": "/api/auth/logout/",
                "me": "/api/auth/me/",
            },
            "core": {
                "audit_logs": "/api/core/audit-logs/",
            },
            "inventory": {
                "categories": "/api/inventory/categories/",
                "products": "/api/inventory/products/",
                "by_barcode": "/api/inventory/products/by-barcode/?code=<barcode>",
                "upload_csv": "/api/inventory/products/upload-csv/",
            },
            "sales": {
                "invoices": "/api/sales/invoices/",
                "dashboard": "/api/sales/dashboard/",
                "customers": "/api/sales/customers/",
                "credit_payments": "/api/sales/credit-payments/",
                "pd_cheques": "/api/sales/pd-cheques/",
                "upcoming_cheques": "/api/sales/pd-cheques/upcoming/",
            },
            "purchasing": {
                "suppliers": "/api/purchasing/suppliers/",
                "grns": "/api/purchasing/grns/",
                "payments": "/api/purchasing/payments/",
            },
        }
    })


urlpatterns = [
    path('', api_root_view, name='api_root'),
    path('api/health/', HealthCheckView.as_view(), name='health-check'),
    path('admin/', admin.site.urls),
    path('api/schema/', SpectacularAPIView.as_view(), name='schema'),
    path('api/docs/', SpectacularSwaggerView.as_view(url_name='schema'), name='swagger-ui'),
    path('api/redoc/', SpectacularRedocView.as_view(url_name='schema'), name='redoc'),
    path('api/auth/', include('core.urls')),
    path('api/public/promo-status/', PublicPromoStatusView.as_view(), name='public-promo-status'),
    path('api/', include((staff_router.urls, 'staff'))),
    path('api/core/shop-settings/', ShopSettingsView.as_view(), name='shop-settings'),
    path(
        'api/core/onboarding/templates/',
        OnboardingTemplatesView.as_view(),
        name='onboarding-templates',
    ),
    path(
        'api/core/onboarding/apply/',
        OnboardingApplyView.as_view(),
        name='onboarding-apply',
    ),
    path(
        'api/core/subscription/submit-payment/',
        SubmitSubscriptionPaymentView.as_view(),
        name='submit-subscription-payment',
    ),
    path('api/core/', include((core_router.urls, 'core'))),
    path('api/platform/shops/', PlatformShopListView.as_view(), name='platform-shops'),
    path(
        'api/platform/shops/<str:shop_id>/subscription/',
        PlatformShopSubscriptionUpdateView.as_view(),
        name='platform-shop-subscription',
    ),
    path('api/dashboard/summary/', DashboardSummaryView.as_view(), name='dashboard-summary'),
    path('api/inventory/', include('inventory.urls')),
    path('api/sales/', include('sales.urls')),
    path('api/purchasing/', include('purchasing.urls')),
    path('api/billing/', include('billing.urls')),
]
