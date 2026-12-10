from decimal import Decimal

from django.db import migrations


PLANS_DATA = [
    {
        'code': 'TRIAL',
        'name': '14-Day Free Trial',
        'tagline': 'Full Growth access for 14 days — no card required.',
        'monthly_price_lkr': Decimal('0.00'),
        'annual_price_lkr': Decimal('0.00'),
        'max_staff': 10,
        'is_trial': True,
        'is_active': True,
        'sort_order': 1,
        'features_json': {
            'flags': {
                'enable_credit_module': True,
                'enable_whatsapp_alerts': True,
                'offline_mode_enabled': True,
                'whatsapp_supplier_alerts_enabled': True,
            },
            'highlights': [
                'Full 14-day access with instant store setup',
                'POS billing, barcode labels & thermal receipts',
                'Inventory batches (FEFO), returns & shifts',
                'Customer credit ledger, PD cheques & suppliers',
            ],
        },
    },
    {
        'code': 'STARTER',
        'name': 'Starter Plan',
        'tagline': 'Built for single-counter shops & fast walk-in retail.',
        'monthly_price_lkr': Decimal('1490.00'),
        'annual_price_lkr': Decimal('14900.00'),
        'max_staff': 2,
        'is_trial': False,
        'is_active': True,
        'sort_order': 2,
        'features_json': {
            'flags': {
                'enable_credit_module': False,
                'enable_whatsapp_alerts': True,
                'offline_mode_enabled': False,
                'whatsapp_supplier_alerts_enabled': False,
            },
            'highlights': [
                'Up to 2 staff logins (Owner + Cashier)',
                'Fast POS billing & 58mm/80mm thermal receipts',
                'Inventory tracking, barcode labels & adjustments',
                'Free WhatsApp digital receipts & Excel import',
            ],
        },
    },
    {
        'code': 'GROWTH',
        'name': 'Growth Plan',
        'tagline': 'Complete ERP for growing retail shops & mini-marts.',
        'monthly_price_lkr': Decimal('3490.00'),
        'annual_price_lkr': Decimal('34900.00'),
        'max_staff': 5,
        'is_trial': False,
        'is_active': True,
        'sort_order': 3,
        'features_json': {
            'flags': {
                'enable_credit_module': True,
                'enable_whatsapp_alerts': True,
                'offline_mode_enabled': True,
                'whatsapp_supplier_alerts_enabled': True,
            },
            'highlights': [
                'Up to 5 staff accounts with granular RBAC',
                'Customer credit ledger & PD cheque management',
                'Supplier payables, GRNs & FEFO expiry batches',
                'Offline-resilient POS sync & register shifts',
            ],
        },
    },
    {
        'code': 'BUSINESS_PRO',
        'name': 'Business Pro',
        'tagline': 'High-volume multi-counter control with full compliance.',
        'monthly_price_lkr': Decimal('7990.00'),
        'annual_price_lkr': Decimal('79900.00'),
        'max_staff': 15,
        'is_trial': False,
        'is_active': True,
        'sort_order': 4,
        'features_json': {
            'flags': {
                'enable_credit_module': True,
                'enable_whatsapp_alerts': True,
                'offline_mode_enabled': True,
                'whatsapp_supplier_alerts_enabled': True,
            },
            'highlights': [
                'Up to 15 staff accounts across counters',
                'Everything in Growth + priority WhatsApp support',
                'Full audit logs, returns approval PIN & analytics',
                'True net profit & aging payables reporting',
            ],
        },
    },
]


def seed_plans(apps, schema_editor):
    Plan = apps.get_model('billing', 'Plan')
    for row in PLANS_DATA:
        Plan.objects.update_or_create(
            code=row['code'],
            defaults={
                'name': row['name'],
                'tagline': row['tagline'],
                'monthly_price_lkr': row['monthly_price_lkr'],
                'annual_price_lkr': row['annual_price_lkr'],
                'max_staff': row['max_staff'],
                'is_trial': row['is_trial'],
                'is_active': row['is_active'],
                'sort_order': row['sort_order'],
                'features_json': row['features_json'],
            },
        )


def reverse_noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('billing', '0001_initial'),
        ('core', '0022_backfill_shop_referral_codes'),
    ]

    operations = [
        migrations.RunPython(seed_plans, reverse_noop),
    ]
