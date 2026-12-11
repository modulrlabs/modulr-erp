import uuid

import django_filters
from rest_framework.exceptions import ValidationError

from .models import AuditLog


def parse_uuid_query_param(raw_value: str | None, *, param_name: str = 'id') -> uuid.UUID | None:
    """
    Strictly parse a query parameter expecting a UUID `public_id`.
    Returns None when omitted/empty; raises DRF ValidationError (HTTP 400) for integers
    or malformed strings so invalid inputs never propagate to integer PK conversions (500).
    """
    if raw_value is None:
        return None
    cleaned = str(raw_value).strip()
    if not cleaned:
        return None
    try:
        return uuid.UUID(cleaned)
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValidationError({param_name: f"Invalid UUID for '{param_name}'."}) from exc


class ShopScopedUUIDFilter(django_filters.CharFilter):
    """
    Strict UUID `public_id` FilterSet field that rejects non-UUID inputs (e.g. integers or garbage)
    with HTTP 400 ValidationError and always scopes lookup to the requesting user's `shop`.
    """

    def __init__(self, *args, lookup_path: str, shop_path: str | None = None, **kwargs):
        self.lookup_path = lookup_path
        self.shop_path = shop_path
        super().__init__(*args, **kwargs)

    def filter(self, qs, value):
        parsed = parse_uuid_query_param(value, param_name=self.field_name or 'id')
        if parsed is None:
            return qs
        filter_kwargs = {self.lookup_path: parsed}
        if self.shop_path and getattr(self, 'parent', None) is not None:
            request = getattr(self.parent, 'request', None)
            shop = getattr(getattr(request, 'user', None), 'shop', None)
            if shop is not None:
                filter_kwargs[self.shop_path] = shop
            else:
                return qs.none()
        return qs.filter(**filter_kwargs)


class AuditLogFilter(django_filters.FilterSet):
    action = django_filters.CharFilter(field_name='action', lookup_expr='iexact')
    actor__public_id = django_filters.UUIDFilter(field_name='actor__public_id')
    target_model = django_filters.CharFilter(field_name='target_model', lookup_expr='iexact')
    date_from = django_filters.DateFilter(field_name='created_at__date', lookup_expr='gte')
    date_to = django_filters.DateFilter(field_name='created_at__date', lookup_expr='lte')

    class Meta:
        model = AuditLog
        fields = ['action', 'actor__public_id', 'target_model', 'date_from', 'date_to']
