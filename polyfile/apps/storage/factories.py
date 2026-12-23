import contextlib
import pathlib
from collections.abc import Iterator
from typing import BinaryIO

import factory
from django.db import models
from django.test import override_settings

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.models import (
    FsNode,
    FsNodeArchiveItem,
    FsNodeArchiveJob,
    NodeAccessGrant,
    PendingObjectDeletion,
)
from polyfile.contrib.backends.base import StorageBackend

# Matches the default key of ``settings.DEFAULT_STORAGE_BACKENDS``, so nodes
# created by factories without an explicit backend use the configured one.
TEST_STORAGE_KEY = "local"


def storage_backends(
    location: str | pathlib.Path,
    upload_to: str = "",
    backend: str | None = None,
) -> dict[str, dict]:
    """Return a ``STORAGE_BACKENDS`` dict pointing at ``location``."""
    return {
        TEST_STORAGE_KEY: {
            "BACKEND": backend or f"{__name__}.TestFsBackend",
            "OPTIONS": {"location": str(location), "upload_to": upload_to},
        },
    }


@contextlib.contextmanager
def use_storage(
    location: str | pathlib.Path,
    upload_to: str = "",
    backend: str | None = None,
) -> Iterator[str]:
    """Temporarily make ``TEST_STORAGE_KEY`` a backend rooted at ``location``.

    Yields the key so callers can use it for ``User.storage_key`` and assertions.
    """
    with override_settings(
        STORAGE_BACKENDS=storage_backends(location, upload_to, backend),
    ):
        yield TEST_STORAGE_KEY


class TestFsBackend(StorageBackend):
    """Backend for testing the storage backend."""

    name = "Test storage"

    def __init__(self, **kwargs) -> None:
        self.options = kwargs
        self.upload_to = kwargs.get("upload_to", "")

    def open(self, name: str, mode: str = "rb") -> BinaryIO:
        raise NotImplementedError

    def save(self, name: str, content: BinaryIO) -> None:
        pass

    def delete(self, name: str) -> None:
        pass

    def exists(self, name: str) -> bool:
        return False

    def size(self, name: str) -> int:
        return 0

    def download_url(self, instance: models.Model) -> str:
        return "/test/url/"


class FsNodeDirectoryFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = FsNode

    storage_key = TEST_STORAGE_KEY
    type = FsNode.TypeChoices.DIRECTORY
    size = 0
    mime_type = ""
    # Names must be unique among same-owner siblings (root constraint) and across
    # types at the root; Faker's small word pool made collisions flaky.
    name = factory.Sequence(lambda n: f"folder-{n}")
    owner = factory.SubFactory(UserFactory)


class FsNodeFileFactory(FsNodeDirectoryFactory):
    type = FsNode.TypeChoices.FILE
    name = factory.Sequence(lambda n: f"file-{n}.txt")
    size = factory.Faker("random_int")
    mime_type = factory.Faker("mime_type")


class NodeAccessGrantFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = NodeAccessGrant

    node = factory.SubFactory(FsNodeDirectoryFactory)
    user = factory.SubFactory(UserFactory)
    role = NodeAccessGrant.Role.VIEWER
    state = NodeAccessGrant.State.ACCEPTED
    created_by = factory.SubFactory(UserFactory)


class PendingObjectDeletionFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = PendingObjectDeletion

    storage_key = TEST_STORAGE_KEY
    object_key = factory.Sequence(lambda n: f"uploads/{n}/file.txt")
    node_uuid = factory.Faker("uuid4")


class FsNodeArchiveJobFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = FsNodeArchiveJob

    requested_by = factory.SubFactory(UserFactory)
    root_node_uuid = factory.Faker("uuid4")
    root_node_name = "root"
    fingerprint = factory.Faker("uuid4")


class FsNodeArchiveItemFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = FsNodeArchiveItem

    job = factory.SubFactory(FsNodeArchiveJobFactory)
    node = factory.SubFactory(FsNodeFileFactory)
    entry_type = FsNodeArchiveItem.EntryType.FILE
    zip_path = factory.Sequence(lambda n: f"file-{n}.txt")
    object_key = factory.Sequence(lambda n: f"uploads/{n}/file.txt")
    storage_key = factory.LazyAttribute(lambda o: o.node.storage_key)
    size = factory.LazyAttribute(lambda o: o.node.size)
    md5 = factory.LazyAttribute(lambda o: o.node.md5)
    modified_at = factory.LazyAttribute(lambda o: o.node.modified_at)
    position = factory.Sequence(lambda n: n)
