"""Registry of storage backends configured by the ``STORAGE_BACKENDS`` setting."""

from __future__ import annotations

from typing import TYPE_CHECKING

from django.conf import settings
from django.core.files.storage import StorageHandler
from django.dispatch import receiver
from django.test.signals import setting_changed

from polyfile.core.exceptions import InvalidUserStorageError

if TYPE_CHECKING:
    from polyfile.apps.accounts.models import User


class FsStorageHandler(StorageHandler):
    """Resolve a storage key against ``settings.STORAGE_BACKENDS``.

    Backends are built lazily and cached per key; the definitions themselves are
    read on every lookup so ``override_settings`` takes effect immediately.
    """

    @property
    def backends(self) -> dict[str, dict]:
        return settings.STORAGE_BACKENDS


fs_storages = FsStorageHandler()


@receiver(setting_changed)
def _clear_storage_instances(*, setting: str, **kwargs) -> None:
    """Drop cached backend instances when the setting is overridden in tests."""
    if setting == "STORAGE_BACKENDS":
        fs_storages._storages.clear()


def get_storage_choices() -> dict[str, str]:
    """Return storage keys as model field choices (read lazily from settings)."""
    return {key: key for key in settings.STORAGE_BACKENDS}


def default_storage_key() -> str:
    """Return the first configured key, used as the default for new users."""
    return next(iter(settings.STORAGE_BACKENDS), "")


def resolve_storage_key(owner: User) -> str:
    """Return the storage key for new nodes of ``owner``.

    Single seam for storage placement: a future size- or tiering-based policy
    changes this function instead of every node-creation call site.
    """
    if not owner.storage_key:
        raise InvalidUserStorageError(
            detail="Your storage is not configured. Contact your administrator",
        )
    return owner.storage_key
