"""Clean up abandoned upload sessions and their placeholder nodes.

- ``UPLOADING``/``PROCESSING`` sessions older than
  ``POLYFILE_QUOTA_UPLOAD_SESSION_TTL`` are marked ``CANCELED`` so they stop
  counting towards ``max_concurrent_uploads`` (a stuck PROCESSING means its
  worker died mid-stream and nothing else will release it otherwise).
- ``COMPLETE`` sessions older than the TTL are deleted (pure hygiene; the upload
  token is single-use anyway).
- Active file nodes created by ``touch`` whose upload never started
  (``object_key`` is empty, size is zero) and which are older than the TTL are
  removed and their node slots are returned to the quota counter.
"""

from argparse import ArgumentParser
from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils.timezone import now

from polyfile.apps.quota import services
from polyfile.apps.storage.models import FsNode, TempUpload


class Command(BaseCommand):
    help = "Purge abandoned upload sessions and empty placeholder file nodes"

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument("--dry-run", action="store_true", help="Report without writing")
        parser.add_argument(
            "--ttl",
            default=None,
            help="Override the session TTL (e.g. '1h'); defaults to the setting",
        )

    def handle(self, *args, **options) -> None:
        dry_run = options["dry_run"]
        ttl = self._parse_ttl(options["ttl"])
        cutoff = now() - ttl

        stale_sessions = TempUpload.objects.filter(
            status__in=(
                TempUpload.Status.UPLOADING,
                TempUpload.Status.PROCESSING,
            ),
            created_at__lt=cutoff,
        )
        if not dry_run:
            stale_sessions.update(status=TempUpload.Status.CANCELED)
        canceled = stale_sessions.count()

        completed = TempUpload.objects.filter(
            status=TempUpload.Status.COMPLETE,
            created_at__lt=cutoff,
        )
        completed_count = completed.count()
        if not dry_run:
            completed.delete()

        placeholders = (
            FsNode.active
            .filter(
                type=FsNode.TypeChoices.FILE,
                object_key="",
                size=0,
                created_at__lt=cutoff,
            )
            .exclude(share__isnull=False)
        )
        placeholder_count = placeholders.count()
        if not dry_run:
            # Delete per owner and release exactly the slots that were deleted;
            # releasing a count computed from a separate aggregate could
            # double-count rows another concurrent run already removed.
            for user_id in placeholders.values_list("owner_id", flat=True).distinct():
                # QuerySet.delete() returns (total, {model: count}) - release the total.
                deleted, _ = placeholders.filter(owner_id=user_id).delete()
                services.release_nodes(user_id, deleted)

        prefix = "Would clean up" if dry_run else "Cleaned up"
        self.stdout.write(self.style.SUCCESS(
            f"{prefix}: {canceled} stale upload session(s), {completed_count} completed "
            f"session(s), {placeholder_count} placeholder node(s)"
        ))

    @staticmethod
    def _parse_ttl(value: str | None) -> timedelta:
        if value is None:
            return services.upload_session_ttl()
        from polyfile.core.utils import parse_duration

        return parse_duration(value)
