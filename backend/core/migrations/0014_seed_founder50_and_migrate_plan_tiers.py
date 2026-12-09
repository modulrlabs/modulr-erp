from django.db import migrations


def seed_founder50_and_migrate_tiers(apps, schema_editor):
    PromoCoupon = apps.get_model('core', 'PromoCoupon')
    Shop = apps.get_model('core', 'Shop')

    PromoCoupon.objects.get_or_create(
        code='FOUNDER50',
        defaults={
            'discount_percent': 50,
            'duration_months': 6,
            'max_redemptions': 50,
            'redeemed_count': 0,
            'is_active': True,
        },
    )

    Shop.objects.filter(plan_tier='BASIC').update(plan_tier='STARTER')
    Shop.objects.filter(plan_tier='PRO').update(plan_tier='BUSINESS_PRO')


def reverse_noop(apps, schema_editor):
    Shop = apps.get_model('core', 'Shop')
    Shop.objects.filter(plan_tier='STARTER').update(plan_tier='BASIC')
    Shop.objects.filter(plan_tier='BUSINESS_PRO').update(plan_tier='PRO')


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0013_promocoupon_shop_billing_cycle_shop_discount_ends_at_and_more'),
    ]

    operations = [
        migrations.RunPython(seed_founder50_and_migrate_tiers, reverse_noop),
    ]
