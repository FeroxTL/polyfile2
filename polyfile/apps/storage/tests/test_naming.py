"""Unit tests for ``polyfile.apps.storage.naming``."""

from django.test import TestCase

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    StorageFactory,
)
from polyfile.apps.storage.naming import next_free_name, suggest_numbered_name
from polyfile.core.exceptions import FsNodeExistsError


class NextFreeNameTests(TestCase):
    """``next_free_name``: first free name or numbered variant."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.user = UserFactory(storage=self.storage)
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user, storage=self.storage)

    def test_returns_base_name_when_free(self) -> None:
        # No siblings at all — base name is returned unchanged.
        result = next_free_name(self.user, self.root.pk, "foo.csv")
        self.assertEqual(result, "foo.csv")

    def test_numbered_suffix_with_spaced_original(self) -> None:
        """Existing 'foo (1).csv' taken -> suggests 'foo (2).csv'."""
        FsNodeFileFactory(name="foo.csv", owner=self.user, storage=self.storage, parent=self.root)
        FsNodeFileFactory(name="foo (1).csv", owner=self.user, storage=self.storage, parent=self.root)

        result = next_free_name(self.user, self.root.pk, "foo (1).csv")
        self.assertEqual(result, "foo (2).csv")

    def test_numbered_suffix_unspaced_original(self) -> None:
        """Existing 'foo(1).csv' taken -> suggests 'foo(2).csv'."""
        FsNodeFileFactory(name="foo.csv", owner=self.user, storage=self.storage, parent=self.root)
        FsNodeFileFactory(name="foo(1).csv", owner=self.user, storage=self.storage, parent=self.root)

        result = next_free_name(self.user, self.root.pk, "foo(1).csv")
        self.assertEqual(result, "foo(2).csv")

    def test_numbered_suffix_skips_taken_numbers(self) -> None:
        """Several numbered variants already exist — pick the first free one."""
        FsNodeFileFactory(name="foo.csv", owner=self.user, storage=self.storage, parent=self.root)
        for n in [1, 2, 3]:
            FsNodeFileFactory(
                name=f"foo({n}).csv", owner=self.user, storage=self.storage, parent=self.root,
            )

        result = next_free_name(self.user, self.root.pk, "foo(2).csv")
        # foo(1), foo(2), foo(3) all taken; should land on foo(4).
        self.assertEqual(result, "foo(4).csv")

    def test_extensionless_with_trailing_number(self) -> None:
        """Extensionless name 'note(1)' taken -> 'note(2)'."""
        FsNodeFileFactory(name="note", owner=self.user, storage=self.storage, parent=self.root)
        FsNodeFileFactory(name="note(1)", owner=self.user, storage=self.storage, parent=self.root)

        result = next_free_name(self.user, self.root.pk, "note(1)")
        self.assertEqual(result, "note(2)")

    def test_plain_name_still_gets_spaced_suffix(self) -> None:
        """No trailing '(N)' in base — original behavior with ' (N)' suffix."""
        FsNodeFileFactory(name="foo.csv", owner=self.user, storage=self.storage, parent=self.root)

        result = next_free_name(self.user, self.root.pk, "foo.csv")
        self.assertEqual(result, "foo (1).csv")

    def test_raises_when_all_attempts_exhausted(self) -> None:
        """Fill every slot up to RENAME_MAX_ATTEMPTS and expect FsNodeExistsError."""
        from polyfile.apps.storage.naming import (
            RENAME_MAX_ATTEMPTS,
            RENAME_MAX_BASE_LENGTH,
        )

        ext = ".txt"
        stem_max = RENAME_MAX_BASE_LENGTH - len(ext)
        # Create base + all numbered variants to exhaust the range.
        FsNodeFileFactory(name="x" * stem_max + ext, owner=self.user, storage=self.storage, parent=self.root)
        for n in range(1, RENAME_MAX_ATTEMPTS + 1):
            FsNodeFileFactory(
                name=f"{'x' * stem_max} ({n}){ext}",
                owner=self.user, storage=self.storage, parent=self.root,
            )

        with self.assertRaises(FsNodeExistsError):
            next_free_name(self.user, self.root.pk, "x" * stem_max + ext)

    def test_compound_extension_kept_together(self) -> None:
        """'.tar.gz' is treated as one unit — suffix lands before the whole thing."""
        FsNodeFileFactory(name="data.tar.gz", owner=self.user, storage=self.storage, parent=self.root)

        result = next_free_name(self.user, self.root.pk, "data.tar.gz")
        # Without compound handling it would be 'data.tar (1).gz'; with it,
        # the extension is intact and the numbered variant goes before '.tar.gz'.
        self.assertEqual(result, "data (1).tar.gz")

    def test_compound_extension_with_existing_number(self) -> None:
        """'archive.tar.bz2' taken alongside a numbered variant — skip to next."""
        FsNodeFileFactory(name="archive.tar.bz2", owner=self.user, storage=self.storage, parent=self.root)
        # A previous numbered variant already exists, so we jump past it.
        FsNodeFileFactory(
            name="archive (1).tar.bz2", owner=self.user, storage=self.storage, parent=self.root,
        )

        result = next_free_name(self.user, self.root.pk, "archive.tar.bz2")
        # Stem is 'archive', no trailing '(N)' in it; (1) is taken so we get (2).
        self.assertEqual(result, "archive (2).tar.bz2")

    def test_parentheses_mid_name_not_renumbered(self) -> None:
        """'archive (v1).txt' has no trailing '(N)' — normal suffix appended."""
        FsNodeFileFactory(
            name="archive (v1).txt", owner=self.user, storage=self.storage, parent=self.root,
        )

        result = next_free_name(self.user, self.root.pk, "archive (v1).txt")
        self.assertEqual(result, "archive (v1) (1).txt")


class SuggestNumberedNameTests(TestCase):
    """``suggest_numbered_name``: best-effort variant for conflict prompts."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.user = UserFactory(storage=self.storage)
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user, storage=self.storage)

    def test_suggests_incremented_unspaced_number(self) -> None:
        FsNodeFileFactory(name="foo(1).csv", owner=self.user, storage=self.storage, parent=self.root)

        result = suggest_numbered_name(self.user, self.root.pk, "foo(1).csv")
        self.assertEqual(result, "foo(2).csv")

    def test_suggests_incremented_spaced_number(self) -> None:
        FsNodeFileFactory(name="foo (1).csv", owner=self.user, storage=self.storage, parent=self.root)

        result = suggest_numbered_name(self.user, self.root.pk, "foo (1).csv")
        self.assertEqual(result, "foo (2).csv")

    def test_returns_none_when_exhausted(self) -> None:
        from polyfile.apps.storage.naming import (
            RENAME_MAX_ATTEMPTS,
            RENAME_MAX_BASE_LENGTH,
        )

        ext = ".txt"
        stem_max = RENAME_MAX_BASE_LENGTH - len(ext)
        FsNodeFileFactory(name="x" * stem_max + ext, owner=self.user, storage=self.storage, parent=self.root)
        for n in range(1, RENAME_MAX_ATTEMPTS + 1):
            FsNodeFileFactory(
                name=f"{'x' * stem_max} ({n}){ext}",
                owner=self.user, storage=self.storage, parent=self.root,
            )

        result = suggest_numbered_name(self.user, self.root.pk, "x" * stem_max + ext)
        self.assertIsNone(result)

    def test_returns_none_for_free_name(self) -> None:
        """When base name has no siblings, the first free is just (1)."""
        # No existing siblings — should still suggest foo (1).csv.
        result = suggest_numbered_name(self.user, self.root.pk, "foo.csv")
        self.assertEqual(result, "foo (1).csv")
