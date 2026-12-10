import csv
import io
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import models
from django.db.models import Count, ExpressionWrapper, F, Q, Sum
from django.db.models.functions import Coalesce, TruncDate
from django.http import HttpResponse
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from core.permissions import HasPermission
from core.rbac import get_request_permissions

from .models import Invoice, InvoiceItem, SalesReturn, SalesReturnItem, StoreExpense

ZERO_MONEY = Decimal('0.00')
ZERO_QTY = Decimal('0.000')
MONEY_OUTPUT = models.DecimalField(max_digits=14, decimal_places=2)
QTY_OUTPUT = models.DecimalField(max_digits=14, decimal_places=3)

SUMMARY_REPORT_PERMS = (
    'dashboard.view_owner',
    'dashboard.view_operational',
    'dashboard.view_finance',
)
PROFIT_REPORT_PERMS = (
    'dashboard.view_owner',
    'dashboard.view_profit',
)
FORMULA_PREFIXES = ('=', '+', '-', '@', '\t', '\r')


def _quantize_money(value: Decimal) -> Decimal:
    return value.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def _quantize_qty(value: Decimal) -> Decimal:
    return value.quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)


def _compute_margin_pct(gross_profit: Decimal, net_revenue: Decimal) -> Decimal:
    if net_revenue == ZERO_MONEY:
        return ZERO_MONEY
    return ((gross_profit / net_revenue) * Decimal('100.00')).quantize(
        Decimal('0.01'), rounding=ROUND_HALF_UP
    )


def _sanitize_csv_cell(value: object) -> str:
    text = '' if value is None else str(value)
    if text and text[0] in FORMULA_PREFIXES:
        return f"'{text}"
    return text


def _parse_date_range(request) -> tuple[date, date]:
    today = timezone.localdate()
    raw_from = request.query_params.get('date_from')
    raw_to = request.query_params.get('date_to')

    if raw_to:
        try:
            date_to = datetime.strptime(raw_to.strip(), '%Y-%m-%d').date()
        except ValueError as exc:
            raise ValidationError(
                {'date_to': 'Invalid date format. Expected YYYY-MM-DD.'}
            ) from exc
    else:
        date_to = today

    if raw_from:
        try:
            date_from = datetime.strptime(raw_from.strip(), '%Y-%m-%d').date()
        except ValueError as exc:
            raise ValidationError(
                {'date_from': 'Invalid date format. Expected YYYY-MM-DD.'}
            ) from exc
    else:
        date_from = date_to - timedelta(days=6)

    if date_from > date_to:
        raise ValidationError(
            {'detail': 'date_from cannot be after date_to.'}
        )

    return date_from, date_to


def _parse_limit(request, default: int = 20, max_limit: int = 100) -> int:
    raw = request.query_params.get('limit')
    if raw is None or raw == '':
        return default
    try:
        limit = int(raw)
    except ValueError as exc:
        raise ValidationError({'limit': 'limit must be a positive integer.'}) from exc
    if limit < 1:
        raise ValidationError({'limit': 'limit must be at least 1.'})
    return min(limit, max_limit)


def _get_active_shop(request):
    shop = getattr(getattr(request, 'user', None), 'shop', None)
    if not shop or not shop.is_active:
        raise PermissionDenied('Active shop membership required.')
    return shop


