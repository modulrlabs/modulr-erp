from django.urls import include, path
from rest_framework.routers import DefaultRouter

from core.bulk_import import make_import_views

from .views import (
    CategoryViewSet,
    ProductBatchViewSet,
    ProductViewSet,
    StockAdjustmentViewSet,
    UnitOfMeasureViewSet,
)

ProductImportTemplateView, ProductImportValidateView, ProductImportCommitView = make_import_views('products')

router = DefaultRouter()
router.register('categories', CategoryViewSet, basename='category')
router.register('units', UnitOfMeasureViewSet, basename='unit-of-measure')
router.register('products', ProductViewSet, basename='product')
router.register('batches', ProductBatchViewSet, basename='product-batch')
router.register('adjustments', StockAdjustmentViewSet, basename='stock-adjustment')

urlpatterns = [
    path('import/template/', ProductImportTemplateView.as_view(), name='inventory-import-template'),
    path('import/validate/', ProductImportValidateView.as_view(), name='inventory-import-validate'),
    path('import/commit/', ProductImportCommitView.as_view(), name='inventory-import-commit'),
    path('', include(router.urls)),
]
