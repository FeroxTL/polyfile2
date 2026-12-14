# Storage backends moved from the database (``FsStorage``) into settings: each
# row now stores a key of ``settings.STORAGE_BACKENDS`` instead of a FK.
#
# Existing rows keep their data: keys are derived from ``FsStorage.name``
# (slugified, ``storage-<pk>`` when the name has no ASCII characters), de-duplicated
# in primary-key order. The operator must declare backends with exactly these
# keys in ``STORAGE_BACKENDS`` (or in ``STORAGE_BACKENDS__<key>__...`` variables)
# before starting the application, otherwise rows point at a missing backend.
#
# Reversal is not supported: the ids are gone once the table is dropped.

from django.db import migrations, models
from django.utils.text import slugify


def _storage_key_map(apps) -> dict[int, str]:
    """Map ``FsStorage`` ids to unique keys derived from their names."""
    FsStorage = apps.get_model("storage", "FsStorage")
    keys: dict[int, str] = {}
    used: set[str] = set()
    for storage in FsStorage.objects.order_by("pk"):
        base = slugify(storage.name) or f"storage-{storage.pk}"
        key, suffix = base, 2
        while key in used:
            key = f"{base}-{suffix}"
            suffix += 1
        used.add(key)
        keys[storage.pk] = key
    return keys


def forwards(apps, schema_editor):
    keys = _storage_key_map(apps)
    FsNode = apps.get_model("storage", "FsNode")
    PendingObjectDeletion = apps.get_model("storage", "PendingObjectDeletion")
    FsNodeArchiveItem = apps.get_model("storage", "FsNodeArchiveItem")
    for storage_id, key in keys.items():
        FsNode.objects.filter(storage_id=storage_id).update(storage_key=key)
        PendingObjectDeletion.objects.filter(storage_id=storage_id).update(storage_key=key)
        FsNodeArchiveItem.objects.filter(storage_id=storage_id).update(storage_key=key)


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0006_remove_user_storage_user_storage_key'),
        ('backends', '0002_delete_localdiskstorage'),
        ('storage', '0009_materialize_access_grant_aliases'),
    ]

    operations = [
        migrations.AddField(
            model_name='fsnode',
            name='storage_key',
            field=models.CharField(db_index=True, default='', max_length=64, verbose_name='Storage'),
        ),
        migrations.AddField(
            model_name='fsnodearchiveitem',
            name='storage_key',
            field=models.CharField(blank=True, db_index=True, max_length=64, null=True),
        ),
        migrations.AddField(
            model_name='pendingobjectdeletion',
            name='storage_key',
            field=models.CharField(db_index=True, default='', max_length=64),
        ),
        migrations.RunPython(forwards, migrations.RunPython.noop),
        migrations.RemoveConstraint(
            model_name='fsnode',
            name='uniq_active_name_parent_storage',
        ),
        migrations.RemoveConstraint(
            model_name='fsnode',
            name='uniq_active_root_name_storage',
        ),
        migrations.RemoveConstraint(
            model_name='pendingobjectdeletion',
            name='uniq_pending_object_deletion',
        ),
        migrations.RemoveField(
            model_name='fsnode',
            name='storage',
        ),
        migrations.RemoveField(
            model_name='fsnodearchiveitem',
            name='storage_id',
        ),
        migrations.RemoveField(
            model_name='pendingobjectdeletion',
            name='storage_id',
        ),
        migrations.AlterField(
            model_name='fsnode',
            name='storage_key',
            field=models.CharField(db_index=True, max_length=64, verbose_name='Storage'),
        ),
        migrations.AlterField(
            model_name='pendingobjectdeletion',
            name='storage_key',
            field=models.CharField(db_index=True, max_length=64),
        ),
        migrations.AddConstraint(
            model_name='fsnode',
            constraint=models.UniqueConstraint(condition=models.Q(('deleted_at__isnull', True), ('trash_retained_at__isnull', True), ('trashed_at__isnull', True)), fields=('name', 'parent', 'storage_key'), name='uniq_active_name_parent_storage'),
        ),
        migrations.AddConstraint(
            model_name='fsnode',
            constraint=models.UniqueConstraint(condition=models.Q(('deleted_at__isnull', True), ('parent__isnull', True), ('trash_retained_at__isnull', True), ('trashed_at__isnull', True)), fields=('name', 'storage_key', 'owner'), name='uniq_active_root_name_storage'),
        ),
        migrations.AddConstraint(
            model_name='pendingobjectdeletion',
            constraint=models.UniqueConstraint(fields=('storage_key', 'object_key'), name='uniq_pending_object_deletion'),
        ),
        migrations.DeleteModel(
            name='FsStorage',
        ),
    ]
