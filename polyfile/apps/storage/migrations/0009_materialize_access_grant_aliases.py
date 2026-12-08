"""Materialize /files aliases for grants that were accepted before symlinks."""

from django.db import migrations


def _next_free_name(fs_node_model, owner, base_name):
    names = set(
        fs_node_model.objects.filter(parent__isnull=True, owner=owner)
        .filter(name__startswith=base_name)
        .values_list("name", flat=True)
    )
    if base_name not in names:
        return base_name
    attempt = 1
    while f"{base_name} ({attempt})" in names:
        attempt += 1
    return f"{base_name} ({attempt})"


def _is_active(node) -> bool:
    return (
        node is not None
        and node.deleted_at is None
        and node.trashed_at is None
        and node.trash_retained_at is None
    )


def materialize_aliases(apps, schema_editor):
    FsNode = apps.get_model("storage", "FsNode")
    NodeAccessGrant = apps.get_model("storage", "NodeAccessGrant")

    grants = NodeAccessGrant.objects.filter(
        state="accepted",
        revoked_at__isnull=True,
    ).select_related("user", "node", "link_node")

    for grant in grants:
        if _is_active(grant.link_node):
            continue
        node = grant.node
        if not _is_active(node) or node.type != "directory":
            continue
        user = grant.user
        if user.storage_id is None:
            continue

        alias = FsNode.objects.create(
            type="symlink",
            name=_next_free_name(FsNode, user, node.name),
            link_target=node,
            owner=user,
            storage_id=user.storage_id,
            mime_type="inode/symlink",
        )
        grant.link_node = alias
        grant.save(update_fields=["link_node", "updated_at"])


def unmaterialize_aliases(apps, schema_editor):
    # Leave the created aliases in place: they are the recipients' own rows
    # and rolling them back would silently remove shared folders.
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("storage", "0008_fsnode_link_target_fsnode_trashed_by_and_more"),
    ]

    operations = [
        migrations.RunPython(materialize_aliases, unmaterialize_aliases),
    ]
