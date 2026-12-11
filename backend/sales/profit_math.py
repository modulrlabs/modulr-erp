"""
Single source of truth for retail gross profit and COGS math across reports and dashboards.

Design invariant (Stage 15A + Stage 15H):
- `InvoiceItem.quantity` and `SalesReturnItem.quantity` are ALWAYS in BASE units.
- `InvoiceItem.cost_price_at_sale` and `SalesReturnItem.cost_price_at_sale` are cost per BASE unit.
- `InvoiceItem.line_total` is `qty_in_unit * unit_price` (gross revenue before invoice-level discount).
- `SalesReturnItem.line_total` ALREADY stores proportional invoice-level discount allocation.
Therefore:
    line_gross_profit = line_total - (quantity * cost_price_at_sale)
and period gross_profit =
    (gross_item_revenue - total_discount - returned_revenue) - (gross_cogs - returned_cogs)
"""
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from django.db import models
from django.db.models import ExpressionWrapper, F, Sum
from django.db.models.functions import Coalesce

from .models import Invoice, InvoiceItem, SalesReturn, SalesReturnItem

ZERO_MONEY = Decimal('0.00')
MONEY_OUTPUT = models.DecimalField(max_digits=14, decimal_places=2)


def quantize_money(value: Decimal | None) -> Decimal:
    if value is None:
        return ZERO_MONEY
    return Decimal(value).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def line_cogs_expression() -> ExpressionWrapper:
    """
    Base-unit COGS expression (`quantity(BASE) * cost_price_at_sale`) shared by
    InvoiceItem and SalesReturnItem queries.
    """
    return ExpressionWrapper(F('quantity') * F('cost_price_at_sale'), output_field=MONEY_OUTPUT)


def line_gross_profit_expression() -> ExpressionWrapper:
    """
    Canonical line-level gross profit expression (`line_total - quantity(BASE) * cost_price_at_sale`).
    Avoids multi-unit inflation caused by multiplying sold packaging `unit_price` by base `quantity`.
    """
    return ExpressionWrapper(
        F('line_total') - (F('quantity') * F('cost_price_at_sale')),
        output_field=MONEY_OUTPUT,
    )


def compute_period_profit_totals(shop, date_from: date, date_to: date) -> dict[str, Decimal]:
    """
    Compute canonical net revenue, net COGS, and gross profit for `(shop, date_from..date_to)`.
    Used identically by `build_profit_report_data`, `DashboardAnalyticsView`, and `DashboardSummaryView`.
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

    cogs_expr = line_cogs_expression()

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

    gross_item_revenue = quantize_money(sales_item_agg['gross_item_revenue'])
    total_discount_q = quantize_money(total_discount)
    returned_revenue = quantize_money(return_item_agg['returned_revenue'])
    gross_cogs = quantize_money(sales_item_agg['gross_cogs'])
    returned_cogs = quantize_money(return_item_agg['returned_cogs'])

    net_revenue = quantize_money(gross_item_revenue - total_discount_q - returned_revenue)
    net_cogs = quantize_money(gross_cogs - returned_cogs)
    gross_profit = quantize_money(net_revenue - net_cogs)

    return {
        'gross_item_revenue': gross_item_revenue,
        'total_discount': total_discount_q,
        'returned_revenue': returned_revenue,
        'gross_cogs': gross_cogs,
        'returned_cogs': returned_cogs,
        'net_revenue': net_revenue,
        'net_cogs': net_cogs,
        'gross_profit': gross_profit,
    }
