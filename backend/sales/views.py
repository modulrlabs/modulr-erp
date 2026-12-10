import uuid
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import IntegrityError, models, transaction
from django.db.models import Count, F, Prefetch, Q, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from core.audit import log_audit_event
from core.bulk_import import build_spreadsheet_response
from core.mixins import ShopScopedViewSetMixin, SoftDeleteViewSetMixin
from core.models import Shop, ShopSettings
from core.pagination import StandardResultsSetPagination
from core.permissions import (
    EnforcePasswordChange,
    HasActiveSubscription,
    HasPermission,
    IsShopOwnerOrManager,
)
from core.rbac import get_request_permissions
from inventory.models import Product, StockMovement

from .filters import (
    CustomerFilter,
    InvoiceFilter,
    PDChequeFilter,
    PriceListItemFilter,
    RegisterShiftFilter,
    SalesReturnFilter,
    StoreExpenseFilter,
)
from .models import (
    CreditPayment,
    Customer,
    Invoice,
    InvoiceItem,
    PDCheque,
    PriceList,
    PriceListItem,
    RegisterShift,
    SalesReturn,
    SalesReturnItem,
    StoreExpense,
)
from .permissions import IsCreditModuleEnabled
from .pos_helpers import compute_invoice_tax
from .pricing_service import (
    evaluate_below_cost_lines,
    resolve_explicit_price_list,
    resolve_line_price,
    resolve_line_unit_and_qty,
)
from .returns_service import (
    compute_net_refund_unit_and_line,
    generate_credit_note_number,
    process_sales_return,
)
from .serializers import (
    CreditPaymentSerializer,
    CustomerSerializer,
    InvoiceCheckoutSerializer,
    InvoiceSerializer,
    InvoiceVoidSerializer,
    PDChequeSerializer,
    PriceListItemSerializer,
    PriceListSerializer,
    PricePreviewRequestSerializer,
    RegisterShiftCloseSerializer,
    RegisterShiftOpenSerializer,
    RegisterShiftSerializer,
    SalesReturnCreateSerializer,
    SalesReturnSerializer,
    Stage9SalesReturnCreateSerializer,
    StoreExpenseSerializer,
    annotate_register_shift_totals,
    compute_shift_totals,
)


class CustomerViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing customers and their credit accounts.
    Guarded by 'enable_credit_module', RBAC v2 permissions, and scoped to active shop tenant.
    """
    queryset = Customer.objects.all()
    serializer_class = CustomerSerializer
    permission_classes = [permissions.IsAuthenticated, IsCreditModuleEnabled, HasPermission, HasActiveSubscription]
    filterset_class = CustomerFilter
    search_fields = ['name', 'phone']
    ordering_fields = ['name', 'total_credit_balance', 'created_at']
    ordering = ['name']
    action_permissions = {
        'list': ('credit.view_customers', 'credit.lookup_customers'),
        'retrieve': ('credit.view_customers', 'credit.lookup_customers'),
        'create': 'credit.manage_customers',
        'update': 'credit.manage_customers',
        'partial_update': 'credit.manage_customers',
        'destroy': 'credit.manage_customers',
        'restore': 'credit.manage_customers',
    }

    def perform_destroy(self, instance):
        if instance.total_credit_balance > Decimal('0.00'):
            raise ValidationError(
                {"detail": "Cannot delete a customer with an outstanding credit balance."}
            )
        super().perform_destroy(instance)

    def get_queryset(self):
        queryset = super().get_queryset()
        # Preserve backwards compatibility for ?has_debt=true
        has_debt = self.request.query_params.get('has_debt', '').lower()
        if has_debt in ('true', '1'):
            queryset = queryset.filter(total_credit_balance__gt=0)
        return queryset


class InvoiceViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for POS Invoices and Sales Transactions.
    Supports atomic checkout on POST, and full itemized retrieval on GET.
    Scoped to active shop tenant via ShopScopedViewSetMixin.

    IMMUTABILITY:
    Hard deletion is forbidden (HTTP 405). Voiding and returns provide
    fiscal auditability while restoring stock and adjusting credit balances.
    """
    queryset = (
        Invoice.objects.all()
        .select_related(
            'shop',
            'customer',
            'cashier',
            'shift',
            'offline_device',
            'sync_resolved_by',
            'voided_by',
            'price_list_used',
            'price_override_approved_by',
        )
        .prefetch_related(
            Prefetch(
                'items',
                queryset=InvoiceItem.objects.select_related('product', 'unit'),
            ),
            Prefetch(
                'returns',
                queryset=SalesReturn.objects.select_related(
                    'invoice',
                    'shift',
                    'exchange_invoice',
                    'processed_by',
                    'approved_by',
                ).prefetch_related(
                    Prefetch(
                        'items',
                        queryset=SalesReturnItem.objects.select_related('product', 'unit'),
                    )
                ),
            ),
        )
    )
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = InvoiceFilter
    search_fields = ['invoice_number', 'offline_bill_number', 'customer__name', 'customer__phone']
    ordering_fields = ['created_at', 'total_amount']
    ordering = ['-created_at']
    action_permissions = {
        'create': 'sales.pos_checkout',
        'list': ('sales.view_all_invoices', 'sales.view_own_invoices'),
        'retrieve': ('sales.view_all_invoices', 'sales.view_own_invoices'),
        'void': 'sales.void_invoice',
        'return_goods': 'sales.return_invoice',
        'destroy': 'sales.void_invoice',
    }

    def get_queryset(self):
        queryset = super().get_queryset()

        perms = get_request_permissions(self.request)
        if 'sales.view_all_invoices' not in perms:
            if 'sales.view_own_invoices' in perms:
                queryset = queryset.filter(cashier=self.request.user)
            else:
                return queryset.none()

        return queryset

    def get_serializer_class(self):
        if self.action == 'create':
            return InvoiceCheckoutSerializer
        return InvoiceSerializer

    def destroy(self, request, *args, **kwargs):
        """
        Block hard deletes of invoices to satisfy fiscal and regulatory compliance.
        """
        return Response(
            {"detail": "Invoices are legally immutable financial records and cannot be deleted. Use void or return."},
            status=status.HTTP_405_METHOD_NOT_ALLOWED
        )

    def create(self, request, *args, **kwargs):
        """
        Custom create to execute atomic checkout with Idempotency-Key support,
        returning rich InvoiceSerializer response.
        """
        user = getattr(request, 'user', None)
        shop = getattr(user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        # Check client-supplied Idempotency-Key header for duplicate requests
        idempotency_key = request.headers.get('Idempotency-Key', '').strip() or None
        if idempotency_key:
            existing_invoice = Invoice.objects.filter(
                shop=shop,
                idempotency_key=idempotency_key
            ).first()
            if existing_invoice:
                response_serializer = InvoiceSerializer(existing_invoice, context={'request': request})
                return Response(response_serializer.data, status=status.HTTP_200_OK)

        checkout_serializer = InvoiceCheckoutSerializer(
            data=request.data,
            context={'request': request}
        )
        checkout_serializer.is_valid(raise_exception=True)

        try:
            invoice = checkout_serializer.save(idempotency_key=idempotency_key)
        except IntegrityError:
            # Handle concurrent race condition for duplicate idempotency key
            if idempotency_key:
                existing_invoice = Invoice.objects.filter(
                    shop=shop,
                    idempotency_key=idempotency_key
                ).first()
                if existing_invoice:
                    response_serializer = InvoiceSerializer(existing_invoice, context={'request': request})
                    return Response(response_serializer.data, status=status.HTTP_200_OK)
            raise

        response_serializer = InvoiceSerializer(invoice, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)

    @action(
        detail=True,
        methods=['post'],
        url_path='void',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    )
    def void(self, request, public_id=None):
        """
        Void an existing invoice: POST /api/sales/invoices/{public_id}/void/
        - Permission: IsShopOwner only (Cashiers receive 403 Forbidden).
        - Restores all product stock and creates VOID_RESTORE StockMovement entries.
        - Reverses outstanding customer credit balance if applicable.
        - Excludes invoice from future dashboard aggregations.
        """
        invoice = self.get_object()
        shop = request.user.shop

        serializer = InvoiceVoidSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reason = serializer.validated_data['reason']

        if invoice.status == Invoice.Status.VOIDED:
            return Response(
                {"detail": "This invoice is already voided."},
                status=status.HTTP_400_BAD_REQUEST
            )

        if invoice.returns.exists():
            return Response(
                {"detail": "Cannot void an invoice that already has processed returns. Use return instead."},
                status=status.HTTP_400_BAD_REQUEST
            )

        with transaction.atomic():
            # Lock invoice record
            locked_invoice = Invoice.objects.select_for_update().get(id=invoice.id, shop=shop)
            if locked_invoice.status == Invoice.Status.VOIDED:
                return Response(
                    {"detail": "This invoice is already voided."},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Lock products and restore stock
            items = list(locked_invoice.items.select_related('product').all())
            product_ids = [item.product_id for item in items]
            locked_products = {
                p.id: p
                for p in Product.objects.select_for_update().filter(id__in=product_ids, shop=shop)
            }

            for item in items:
                product = locked_products[item.product_id]
                product.stock_quantity += item.quantity
                product.save(update_fields=['stock_quantity', 'updated_at'])

                StockMovement.objects.create(
                    shop=shop,
                    product=product,
                    movement_type=StockMovement.MovementType.VOID_RESTORE,
                    quantity_change=item.quantity,
                    balance_after=product.stock_quantity,
                    reference_type='Invoice',
                    reference_id=str(locked_invoice.public_id),
                    notes=f"Restored from voided invoice {locked_invoice.invoice_number}: {reason}",
                    performed_by=request.user,
                )

            # Reverse customer credit if debt was incurred
            if locked_invoice.credit_amount > Decimal('0.00') and locked_invoice.customer_id:
                customer = Customer.objects.select_for_update().get(
                    id=locked_invoice.customer_id,
                    shop=shop
                )
                customer.total_credit_balance = max(
                    Decimal('0.00'),
                    customer.total_credit_balance - locked_invoice.credit_amount
                )
                customer.save(update_fields=['total_credit_balance', 'updated_at'])

            # Mark invoice voided
            locked_invoice.status = Invoice.Status.VOIDED
            locked_invoice.void_reason = reason
            locked_invoice.voided_at = timezone.now()
            locked_invoice.voided_by = request.user
            locked_invoice.save(update_fields=['status', 'void_reason', 'voided_at', 'voided_by', 'updated_at'])

            log_audit_event(
                action='INVOICE_VOIDED',
                target_model='Invoice',
                target_id=str(locked_invoice.public_id),
                shop=shop,
                actor=request.user,
                after_state={
                    'invoice_number': locked_invoice.invoice_number,
                    'reason': reason,
                    'restored_items_count': len(items),
                    'reversed_credit': locked_invoice.credit_amount,
                }
            )

        response_serializer = InvoiceSerializer(locked_invoice, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_200_OK)

    @action(
        detail=True,
        methods=['post'],
        url_path='return',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    )
    def return_goods(self, request, public_id=None):
        """
        Process partial or full merchandise return: POST /api/sales/invoices/{public_id}/return/
        - Validates return quantity does not exceed original purchased amount minus previous returns.
        - Restores returned stock and records SALES_RETURN in StockMovement.
        - Reverses outstanding customer credit debt up to remaining invoice credit, refunding any remainder in cash.
        - Updates invoice status to PARTIALLY_RETURNED or RETURNED.
        - Logs INVOICE_RETURNED in AuditLog.
        """
        invoice = self.get_object()
        shop = request.user.shop

        serializer = SalesReturnCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reason = serializer.validated_data['reason']
        items_payload = serializer.validated_data['items']

        if invoice.status == Invoice.Status.VOIDED:
            return Response(
                {"detail": "Cannot process return on a voided invoice."},
                status=status.HTTP_400_BAD_REQUEST
            )

        invoice_items_by_id = {item.id: item for item in invoice.items.all()}
        invoice_items_by_product = {item.product_id: item for item in invoice.items.all()}

        # Match input items to actual InvoiceItem records and validate returnable BASE quantities
        resolved_returns = []
        for input_item in items_payload:
            inv_item = None
            if input_item.get('invoice_item_id'):
                inv_item = invoice_items_by_id.get(input_item['invoice_item_id'])
            elif input_item.get('product_id'):
                inv_item = invoice_items_by_product.get(input_item['product_id'])

            if not inv_item:
                raise ValidationError({"items": "One or more line items do not belong to this invoice."})

            raw_unit_ref = input_item.get('unit_id') or input_item.get('unit')
            unit_info = resolve_line_unit_and_qty(
                shop,
                inv_item.product,
                raw_unit_ref=raw_unit_ref,
                qty=input_item['quantity'],
            )
            qty_to_return = unit_info['base_qty']

            # Calculate already returned quantity for this line item (always stored in BASE units)
            already_returned = (
                SalesReturnItem.objects.filter(invoice_item=inv_item)
                .aggregate(total=Sum('quantity'))['total'] or Decimal('0.000')
            )
            available_to_return = inv_item.quantity - already_returned

            if qty_to_return > available_to_return:
                raise ValidationError(
                    f"Cannot return {qty_to_return} for '{inv_item.product.name}'. "
                    f"Maximum returnable quantity is {available_to_return}."
                )

            resolved_returns.append({
                'invoice_item': inv_item,
                'quantity': qty_to_return,
                'unit': unit_info['unit'],
                'unit_name_snapshot': unit_info['unit_name'],
                'unit_factor_snapshot': unit_info['factor'],
                'qty_in_unit': unit_info['qty_in_unit'],
            })

        with transaction.atomic():
            locked_invoice = Invoice.objects.select_for_update().get(id=invoice.id, shop=shop)
            if locked_invoice.status == Invoice.Status.VOIDED:
                return Response(
                    {"detail": "Cannot process return on a voided invoice."},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Lock products
            product_ids = [r['invoice_item'].product_id for r in resolved_returns]
            locked_products = {
                p.id: p
                for p in Product.objects.select_for_update().filter(id__in=product_ids, shop=shop)
            }

            # Calculate proportional net refund value and COGS reversal
            total_refund_amount = Decimal('0.00')
            total_cost_reversed = Decimal('0.00')
            for r in resolved_returns:
                inv_item = r['invoice_item']
                qty = r['quantity']
                unit_refund_price, line_total = compute_net_refund_unit_and_line(
                    locked_invoice,
                    inv_item,
                    qty,
                    return_qty_in_unit=r.get('qty_in_unit'),
                )
                r['unit_refund_price'] = unit_refund_price
                r['line_total'] = line_total
                total_refund_amount += line_total
                total_cost_reversed += (qty * inv_item.cost_price_at_sale).quantize(
                    Decimal('0.01'), rounding=ROUND_HALF_UP
                )

            cn_number = generate_credit_note_number(shop)

            # Calculate credit reversal vs cash refund
            already_reversed_credit = (
                locked_invoice.returns.aggregate(total=Sum('credit_reversed'))['total'] or Decimal('0.00')
            )
            remaining_invoice_credit = max(
                Decimal('0.00'),
                locked_invoice.credit_amount - already_reversed_credit
            )
            credit_reversed = min(total_refund_amount, remaining_invoice_credit)
            cash_refunded = total_refund_amount - credit_reversed

            # Adjust customer debt ledger if credit is reversed
            if credit_reversed > Decimal('0.00') and locked_invoice.customer_id:
                customer = Customer.objects.select_for_update().get(
                    id=locked_invoice.customer_id,
                    shop=shop
                )
                customer.total_credit_balance = max(
                    Decimal('0.00'),
                    customer.total_credit_balance - credit_reversed
                )
                customer.save(update_fields=['total_credit_balance', 'updated_at'])

            # Create SalesReturn record
            sales_return = SalesReturn.objects.create(
                shop=shop,
                return_number=cn_number,
                credit_note_number=cn_number,
                invoice=locked_invoice,
                reason=reason,
                total_refund_amount=total_refund_amount,
                total_cost_reversed=total_cost_reversed,
                credit_reversed=credit_reversed,
                cash_refunded=cash_refunded,
                processed_by=request.user,
                approved_by=request.user,
            )

            # Create return line items and restore inventory
            for r in resolved_returns:
                inv_item = r['invoice_item']
                qty = r['quantity']
                product = locked_products[inv_item.product_id]

                product.stock_quantity += qty
                product.save(update_fields=['stock_quantity', 'updated_at'])

                SalesReturnItem.objects.create(
                    shop=shop,
                    sales_return=sales_return,
                    invoice_item=inv_item,
                    product=product,
                    unit=r.get('unit'),
                    unit_name_snapshot=r.get('unit_name_snapshot', ''),
                    unit_factor_snapshot=r.get('unit_factor_snapshot', Decimal('1.000')),
                    qty_in_unit=r.get('qty_in_unit'),
                    quantity=qty,
                    condition=SalesReturnItem.Condition.RESTOCK,
                    unit_price=r['unit_refund_price'],
                    cost_price_at_sale=inv_item.cost_price_at_sale,
                    line_total=r['line_total'],
                )

                StockMovement.objects.create(
                    shop=shop,
                    product=product,
                    movement_type=StockMovement.MovementType.SALES_RETURN,
                    quantity_change=qty,
                    balance_after=product.stock_quantity,
                    reference_type='SalesReturn',
                    reference_id=str(sales_return.public_id),
                    notes=(
                        f"Restored from return {sales_return.return_number} "
                        f"on invoice {locked_invoice.invoice_number}"
                    ),
                    performed_by=request.user,
                )

            # Update Invoice status (PARTIALLY_RETURNED vs RETURNED)
            all_fully_returned = True
            for inv_item in locked_invoice.items.all():
                total_returned_for_item = (
                    SalesReturnItem.objects.filter(invoice_item=inv_item)
                    .aggregate(total=Sum('quantity'))['total'] or Decimal('0.000')
                )
                if total_returned_for_item < inv_item.quantity:
                    all_fully_returned = False
                    break

            new_status = (
                Invoice.Status.RETURNED if all_fully_returned else Invoice.Status.PARTIALLY_RETURNED
            )
            locked_invoice.status = new_status
            locked_invoice.save(update_fields=['status', 'updated_at'])

            log_audit_event(
                action='INVOICE_RETURNED',
                target_model='Invoice',
                target_id=str(locked_invoice.public_id),
                shop=shop,
                actor=request.user,
                after_state={
                    'return_number': sales_return.return_number,
                    'invoice_number': locked_invoice.invoice_number,
                    'total_refund_amount': total_refund_amount,
                    'credit_reversed': credit_reversed,
                    'cash_refunded': cash_refunded,
                    'status': locked_invoice.status,
                }
            )

        response_serializer = SalesReturnSerializer(sales_return, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)


class SalesReturnViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Stage 9 Audit-Safe Sales Returns, Credit Notes & Exchanges (`/api/sales/returns/`).
    - Scoped to `request.user.shop` via `ShopScopedViewSetMixin` (`lookup_field = 'public_id'`).
    - CASHIER users require verified active OWNER/MANAGER approval (`approver_username` + password/PIN)
      when `require_manager_approval_for_returns` is enabled or return window has expired.
    - Immutable fiscal records: DELETE/PATCH/PUT are forbidden.
    """
    queryset = (
        SalesReturn.objects.all()
        .select_related('invoice', 'shift', 'exchange_invoice', 'processed_by', 'approved_by')
        .prefetch_related(
            Prefetch('items', queryset=SalesReturnItem.objects.select_related('product', 'unit'))
        )
    )
    serializer_class = SalesReturnSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = SalesReturnFilter
    search_fields = ['return_number', 'credit_note_number', 'invoice__invoice_number', 'reason']
    ordering_fields = ['created_at', 'total_refund_amount']
    ordering = ['-created_at']
    http_method_names = ['get', 'post', 'delete', 'head', 'options']
    action_permissions = {
        'list': ('sales.view_all_invoices', 'sales.view_own_invoices', 'sales.return_invoice'),
        'retrieve': ('sales.view_all_invoices', 'sales.view_own_invoices', 'sales.return_invoice'),
        'create': ('sales.return_invoice', 'sales.pos_checkout'),
        'destroy': ('sales.return_invoice',),
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        perms = get_request_permissions(self.request)
        if 'sales.view_all_invoices' not in perms and 'sales.return_invoice' not in perms:
            queryset = queryset.filter(processed_by=self.request.user)
        return queryset

    def create(self, request, *args, **kwargs):
        user = getattr(request, 'user', None)
        shop = getattr(user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        input_serializer = Stage9SalesReturnCreateSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        validated = input_serializer.validated_data

        invoice_ref = validated['resolved_invoice_ref']
        invoice = None
        try:
            inv_uuid = uuid.UUID(invoice_ref)
            invoice = Invoice.objects.filter(shop=shop, public_id=inv_uuid).first()
        except ValueError:
            if invoice_ref.isdigit():
                invoice = Invoice.objects.filter(shop=shop, id=int(invoice_ref)).first()

        if invoice is None:
            raise ValidationError({"original_invoice": "Invoice not found in your shop."})

        sales_return = process_sales_return(
            shop=shop,
            actor=user,
            invoice=invoice,
            validated_data=validated,
        )
        refreshed = self.get_queryset().get(pk=sales_return.pk)
        response_serializer = SalesReturnSerializer(refreshed, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)

    def destroy(self, request, *args, **kwargs):
        return Response(
            {"detail": "Sales returns / credit notes are immutable fiscal records and cannot be deleted."},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )


class CreditPaymentViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for settling customer credit accounts.
    Guarded by 'enable_credit_module', RBAC v2 permissions, and scoped to active shop tenant.
    """
    queryset = CreditPayment.objects.all().select_related('customer', 'received_by')
    serializer_class = CreditPaymentSerializer
    permission_classes = [permissions.IsAuthenticated, IsCreditModuleEnabled, HasPermission, HasActiveSubscription]
    action_permissions = {
        'list': 'credit.view_ledger',
        'retrieve': 'credit.view_ledger',
        'create': 'credit.record_payment',
        'update': 'credit.record_payment',
        'partial_update': 'credit.record_payment',
        'destroy': 'credit.record_payment',
    }

    def get_queryset(self):
        queryset = super().get_queryset()

        customer_id = self.request.query_params.get('customer')
        if customer_id:
            queryset = queryset.filter(customer_id=customer_id)

        return queryset


class PDChequeViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing Post-Dated Cheques.
    Guarded by 'enable_credit_module', RBAC v2 permissions, and scoped to active shop tenant.
    """
    queryset = PDCheque.objects.all().select_related('customer', 'supplier')
    serializer_class = PDChequeSerializer
    permission_classes = [permissions.IsAuthenticated, IsCreditModuleEnabled, HasPermission, HasActiveSubscription]
    filterset_class = PDChequeFilter
    search_fields = ['cheque_number', 'bank_name', 'customer__name', 'supplier__name']
    ordering_fields = ['due_date', 'amount', 'created_at']
    ordering = ['due_date']
    action_permissions = {
        'list': 'cheques.view',
        'retrieve': 'cheques.view',
        'upcoming': 'cheques.view',
        'create': 'cheques.manage',
        'update': 'cheques.manage',
        'partial_update': 'cheques.manage',
        'destroy': 'cheques.manage',
    }

    def perform_update(self, serializer):
        """
        Record PD_CHEQUE_UPDATED audit event when cheque status changes.
        """
        instance = self.get_object()
        old_status = instance.status
        super().perform_update(serializer)
        cheque = serializer.instance
        if old_status != cheque.status:
            log_audit_event(
                action='PD_CHEQUE_UPDATED',
                target_model='PDCheque',
                target_id=str(cheque.public_id),
                shop=cheque.shop,
                actor=self.request.user,
                before_state={'status': old_status},
                after_state={'status': cheque.status},
            )

    @action(detail=False, methods=['get'], url_path='upcoming')
    def upcoming(self, request):
        """
        Returns PENDING cheques due within the next 7 days:
        GET /api/sales/pd-cheques/upcoming/
        """
        today = timezone.localdate()
        next_week = today + timedelta(days=7)

        upcoming_cheques = self.get_queryset().filter(
            status=PDCheque.Status.PENDING,
            due_date__gte=today,
            due_date__lte=next_week
        ).order_by('due_date')

        page = self.paginate_queryset(upcoming_cheques)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)

        serializer = self.get_serializer(upcoming_cheques, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class DashboardAnalyticsView(APIView):
    """
    Owner-only business analytics endpoint: GET /api/sales/dashboard/

    ACCURACY ADJUSTMENTS:
    - Excludes VOIDED invoices completely from all financial KPIs.
    - Subtracts returned merchandise revenue and profit from total_sales and gross_profit,
      reflecting true net profits.
    """
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    required_permission = 'dashboard.view_owner'

    @extend_schema(
        summary="Owner Business Dashboard Analytics",
        description=(
            "Calculates real-time financial KPIs (revenue, gross profit, cash collected, "
            "credit issued, low stock alerts, and top selling products)."
        ),
        parameters=[
            OpenApiParameter(
                name='days',
                description='Timeframe in days (e.g. 1 for today, 7 for past week, 30 for past month). Defaults to 1.',
                required=False,
                type=int,
            )
        ]
    )
    def get(self, request, *args, **kwargs):
        user = getattr(request, 'user', None)
        shop = getattr(user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        today = timezone.localdate()

        # Parse 'days' parameter (defaults to 1 for today's metrics)
        try:
            days = int(request.query_params.get('days', '1'))
            if days <= 0:
                days = 1
        except ValueError:
            days = 1

        start_date = today - timedelta(days=days - 1)

        # Base active invoices queryset (strictly excluding VOIDED invoices)
        period_invoices = Invoice.objects.filter(
            shop=shop,
            created_at__date__gte=start_date,
            created_at__date__lte=today
        ).exclude(status=Invoice.Status.VOIDED)

        # 1. Financial Aggregations from Invoices
        invoice_aggregations = period_invoices.aggregate(
            total_sales=Sum('total_amount'),
            total_discount=Sum('discount'),
            cash_collected=Sum('amount_paid'),
            credit_issued=Sum('credit_amount'),
            invoice_count=Count('id')
        )
        total_sales_raw = invoice_aggregations['total_sales'] or Decimal('0.00')
        total_discount = invoice_aggregations['total_discount'] or Decimal('0.00')
        cash_collected = invoice_aggregations['cash_collected'] or Decimal('0.00')
        credit_issued = invoice_aggregations['credit_issued'] or Decimal('0.00')
        invoice_count = invoice_aggregations['invoice_count'] or 0

        # 2. Merchandise Returns in this period
        period_returns = SalesReturn.objects.filter(
            shop=shop,
            created_at__date__gte=start_date,
            created_at__date__lte=today
        )
        returned_revenue = period_returns.aggregate(
            total=Sum('total_refund_amount')
        )['total'] or Decimal('0.00')

        returned_profit = SalesReturnItem.objects.filter(
            shop=shop,
            sales_return__in=period_returns
        ).aggregate(
            profit=Sum(
                (F('unit_price') - F('cost_price_at_sale')) * F('quantity'),
                output_field=models.DecimalField(max_digits=14, decimal_places=2)
            )
        )['profit'] or Decimal('0.00')

        # Net sales reflecting returned revenue
        total_sales = max(Decimal('0.00'), total_sales_raw - returned_revenue)

        # 3. Gross Profit Calculation using F() expressions across InvoiceItems minus discounts & returns
        period_items = InvoiceItem.objects.filter(
            shop=shop,
            invoice__in=period_invoices
        )
        profit_agg = period_items.aggregate(
            gross_profit=Sum(
                (F('unit_price') - F('cost_price_at_sale')) * F('quantity'),
                output_field=models.DecimalField(max_digits=14, decimal_places=2)
            )
        )
        gross_profit_raw = profit_agg['gross_profit'] or Decimal('0.00')
        gross_profit = gross_profit_raw - total_discount - returned_profit

        # 4. Total Outstanding Customer Debt across the entire shop
        total_debt_agg = Customer.objects.filter(shop=shop).aggregate(
            total_debt=Sum('total_credit_balance')
        )
        total_outstanding_credit = total_debt_agg['total_debt'] or Decimal('0.00')

        # 5. Low-Stock Alert Count
        low_stock_count = Product.objects.filter(
            shop=shop,
            stock_quantity__lte=F('reorder_level')
        ).count()

        # 6. Upcoming Pending PD Cheques (due within next 7 days)
        next_7_days = today + timedelta(days=7)
        upcoming_cheques_count = PDCheque.objects.filter(
            shop=shop,
            status=PDCheque.Status.PENDING,
            due_date__gte=today,
            due_date__lte=next_7_days
        ).count()

        # 7. Top 5 Selling Products (by units sold in this time period, excluding voided)
        top_selling = (
            period_items.values('product_id', 'product__name')
            .annotate(
                units_sold=Sum('quantity'),
                revenue=Sum('line_total')
            )
            .order_by('-units_sold')[:5]
        )

        kpis = {
            "total_sales": total_sales,
            "cash_collected": cash_collected,
            "credit_issued": credit_issued,
            "invoice_count": invoice_count,
            "total_outstanding_credit": total_outstanding_credit,
            "low_stock_count": low_stock_count,
            "upcoming_cheques_count": upcoming_cheques_count,
        }
        perms = get_request_permissions(request)
        if 'dashboard.view_profit' in perms or 'dashboard.view_owner' in perms:
            month_start = today.replace(day=1)
            period_expenses = (
                StoreExpense.objects.filter(
                    shop=shop,
                    is_deleted=False,
                    expense_date__gte=start_date,
                    expense_date__lte=today,
                ).aggregate(
                    total=Coalesce(
                        Sum('amount'),
                        Decimal('0.00'),
                        output_field=models.DecimalField(max_digits=14, decimal_places=2),
                    )
                )['total']
                or Decimal('0.00')
            )
            month_expenses = (
                StoreExpense.objects.filter(
                    shop=shop,
                    is_deleted=False,
                    expense_date__gte=month_start,
                    expense_date__lte=today,
                ).aggregate(
                    total=Coalesce(
                        Sum('amount'),
                        Decimal('0.00'),
                        output_field=models.DecimalField(max_digits=14, decimal_places=2),
                    )
                )['total']
                or Decimal('0.00')
            )
            month_gross = DashboardSummaryView._net_profit_for_range(shop, month_start, today)
            kpis["gross_profit"] = gross_profit
            kpis["total_expenses"] = period_expenses
            kpis["net_profit"] = (gross_profit - period_expenses).quantize(Decimal('0.01'))
            kpis["month_expenses"] = month_expenses
            kpis["month_net_profit"] = (month_gross - month_expenses).quantize(Decimal('0.01'))

        return Response({
            "period": {
                "days": days,
                "start_date": str(start_date),
                "end_date": str(today),
            },
            "kpis": kpis,
            "top_selling_products": list(top_selling),
        }, status=status.HTTP_200_OK)


class DashboardSummaryView(APIView):
    """
    Role-specific dashboard summary endpoint: GET /api/dashboard/summary/

    Returns ONLY the sections permitted by `request._effective_permissions`.
    Forbidden sections are completely absent from the JSON response.
    """
    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange]

    @staticmethod
    def _net_profit_for_range(shop, start_date, end_date) -> Decimal:
        invoices = Invoice.objects.filter(
            shop=shop,
            created_at__date__gte=start_date,
            created_at__date__lte=end_date,
        ).exclude(status=Invoice.Status.VOIDED)

        gross_raw = InvoiceItem.objects.filter(
            shop=shop,
            invoice__in=invoices,
        ).aggregate(
            profit=Sum(
                (F('unit_price') - F('cost_price_at_sale')) * F('quantity'),
                output_field=models.DecimalField(max_digits=14, decimal_places=2),
            )
        )['profit'] or Decimal('0.00')

        total_discount = invoices.aggregate(
            total=Coalesce(
                Sum('discount'),
                Decimal('0.00'),
                output_field=models.DecimalField(max_digits=14, decimal_places=2),
            )
        )['total']

        returns = SalesReturn.objects.filter(
            shop=shop,
            created_at__date__gte=start_date,
            created_at__date__lte=end_date,
        )
        returned_profit = SalesReturnItem.objects.filter(
            shop=shop,
            sales_return__in=returns,
        ).aggregate(
            profit=Sum(
                (F('unit_price') - F('cost_price_at_sale')) * F('quantity'),
                output_field=models.DecimalField(max_digits=14, decimal_places=2),
            )
        )['profit'] or Decimal('0.00')

        return gross_raw - total_discount - returned_profit

    @extend_schema(
        summary="Role-Specific Dashboard Summary",
        description=(
            "Returns dashboard sections tailored to the authenticated user's live RBAC v2 "
            "permissions (`operational`, `profit`, `cashier`, `inventory`, `finance`). "
            "Sections the user lacks permission for are omitted from the response."
        ),
        responses={200: dict},
    )
    def get(self, request, *args, **kwargs):
        user = getattr(request, 'user', None)
        shop = getattr(user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        perms = get_request_permissions(request)
        today = timezone.localdate()
        thirty_days_ago = today - timedelta(days=29)

        payload = {}

        # 1. Operational Section
        if 'dashboard.view_operational' in perms or 'dashboard.view_owner' in perms:
            today_invoices = Invoice.objects.filter(
                shop=shop,
                created_at__date=today,
            ).exclude(status=Invoice.Status.VOIDED)

            op_agg = today_invoices.aggregate(
                total_sales=Sum('total_amount'),
                invoice_count=Count('id'),
            )
            sales_per_cashier = list(
                today_invoices.values('cashier__username')
                .annotate(
                    invoice_count=Count('id'),
                    total_sales=Sum('total_amount'),
                )
                .order_by('-total_sales')
            )
            low_stock_count = Product.objects.filter(
                shop=shop,
                stock_quantity__lte=F('reorder_level'),
            ).count()
            today_voided_count = Invoice.objects.filter(
                shop=shop,
                created_at__date=today,
                status=Invoice.Status.VOIDED,
            ).count()
            today_discounted_count = today_invoices.filter(discount__gt=Decimal('0.00')).count()

            payload['operational'] = {
                'today_sales_total': op_agg['total_sales'] or Decimal('0.00'),
                'today_invoice_count': op_agg['invoice_count'] or 0,
                'sales_per_cashier_today': sales_per_cashier,
                'low_stock_count': low_stock_count,
                'today_voided_count': today_voided_count,
                'today_discounted_count': today_discounted_count,
            }

        # 2. Profit Section
        if 'dashboard.view_profit' in perms or 'dashboard.view_owner' in perms:
            month_start = today.replace(day=1)
            today_gross = self._net_profit_for_range(shop, today, today)
            thirty_day_gross = self._net_profit_for_range(shop, thirty_days_ago, today)
            month_gross = self._net_profit_for_range(shop, month_start, today)

            money_out = models.DecimalField(max_digits=14, decimal_places=2)
            month_expenses = StoreExpense.objects.filter(
                shop=shop,
                is_deleted=False,
                expense_date__gte=month_start,
                expense_date__lte=today,
            ).aggregate(
                total=Coalesce(Sum('amount'), Decimal('0.00'), output_field=money_out)
            )['total']
            thirty_day_expenses = StoreExpense.objects.filter(
                shop=shop,
                is_deleted=False,
                expense_date__gte=thirty_days_ago,
                expense_date__lte=today,
            ).aggregate(
                total=Coalesce(Sum('amount'), Decimal('0.00'), output_field=money_out)
            )['total']

            payload['profit'] = {
                'today_gross_profit': today_gross,
                'thirty_day_gross_profit': thirty_day_gross,
                'thirty_day_expenses': thirty_day_expenses,
                'thirty_day_net_profit': (thirty_day_gross - thirty_day_expenses).quantize(Decimal('0.01')),
                'month_expenses': month_expenses,
                'month_gross_profit': month_gross,
                'month_net_profit': (month_gross - month_expenses).quantize(Decimal('0.01')),
            }

        # 3. Cashier Personal Section (zero profit or cost data)
        if 'dashboard.view_cashier' in perms:
            my_agg = (
                Invoice.objects.filter(
                    shop=shop,
                    cashier=user,
                    created_at__date=today,
                )
                .exclude(status=Invoice.Status.VOIDED)
                .aggregate(
                    my_sales_today_count=Count('id'),
                    my_sales_today_total=Sum('total_amount'),
                )
            )
            payload['cashier'] = {
                'my_sales_today_count': my_agg['my_sales_today_count'] or 0,
                'my_sales_today_total': my_agg['my_sales_today_total'] or Decimal('0.00'),
            }

        # 4. Inventory Section
        if 'dashboard.view_inventory' in perms or 'dashboard.view_owner' in perms:
            low_stock_qs = Product.objects.filter(
                shop=shop,
                stock_quantity__lte=F('reorder_level'),
            ).order_by('stock_quantity')
            low_stock_items = list(
                low_stock_qs.values('public_id', 'name', 'stock_quantity', 'reorder_level')[:10]
            )
            recent_movements = list(
                StockMovement.objects.filter(shop=shop)
                .select_related('product')
                .values(
                    'public_id',
                    'product__name',
                    'movement_type',
                    'quantity_change',
                    'balance_after',
                    'created_at',
                )[:10]
            )
            thirty_day_invoices = Invoice.objects.filter(
                shop=shop,
                created_at__date__gte=thirty_days_ago,
                created_at__date__lte=today,
            ).exclude(status=Invoice.Status.VOIDED)
            top_moving_items = list(
                InvoiceItem.objects.filter(shop=shop, invoice__in=thirty_day_invoices)
                .values('product__public_id', 'product__name')
                .annotate(units_sold=Sum('quantity'))
                .order_by('-units_sold')[:10]
            )
            payload['inventory'] = {
                'low_stock_count': low_stock_qs.count(),
                'low_stock_items': low_stock_items,
                'recent_stock_movements': recent_movements,
                'top_moving_items': top_moving_items,
            }

        # 5. Finance Section
        if 'dashboard.view_finance' in perms or 'dashboard.view_owner' in perms:
            today_fin = (
                Invoice.objects.filter(shop=shop, created_at__date=today)
                .exclude(status=Invoice.Status.VOIDED)
                .aggregate(
                    today_sales_total=Sum('total_amount'),
                    today_cash_collected=Sum('amount_paid'),
                    today_credit_issued=Sum('credit_amount'),
                    today_tax_collected=Sum('tax_amount'),
                )
            )
            thirty_day_fin = (
                Invoice.objects.filter(
                    shop=shop,
                    created_at__date__gte=thirty_days_ago,
                    created_at__date__lte=today,
                )
                .exclude(status=Invoice.Status.VOIDED)
                .aggregate(thirty_day_sales_total=Sum('total_amount'))
            )

            finance_data = {
                'today_sales_total': today_fin['today_sales_total'] or Decimal('0.00'),
                'thirty_day_sales_total': thirty_day_fin['thirty_day_sales_total'] or Decimal('0.00'),
                'today_cash_collected': today_fin['today_cash_collected'] or Decimal('0.00'),
                'total_tax_collected': today_fin['today_tax_collected'] or Decimal('0.00'),
            }

            if shop.enable_credit_module:
                next_7_days = today + timedelta(days=7)
                outstanding_credit = (
                    Customer.objects.filter(shop=shop).aggregate(
                        total=Sum('total_credit_balance')
                    )['total']
                    or Decimal('0.00')
                )
                upcoming_cheques = PDCheque.objects.filter(
                    shop=shop,
                    status=PDCheque.Status.PENDING,
                    due_date__gte=today,
                    due_date__lte=next_7_days,
                ).count()
                finance_data['today_credit_issued'] = today_fin['today_credit_issued'] or Decimal('0.00')
                finance_data['outstanding_credit_total'] = outstanding_credit
                finance_data['upcoming_cheques_7d_count'] = upcoming_cheques

            payload['finance'] = finance_data

        return Response(payload, status=status.HTTP_200_OK)


class RegisterShiftViewSet(ShopScopedViewSetMixin, viewsets.ReadOnlyModelViewSet):
    """
    POS Cash Register Shift management and Z-Report reconciliation ViewSet (`/api/sales/shifts/`).
    - Scoped strictly to `request.user.shop` via `ShopScopedViewSetMixin` (`lookup_field = 'public_id'`).
    - Supports back-to-back 24/7 shifts per counter (`Counter #1`, `Counter #2`, etc.).
    """
    queryset = annotate_register_shift_totals(RegisterShift.objects.all())
    serializer_class = RegisterShiftSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = RegisterShiftFilter
    search_fields = ['counter_name', 'cashier_name', 'opened_by__username', 'notes']
    ordering_fields = ['opened_at', 'closed_at', 'opening_float', 'variance']
    ordering = ['-opened_at']
    action_permissions = {
        'list': ('shifts.manage_all', 'shifts.manage_own', 'sales.view_all_invoices'),
        'retrieve': ('shifts.manage_all', 'shifts.manage_own', 'sales.view_all_invoices'),
        'active': ('shifts.manage_own', 'shifts.manage_all'),
        'open_shift': ('shifts.manage_own', 'shifts.manage_all'),
        'close_shift': ('shifts.manage_own', 'shifts.manage_all'),
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        perms = get_request_permissions(self.request)
        if 'shifts.manage_all' not in perms and 'sales.view_all_invoices' not in perms:
            queryset = queryset.filter(opened_by=self.request.user)
        return queryset

    @extend_schema(
        parameters=[
            OpenApiParameter(
                name='counter_name',
                required=False,
                type=str,
                description='Optional counter name filter (e.g. Counter #1).',
            )
        ],
        responses={200: RegisterShiftSerializer},
        summary="Get active OPEN cash register shift for the current user (or null if none open)",
    )
    @action(detail=False, methods=['get'], url_path='active')
    def active(self, request):
        shop = request.user.shop
        qs = annotate_register_shift_totals(
            RegisterShift.objects.filter(
                shop=shop,
                opened_by=request.user,
                status=RegisterShift.Status.OPEN,
            )
        )
        counter_name = (request.query_params.get('counter_name') or '').strip()
        if counter_name:
            qs = qs.filter(counter_name__iexact=counter_name)
        shift = qs.order_by('-opened_at').first()
        if not shift:
            return Response(None, status=status.HTTP_200_OK)
        return Response(RegisterShiftSerializer(shift).data, status=status.HTTP_200_OK)

    @extend_schema(
        request=RegisterShiftOpenSerializer,
        responses={201: RegisterShiftSerializer},
        summary="Open a new POS cash register shift",
    )
    @action(detail=False, methods=['post'], url_path='open')
    def open_shift(self, request):
        serializer = RegisterShiftOpenSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        shop = request.user.shop

        counter_name = (serializer.validated_data.get('counter_name') or 'Counter #1').strip() or 'Counter #1'
        default_name = (request.user.get_full_name() or '').strip() or request.user.username
        cashier_name = (serializer.validated_data.get('cashier_name') or '').strip() or default_name
        opening_float = serializer.validated_data.get('opening_float', Decimal('0.00'))
        notes = (serializer.validated_data.get('notes') or '').strip()

        with transaction.atomic():
            # Serialize concurrent shift opens on the same shop & counter
            Shop.objects.select_for_update().get(pk=shop.pk)
            if RegisterShift.objects.filter(
                shop=shop,
                counter_name__iexact=counter_name,
                status=RegisterShift.Status.OPEN,
            ).exists():
                raise ValidationError(
                    f"An open shift already exists for {counter_name}. Please close it first."
                )

            shift = RegisterShift.objects.create(
                shop=shop,
                counter_name=counter_name,
                opened_by=request.user,
                cashier_name=cashier_name,
                status=RegisterShift.Status.OPEN,
                opening_float=opening_float,
                notes=notes,
            )

            log_audit_event(
                action='SHIFT_OPENED',
                target_model='RegisterShift',
                target_id=str(shift.public_id),
                shop=shop,
                actor=request.user,
                after_state={
                    'counter_name': shift.counter_name,
                    'cashier_name': shift.cashier_name,
                    'opening_float': shift.opening_float,
                },
            )

        hydrated = annotate_register_shift_totals(RegisterShift.objects.filter(shop=shop)).get(pk=shift.pk)
        return Response(RegisterShiftSerializer(hydrated).data, status=status.HTTP_201_CREATED)

    @extend_schema(
        request=RegisterShiftCloseSerializer,
        responses={200: RegisterShiftSerializer},
        summary="Close an open POS cash register shift with variance reconciliation",
    )
    @action(detail=True, methods=['post'], url_path='close')
    def close_shift(self, request, public_id=None):
        shift = self.get_object()
        shop = request.user.shop
        perms = get_request_permissions(request)

        if 'shifts.manage_all' not in perms and shift.opened_by_id != request.user.id:
            raise PermissionDenied("You can only close your own cash register shift.")

        serializer = RegisterShiftCloseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        closing_cash_actual = serializer.validated_data['closing_cash_actual']
        closing_notes = (serializer.validated_data.get('notes') or '').strip()

        with transaction.atomic():
            locked_shift = RegisterShift.objects.select_for_update().get(pk=shift.pk, shop=shop)
            if locked_shift.status != RegisterShift.Status.OPEN:
                raise ValidationError("This cash register shift is already closed.")

            totals = compute_shift_totals(locked_shift)
            cash_sales = Decimal(totals['cash_sales_total'])
            cash_expenses = Decimal(totals['cash_expenses_total'])
            cash_refunds = Decimal(totals['cash_refunds_total'])
            expected_cash = (
                locked_shift.opening_float + cash_sales - cash_expenses - cash_refunds
            ).quantize(Decimal('0.01'))
            variance = (closing_cash_actual - expected_cash).quantize(Decimal('0.01'))

            locked_shift.status = RegisterShift.Status.CLOSED
            locked_shift.closing_cash_actual = closing_cash_actual
            locked_shift.expected_cash = expected_cash
            locked_shift.variance = variance
            locked_shift.closed_by = request.user
            locked_shift.closed_at = timezone.now()
            if closing_notes:
                locked_shift.notes = (
                    f"{locked_shift.notes}\nClose note: {closing_notes}".strip()
                    if locked_shift.notes
                    else closing_notes
                )
            locked_shift.save(
                update_fields=[
                    'status',
                    'closing_cash_actual',
                    'expected_cash',
                    'variance',
                    'closed_by',
                    'closed_at',
                    'notes',
                    'updated_at',
                ]
            )

            log_audit_event(
                action='SHIFT_CLOSED',
                target_model='RegisterShift',
                target_id=str(locked_shift.public_id),
                shop=shop,
                actor=request.user,
                before_state={
                    'status': RegisterShift.Status.OPEN,
                    'opening_float': locked_shift.opening_float,
                },
                after_state={
                    'status': RegisterShift.Status.CLOSED,
                    'counter_name': locked_shift.counter_name,
                    'cashier_name': locked_shift.cashier_name,
                    'cash_sales_total': cash_sales,
                    'qr_sales_total': Decimal(totals['qr_sales_total']),
                    'cash_expenses_total': cash_expenses,
                    'cash_refunds_total': cash_refunds,
                    'qr_refunds_total': Decimal(totals['qr_refunds_total']),
                    'expected_cash': expected_cash,
                    'closing_cash_actual': closing_cash_actual,
                    'variance': variance,
                },
            )

        hydrated = annotate_register_shift_totals(RegisterShift.objects.filter(shop=shop)).get(pk=locked_shift.pk)
        return Response(RegisterShiftSerializer(hydrated).data, status=status.HTTP_200_OK)


class StoreExpenseViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Store Operating Expenses ViewSet (`/api/sales/expenses/`).
    - Scoped to `request.user.shop` (`lookup_field = 'public_id'`) with soft delete.
    - Supports `GET /api/sales/expenses/summary/` over the same filtered queryset.
    """
    queryset = StoreExpense.objects.select_related('recorded_by', 'shift')
    serializer_class = StoreExpenseSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = StoreExpenseFilter
    search_fields = ['title', 'reference_no', 'notes', 'recorded_by__username']
    ordering_fields = ['expense_date', 'amount', 'created_at']
    ordering = ['-expense_date', '-created_at']
    action_permissions = {
        'list': ('expenses.view', 'expenses.manage'),
        'retrieve': ('expenses.view', 'expenses.manage'),
        'summary': ('expenses.view', 'expenses.manage'),
        'create': 'expenses.manage',
        'update': 'expenses.manage',
        'partial_update': 'expenses.manage',
        'destroy': 'expenses.manage',
        'restore': 'expenses.manage',
    }

    def perform_create(self, serializer):
        serializer.save(shop=self.request.user.shop, recorded_by=self.request.user)

    def perform_destroy(self, instance):
        if instance.shift and instance.shift.status == RegisterShift.Status.CLOSED:
            raise ValidationError({
                'detail': 'Cannot delete an expense linked to a closed cash register shift.'
            })
        super().perform_destroy(instance)

    @extend_schema(
        summary="Get aggregated store operating expense summary for filtered range",
        responses={200: dict},
    )
    @action(detail=False, methods=['get'], url_path='summary')
    def summary(self, request):
        qs = self.filter_queryset(self.get_queryset())
        zero = Decimal('0.00')
        money_field = models.DecimalField(max_digits=14, decimal_places=2)

        totals = qs.aggregate(
            total_expenses=Coalesce(Sum('amount'), zero, output_field=money_field),
            expense_count=Count('id'),
            cash_drawer_payouts=Coalesce(
                Sum(
                    'amount',
                    filter=Q(payment_method=StoreExpense.PaymentMethod.CASH, shift__isnull=False),
                ),
                zero,
                output_field=money_field,
            ),
        )

        category_labels = dict(StoreExpense.Category.choices)
        category_rows = list(
            qs.values('category')
            .annotate(
                total=Coalesce(Sum('amount'), zero, output_field=money_field),
                count=Count('id'),
            )
            .order_by('-total')
        )
        by_category = [
            {
                'category': row['category'],
                'category_display': category_labels.get(row['category'], row['category']),
                'total': f"{Decimal(row['total']).quantize(Decimal('0.01')):.2f}",
                'count': row['count'],
            }
            for row in category_rows
        ]
        top_category = by_category[0] if by_category else None

        return Response(
            {
                'total_expenses': f"{Decimal(totals['total_expenses']).quantize(Decimal('0.01')):.2f}",
                'expense_count': totals['expense_count'],
                'cash_drawer_payouts': f"{Decimal(totals['cash_drawer_payouts']).quantize(Decimal('0.01')):.2f}",
                'top_category': top_category,
                'by_category': by_category,
            },
            status=status.HTTP_200_OK,
        )


class PriceListViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Shop-scoped Price List management (`/api/sales/price-lists/`).
    Strictly OWNER / MANAGER only (`sales.manage_price_lists`).
    """

    queryset = PriceList.objects.annotate(item_count_agg=Count('items'))
    serializer_class = PriceListSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    search_fields = ['name']
    ordering_fields = ['is_default', 'name', 'kind', 'created_at']
    ordering = ['-is_default', 'name', 'id']
    action_permissions = {
        'list': 'sales.manage_price_lists',
        'retrieve': 'sales.manage_price_lists',
        'create': 'sales.manage_price_lists',
        'update': 'sales.manage_price_lists',
        'partial_update': 'sales.manage_price_lists',
        'destroy': 'sales.manage_price_lists',
        'set_default': 'sales.manage_price_lists',
        'export_items': 'sales.manage_price_lists',
    }

    def perform_create(self, serializer):
        super().perform_create(serializer)
        pl = serializer.instance
        log_audit_event(
            action='PRICE_LIST_CREATED',
            target_model='PriceList',
            target_id=str(pl.public_id),
            shop=pl.shop,
            actor=self.request.user,
            after_state={
                'name': pl.name,
                'kind': pl.kind,
                'is_default': pl.is_default,
                'is_active': pl.is_active,
            },
        )

    def perform_update(self, serializer):
        instance = self.get_object()
        before_state = {
            'name': instance.name,
            'kind': instance.kind,
            'is_default': instance.is_default,
            'is_active': instance.is_active,
        }
        super().perform_update(serializer)
        pl = serializer.instance
        log_audit_event(
            action='PRICE_LIST_UPDATED',
            target_model='PriceList',
            target_id=str(pl.public_id),
            shop=pl.shop,
            actor=self.request.user,
            before_state=before_state,
            after_state={
                'name': pl.name,
                'kind': pl.kind,
                'is_default': pl.is_default,
                'is_active': pl.is_active,
            },
        )

    def perform_destroy(self, instance):
        shop = self.request.user.shop
        other_active = PriceList.objects.filter(shop=shop, is_active=True).exclude(pk=instance.pk).exists()
        if instance.is_default and other_active:
            raise ValidationError({
                'detail': (
                    'Cannot delete or deactivate the default price list while other lists exist. '
                    'Set another list as default first.'
                )
            })
        target_id = str(instance.public_id)
        name = instance.name
        if instance.customers.exists() or instance.invoices.exists():
            instance.is_active = False
            instance.is_default = False
            instance.save(update_fields=['is_active', 'is_default', 'updated_at'])
        else:
            instance.delete()
        log_audit_event(
            action='PRICE_LIST_DELETED',
            target_model='PriceList',
            target_id=target_id,
            shop=shop,
            actor=self.request.user,
            before_state={'name': name},
        )

    @action(detail=True, methods=['post'], url_path='set-default')
    def set_default(self, request, public_id=None):
        pl = self.get_object()
        shop = request.user.shop
        with transaction.atomic():
            locked = PriceList.objects.select_for_update().get(pk=pl.pk, shop=shop)
            PriceList.objects.filter(shop=shop, is_default=True).exclude(pk=locked.pk).update(
                is_default=False
            )
            locked.is_default = True
            locked.is_active = True
            locked.save(update_fields=['is_default', 'is_active', 'updated_at'])
            log_audit_event(
                action='PRICE_LIST_DEFAULT_CHANGED',
                target_model='PriceList',
                target_id=str(locked.public_id),
                shop=shop,
                actor=request.user,
                after_state={'name': locked.name, 'is_default': True},
            )
        hydrated = self.get_queryset().get(pk=locked.pk)
        return Response(PriceListSerializer(hydrated).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['get'], url_path='export')
    def export_items(self, request, public_id=None):
        pl = self.get_object()
        file_format = request.query_params.get('file_format') or request.query_params.get('ext') or 'xlsx'
        rows = [
            [
                pl.name,
                item.product.sku or '',
                item.product.barcode or '',
                item.product.name,
                item.unit.name if item.unit else '',
                f'{item.min_qty:.3f}',
                f'{item.price:.2f}',
            ]
            for item in pl.items.select_related('product', 'unit').order_by('product__name', 'min_qty')
        ]
        safe_name = ''.join(ch if ch.isalnum() else '_' for ch in pl.name).strip('_').lower() or 'pricelist'
        return build_spreadsheet_response(
            filename_base=f'pricelist_{safe_name}',
            file_format=file_format,
            columns=[
                'price_list_name',
                'product_sku',
                'product_barcode',
                'product_name',
                'unit_name',
                'min_qty',
                'price',
            ],
            sample_rows=rows,
            sheet_title='PriceListItems',
        )


class PriceListItemViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    CRUD for PriceListItem rules (`/api/sales/price-list-items/`).
    Strictly OWNER / MANAGER only (`sales.manage_price_lists`).
    """

    queryset = PriceListItem.objects.select_related('price_list', 'product', 'unit')
    serializer_class = PriceListItemSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = PriceListItemFilter
    search_fields = ['product__name', 'product__sku', 'product__barcode', 'price_list__name']
    ordering_fields = ['product__name', 'min_qty', 'price', 'created_at']
    ordering = ['product__name', 'unit_id', 'min_qty', 'id']
    action_permissions = {
        'list': 'sales.manage_price_lists',
        'retrieve': 'sales.manage_price_lists',
        'create': 'sales.manage_price_lists',
        'update': 'sales.manage_price_lists',
        'partial_update': 'sales.manage_price_lists',
        'destroy': 'sales.manage_price_lists',
    }

    def perform_create(self, serializer):
        super().perform_create(serializer)
        item = serializer.instance
        log_audit_event(
            action='PRICE_LIST_ITEM_CREATED',
            target_model='PriceListItem',
            target_id=str(item.public_id),
            shop=item.shop,
            actor=self.request.user,
            after_state={
                'price_list': item.price_list.name,
                'product': item.product.name,
                'unit': item.unit.name if item.unit else None,
                'min_qty': item.min_qty,
                'price': item.price,
            },
        )

    def perform_update(self, serializer):
        instance = self.get_object()
        before_price = instance.price
        before_min_qty = instance.min_qty
        super().perform_update(serializer)
        item = serializer.instance
        log_audit_event(
            action='PRICE_LIST_ITEM_UPDATED',
            target_model='PriceListItem',
            target_id=str(item.public_id),
            shop=item.shop,
            actor=self.request.user,
            before_state={'price': before_price, 'min_qty': before_min_qty},
            after_state={'price': item.price, 'min_qty': item.min_qty},
        )

    def perform_destroy(self, instance):
        shop = self.request.user.shop
        target_id = str(instance.public_id)
        before_state = {
            'price_list': instance.price_list.name,
            'product': instance.product.name,
            'min_qty': instance.min_qty,
            'price': instance.price,
        }
        instance.delete()
        log_audit_event(
            action='PRICE_LIST_ITEM_DELETED',
            target_model='PriceListItem',
            target_id=target_id,
            shop=shop,
            actor=self.request.user,
            before_state=before_state,
        )


class PricePreviewView(APIView):
    """
    Read-only POS price & tax preview (`POST /api/sales/price-preview/`).
    Uses exact `resolve_line_price` & tax rules without deducting stock or mutating records.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange]

    @extend_schema(request=PricePreviewRequestSerializer, responses={200: dict})
    def post(self, request, *args, **kwargs):
        user = getattr(request, 'user', None)
        shop = getattr(user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied('Active shop membership required.')

        user_perms = get_request_permissions(request)
        if 'sales.pos_checkout' not in user_perms:
            raise PermissionDenied('You do not have permission to preview POS pricing.')

        serializer = PricePreviewRequestSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        customer = data.get('customer')
        discount = data.get('discount', Decimal('0.00'))
        if discount > Decimal('0.00') and 'sales.apply_discount' not in user_perms:
            raise PermissionDenied('You do not have permission to apply invoice discounts.')

        shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()
        explicit_price_list, _ = resolve_explicit_price_list(
            shop=shop,
            actor=user,
            raw_price_list_ref=data.get('price_list_id'),
            shop_settings=shop_settings,
            strict_role=True,
        )

        items_input = data['items']
        unique_pids = list({item['product_id'] for item in items_input})
        products_by_id = {
            p.id: p
            for p in Product.objects.filter(id__in=unique_pids, shop=shop, is_deleted=False)
        }
        if len(products_by_id) != len(unique_pids):
            raise ValidationError({'items': 'One or more products are invalid or unavailable.'})

        lines_out = []
        below_cost_input = []
        subtotal = Decimal('0.00')

        for item in items_input:
            product = products_by_id[item['product_id']]
            unit_info = resolve_line_unit_and_qty(
                shop,
                product,
                raw_unit_ref=item.get('unit_id') or item.get('unit'),
                qty=item['quantity'],
            )
            price_res = resolve_line_price(
                shop,
                product,
                unit_info['unit'],
                unit_info['qty_in_unit'],
                customer,
                explicit_price_list=explicit_price_list,
            )
            unit_price = price_res['unit_price']
            line_total = (unit_info['qty_in_unit'] * unit_price).quantize(
                Decimal('0.01'), rounding=ROUND_HALF_UP
            )
            subtotal += line_total

            below_cost_input.append({
                'product': product,
                'base_qty': unit_info['base_qty'],
                'line_total': line_total,
            })
            lines_out.append({
                'product_id': product.id,
                'product_public_id': str(product.public_id),
                'product_name': product.name,
                'unit_id': unit_info['unit'].id if unit_info['unit'] else None,
                'unit_public_id': str(unit_info['unit'].public_id) if unit_info['unit'] else None,
                'unit_name': unit_info['unit_name'],
                'conversion_factor': f"{unit_info['factor']:.3f}",
                'qty_in_unit': f"{unit_info['qty_in_unit']:.3f}",
                'base_qty': f"{unit_info['base_qty']:.3f}",
                'unit_price': f'{unit_price:.2f}',
                'line_total': f'{line_total:.2f}',
                'price_source': price_res['source'],
                'price_list_id': price_res['price_list'].id if price_res['price_list'] else None,
                'price_list_name': price_res['price_list'].name if price_res['price_list'] else None,
            })

        if discount > subtotal:
            raise ValidationError({'discount': 'Discount cannot exceed subtotal.'})

        below_cost_policy = (
            shop_settings.block_sale_below_cost
            if shop_settings
            else ShopSettings.BelowCostPolicy.OFF
        )
        findings = evaluate_below_cost_lines(
            line_items=below_cost_input,
            subtotal=subtotal,
            discount=discount,
            include_cost_values='inventory.view_cost_price' in user_perms,
        )

        taxable_base = max(Decimal('0.00'), subtotal - discount)
        tax_mode, tax_rate_pct, tax_label, tax_amount, total_amount = compute_invoice_tax(
            shop_settings, taxable_base
        )

        return Response(
            {
                'lines': lines_out,
                'subtotal': f'{subtotal:.2f}',
                'discount': f'{discount:.2f}',
                'tax_mode': tax_mode,
                'tax_rate_pct': f'{tax_rate_pct:.2f}',
                'tax_label': tax_label,
                'tax_amount': f'{tax_amount:.2f}',
                'total_amount': f'{total_amount:.2f}',
                'block_sale_below_cost_policy': below_cost_policy,
                'below_cost_warning': bool(findings) and below_cost_policy != ShopSettings.BelowCostPolicy.OFF,
                'blocked_below_cost': bool(findings) and below_cost_policy == ShopSettings.BelowCostPolicy.BLOCK,
                'warnings': findings if below_cost_policy != ShopSettings.BelowCostPolicy.OFF else [],
            },
            status=status.HTTP_200_OK,
        )


class QrReuseAlertsView(APIView):
    """
    Lists invoices flagged with `QR_REFERENCE_REUSED` (`GET /api/sales/qr-reuse-alerts/`)
    for OWNER and MANAGER review only.
    """

    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwnerOrManager]

    def get(self, request, *args, **kwargs):
        shop = request.user.shop
        status_param = (request.query_params.get('status') or '').strip().upper()
        base_qs = (
            Invoice.objects.filter(shop=shop)
            .exclude(payment_reference='')
            .select_related(
                'shop',
                'customer',
                'cashier',
                'shift',
                'offline_device',
                'sync_resolved_by',
                'voided_by',
                'price_list_used',
                'price_override_approved_by',
            )
            .prefetch_related(
                Prefetch('items', queryset=InvoiceItem.objects.select_related('product', 'unit')),
            )
            .order_by('-created_at')
        )
        if status_param in {
            Invoice.SyncReviewStatus.FLAGGED,
            Invoice.SyncReviewStatus.RESOLVED,
        }:
            base_qs = base_qs.filter(sync_review_status=status_param)
        elif status_param != 'ALL':
            base_qs = base_qs.filter(sync_review_status=Invoice.SyncReviewStatus.FLAGGED)

        flagged_invoices = [
            inv for inv in base_qs if 'QR_REFERENCE_REUSED' in (inv.sync_flags or [])
        ]

        paginator = StandardResultsSetPagination()
        page = paginator.paginate_queryset(flagged_invoices, request, view=self)
        serializer = InvoiceSerializer(page, many=True, context={'request': request})
        return paginator.get_paginated_response(serializer.data)


class QrReuseResolveView(APIView):
    """
    Marks a `QR_REFERENCE_REUSED` alert as RESOLVED by OWNER/MANAGER:
    POST /api/sales/qr-reuse-alerts/{public_id}/resolve/
    """

    permission_classes = [
        permissions.IsAuthenticated,
        EnforcePasswordChange,
        IsShopOwnerOrManager,
        HasActiveSubscription,
    ]

    def post(self, request, public_id):
        notes = (request.data.get('notes') or '').strip()
        shop = request.user.shop
        with transaction.atomic():
            invoice = (
                Invoice.objects.select_for_update()
                .filter(public_id=public_id, shop=shop)
                .first()
            )
            if not invoice or 'QR_REFERENCE_REUSED' not in (invoice.sync_flags or []):
                return Response(
                    {'detail': 'Flagged QR reuse alert not found.'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            before_status = invoice.sync_review_status
            invoice.sync_review_status = Invoice.SyncReviewStatus.RESOLVED
            invoice.sync_resolved_by = request.user
            invoice.sync_resolved_at = timezone.now()
            invoice.sync_resolution_notes = notes
            invoice.save(
                update_fields=[
                    'sync_review_status',
                    'sync_resolved_by',
                    'sync_resolved_at',
                    'sync_resolution_notes',
                    'updated_at',
                ]
            )
            log_audit_event(
                action='QR_REUSE_RESOLVED',
                target_model='Invoice',
                target_id=str(invoice.public_id),
                shop=shop,
                actor=request.user,
                before_state={'sync_review_status': before_status},
                after_state={'sync_review_status': invoice.sync_review_status, 'notes': notes},
            )

        return Response(InvoiceSerializer(invoice, context={'request': request}).data, status=status.HTTP_200_OK)
