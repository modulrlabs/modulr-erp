import csv
import io
import uuid
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Count, Prefetch, Q
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response

from core.audit import log_audit_event
from core.mixins import ShopScopedViewSetMixin, SoftDeleteViewSetMixin
from core.permissions import HasActiveSubscription, HasPermission

from .filters import ProductBatchFilter, ProductFilter, StockAdjustmentFilter
from .models import (
    Category,
    Product,
    ProductBatch,
    ProductUnit,
    StockAdjustment,
    StockMovement,
    UnitOfMeasure,
)
from .serializers import (
    CategorySerializer,
    ProductBatchSerializer,
    ProductCSVUploadSerializer,
    ProductSerializer,
    ProductUnitSerializer,
    StockAdjustmentCreateSerializer,
    StockAdjustmentSerializer,
    UnitOfMeasureSerializer,
)


class UnitOfMeasureViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing Units of Measure (`pcs`, `kg`, `L`, etc.).
    """
    queryset = UnitOfMeasure.objects.all()
    serializer_class = UnitOfMeasureSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    search_fields = ['symbol', 'name']
    ordering_fields = ['symbol', 'name', 'created_at']
    ordering = ['symbol']
    action_permissions = {
        'list': 'inventory.view_products',
        'retrieve': 'inventory.view_products',
        'create': 'inventory.manage_products',
        'update': 'inventory.manage_products',
        'partial_update': 'inventory.manage_products',
        'destroy': 'inventory.manage_products',
        'restore': 'inventory.manage_products',
    }


class CategoryViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing product categories.
    - Read (GET): Requires `inventory.view_products`.
    - Write / Soft Delete / Restore: Requires `inventory.manage_products`.
    - Tenant Isolation: Scoped to request.user.shop via ShopScopedViewSetMixin.
    """
    queryset = Category.objects.all().annotate(
        product_count_agg=Count('products', filter=Q(products__is_deleted=False))
    )
    serializer_class = CategorySerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    search_fields = ['name']
    ordering_fields = ['name', 'created_at']
    ordering = ['name']
    action_permissions = {
        'list': 'inventory.view_products',
        'retrieve': 'inventory.view_products',
        'create': 'inventory.manage_products',
        'update': 'inventory.manage_products',
        'partial_update': 'inventory.manage_products',
        'destroy': 'inventory.manage_products',
        'restore': 'inventory.manage_products',
    }


