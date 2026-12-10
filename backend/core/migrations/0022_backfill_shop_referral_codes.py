import secrets

from django.db import migrations


def backfill_shop_referral_codes(apps, schema_editor):
    Shop = apps.get_model('core', 'Shop')
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    used_codes = set(
        Shop.objects.exclude(referral_code__isnull=True)
        .exclude(referral_code='')
        .values_list('referral_code', flat=True)
    )

    for shop in Shop.objects.all().order_by('id'):
        if shop.referral_code:
            continue
        candidate = None
        for _ in range(40):
            code = 'ML' + ''.join(secrets.choice(alphabet) for _ in range(6))
            if code not in used_codes:
                candidate = code
                used_codes.add(code)
                break
        if not candidate:
            candidate = f"ML{shop.id:06d}"
            used_codes.add(candidate)
        shop.referral_code = candidate
        shop.save(update_fields=['referral_code'])


def reverse_noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0021_shop_is_demo_shop_referral_code'),
    ]

    operations = [
        migrations.RunPython(backfill_shop_referral_codes, reverse_noop),
    ]
