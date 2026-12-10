import django_filters

from .models import (
    Customer,
    Invoice,
    PDCheque,
    PriceListItem,
    RegisterShift,
    SalesReturn,
    StoreExpense,
)


class InvoiceFilter(django_filters.FilterSet):
    status = django_filters.CharFilter(field_name='status', lookup_expr='iexact')
    payment_method = django_filters.CharFilter(field_name='payment_method', lookup_expr='iexact')
    is_offline_synced = django_filters.BooleanFilter(field_name='is_offline_synced')
    sync_review_status = django_filters.CharFilter(
        field_name='sync_review_status',
        lookup_expr='iexact',
    )
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')
    customer = django_filters.NumberFilter(field_name='customer_id')

    class Meta:
        model = Invoice
        fields = [
            'status',
            'payment_method',
            'is_offline_synced',
            'sync_review_status',
            'date_from',
            'date_to',
            'customer',
        ]


class CustomerFilter(django_filters.FilterSet):
    has_credit = django_filters.BooleanFilter(method='filter_has_credit')

    class Meta:
        model = Customer
        fields = ['has_credit']

    def filter_has_credit(self, queryset, name, value):
        if value is True:
            return queryset.filter(total_credit_balance__gt=0)
        if value is False:
            return queryset.filter(total_credit_balance__lte=0)
        return queryset


class PDChequeFilter(django_filters.FilterSet):
    direction = django_filters.CharFilter(field_name='direction', lookup_expr='iexact')
    status = django_filters.CharFilter(field_name='status', lookup_expr='iexact')
    due_from = django_filters.DateFilter(field_name='due_date', lookup_expr='gte')
    due_to = django_filters.DateFilter(field_name='due_date', lookup_expr='lte')

    class Meta:
        model = PDCheque
        fields = ['direction', 'status', 'due_from', 'due_to']


class RegisterShiftFilter(django_filters.FilterSet):
    status = django_filters.CharFilter(field_name='status', lookup_expr='iexact')
    counter_name = django_filters.CharFilter(field_name='counter_name', lookup_expr='icontains')
    date_from = django_filters.DateFilter(field_name='opened_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='opened_at__date', lookup_expr='lte')

    class Meta:
        model = RegisterShift
        fields = ['status', 'counter_name', 'date_from', 'date_to']


class StoreExpenseFilter(django_filters.FilterSet):
    category = django_filters.CharFilter(field_name='category', lookup_expr='iexact')
    payment_method = django_filters.CharFilter(field_name='payment_method', lookup_expr='iexact')
    start_date = django_filters.DateFilter(field_name='expense_date', lookup_expr='gte')
    end_date = django_filters.DateFilter(field_name='expense_date', lookup_expr='lte')
    date_from = django_filters.DateFilter(field_name='expense_date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='expense_date', lookup_expr='lte')

    class Meta:
        model = StoreExpense
        fields = ['category', 'payment_method', 'start_date', 'end_date', 'date_from', 'date_to']


class SalesReturnFilter(django_filters.FilterSet):
    refund_method = django_filters.CharFilter(field_name='refund_method', lookup_expr='iexact')
    processed_by = django_filters.NumberFilter(field_name='processed_by_id')
    invoice = django_filters.NumberFilter(field_name='invoice_id')
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')

    class Meta:
        model = SalesReturn
        fields = ['refund_method', 'processed_by', 'invoice', 'date_from', 'date_to']


class PriceListItemFilter(django_filters.FilterSet):
    price_list = django_filters.NumberFilter(field_name='price_list_id')
    price_list_public_id = django_filters.UUIDFilter(field_name='price_list__public_id')
    product = django_filters.NumberFilter(field_name='product_id')
    unit = django_filters.NumberFilter(field_name='unit_id')

    class Meta:
        model = PriceListItem
        fields = ['price_list', 'price_list_public_id', 'product', 'unit']
