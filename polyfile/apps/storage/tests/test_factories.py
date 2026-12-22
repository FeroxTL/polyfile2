"""Factory name uniqueness guarantees."""

from django.test import TestCase

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import FsNodeDirectoryFactory, FsNodeFileFactory
from polyfile.apps.storage.models import FsNode


class FactoryNamesUniquenessTests(TestCase):
    """Root-level siblings must never collide (uniq_active_root_name_storage).

    Faker's small word pool used to produce duplicate names across tests; the
    Sequence counters keep root names unique for the whole run.
    """

    def test_root_names_unique_across_types_and_batches(self) -> None:
        owner = UserFactory()
        FsNodeDirectoryFactory.create_batch(50, owner=owner)
        FsNodeFileFactory.create_batch(100, owner=owner)

        names = list(FsNode.objects.filter(owner=owner).values_list("name", flat=True))

        self.assertEqual(len(names), 150)
        self.assertEqual(len(set(names)), len(names))