def build_sales_summary_data(shop, date_from: date, date_to: date) -> dict:
    """
    Compute tenant-isolated sales summary metrics via DB-level aggregations.
    """
    base_invoices = Invoice.objects.filter(
        shop=shop,
        created_at__date__gte=date_from,
        created_at__date__lte=date_to,
    )
    active_invoices = base_invoices.filter(
        status__in=[
            Invoice.Status.COMPLETED,
            Invoice.Status.PARTIALLY_RETURNED,
            Invoice.Status.RETURNED,
        ]
    )
    voided_invoices = base_invoices.filter(status=Invoice.Status.VOIDED)

    active_agg = active_invoices.aggregate(
        invoice_count=Count('id'),
        gross_sales=Coalesce(Sum('total_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        total_discount=Coalesce(Sum('discount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        total_tax=Coalesce(Sum('tax_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        total_collected=Coalesce(Sum('amount_paid'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        total_cash_collected=Coalesce(
            Sum('cash_paid_amount', filter=~Q(payment_method=Invoice.PaymentMethod.QR)),
            ZERO_MONEY,
            output_field=MONEY_OUTPUT,
        ),
        total_card_collected=Coalesce(
            Sum('card_paid_amount'),
            ZERO_MONEY,
            output_field=MONEY_OUTPUT,
        ),
        total_qr_collected=Coalesce(
            Sum('qr_paid_amount'),
            ZERO_MONEY,
            output_field=MONEY_OUTPUT,
        ),
        total_credit_issued=Coalesce(Sum('credit_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
    )

    voided_agg = voided_invoices.aggregate(
        voided_count=Count('id'),
        voided_amount=Coalesce(Sum('total_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
    )

    returns_qs = SalesReturn.objects.filter(
        shop=shop,
        created_at__date__gte=date_from,
        created_at__date__lte=date_to,
    )
    returns_agg = returns_qs.aggregate(
        total=Coalesce(Sum('total_refund_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        cash_refunded=Coalesce(Sum('cash_refunded'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        qr_refunded=Coalesce(Sum('qr_refunded'), ZERO_MONEY, output_field=MONEY_OUTPUT),
    )
    total_returns = returns_agg['total']

    gross_sales = _quantize_money(active_agg['gross_sales'])
    total_returns = _quantize_money(total_returns)
    net_sales = _quantize_money(gross_sales - total_returns)

    # Preserve legacy fallback if older seeded CASH/CARD/MIXED rows have 0.00 in split columns
    legacy_cash = active_invoices.filter(
        payment_method__in=[Invoice.PaymentMethod.CASH, Invoice.PaymentMethod.MIXED],
        cash_paid_amount=ZERO_MONEY,
        card_paid_amount=ZERO_MONEY,
        qr_paid_amount=ZERO_MONEY,
        amount_paid__gt=ZERO_MONEY,
    ).aggregate(total=Coalesce(Sum('amount_paid'), ZERO_MONEY, output_field=MONEY_OUTPUT))['total']
    legacy_card = active_invoices.filter(
        payment_method=Invoice.PaymentMethod.CARD,
        card_paid_amount=ZERO_MONEY,
        amount_paid__gt=ZERO_MONEY,
    ).aggregate(total=Coalesce(Sum('amount_paid'), ZERO_MONEY, output_field=MONEY_OUTPUT))['total']
    legacy_qr = active_invoices.filter(
        payment_method=Invoice.PaymentMethod.QR,
        qr_paid_amount=ZERO_MONEY,
        amount_paid__gt=ZERO_MONEY,
    ).aggregate(total=Coalesce(Sum('amount_paid'), ZERO_MONEY, output_field=MONEY_OUTPUT))['total']

    cash_collected = _quantize_money(active_agg['total_cash_collected'] + legacy_cash)
    card_collected = _quantize_money(active_agg['total_card_collected'] + legacy_card)
    qr_collected = _quantize_money(active_agg['total_qr_collected'] + legacy_qr)

    payment_rows = list(
        active_invoices.values('payment_method')
        .annotate(
            invoice_count=Count('id'),
            total_amount=Coalesce(Sum('total_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            amount_paid=Coalesce(Sum('amount_paid'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            cash_paid_amount=Coalesce(Sum('cash_paid_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            card_paid_amount=Coalesce(Sum('card_paid_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            qr_paid_amount=Coalesce(Sum('qr_paid_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            credit_amount=Coalesce(Sum('credit_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
        .order_by('payment_method')
    )
    payment_breakdown = [
        {
            'payment_method': row['payment_method'],
            'label': (
                'Paid by QR (confirmed by cashier)'
                if row['payment_method'] == Invoice.PaymentMethod.QR
                else row['payment_method']
            ),
            'invoice_count': row['invoice_count'],
            'total_amount': _quantize_money(row['total_amount']),
            'amount_paid': _quantize_money(row['amount_paid']),
            'cash_paid_amount': _quantize_money(row['cash_paid_amount']),
            'card_paid_amount': _quantize_money(row['card_paid_amount']),
            'qr_paid_amount': _quantize_money(row['qr_paid_amount']),
            'credit_amount': _quantize_money(row['credit_amount']),
        }
        for row in payment_rows
    ]

    daily_inv_rows = {
        row['day']: row
        for row in active_invoices.annotate(day=TruncDate('created_at'))
        .values('day')
        .annotate(
            invoice_count=Count('id'),
            gross_sales=Coalesce(Sum('total_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
        .order_by('day')
    }
    daily_ret_rows = {
        row['day']: row['total_returns']
        for row in returns_qs.annotate(day=TruncDate('created_at'))
        .values('day')
        .annotate(
            total_returns=Coalesce(Sum('total_refund_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
        .order_by('day')
    }

    all_days = sorted(set(daily_inv_rows.keys()) | set(daily_ret_rows.keys()))
    daily_trend = []
    for day in all_days:
        inv_row = daily_inv_rows.get(day)
        day_gross = inv_row['gross_sales'] if inv_row else ZERO_MONEY
        day_count = inv_row['invoice_count'] if inv_row else 0
        day_returns = daily_ret_rows.get(day, ZERO_MONEY)
        daily_trend.append({
            'date': day.isoformat(),
            'invoice_count': day_count,
            'net_sales': _quantize_money(day_gross - day_returns),
        })

    return {
        'period': {
            'date_from': date_from.isoformat(),
            'date_to': date_to.isoformat(),
        },
        'invoice_count': active_agg['invoice_count'],
        'gross_sales': gross_sales,
        'total_discount': _quantize_money(active_agg['total_discount']),
        'total_tax': _quantize_money(active_agg['total_tax']),
        'total_returns': total_returns,
        'net_sales': net_sales,
        'voided_count': voided_agg['voided_count'],
        'voided_amount': _quantize_money(voided_agg['voided_amount']),
        'total_cash_collected': cash_collected,
        'total_card_collected': card_collected,
        'total_qr_collected': qr_collected,
        'total_collected': _quantize_money(active_agg['total_collected']),
        'cash_refunded': _quantize_money(returns_agg['cash_refunded']),
        'qr_refunded': _quantize_money(returns_agg['qr_refunded']),
        'total_credit_issued': _quantize_money(active_agg['total_credit_issued']),
        'payment_breakdown': payment_breakdown,
        'daily_trend': daily_trend,
    }


def build_profit_report_data(shop, date_from: date, date_to: date, limit: int = 20) -> dict:
    """
    Compute tenant-isolated profit, COGS (from cost_price_at_sale), margin %,
    daily profit trend, and top products via DB-level aggregations.
    """
    active_invoices = Invoice.objects.filter(
        shop=shop,
        created_at__date__gte=date_from,
        created_at__date__lte=date_to,
    ).exclude(status=Invoice.Status.VOIDED)

    returns_qs = SalesReturn.objects.filter(
        shop=shop,
        created_at__date__gte=date_from,
        created_at__date__lte=date_to,
    )

    invoice_items = InvoiceItem.objects.filter(shop=shop, invoice__in=active_invoices)
    return_items = SalesReturnItem.objects.filter(shop=shop, sales_return__in=returns_qs)

    cogs_expr = ExpressionWrapper(F('quantity') * F('cost_price_at_sale'), output_field=MONEY_OUTPUT)

    total_discount = active_invoices.aggregate(
        total=Coalesce(Sum('discount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
    )['total']

    sales_item_agg = invoice_items.aggregate(
        gross_item_revenue=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        gross_cogs=Coalesce(Sum(cogs_expr), ZERO_MONEY, output_field=MONEY_OUTPUT),
    )
    return_item_agg = return_items.aggregate(
        returned_revenue=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        returned_cogs=Coalesce(Sum(cogs_expr), ZERO_MONEY, output_field=MONEY_OUTPUT),
    )

    total_discount = _quantize_money(total_discount)
    net_revenue = _quantize_money(
        sales_item_agg['gross_item_revenue'] - total_discount - return_item_agg['returned_revenue']
    )
    net_cogs = _quantize_money(sales_item_agg['gross_cogs'] - return_item_agg['returned_cogs'])
    gross_profit = _quantize_money(net_revenue - net_cogs)
    margin_pct = _compute_margin_pct(gross_profit, net_revenue)

    expenses_qs = StoreExpense.objects.filter(
        shop=shop,
        is_deleted=False,
        expense_date__gte=date_from,
        expense_date__lte=date_to,
    )
    total_expenses = _quantize_money(
        expenses_qs.aggregate(
            total=Coalesce(Sum('amount'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )['total']
    )
    net_profit = _quantize_money(gross_profit - total_expenses)
    net_margin_pct = _compute_margin_pct(net_profit, net_revenue)

    # Daily profit trend
    daily_discount_map = {
        row['day']: row['discount']
        for row in active_invoices.annotate(day=TruncDate('created_at'))
        .values('day')
        .annotate(discount=Coalesce(Sum('discount'), ZERO_MONEY, output_field=MONEY_OUTPUT))
        .order_by('day')
    }
    daily_item_map = {
        row['day']: row
        for row in invoice_items.annotate(day=TruncDate('invoice__created_at'))
        .values('day')
        .annotate(
            revenue=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            cogs=Coalesce(Sum(cogs_expr), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
        .order_by('day')
    }
    daily_ret_map = {
        row['day']: row
        for row in return_items.annotate(day=TruncDate('sales_return__created_at'))
        .values('day')
        .annotate(
            revenue=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            cogs=Coalesce(Sum(cogs_expr), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
        .order_by('day')
    }

    daily_expense_map = {
        row['expense_date']: row['total']
        for row in expenses_qs.values('expense_date')
        .annotate(total=Coalesce(Sum('amount'), ZERO_MONEY, output_field=MONEY_OUTPUT))
        .order_by('expense_date')
    }

    all_days = sorted(
        set(daily_discount_map.keys())
        | set(daily_item_map.keys())
        | set(daily_ret_map.keys())
        | set(daily_expense_map.keys())
    )
    daily_profit = []
    for day in all_days:
        day_disc = daily_discount_map.get(day, ZERO_MONEY)
        day_sales = daily_item_map.get(day)
        day_ret = daily_ret_map.get(day)
        day_exp = _quantize_money(daily_expense_map.get(day, ZERO_MONEY))
        day_rev = _quantize_money(
            (day_sales['revenue'] if day_sales else ZERO_MONEY)
            - day_disc
            - (day_ret['revenue'] if day_ret else ZERO_MONEY)
        )
        day_cogs = _quantize_money(
            (day_sales['cogs'] if day_sales else ZERO_MONEY)
            - (day_ret['cogs'] if day_ret else ZERO_MONEY)
        )
        day_profit = _quantize_money(day_rev - day_cogs)
        day_net_profit = _quantize_money(day_profit - day_exp)
        daily_profit.append({
            'date': day.isoformat(),
            'net_revenue': day_rev,
            'cogs': day_cogs,
            'gross_profit': day_profit,
            'expenses': day_exp,
            'net_profit': day_net_profit,
            'margin_pct': _compute_margin_pct(day_profit, day_rev),
        })

    # Per-product aggregation (InvoiceItems minus SalesReturnItems)
    sold_by_product = list(
        invoice_items.values('product__public_id', 'product__name', 'product__barcode')
        .annotate(
            units_sold=Coalesce(Sum('quantity'), ZERO_QTY, output_field=QTY_OUTPUT),
            revenue=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            cogs=Coalesce(Sum(cogs_expr), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
    )
    returned_by_product = {
        row['product__public_id']: row
        for row in return_items.values('product__public_id')
        .annotate(
            units_returned=Coalesce(Sum('quantity'), ZERO_QTY, output_field=QTY_OUTPUT),
            revenue=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
            cogs=Coalesce(Sum(cogs_expr), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
    }

    products_combined = []
    for row in sold_by_product:
        pid = row['product__public_id']
        ret = returned_by_product.get(pid)
        units = _quantize_qty(row['units_sold'] - (ret['units_returned'] if ret else ZERO_QTY))
        rev = _quantize_money(row['revenue'] - (ret['revenue'] if ret else ZERO_MONEY))
        cogs = _quantize_money(row['cogs'] - (ret['cogs'] if ret else ZERO_MONEY))
        profit = _quantize_money(rev - cogs)
        products_combined.append({
            'product_id': str(pid),
            'product_name': row['product__name'],
            'sku': row['product__barcode'] or '',
            'units_sold': units,
            'net_revenue': rev,
            'cogs': cogs,
            'gross_profit': profit,
            'margin_pct': _compute_margin_pct(profit, rev),
        })

    products_combined.sort(key=lambda item: (item['gross_profit'], item['net_revenue']), reverse=True)
    top_products = products_combined[:limit]

    return {
        'period': {
            'date_from': date_from.isoformat(),
            'date_to': date_to.isoformat(),
        },
        'net_revenue': net_revenue,
        'total_discount': total_discount,
        'net_cogs': net_cogs,
        'gross_profit': gross_profit,
        'margin_pct': margin_pct,
        'total_expenses': total_expenses,
        'net_profit': net_profit,
        'net_margin_pct': net_margin_pct,
        'daily_profit': daily_profit,
        'top_products': top_products,
    }


class SalesSummaryReportView(APIView):
    """
    Sales Summary Report: GET /api/sales/reports/summary/
    """

    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = SUMMARY_REPORT_PERMS

    @extend_schema(
        summary='Sales Summary Report',
        parameters=[
            OpenApiParameter(name='date_from', description='Start date (YYYY-MM-DD)', type=str),
            OpenApiParameter(name='date_to', description='End date (YYYY-MM-DD)', type=str),
        ],
        responses={200: dict},
    )
    def get(self, request, *args, **kwargs):
        shop = _get_active_shop(request)
        date_from, date_to = _parse_date_range(request)
        data = build_sales_summary_data(shop, date_from, date_to)
        return Response(data, status=status.HTTP_200_OK)


class ProfitReportView(APIView):
    """
    Profit & Margin Report: GET /api/sales/reports/profit/
    Strictly gated to users with profit/cost permissions.
    """

    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = PROFIT_REPORT_PERMS

    @extend_schema(
        summary='Profit & Margin Report',
        parameters=[
            OpenApiParameter(name='date_from', description='Start date (YYYY-MM-DD)', type=str),
            OpenApiParameter(name='date_to', description='End date (YYYY-MM-DD)', type=str),
            OpenApiParameter(name='limit', description='Max top products (default 20, max 100)', type=int),
        ],
        responses={200: dict},
    )
    def get(self, request, *args, **kwargs):
        shop = _get_active_shop(request)
        date_from, date_to = _parse_date_range(request)
        limit = _parse_limit(request)
        data = build_profit_report_data(shop, date_from, date_to, limit=limit)
        return Response(data, status=status.HTTP_200_OK)


class ReportExportView(APIView):
    """
    CSV Report Export: GET /api/sales/reports/export/?report_type=summary|profit
    """

    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = SUMMARY_REPORT_PERMS + PROFIT_REPORT_PERMS

    @extend_schema(
        summary='Export Sales or Profit Report as CSV',
        parameters=[
            OpenApiParameter(name='date_from', description='Start date (YYYY-MM-DD)', type=str),
            OpenApiParameter(name='date_to', description='End date (YYYY-MM-DD)', type=str),
            OpenApiParameter(name='report_type', description='summary or profit', type=str),
        ],
    )
    def get(self, request, *args, **kwargs):
        shop = _get_active_shop(request)
        report_type = (request.query_params.get('report_type') or 'summary').strip().lower()
        if report_type not in ('summary', 'profit'):
            raise ValidationError({'report_type': "Must be 'summary' or 'profit'."})

        perms = get_request_permissions(request)
        if report_type == 'profit':
            if not any(p in perms for p in PROFIT_REPORT_PERMS):
                raise PermissionDenied('You do not have permission to export profit reports.')
        elif not any(p in perms for p in SUMMARY_REPORT_PERMS):
            raise PermissionDenied('You do not have permission to export sales summary reports.')

        date_from, date_to = _parse_date_range(request)

        buffer = io.StringIO()
        writer = csv.writer(buffer)

        if report_type == 'summary':
            summary = build_sales_summary_data(shop, date_from, date_to)
            writer.writerow(['Section', 'Metric', 'Value'])
            writer.writerow(['Summary', 'Date From', summary['period']['date_from']])
            writer.writerow(['Summary', 'Date To', summary['period']['date_to']])
            writer.writerow(['Summary', 'Invoice Count', summary['invoice_count']])
            writer.writerow(['Summary', 'Gross Sales', summary['gross_sales']])
            writer.writerow(['Summary', 'Total Discount', summary['total_discount']])
            writer.writerow(['Summary', 'Total Tax', summary['total_tax']])
            writer.writerow(['Summary', 'Total Returns', summary['total_returns']])
            writer.writerow(['Summary', 'Net Sales', summary['net_sales']])
            writer.writerow(['Summary', 'Voided Count', summary['voided_count']])
            writer.writerow(['Summary', 'Voided Amount', summary['voided_amount']])
            writer.writerow(['Summary', 'Total Cash Collected', summary['total_cash_collected']])
            writer.writerow(['Summary', 'Total Card Collected', summary['total_card_collected']])
            writer.writerow(['Summary', 'Total QR Collected', summary['total_qr_collected']])
            writer.writerow(['Summary', 'Total Credit Issued', summary['total_credit_issued']])
            writer.writerow([])
            writer.writerow([
                'Payment Method',
                'Label',
                'Invoice Count',
                'Total Amount',
                'Amount Paid',
                'Credit Amount',
            ])
            for row in summary['payment_breakdown']:
                writer.writerow([
                    _sanitize_csv_cell(row['payment_method']),
                    _sanitize_csv_cell(row['label']),
                    row['invoice_count'],
                    row['total_amount'],
                    row['amount_paid'],
                    row['credit_amount'],
                ])
            writer.writerow([])
            writer.writerow(['Date', 'Invoice Count', 'Net Sales'])
            for row in summary['daily_trend']:
                writer.writerow([row['date'], row['invoice_count'], row['net_sales']])
        else:
            limit = _parse_limit(request, default=100, max_limit=100)
            profit = build_profit_report_data(shop, date_from, date_to, limit=limit)
            writer.writerow(['Section', 'Metric', 'Value'])
            writer.writerow(['Summary', 'Date From', profit['period']['date_from']])
            writer.writerow(['Summary', 'Date To', profit['period']['date_to']])
            writer.writerow(['Summary', 'Net Revenue', profit['net_revenue']])
            writer.writerow(['Summary', 'Total Discount', profit['total_discount']])
            writer.writerow(['Summary', 'Net COGS', profit['net_cogs']])
            writer.writerow(['Summary', 'Gross Profit', profit['gross_profit']])
            writer.writerow(['Summary', 'Gross Margin %', profit['margin_pct']])
            writer.writerow(['Summary', 'Total Operating Expenses', profit['total_expenses']])
            writer.writerow(['Summary', 'Net Profit', profit['net_profit']])
            writer.writerow(['Summary', 'Net Margin %', profit['net_margin_pct']])
            writer.writerow([])
            writer.writerow([
                'Product ID',
                'Product Name',
                'SKU',
                'Units Sold',
                'Net Revenue',
                'COGS',
                'Gross Profit',
                'Margin %',
            ])
            for row in profit['top_products']:
                writer.writerow([
                    _sanitize_csv_cell(row['product_id']),
                    _sanitize_csv_cell(row['product_name']),
                    _sanitize_csv_cell(row['sku']),
                    row['units_sold'],
                    row['net_revenue'],
                    row['cogs'],
                    row['gross_profit'],
                    row['margin_pct'],
                ])
            writer.writerow([])
            writer.writerow(['Date', 'Net Revenue', 'COGS', 'Gross Profit', 'Margin %'])
            for row in profit['daily_profit']:
                writer.writerow([
                    row['date'],
                    row['net_revenue'],
                    row['cogs'],
                    row['gross_profit'],
                    row['margin_pct'],
                ])

        filename = f'modulr_{report_type}_{date_from.isoformat()}_to_{date_to.isoformat()}.csv'
        response = HttpResponse(buffer.getvalue(), content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="{filename}"'
        return response


def build_returns_by_cashier_data(shop, date_from: date, date_to: date) -> dict:
    """
    Aggregate SalesReturn activity per staff member (`processed_by`) for owner fraud monitoring:
    - return_count, total_refund_amount, cash_refunded, credit_reversed, exchange_count
    - damaged_qty & damaged_value write-offs
    - approving_managers list
    """
    returns_qs = SalesReturn.objects.filter(
        shop=shop,
        created_at__date__gte=date_from,
        created_at__date__lte=date_to,
    )

    cashier_rows = list(
        returns_qs.values(
            'processed_by_id',
            'processed_by__username',
            'processed_by__first_name',
            'processed_by__last_name',
            'processed_by__role',
        )
        .annotate(
            return_count=Count('id'),
            total_refund_amount=Coalesce(
                Sum('total_refund_amount'), ZERO_MONEY, output_field=MONEY_OUTPUT
            ),
            cash_refunded=Coalesce(
                Sum('cash_refunded'), ZERO_MONEY, output_field=MONEY_OUTPUT
            ),
            credit_reversed=Coalesce(
                Sum('credit_reversed'), ZERO_MONEY, output_field=MONEY_OUTPUT
            ),
            exchange_count=Count(
                'id',
                filter=Q(refund_method=SalesReturn.RefundMethod.EXCHANGE),
            ),
        )
        .order_by('-total_refund_amount', 'processed_by__username')
    )

    damaged_by_cashier = {
        row['sales_return__processed_by_id']: row
        for row in SalesReturnItem.objects.filter(
            shop=shop,
            sales_return__in=returns_qs,
            condition=SalesReturnItem.Condition.DAMAGED,
        )
        .values('sales_return__processed_by_id')
        .annotate(
            damaged_qty=Coalesce(Sum('quantity'), ZERO_QTY, output_field=QTY_OUTPUT),
            damaged_value=Coalesce(Sum('line_total'), ZERO_MONEY, output_field=MONEY_OUTPUT),
        )
    }

    approvers_by_cashier: dict[int, set[str]] = {}
    for cid, approver_username in (
        returns_qs.exclude(approved_by__isnull=True)
        .values_list('processed_by_id', 'approved_by__username')
        .distinct()
    ):
        approvers_by_cashier.setdefault(cid, set()).add(approver_username)

    by_cashier = []
    total_return_count = 0
    total_refund = ZERO_MONEY
    total_cash_refunded = ZERO_MONEY
    total_credit_reversed = ZERO_MONEY
    total_exchange_count = 0
    total_damaged_qty = ZERO_QTY
    total_damaged_value = ZERO_MONEY

    for row in cashier_rows:
        cid = row['processed_by_id']
        full_name = (
            f"{row.get('processed_by__first_name') or ''} {row.get('processed_by__last_name') or ''}".strip()
            or row['processed_by__username']
        )
        dmg = damaged_by_cashier.get(cid)
        dmg_qty = _quantize_qty(dmg['damaged_qty']) if dmg else ZERO_QTY
        dmg_val = _quantize_money(dmg['damaged_value']) if dmg else ZERO_MONEY

        ret_cnt = int(row['return_count'] or 0)
        ex_cnt = int(row['exchange_count'] or 0)
        tot_ref = _quantize_money(row['total_refund_amount'])
        cash_ref = _quantize_money(row['cash_refunded'])
        cred_rev = _quantize_money(row['credit_reversed'])

        total_return_count += ret_cnt
        total_refund += tot_ref
        total_cash_refunded += cash_ref
        total_credit_reversed += cred_rev
        total_exchange_count += ex_cnt
        total_damaged_qty += dmg_qty
        total_damaged_value += dmg_val

        by_cashier.append({
            'cashier_id': cid,
            'cashier_username': row['processed_by__username'],
            'cashier_name': full_name,
            'cashier_role': row['processed_by__role'],
            'return_count': ret_cnt,
            'total_refund_amount': tot_ref,
            'cash_refunded': cash_ref,
            'credit_reversed': cred_rev,
            'exchange_count': ex_cnt,
            'damaged_qty': dmg_qty,
            'damaged_value': dmg_val,
            'approving_managers': sorted(approvers_by_cashier.get(cid, set())),
        })

    return {
        'period': {
            'date_from': date_from.isoformat(),
            'date_to': date_to.isoformat(),
        },
        'totals': {
            'return_count': total_return_count,
            'total_refund_amount': _quantize_money(total_refund),
            'cash_refunded': _quantize_money(total_cash_refunded),
            'credit_reversed': _quantize_money(total_credit_reversed),
            'exchange_count': total_exchange_count,
            'damaged_qty': _quantize_qty(total_damaged_qty),
            'damaged_value': _quantize_money(total_damaged_value),
        },
        'by_cashier': by_cashier,
    }


class ReturnsByCashierReportView(APIView):
    """
    Returns by Cashier Fraud Monitoring Report:
    GET /api/sales/reports/returns-by-cashier/?date_from=YYYY-MM-DD&date_to=YYYY-MM-DD
    """

    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = SUMMARY_REPORT_PERMS

    @extend_schema(
        summary='Returns by Cashier Report',
        parameters=[
            OpenApiParameter(name='date_from', description='Start date (YYYY-MM-DD)', type=str),
            OpenApiParameter(name='date_to', description='End date (YYYY-MM-DD)', type=str),
        ],
        responses={200: dict},
    )
    def get(self, request, *args, **kwargs):
        shop = _get_active_shop(request)
        date_from, date_to = _parse_date_range(request)
        data = build_returns_by_cashier_data(shop, date_from, date_to)
        return Response(data, status=status.HTTP_200_OK)
