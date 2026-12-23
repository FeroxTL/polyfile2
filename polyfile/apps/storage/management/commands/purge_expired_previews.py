"""Purge the local preview cache.

Deletes preview entries that have not been used for longer than
``POLYFILE_PREVIEW_TTL`` and then, when ``POLYFILE_PREVIEW_CACHE_MAX_BYTES`` is set,
evicts the least recently used entries until the total size fits the cap.

Intended for cron-like deployments, e.g. daily::

    python manage.py purge_expired_previews
"""

import argparse

from django.core.management.base import BaseCommand

from polyfile.apps.storage.preview_service import purge_expired_previews


class Command(BaseCommand):
    help = "Delete expired preview cache entries and enforce the cache size cap"

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Report what would be deleted without deleting anything",
        )

    def handle(self, *args, **options) -> None:
        stats = purge_expired_previews(dry_run=options["dry_run"])
        prefix = "[dry-run] " if options["dry_run"] else ""
        self.stdout.write(
            f"{prefix}Removed {stats.ttl_removed} expired preview(s), "
            f"evicted {stats.lru_removed} preview(s) over the cache cap, "
            f"cleaned {stats.stray_removed} stray file(s), "
            f"freed {stats.bytes_freed} byte(s)"
        )
