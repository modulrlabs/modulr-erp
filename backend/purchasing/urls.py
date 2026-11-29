from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import GRNViewSet, SupplierPaymentViewSet, SupplierViewSet

router = DefaultRouter()
router.register('suppliers', SupplierViewSet, basename='supplier')
router.register('grns', GRNViewSet, basename='grn')
router.register('payments', SupplierPaymentViewSet, basename='supplier-payment')

urlpatterns = [
    path('', include(router.urls)),
]
