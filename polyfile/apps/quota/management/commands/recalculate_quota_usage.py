"""Recompute the denormalized ``QuotaUsage`` counters from actual ``FsNode`` rows.

Run it by cron/systemd and manually after incidents (crashed workers, manual DB
edits). ``--dry-run`` prints the drift without writing anything.
"""

from argparse import ArgumentParser
from collections.abc import Iterator

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db.models import QuerySet

from polyfile.apps.accounts.models import User
from polyfile.apps.quota.models import QuotaUsage
from polyfile.apps.quota.services import calculate_usage


class Command(BaseCommand):
    help = "Recalculate quota usage counters from FsNode rows"

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument("--user", type=int, default=None, help="Recalculate a single user ID")
        parser.add_argument("--dry-run", action="store_true", help="Report drift without writing")

    def handle(self, *args, **options) -> None:
        user_id = options["user"]
        dry_run = options["dry_run"]
        batch_size = getattr(settings, "POLYFILE_QUOTA_RECONCILE_BATCH_SIZE", 500)

        users = User.objects.order_by("pk")
        if user_id is not None:
            users = users.filter(pk=user_id)
            if not users.exists():
                self.stderr.write(self.style.ERROR(f"User {user_id} does not exist"))
                return

        changed = 0
        checked = 0
        for user in self._batched(users.only("pk"), batch_size):
            expected_bytes, expected_nodes = calculate_usage(user.pk)
            usage = QuotaUsage.objects.filter(user_id=user.pk).first()
            current_bytes = usage.used_bytes if usage is not None else 0
            current_nodes = usage.used_nodes if usage is not None else 0
            checked += 1

            if (current_bytes, current_nodes) == (expected_bytes, expected_nodes):
                continue

            changed += 1
            self.stdout.write(
                f"user={user.pk}: bytes {current_bytes} -> {expected_bytes}, "
                f"nodes {current_nodes} -> {expected_nodes}"
            )
            if not dry_run:
                QuotaUsage.objects.update_or_create(
                    user_id=user.pk,
                    defaults={"used_bytes": expected_bytes, "used_nodes": expected_nodes},
                )

        prefix = "Would fix" if dry_run else "Fixed"
        self.stdout.write(self.style.SUCCESS(f"{prefix} {changed} of {checked} user(s)"))

    @staticmethod
    def _batched(queryset: QuerySet, size: int) -> Iterator[User]:
        """Yield users in primary-key batches to keep memory flat."""
        last_pk = 0
        while True:
            batch = list(queryset.filter(pk__gt=last_pk)[:size])
            if not batch:
                return
            yield from batch
            last_pk = batch[-1].pk
