from django.db import migrations


def mark_existing_populated_shops_onboarded(apps, schema_editor):
    ShopSettings = apps.get_model('core', 'ShopSettings')
    Product = apps.get_model('inventory', 'Product')
    Invoice = apps.get_model('sales', 'Invoice')

    shop_ids = set(Product.objects.values_list('shop_id', flat=True).distinct()) | set(
        Invoice.objects.values_list('shop_id', flat=True).distinct()
    )
    if shop_ids:
        ShopSettings.objects.filter(shop_id__in=shop_ids, onboarding_completed=False).update(
            onboarding_completed=True
        )


def noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0019_shopsettings_business_type_and_more'),
        ('inventory', '0013_unitofmeasure_product_is_sample_product_sku_and_more'),
        ('sales', '0014_creditpayment_sales_credpay_shop_cust_dt_idx_and_more'),
    ]

    operations = [
        migrations.RunPython(mark_existing_populated_shops_onboarded, noop_reverse),
    ]
