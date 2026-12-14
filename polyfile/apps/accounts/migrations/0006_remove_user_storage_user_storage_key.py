# ``User.storage`` (FK to ``storage.FsStorage``) became ``User.storage_key``, a key
# of ``settings.STORAGE_BACKENDS``. Keys match the ones produced by
# ``storage.0010_storage_key``, so the FsStorage table can be dropped afterwards.
#
# Users without a storage keep an empty key ("not configured") instead of silently
# falling back to the default backend.
#
# Reversal is not supported: the ids are gone once the table is dropped.

from django.db import migrations, models
from django.utils.text import slugify

import polyfile.apps.storage.handler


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
    User = apps.get_model("accounts", "User")
    for storage_id, key in _storage_key_map(apps).items():
        User.objects.filter(storage_id=storage_id).update(storage_key=key)
    User.objects.filter(storage_id__isnull=True).update(storage_key="")


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0005_add_color_mode_to_usersettings'),
        ('storage', '0001_initial'),
    ]

    operations = [
        migrations.AddField(
            model_name='user',
            name='storage_key',
            field=models.CharField(blank=True, choices=polyfile.apps.storage.handler.get_storage_choices, default=polyfile.apps.storage.handler.default_storage_key, help_text='Key of the backend in settings.STORAGE_BACKENDS used for new files.', max_length=64, verbose_name='Storage'),
        ),
        migrations.RunPython(forwards, migrations.RunPython.noop),
        migrations.RemoveField(
            model_name='user',
            name='storage',
        ),
    ]
