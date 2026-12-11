from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db.models import Sum
from django.db.models.functions import Coalesce

from core.models import Shop
from inventory.models import Product, ProductBatch


class Command(BaseCommand):
    help = (
        'Read-only integrity check comparing Product.stock_quantity against '
        'SUM(ProductBatch.quantity_remaining) for batch-tracked products per shop.'
    )

    def handle(self, *args, **options):
        mismatch_count = 0
        shops = Shop.objects.all().order_by('id')

        for shop in shops:
            batch_totals = {
                row['product_id']: row['total_remaining']
                for row in ProductBatch.objects.filter(shop=shop)
                .values('product_id')
                .annotate(total_remaining=Coalesce(Sum('quantity_remaining'), Decimal('0.000')))
            }
            if not batch_totals:
                continue

            products = (
                Product.objects.filter(shop=shop, is_deleted=False, id__in=list(batch_totals.keys()))
                .order_by('id')
            )
            shop_mismatches = []
            for product in products:
                batch_sum = batch_totals.get(product.id, Decimal('0.000'))
                if product.stock_quantity != batch_sum:
                    delta = product.stock_quantity - batch_sum
                    shop_mismatches.append((product, batch_sum, delta))

            if shop_mismatches:
                self.stdout.write(
                    f"[MISMATCH] Shop '{shop.name}' ({shop.public_id}): {len(shop_mismatches)} product(s)"
                )
                for product, batch_sum, delta in shop_mismatches:
                    mismatch_count += 1
                    self.stdout.write(
                        f"  - Product '{product.name}' ({product.public_id}): "
                        f"stock_quantity={product.stock_quantity}, "
                        f"batch_remaining_sum={batch_sum}, delta={delta}"
                    )

        if mismatch_count == 0:
            self.stdout.write('OK: All batch-tracked products match their ProductBatch totals.')
        else:
            self.stdout.write(f'TOTAL MISMATCHES FOUND: {mismatch_count} (read-only; no changes made).')