class ProductViewSet(SoftDeleteViewSetMixin, ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing products, barcode lookups, and bulk CSV imports.
    - Read / by_barcode: Requires `inventory.view_products`.
    - Create / Update / Soft Delete / Restore: Requires `inventory.manage_products`.
    - upload_csv: Requires `inventory.csv_import`.
    - Tenant Isolation: Scoped to request.user.shop via ShopScopedViewSetMixin.
    """
    queryset = Product.objects.all().select_related('category')
    serializer_class = ProductSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = ProductFilter
    search_fields = ['name', 'barcode', 'sku']
    ordering_fields = ['name', 'selling_price', 'stock_quantity', 'created_at']
    ordering = ['name']
    action_permissions = {
        'list': 'inventory.view_products',
        'retrieve': 'inventory.view_products',
        'by_barcode': 'inventory.view_products',
        'create': 'inventory.manage_products',
        'update': 'inventory.manage_products',
        'partial_update': 'inventory.manage_products',
        'destroy': 'inventory.manage_products',
        'restore': 'inventory.manage_products',
        'adjust_stock': 'inventory.adjust_stock',
        'upload_csv': 'inventory.csv_import',
        'generate_barcode': 'inventory.manage_products',
        'generate_missing_barcodes': 'inventory.manage_products',
        'mark_labels_printed': 'inventory.manage_products',
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        category_id = self.request.query_params.get('category')
        if category_id:
            queryset = queryset.filter(category_id=category_id)

        shop = getattr(getattr(self.request, 'user', None), 'shop', None)
        multi_unit_on = False
        if shop is not None:
            if 'settings' in shop._state.fields_cache:
                cached_settings = shop._state.fields_cache['settings']
                multi_unit_on = bool(
                    cached_settings and getattr(cached_settings, 'multi_unit_enabled', False)
                )
            else:
                from core.models import ShopSettings

                multi_unit_on = bool(
                    ShopSettings.objects.filter(shop_id=shop.id, multi_unit_enabled=True).exists()
                )
        include_units_param = self.request.query_params.get('include_units', '').strip().lower() == 'true'
        if multi_unit_on or include_units_param or self.action in ('retrieve', 'by_barcode', 'generate_barcode'):
            queryset = queryset.prefetch_related(
                Prefetch(
                    'units',
                    queryset=ProductUnit.objects.filter(is_active=True).order_by('sort_order', 'name', 'id'),
                )
            )
        return queryset

    def perform_create(self, serializer):
        """
        Record PRODUCT_CREATED audit event and INITIAL_STOCK ledger entry upon creation.
        """
        super().perform_create(serializer)
        product = serializer.instance

        if product.stock_quantity > Decimal('0.000'):
            StockMovement.objects.create(
                shop=product.shop,
                product=product,
                movement_type=StockMovement.MovementType.INITIAL_STOCK,
                quantity_change=product.stock_quantity,
                balance_after=product.stock_quantity,
                reference_type='Product',
                reference_id=str(product.public_id),
                notes="Initial stock on product creation",
                performed_by=self.request.user,
            )

        log_audit_event(
            action='PRODUCT_CREATED',
            target_model='Product',
            target_id=str(product.public_id),
            shop=product.shop,
            actor=self.request.user,
            after_state={
                'name': product.name,
                'barcode': product.barcode,
                'cost_price': product.cost_price,
                'selling_price': product.selling_price,
                'stock_quantity': product.stock_quantity,
            }
        )

    def perform_update(self, serializer):
        """
        Record PRODUCT_PRICE_CHANGED and PRODUCT_STOCK_CHANGED audit events,
        and log ADJUSTMENT in StockMovement if stock was modified.
        """
        instance = self.get_object()
        old_cost = instance.cost_price
        old_selling = instance.selling_price
        old_stock = instance.stock_quantity

        super().perform_update(serializer)
        product = serializer.instance

        if old_cost != product.cost_price or old_selling != product.selling_price:
            if old_selling != product.selling_price and not product.needs_label_reprint:
                product.needs_label_reprint = True
                product.save(update_fields=['needs_label_reprint', 'updated_at'])

            log_audit_event(
                action='PRODUCT_PRICE_CHANGED',
                target_model='Product',
                target_id=str(product.public_id),
                shop=product.shop,
                actor=self.request.user,
                before_state={'cost_price': old_cost, 'selling_price': old_selling},
                after_state={'cost_price': product.cost_price, 'selling_price': product.selling_price},
            )

        if old_stock != product.stock_quantity:
            delta = product.stock_quantity - old_stock
            StockMovement.objects.create(
                shop=product.shop,
                product=product,
                movement_type=StockMovement.MovementType.ADJUSTMENT,
                quantity_change=delta,
                balance_after=product.stock_quantity,
                reference_type='Product',
                reference_id=str(product.public_id),
                notes="Manual inventory adjustment",
                performed_by=self.request.user,
            )
            log_audit_event(
                action='PRODUCT_STOCK_CHANGED',
                target_model='Product',
                target_id=str(product.public_id),
                shop=product.shop,
                actor=self.request.user,
                before_state={'stock_quantity': old_stock},
                after_state={'stock_quantity': product.stock_quantity},
            )

    @action(detail=False, methods=['get'], url_path='by-barcode')
    def by_barcode(self, request):
        """
        Fast lookup endpoint for POS barcode scanners:
        GET /api/inventory/products/by-barcode/?code=5449000000996

        WHY:
        When a cashier scans an item with a handheld barcode scanner, the POS UI
        needs an instantaneous response without paginating through a general list.
        Scoped strictly through self.get_queryset() to prevent cross-tenant leakage.
        """
        barcode = request.query_params.get('code', '').strip()

        if not barcode:
            return Response(
                {"detail": "Barcode query parameter 'code' is required."},
                status=status.HTTP_400_BAD_REQUEST
            )

        shop = request.user.shop
        product = self.get_queryset().filter(barcode=barcode).first()
        matched_unit = None

        if not product:
            unit_match = (
                ProductUnit.objects.select_related('product', 'product__category')
                .filter(
                    shop=shop,
                    is_active=True,
                    barcode=barcode,
                    product__is_deleted=False,
                )
                .first()
            )
            if unit_match:
                product = unit_match.product
                matched_unit = unit_match

        if not product:
            return Response(
                {"detail": f"Product with barcode '{barcode}' was not found in your inventory."},
                status=status.HTTP_404_NOT_FOUND
            )

        ctx = {**self.get_serializer_context(), 'include_units': True}
        data = ProductSerializer(product, context=ctx).data
        data['matched_unit'] = (
            ProductUnitSerializer(matched_unit, context=ctx).data
            if matched_unit is not None
            else None
        )
        return Response(data, status=status.HTTP_200_OK)

    @action(
        detail=True,
        methods=['post'],
        url_path='adjust-stock',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription],
    )
    def adjust_stock(self, request, public_id=None):
        """
        Dedicated stock adjustment endpoint (`POST /api/inventory/products/{public_id}/adjust-stock/`),
        guarded by `inventory.adjust_stock`.
        """
        product = self.get_object()
        raw_qty = request.data.get('stock_quantity')
        if raw_qty is None:
            return Response(
                {"detail": "'stock_quantity' is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            new_stock = Decimal(str(raw_qty))
        except InvalidOperation:
            return Response(
                {"detail": "Invalid decimal format for 'stock_quantity'."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if new_stock < Decimal('0.000'):
            return Response(
                {"detail": "Stock quantity cannot be negative."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        notes = str(request.data.get('notes', 'Manual stock adjustment'))[:255]
        with transaction.atomic():
            locked = Product.objects.select_for_update().get(id=product.id, shop=request.user.shop)
            old_stock = locked.stock_quantity
            if old_stock != new_stock:
                locked.stock_quantity = new_stock
                locked.save(update_fields=['stock_quantity', 'updated_at'])
                StockMovement.objects.create(
                    shop=request.user.shop,
                    product=locked,
                    movement_type=StockMovement.MovementType.ADJUSTMENT,
                    quantity_change=new_stock - old_stock,
                    balance_after=new_stock,
                    reference_type='Product',
                    reference_id=str(locked.public_id),
                    notes=notes,
                    performed_by=request.user,
                )
                log_audit_event(
                    action='PRODUCT_STOCK_CHANGED',
                    target_model='Product',
                    target_id=str(locked.public_id),
                    shop=request.user.shop,
                    actor=request.user,
                    before_state={'stock_quantity': old_stock},
                    after_state={'stock_quantity': new_stock},
                )

        return Response(self.get_serializer(locked).data, status=status.HTTP_200_OK)

    @action(
        detail=False,
        methods=['post'],
        url_path='upload-csv',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription],
        parser_classes=[MultiPartParser, FormParser]
    )
    def upload_csv(self, request):
        """
        Bulk CSV inventory import endpoint:
        POST /api/inventory/products/upload-csv/

        Expected CSV columns:
        name, barcode, category, cost_price, selling_price, stock_quantity, reorder_level

        WHY transaction.atomic():
        Bulk imports must be reliable and transactional. If a catastrophic format
        error occurs halfway through, we can report clean feedback without leaving
        partially imported inventory in an inconsistent state.
        """
        shop = getattr(request.user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        upload_serializer = ProductCSVUploadSerializer(data=request.data)
        upload_serializer.is_valid(raise_exception=True)

        csv_file = upload_serializer.validated_data['file']

        try:
            # Decode CSV content into text
            decoded_file = csv_file.read().decode('utf-8-sig')
            reader = csv.DictReader(io.StringIO(decoded_file))
        except Exception as e:
            return Response(
                {"detail": f"Failed to parse CSV file: {str(e)}"},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Normalize column header names to lowercase
        if not reader.fieldnames:
            return Response(
                {"detail": "Uploaded CSV file is empty."},
                status=status.HTTP_400_BAD_REQUEST
            )

        created_count = 0
        updated_count = 0
        errors = []

        with transaction.atomic():
            for row_idx, row in enumerate(reader, start=2):  # start=2 considering header is row 1
                row_cleaned = {k.strip().lower(): v.strip() for k, v in row.items() if k}

                name = row_cleaned.get('name')
                if not name:
                    errors.append(f"Row {row_idx}: 'name' is required.")
                    continue

                barcode = row_cleaned.get('barcode') or None
                category_name = row_cleaned.get('category')

                # Parse prices and stock
                try:
                    selling_price = Decimal(row_cleaned.get('selling_price', '0.00'))
                    cost_price = Decimal(row_cleaned.get('cost_price', '0.00'))
                    stock_quantity = Decimal(row_cleaned.get('stock_quantity', '0.000'))
                    reorder_level = Decimal(row_cleaned.get('reorder_level', '5.000'))
                except (InvalidOperation, ValueError):
                    errors.append(f"Row {row_idx} ({name}): Invalid numerical format in price or quantity.")
                    continue

                # Resolve or auto-create category within this shop
                category_instance = None
                if category_name:
                    category_instance, _ = Category.objects.get_or_create(
                        shop=shop,
                        name=category_name,
                        is_deleted=False,
                    )

                # Upsert Product: If barcode matches existing active product in this shop, update it
                product = None
                if barcode:
                    product = Product.objects.filter(
                        shop=shop,
                        barcode=barcode,
                        is_deleted=False,
                    ).first()

                if product:
                    old_stock = product.stock_quantity
                    old_selling_csv = product.selling_price
                    product.name = name
                    product.category = category_instance
                    product.cost_price = cost_price
                    product.selling_price = selling_price
                    product.stock_quantity = stock_quantity
                    product.reorder_level = reorder_level
                    if old_selling_csv != selling_price:
                        product.needs_label_reprint = True
                    product.save()

                    if old_stock != stock_quantity:
                        StockMovement.objects.create(
                            shop=shop,
                            product=product,
                            movement_type=StockMovement.MovementType.CSV_IMPORT,
                            quantity_change=stock_quantity - old_stock,
                            balance_after=stock_quantity,
                            reference_type='Product',
                            reference_id=str(product.public_id),
                            notes="Stock updated via CSV import",
                            performed_by=request.user,
                        )
                    updated_count += 1
                else:
                    # Create new product
                    new_product = Product.objects.create(
                        shop=shop,
                        category=category_instance,
                        name=name,
                        barcode=barcode,
                        cost_price=cost_price,
                        selling_price=selling_price,
                        stock_quantity=stock_quantity,
                        reorder_level=reorder_level,
                    )
                    if new_product.stock_quantity > Decimal('0.000'):
                        StockMovement.objects.create(
                            shop=shop,
                            product=new_product,
                            movement_type=StockMovement.MovementType.CSV_IMPORT,
                            quantity_change=new_product.stock_quantity,
                            balance_after=new_product.stock_quantity,
                            reference_type='Product',
                            reference_id=str(new_product.public_id),
                            notes="Initial stock from CSV import",
                            performed_by=request.user,
                        )
                    created_count += 1

        log_audit_event(
            action='CSV_IMPORT',
            target_model='Product',
            shop=shop,
            actor=request.user,
            after_state={
                'created_count': created_count,
                'updated_count': updated_count,
                'error_count': len(errors),
            }
        )

        return Response({
            "message": "CSV inventory processing completed.",
            "created": created_count,
            "updated": updated_count,
            "errors": errors,
        }, status=status.HTTP_200_OK if not errors else status.HTTP_207_MULTI_STATUS)

    @action(
        detail=True,
        methods=['post'],
        url_path='generate-barcode',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription],
    )
    def generate_barcode(self, request, public_id=None):
        """
        Generates a shop-unique 13-digit in-store EAN-13 barcode ('20' prefix)
        for a product if missing (or when `force=true` is passed).
        """
        product = self.get_object()
        force = bool(request.data.get('force'))

        with transaction.atomic():
            locked = Product.objects.select_for_update().get(id=product.id, shop=request.user.shop)
            old_barcode = locked.barcode
            if not (locked.barcode or '').strip() or force:
                locked.barcode = Product.generate_unique_barcode(
                    shop_id=locked.shop_id,
                    seed_seq=locked.pk,
                    exclude_product_id=locked.pk,
                )
                locked.save(update_fields=['barcode', 'updated_at'])
                log_audit_event(
                    action='BARCODE_GENERATED',
                    target_model='Product',
                    target_id=str(locked.public_id),
                    shop=request.user.shop,
                    actor=request.user,
                    before_state={'barcode': old_barcode},
                    after_state={'barcode': locked.barcode},
                )

        return Response(self.get_serializer(locked).data, status=status.HTTP_200_OK)

    @action(
        detail=False,
        methods=['post'],
        url_path='generate-missing-barcodes',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription],
    )
    def generate_missing_barcodes(self, request):
        """
        Assigns unique in-store EAN-13 barcodes to all active shop products with blank/null barcodes.
        """
        shop = request.user.shop
        with transaction.atomic():
            missing = list(
                Product.objects.select_for_update()
                .filter(shop=shop, is_deleted=False)
                .filter(Q(barcode__isnull=True) | Q(barcode=''))
                .order_by('id')
            )
            for prod in missing:
                prod.barcode = Product.generate_unique_barcode(
                    shop_id=shop.id,
                    seed_seq=prod.pk,
                    exclude_product_id=prod.pk,
                )
                prod.save(update_fields=['barcode', 'updated_at'])

            if missing:
                log_audit_event(
                    action='BARCODES_BULK_GENERATED',
                    target_model='Product',
                    shop=shop,
                    actor=request.user,
                    after_state={'updated_count': len(missing)},
                )

        return Response(
            {
                'updated_count': len(missing),
                'products': self.get_serializer(missing, many=True).data,
            },
            status=status.HTTP_200_OK,
        )

    @action(
        detail=False,
        methods=['post'],
        url_path='mark-labels-printed',
        permission_classes=[permissions.IsAuthenticated, HasPermission, HasActiveSubscription],
    )
    def mark_labels_printed(self, request):
        """
        Resets `needs_label_reprint = False` for selected shop products after printing labels.
        Accepts integer `id`s or UUID `public_id`s in `product_ids`.
        """
        raw_ids = request.data.get('product_ids')
        if not isinstance(raw_ids, list) or len(raw_ids) == 0:
            return Response(
                {'detail': "'product_ids' must be a non-empty list."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        int_ids: list[int] = []
        uuid_ids: list[uuid.UUID] = []
        for item in raw_ids:
            if isinstance(item, int) and not isinstance(item, bool):
                int_ids.append(item)
                continue
            item_str = str(item).strip()
            if item_str.isdigit():
                int_ids.append(int(item_str))
            else:
                try:
                    uuid_ids.append(uuid.UUID(item_str))
                except ValueError:
                    return Response(
                        {'detail': f"Invalid product identifier: '{item}'."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

        id_filter = Q()
        if int_ids:
            id_filter |= Q(id__in=int_ids)
        if uuid_ids:
            id_filter |= Q(public_id__in=uuid_ids)

        updated_count = (
            Product.objects.filter(shop=request.user.shop, is_deleted=False)
            .filter(id_filter)
            .update(needs_label_reprint=False)
        )
        return Response({'updated_count': updated_count}, status=status.HTTP_200_OK)


class ProductBatchViewSet(ShopScopedViewSetMixin, viewsets.ReadOnlyModelViewSet):
    """
    Read-only FEFO batch & expiry tracker (`/api/inventory/batches/`).
    - Allowed: OWNER, INVENTORY_MANAGER, ACCOUNTANT (read-only), and MANAGER when
      `managers_can_edit_products` or `managers_can_view_cost_price` is enabled.
    - Denied (403): CASHIER.
    """

    queryset = ProductBatch.objects.all().select_related('product', 'grn_item')
    serializer_class = ProductBatchSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission]
    filterset_class = ProductBatchFilter
    search_fields = ['batch_number', 'product__name', 'product__barcode']
    ordering_fields = ['expiry_date', 'quantity_remaining', 'created_at']
    action_permissions = {
        'list': ('inventory.manage_products', 'inventory.view_cost_price'),
        'retrieve': ('inventory.manage_products', 'inventory.view_cost_price'),
    }


class StockAdjustmentViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Immutable stock adjustments (`/api/inventory/adjustments/`).
    - Read: OWNER, INVENTORY_MANAGER, ACCOUNTANT, and permitted MANAGER.
    - Create: OWNER, INVENTORY_MANAGER, and MANAGER (`managers_can_edit_products`).
    - Delete/Update: Blocked (405 Method Not Allowed).
    """

    queryset = StockAdjustment.objects.all().select_related('product', 'batch', 'adjusted_by')
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    filterset_class = StockAdjustmentFilter
    search_fields = ['product__name', 'reason', 'batch__batch_number']
    ordering_fields = ['created_at', 'quantity_change']
    ordering = ['-created_at']
    http_method_names = ['get', 'post', 'delete', 'head', 'options']
    action_permissions = {
        'list': ('inventory.manage_products', 'inventory.view_cost_price'),
        'retrieve': ('inventory.manage_products', 'inventory.view_cost_price'),
        'create': 'inventory.manage_products',
        'destroy': 'inventory.manage_products',
    }

    def get_serializer_class(self):
        if self.action == 'create':
            return StockAdjustmentCreateSerializer
        return StockAdjustmentSerializer

    def create(self, request, *args, **kwargs):
        serializer = StockAdjustmentCreateSerializer(
            data=request.data,
            context={'request': request},
        )
        serializer.is_valid(raise_exception=True)
        adjustment = serializer.save()
        response_serializer = StockAdjustmentSerializer(adjustment, context={'request': request})
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'StockAdjustment records are immutable and cannot be deleted.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )


class ProductUnitViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    Packaging units nested under a Product:
    - GET/POST /api/inventory/products/{product_public_id}/units/
    - GET/PATCH/DELETE /api/inventory/products/{product_public_id}/units/{public_id}/
    Restricted to OWNER, INVENTORY_MANAGER, and permitted MANAGER (`inventory.manage_products`).
    """

    queryset = ProductUnit.objects.select_related('product')
    serializer_class = ProductUnitSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    action_permissions = {
        'list': 'inventory.manage_products',
        'retrieve': 'inventory.manage_products',
        'create': 'inventory.manage_products',
        'update': 'inventory.manage_products',
        'partial_update': 'inventory.manage_products',
        'destroy': 'inventory.manage_products',
    }
    ordering = ['sort_order', 'name', 'id']

    def get_parent_product(self) -> Product:
        cached = getattr(self, '_parent_product_cache', None)
        if cached is not None:
            return cached
        shop = getattr(getattr(self.request, 'user', None), 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied('Active shop membership required.')
        raw_pid = str(self.kwargs.get('product_public_id', '')).strip()
        try:
            parsed_uuid = uuid.UUID(raw_pid)
        except ValueError as exc:
            raise NotFound('Product not found in your shop.') from exc
        product = Product.objects.filter(
            shop=shop,
            public_id=parsed_uuid,
            is_deleted=False,
        ).first()
        if not product:
            raise NotFound('Product not found in your shop.')
        self._parent_product_cache = product
        return product

    def get_queryset(self):
        parent = self.get_parent_product()
        qs = super().get_queryset().filter(product=parent)
        include_inactive = self.request.query_params.get('include_inactive', '').strip().lower() == 'true'
        if self.action == 'list' and not include_inactive:
            qs = qs.filter(is_active=True)
        return qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx['product'] = self.get_parent_product()
        return ctx

    def perform_create(self, serializer):
        parent = self.get_parent_product()
        unit = serializer.save(shop=self.request.user.shop, product=parent)
        log_audit_event(
            action='PRODUCT_UNIT_CREATED',
            target_model='ProductUnit',
            target_id=str(unit.public_id),
            shop=self.request.user.shop,
            actor=self.request.user,
            after_state={
                'product_id': str(parent.public_id),
                'name': unit.name,
                'conversion_factor': unit.conversion_factor,
                'barcode': unit.barcode,
                'selling_price': unit.selling_price,
            },
        )

    def perform_update(self, serializer):
        instance = self.get_object()
        before_state = {
            'name': instance.name,
            'conversion_factor': instance.conversion_factor,
            'barcode': instance.barcode,
            'selling_price': instance.selling_price,
            'is_active': instance.is_active,
        }
        unit = serializer.save()
        log_audit_event(
            action='PRODUCT_UNIT_UPDATED',
            target_model='ProductUnit',
            target_id=str(unit.public_id),
            shop=self.request.user.shop,
            actor=self.request.user,
            before_state=before_state,
            after_state={
                'name': unit.name,
                'conversion_factor': unit.conversion_factor,
                'barcode': unit.barcode,
                'selling_price': unit.selling_price,
                'is_active': unit.is_active,
            },
        )

    def perform_destroy(self, instance):
        shop = self.request.user.shop
        target_id = str(instance.public_id)
        snapshot = {
            'product_id': str(instance.product.public_id),
            'name': instance.name,
            'conversion_factor': instance.conversion_factor,
            'barcode': instance.barcode,
        }
        # Preserve FK references if already used on invoices, GRNs, or returns; otherwise delete cleanly
        is_referenced = (
            instance.invoice_items.exists()
            or instance.grn_items.exists()
            or instance.return_items.exists()
        )
        if is_referenced:
            instance.is_active = False
            instance.save(update_fields=['is_active', 'updated_at'])
            log_audit_event(
                action='PRODUCT_UNIT_DEACTIVATED',
                target_model='ProductUnit',
                target_id=target_id,
                shop=shop,
                actor=self.request.user,
                before_state={**snapshot, 'is_active': True},
                after_state={**snapshot, 'is_active': False},
            )
        else:
            instance.delete()
            log_audit_event(
                action='PRODUCT_UNIT_DELETED',
                target_model='ProductUnit',
                target_id=target_id,
                shop=shop,
                actor=self.request.user,
                before_state=snapshot,
            )
