from decimal import Decimal

from django.utils import timezone
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from core.mixins import ShopScopedViewSetMixin, SoftDeleteViewSetMixin
from core.permissions import HasActiveSubscription, HasPermission

from .filters import (
    GRNFilter,
    SupplierFilter,
    SupplierLedgerEntryFilter,
    SupplierPaymentFilter,
    SupplierReturnFilter,
)
from .models import (
    GRN,
    Supplier,
    SupplierLedgerEntry,
    SupplierPayment,
    SupplierReturn,
)
from .serializers import (
    GRNCreateSerializer,
    GRNSerializer,
    SupplierLedgerEntrySerializer,
    SupplierPaymentCreateSerializer,
    SupplierPaymentReverseSerializer,
    SupplierPaymentSerializer,
    SupplierReturnCreateSerializer,
    SupplierReturnSerializer,
    SupplierSerializer,
)
from .services import (
    ZERO_MONEY,
    annotate_grn_allocations,
    annotate_supplier_balances,
    build_payables_aging_report,
    reverse_supplier_payment,
)

PURCHASING_ACTION_PERMISSIONS = {
    'list': ('purchasing.view', 'purchasing.manage'),
    'retrieve': ('purchasing.view', 'purchasing.manage'),
    'ledger': ('purchasing.view', 'purchasing.manage'),
    'create': 'purchasing.manage',
    'update': 'purchasing.manage',
    'partial_update': 'purchasing.manage',
    'destroy': 'purchasing.manage',
    'restore': 'purchasing.manage',
    'reverse': 'purchasing.manage',
}


def _assert_financial_ap_role(user, *, allow_inventory_manager: bool = False):
    """
    Enforces strict Accounts Payable separation-of-duties role checks:
    - Financial AP workflows (`SupplierPaymentViewSet`, `SupplierLedgerEntryViewSet`,
      `PayablesAgingReportView`) require `OWNER`, `MANAGER`, or `ACCOUNTANT`
      (`allow_inventory_manager=False`), blocking `INVENTORY_MANAGER` from issuing
      supplier payments or outgoing PD cheques.
    - Operational stock returns (`SupplierReturnViewSet`) permit `INVENTORY_MANAGER`
      (`allow_inventory_manager=True`) because returning damaged/expired stock
      deducts physical `ProductBatch` and `Product.stock_quantity` inventory.
    """
    allowed = {'OWNER', 'MANAGER', 'ACCOUNTANT'}
    if allow_inventory_manager:
        allowed.add('INVENTORY_MANAGER')
    if getattr(user, 'role', None) not in allowed:
        raise PermissionDenied('Only authorized Owners, Managers, or Accountants may access supplier payables.')


class SupplierViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Supplier directory, ledger-derived balances, and statement endpoint (`/api/purchasing/suppliers/`).
    """

    queryset = annotate_supplier_balances(Supplier.objects.all())
    serializer_class = SupplierSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SupplierFilter
    search_fields = ['name', 'contact_person', 'phone']
    ordering_fields = ['name', 'derived_net_balance', 'created_at']
    ordering = ['name']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def perform_destroy(self, instance):
        if instance.total_payable_balance > Decimal('0.00'):
            raise ValidationError(
                {'detail': 'Cannot delete a supplier with an outstanding payable balance.'}
            )
        super().perform_destroy(instance)

    @action(detail=True, methods=['get'], url_path='ledger')
    def ledger(self, request, public_id=None):
        """
        Full Accounts Payable statement for a Supplier:
        GET /api/purchasing/suppliers/{public_id}/ledger/
        Returns derived payable/advance summary, open GRNs with unpaid balances,
        and chronological immutable ledger entries with running balances.
        """
        _assert_financial_ap_role(request.user)
        supplier = self.get_object()
        shop = request.user.shop
        today = timezone.localdate()

        grns = annotate_grn_allocations(
            GRN.objects.filter(shop=shop, supplier=supplier)
        ).order_by('received_date', 'created_at', 'id')

        open_grns = []
        for g in grns:
            alloc = Decimal(getattr(g, 'allocated_paid_agg', ZERO_MONEY) or ZERO_MONEY)
            ret = Decimal(getattr(g, 'returned_credit_agg', ZERO_MONEY) or ZERO_MONEY)
            remaining = max(ZERO_MONEY, (g.total_amount - g.amount_paid - alloc - ret).quantize(Decimal('0.01')))
            if remaining > ZERO_MONEY:
                open_grns.append({
                    'id': g.id,
                    'public_id': str(g.public_id),
                    'grn_number': g.grn_number,
                    'supplier_invoice_number': g.supplier_invoice_number,
                    'received_date': g.received_date.isoformat(),
                    'age_days': max(0, (today - g.received_date).days),
                    'total_amount': f'{g.total_amount:.2f}',
                    'amount_paid': f'{g.amount_paid:.2f}',
                    'allocated_paid_amount': f'{alloc:.2f}',
                    'returned_credit_amount': f'{ret:.2f}',
                    'remaining_unpaid': f'{remaining:.2f}',
                })

        entries_qs = (
            SupplierLedgerEntry.objects.filter(shop=shop, supplier=supplier)
            .select_related('supplier', 'grn', 'payment', 'supplier_return', 'created_by')
            .order_by('created_at', 'id')
        )
        entries_data = []
        running_balance = Decimal('0.00')
        serialized_list = SupplierLedgerEntrySerializer(entries_qs, many=True).data
        for raw_entry, ser_entry in zip(entries_qs, serialized_list, strict=True):
            running_balance = (
                running_balance + raw_entry.debit_amount - raw_entry.credit_amount
            ).quantize(Decimal('0.01'))
            entries_data.append({
                **ser_entry,
                'running_balance': f'{running_balance:.2f}',
            })

        return Response(
            {
                'supplier': SupplierSerializer(supplier).data,
                'open_grns': open_grns,
                'entries': entries_data,
            },
            status=status.HTTP_200_OK,
        )


class GRNViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Immutable Goods Received Notes (`/api/purchasing/grns/`).
    Hard deletes and mutations after creation are forbidden.
    """

    queryset = annotate_grn_allocations(
        GRN.objects.all()
        .select_related('supplier', 'received_by')
        .prefetch_related('items__product', 'items__unit')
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
        hydrated = self.get_queryset().get(pk=grn.pk)
        response_serializer = GRNSerializer(hydrated, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'GRNs are immutable financial records and cannot be deleted.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )


class SupplierPaymentViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Immutable Supplier Payment vouchers (`/api/purchasing/payments/`).
    Supports FIFO/manual GRN allocations, advance credit guard, Outgoing PD Cheques,
    and atomic reversals via `POST /api/purchasing/payments/{public_id}/reverse/`.
    """

    queryset = (
        SupplierPayment.objects.all()
        .select_related('supplier', 'paid_by', 'reversed_by', 'cheque_record')
        .prefetch_related('allocations__grn')
    )
    serializer_class = SupplierPaymentSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SupplierPaymentFilter
    search_fields = ['voucher_number', 'reference_number', 'supplier__name']
    ordering_fields = ['payment_date', 'amount_paid', 'created_at']
    ordering = ['-created_at']
    http_method_names = ['get', 'post', 'delete', 'head', 'options']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def get_serializer_class(self):
        if self.action == 'create':
            return SupplierPaymentCreateSerializer
        if self.action == 'reverse':
            return SupplierPaymentReverseSerializer
        return SupplierPaymentSerializer

    def list(self, request, *args, **kwargs):
        _assert_financial_ap_role(request.user)
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        _assert_financial_ap_role(request.user)
        return super().retrieve(request, *args, **kwargs)

    def create(self, request, *args, **kwargs):
        _assert_financial_ap_role(request.user)
        serializer = SupplierPaymentCreateSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        payment = serializer.save()
        hydrated = self.get_queryset().get(pk=payment.pk)
        return Response(
            SupplierPaymentSerializer(hydrated, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'], url_path='reverse')
    def reverse(self, request, public_id=None):
        _assert_financial_ap_role(request.user)
        payment = self.get_object()
        serializer = SupplierPaymentReverseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reversed_payment = reverse_supplier_payment(
            shop=request.user.shop,
            actor=request.user,
            payment=payment,
            reason=serializer.validated_data['reason'],
        )
        hydrated = self.get_queryset().get(pk=reversed_payment.pk)
        return Response(
            SupplierPaymentSerializer(hydrated, context={'request': request}).data,
            status=status.HTTP_200_OK,
        )

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'Supplier payments are immutable financial records and cannot be deleted.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )


class SupplierReturnViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Supplier Return / Debit Notes (`/api/purchasing/returns/`).
    Deducts unsold stock and posts a `SUPPLIER_RETURN` credit onto the supplier ledger.
    """

    queryset = (
        SupplierReturn.objects.all()
        .select_related('supplier', 'grn', 'created_by')
        .prefetch_related('items__product', 'items__batch')
    )
    serializer_class = SupplierReturnSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SupplierReturnFilter
    search_fields = ['debit_note_number', 'supplier__name', 'reason']
    ordering_fields = ['total_amount', 'created_at']
    ordering = ['-created_at']
    http_method_names = ['get', 'post', 'delete', 'head', 'options']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def get_serializer_class(self):
        if self.action == 'create':
            return SupplierReturnCreateSerializer
        return SupplierReturnSerializer

    def list(self, request, *args, **kwargs):
        # INVENTORY_MANAGER may inspect operational goods-return notes alongside GRNs.
        _assert_financial_ap_role(request.user, allow_inventory_manager=True)
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        _assert_financial_ap_role(request.user, allow_inventory_manager=True)
        return super().retrieve(request, *args, **kwargs)

    def create(self, request, *args, **kwargs):
        # Remains open to INVENTORY_MANAGER for physical damaged/expired stock returns;
        # financial AP payments & outgoing PD cheques remain strictly locked above.
        _assert_financial_ap_role(request.user, allow_inventory_manager=True)
        serializer = SupplierReturnCreateSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        sup_ret = serializer.save()
        hydrated = self.get_queryset().get(pk=sup_ret.pk)
        return Response(
            SupplierReturnSerializer(hydrated, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'Supplier returns are immutable debit note records and cannot be deleted.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )


class SupplierLedgerEntryViewSet(ShopScopedViewSetMixin, viewsets.ReadOnlyModelViewSet):
    """
    Read-only paginated Supplier Ledger entries (`/api/purchasing/ledger/`).
    """

    queryset = SupplierLedgerEntry.objects.all().select_related(
        'supplier', 'grn', 'payment', 'supplier_return', 'created_by'
    )
    serializer_class = SupplierLedgerEntrySerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SupplierLedgerEntryFilter
    search_fields = ['reference_number', 'supplier__name', 'notes']
    ordering_fields = ['created_at', 'debit_amount', 'credit_amount']
    ordering = ['-created_at', '-id']
    action_permissions = PURCHASING_ACTION_PERMISSIONS

    def list(self, request, *args, **kwargs):
        _assert_financial_ap_role(request.user)
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        _assert_financial_ap_role(request.user)
        return super().retrieve(request, *args, **kwargs)


class PayablesAgingReportView(APIView):
    """
    Payables Aging Report & Upcoming Outgoing PD Cheques (Next 7 Days):
    GET /api/purchasing/reports/payables-aging/
    """

    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = ('purchasing.view', 'purchasing.manage')

    def get(self, request, *args, **kwargs):
        user = getattr(request, 'user', None)
        shop = getattr(user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied('Active shop membership required.')
        _assert_financial_ap_role(user)
        data = build_payables_aging_report(shop)
        return Response(data, status=status.HTTP_200_OK)
