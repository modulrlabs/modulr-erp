from decimal import Decimal

import django_filters

from .models import GRN, Supplier, SupplierLedgerEntry, SupplierPayment, SupplierReturn


class SupplierFilter(django_filters.FilterSet):
    has_payable = django_filters.BooleanFilter(method='filter_has_payable')

    class Meta:
        model = Supplier
        fields = ['has_payable']

    def filter_has_payable(self, queryset, name, value):
        if value is True:
            return queryset.filter(derived_net_balance__gt=Decimal('0.00'))
        if value is False:
            return queryset.filter(derived_net_balance__lte=Decimal('0.00'))
        return queryset


class GRNFilter(django_filters.FilterSet):
    supplier = django_filters.UUIDFilter(field_name='supplier__public_id')
    payment_method = django_filters.CharFilter(field_name='payment_method', lookup_expr='iexact')
    date_from = django_filters.DateFilter(field_name='received_date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='received_date', lookup_expr='lte')

    class Meta:
        model = GRN
        fields = ['supplier', 'payment_method', 'date_from', 'date_to']


class SupplierPaymentFilter(django_filters.FilterSet):
    supplier = django_filters.UUIDFilter(field_name='supplier__public_id')
    payment_method = django_filters.CharFilter(field_name='payment_method', lookup_expr='iexact')
    status = django_filters.CharFilter(field_name='status', lookup_expr='iexact')
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')

    class Meta:
        model = SupplierPayment
        fields = ['supplier', 'payment_method', 'status', 'date_from', 'date_to']


class SupplierReturnFilter(django_filters.FilterSet):
    supplier = django_filters.UUIDFilter(field_name='supplier__public_id')
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')

    class Meta:
        model = SupplierReturn
        fields = ['supplier', 'date_from', 'date_to']


class SupplierLedgerEntryFilter(django_filters.FilterSet):
    supplier = django_filters.UUIDFilter(field_name='supplier__public_id')
    entry_type = django_filters.CharFilter(field_name='entry_type', lookup_expr='iexact')
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')

    class Meta:
        model = SupplierLedgerEntry
        fields = ['supplier', 'entry_type', 'date_from', 'date_to']
