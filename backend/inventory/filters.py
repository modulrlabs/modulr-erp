from datetime import timedelta

import django_filters
from django.db.models import F
from django.utils import timezone

from core.filters import ShopScopedUUIDFilter

from .models import Product, ProductBatch, StockAdjustment


class ProductFilter(django_filters.FilterSet):
    category__public_id = ShopScopedUUIDFilter(
        field_name='category__public_id',
        lookup_path='category__public_id',
        shop_path='category__shop',
    )
    low_stock = django_filters.BooleanFilter(method='filter_low_stock')

    class Meta:
        model = Product
        fields = ['category__public_id', 'low_stock']

    def filter_low_stock(self, queryset, name, value):
        if value is True:
            return queryset.filter(stock_quantity__lte=F('reorder_level'))
        if value is False:
            return queryset.filter(stock_quantity__gt=F('reorder_level'))
        return queryset


class ProductBatchFilter(django_filters.FilterSet):
    product = ShopScopedUUIDFilter(
        field_name='product',
        lookup_path='product__public_id',
        shop_path='product__shop',
    )
    has_stock = django_filters.BooleanFilter(method='filter_has_stock')
    expiring_within_days = django_filters.NumberFilter(method='filter_expiring_within_days')

    class Meta:
        model = ProductBatch
        fields = ['product', 'has_stock', 'expiring_within_days']

    def filter_has_stock(self, queryset, name, value):
        if value is True:
            return queryset.filter(quantity_remaining__gt=0)
        if value is False:
            return queryset.filter(quantity_remaining__lte=0)
        return queryset

    def filter_expiring_within_days(self, queryset, name, value):
        if value is None:
            return queryset
        days = int(value)
        if days < 0:
            return queryset.none()
        cutoff = timezone.localdate() + timedelta(days=days)
        return queryset.filter(expiry_date__isnull=False, expiry_date__lte=cutoff)


class StockAdjustmentFilter(django_filters.FilterSet):
    product = ShopScopedUUIDFilter(
        field_name='product',
        lookup_path='product__public_id',
        shop_path='product__shop',
    )
    adjustment_type = django_filters.CharFilter(field_name='adjustment_type', lookup_expr='iexact')
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')

    class Meta:
        model = StockAdjustment
        fields = ['product', 'adjustment_type', 'date_from', 'date_to']
