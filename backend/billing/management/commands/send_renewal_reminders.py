from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from billing.models import RenewalReminderLog
from billing.services import record_renewal_reminder_if_due
from core.models import Shop


def classify_shop_reminder_kind(shop: Shop, now=None) -> tuple[str | None, object | None]:
    """
    Determines which renewal reminder tier (D7, D3, D1, EXPIRED) applies right now.
    Returns (kind, expiry_dt) or (None, None).
    """
    current_time = now or timezone.now()
    if shop.subscription_status == Shop.SubscriptionStatus.SUSPENDED or not shop.is_active or shop.is_demo:
        return None, None

    if shop.subscription_status == Shop.SubscriptionStatus.TRIAL:
        expiry_dt = shop.trial_ends_at
    else:
        expiry_dt = shop.subscription_ends_at or shop.trial_ends_at

    if not expiry_dt:
        return None, None

    if expiry_dt <= current_time:
        if expiry_dt >= current_time - timedelta(days=7):
            return RenewalReminderLog.Kind.EXPIRED, expiry_dt
        return None, None

    today = timezone.localdate(current_time)
    target_date = timezone.localdate(expiry_dt)
    delta_days = (target_date - today).days

    if 4 <= delta_days <= 7:
        return RenewalReminderLog.Kind.D7, expiry_dt
    if 2 <= delta_days <= 3:
        return RenewalReminderLog.Kind.D3, expiry_dt
    if 0 <= delta_days <= 1:
        return RenewalReminderLog.Kind.D1, expiry_dt

    return None, None


class Command(BaseCommand):
    help = "Idempotently generates D7/D3/D1/EXPIRED renewal reminders (WhatsApp links & emails)."

    def add_arguments(self, parser):
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='Preview eligible shops without writing RenewalReminderLog rows or sending emails.',
        )

    def handle(self, *args, **options):
        dry_run = bool(options.get('dry_run'))
        now = timezone.now()

        shops = Shop.objects.filter(is_active=True, is_demo=False).order_by('id')
        eligible = 0
        created_count = 0
        skipped_count = 0

        for shop in shops:
            kind, expiry_dt = classify_shop_reminder_kind(shop, now=now)
            if not kind or not expiry_dt:
                continue

            eligible += 1
            if dry_run:
                self.stdout.write(
                    f"[DRY-RUN] {shop.name} ({shop.plan_tier}) -> {kind} (expires {timezone.localdate(expiry_dt)})"
                )
                continue

            created = record_renewal_reminder_if_due(
                shop=shop,
                kind=kind,
                target_date=timezone.localdate(expiry_dt),
                now=now,
            )
            if created:
                created_count += len(created)
            else:
                skipped_count += 1

        self.stdout.write(
            self.style.SUCCESS(
                f"Renewal reminders complete: eligible={eligible}, created_logs={created_count}, "
                f"already_logged={skipped_count}, dry_run={dry_run}"
            )
        )
