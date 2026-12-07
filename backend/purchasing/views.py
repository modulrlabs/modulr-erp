from decimal import Decimal

from rest_framework import permissions, status, viewsets
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from core.mixins import ShopScopedViewSetMixin, SoftDeleteViewSetMixin
from core.permissions import HasActiveSubscription, HasPermission

from .filters import GRNFilter, SupplierFilter, SupplierPaymentFilter
from .models import GRN, Supplier, SupplierPayment
from .serializers import (
    GRNCreateSerializer,
    GRNSerializer,
    SupplierPaymentSerializer,
    SupplierSerializer,
)

PURCHASING_ACTION_PERMISSIONS = {
    'list': ('purchasing.view', 'purchasing.manage'),
    'retrieve': ('purchasing.view', 'purchasing.manage'),
    'create': 'purchasing.manage',
    'update': 'purchasing.manage',
    'partial_update': 'purchasing.manage',
    'destroy': 'purchasing.manage',
    'restore': 'purchasing.manage',
}


class SupplierViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Supplier directory and payable balances (`/api/purchasing/suppliers/`).
    """

    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SupplierFilter
    search_fields = ['name', 'contact_person', 'phone']
    ordering_fields = ['name', 'total_payable_balance', 'created_at']
    ordering = ['name']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def perform_destroy(self, instance):
        if instance.total_payable_balance > Decimal('0.00'):
            raise ValidationError(
                {'detail': 'Cannot delete a supplier with an outstanding payable balance.'}
            )
        super().perform_destroy(instance)


class GRNViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Immutable Goods Received Notes (`/api/purchasing/grns/`).
    Hard deletes and mutations after creation are forbidden.
    """

    queryset = (
        GRN.objects.all()
        .select_related('supplier', 'received_by')
        .prefetch_related('items__product')
    )
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = GRNFilter
    search_fields = ['grn_number', 'supplier_invoice_number', 'supplier__name']
    ordering_fields = ['received_date', 'total_amount', 'created_at']
    ordering = ['-created_at']
    http_method_names = ['get', 'post', 'delete', 'head', 'options']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def get_serializer_class(self):
        if self.action == 'create':
            return GRNCreateSerializer
        return GRNSerializer

    def create(self, request, *args, **kwargs):
        serializer = GRNCreateSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        grn = serializer.save()
        response_serializer = GRNSerializer(grn, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'GRNs are immutable financial records and cannot be deleted.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )


class SupplierPaymentViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Immutable Supplier Payment settlements (`/api/purchasing/payments/`).
    """

    queryset = SupplierPayment.objects.all().select_related('supplier', 'paid_by')
    serializer_class = SupplierPaymentSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SupplierPaymentFilter
    search_fields = ['reference_number', 'supplier__name']
    ordering_fields = ['amount_paid', 'created_at']
    ordering = ['-created_at']
    http_method_names = ['get', 'post', 'delete', 'head', 'options']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'Supplier payments are immutable financial records and cannot be deleted.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )
