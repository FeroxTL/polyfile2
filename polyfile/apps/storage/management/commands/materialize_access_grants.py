"""Create the missing shared-folder aliases for accepted grants.

Idempotent: grants that already have a usable alias are skipped; grants whose
target is unavailable are skipped too (their alias is created when the target
becomes active again, e.g. after a trash restore).
"""

from django.core.management.base import BaseCommand

from polyfile.apps.storage.models import NodeAccessGrant
from polyfile.apps.storage.node_access import materialize_grant_alias


def _has_usable_alias(grant: NodeAccessGrant) -> bool:
    alias = grant.link_node
    return (
        alias is not None
        and alias.deleted_at is None
        and alias.trashed_at is None
        and alias.trash_retained_at is None
    )


class Command(BaseCommand):
    help = "Materialize the /files aliases for every accepted personal grant."

    def handle(self, *args, **options) -> None:
        grants = NodeAccessGrant.objects.filter(
            state=NodeAccessGrant.State.ACCEPTED,
            revoked_at__isnull=True,
        ).select_related("user", "node", "node__owner", "link_node")

        created = 0
        skipped = 0
        for grant in grants:
            if _has_usable_alias(grant):
                continue
            try:
                alias = materialize_grant_alias(grant)
            except Exception as exc:  # noqa: BLE001 - per-grant isolation
                skipped += 1
                self.stderr.write(
                    f"Grant {grant.pk} ({grant.node.name} -> {grant.user}): "
                    f"skipped: {exc}",
                )
                continue
            if alias is not None:
                created += 1
                self.stdout.write(
                    f'Created alias "{alias.name}" for '
                    f"{grant.node.name} -> {grant.user}",
                )
            else:
                skipped += 1
                self.stdout.write(
                    f"Grant {grant.pk} ({grant.node.name} -> {grant.user}): "
                    "target is not available, skipped.",
                )

        self.stdout.write(
            f"Done: {created} alias(es) created, {skipped} grant(s) skipped.",
        )
