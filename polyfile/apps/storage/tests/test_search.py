"""Tests for ``GET /api/v1/fs-node/search/``."""

from datetime import timedelta

import factory
from django.test import TestCase
from django.urls import reverse
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage import constants
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import FsNode


class FsNodeSearchApiTests(TestCase):
    """Backend contract for FsNode search."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.user = UserFactory(storage=self.storage)
        self.client.force_login(self.user)
        self.url = reverse("fs_node_search")

        self.root = FsNodeDirectoryFactory(
            name="root",
            owner=self.user,
            storage=self.storage,
        )
        self.sub = FsNodeDirectoryFactory(
            name="sub",
            owner=self.user,
            storage=self.storage,
            parent=self.root,
        )
        self.file_in_root = FsNodeFileFactory(
            name="Report 2024.pdf",
            owner=self.user,
            storage=self.storage,
            parent=self.root,
            mime_type="application/pdf",
        )
        self.file_in_sub = FsNodeFileFactory(
            name="report notes.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.sub,
            mime_type="text/plain",
        )

    def _search(self, **params) -> dict:
        response = self.client.get(self.url, params)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_requires_query_param(self) -> None:
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 400)
        self.assertIn("q", response.json()["detail"])

    def test_finds_files_by_substring_case_insensitively(self) -> None:
        for query in ("report", "REPORT", "port"):
            with self.subTest(query=query):
                payload = self._search(q=query)
                names = {result["name"] for result in payload["results"]}
                self.assertEqual(names, {"Report 2024.pdf", "report notes.txt"})

    def test_finds_directories(self) -> None:
        payload = self._search(q="sub")
        self.assertEqual(len(payload["results"]), 1)
        self.assertEqual(payload["results"][0]["type"], FsNode.TypeChoices.DIRECTORY)

    def test_includes_parent_name(self) -> None:
        payload = self._search(q="report notes")
        self.assertEqual(len(payload["results"]), 1)
        self.assertEqual(payload["results"][0]["parent"]["name"], "sub")

    def test_root_node_has_null_parent(self) -> None:
        payload = self._search(q="root")
        self.assertEqual(len(payload["results"]), 1)
        self.assertIsNone(payload["results"][0]["parent"])

    def test_filters_by_type(self) -> None:
        payload = self._search(q="report", type=FsNode.TypeChoices.FILE)
        self.assertEqual(len(payload["results"]), 2)
        self.assertTrue(all(
            result["type"] == FsNode.TypeChoices.FILE for result in payload["results"]
        ))

    def test_filters_by_mime_group(self) -> None:
        payload = self._search(q="report", mime_group=constants.MimeGroup.DOCUMENTS)
        self.assertEqual(len(payload["results"]), 1)
        self.assertEqual(payload["results"][0]["name"], "Report 2024.pdf")

    def test_filters_by_modified_today(self) -> None:
        payload = self._search(q="report", modified=constants.ModifiedPreset.TODAY)
        self.assertGreaterEqual(len(payload["results"]), 2)

    def test_filters_by_modified_last_year_excludes_recent(self) -> None:
        old_file = FsNodeFileFactory(
            name="old report.pdf",
            owner=self.user,
            storage=self.storage,
            parent=self.root,
        )
        FsNode.objects.filter(pk=old_file.pk).update(
            modified_at=now() - timedelta(days=400),
        )

        payload = self._search(q="old report", modified=constants.ModifiedPreset.LAST_YEAR)
        self.assertEqual(len(payload["results"]), 1)
        self.assertEqual(payload["results"][0]["name"], "old report.pdf")

    def test_custom_range_requires_a_bound(self) -> None:
        response = self.client.get(self.url, {"q": "report", "modified": "custom"})
        self.assertEqual(response.status_code, 400)
        self.assertIn("modified", response.json()["detail"])

    def test_does_not_find_foreign_nodes(self) -> None:
        other_user = UserFactory(storage=self.storage)
        FsNodeFileFactory(
            name="report secret.pdf",
            owner=other_user,
            storage=self.storage,
        )

        payload = self._search(q="report secret")
        self.assertEqual(len(payload["results"]), 0)

    def test_does_not_find_trashed_nodes(self) -> None:
        FsNodeFileFactory(
            name="report trashed.pdf",
            owner=self.user,
            storage=self.storage,
            parent=self.root,
            trashed_at=now(),
        )

        payload = self._search(q="report trashed")
        self.assertEqual(len(payload["results"]), 0)

    def test_pagination_returns_cursor(self) -> None:
        FsNodeFileFactory.create_batch(
            60,
            owner=self.user,
            storage=self.storage,
            parent=self.root,
            name=factory.Sequence(lambda n: f"paginated report {n:03d}.txt"),
        )

        payload = self._search(q="paginated report", limit=25)
        self.assertEqual(len(payload["results"]), 25)
        self.assertIsNotNone(payload["next_cursor"])

        second = self._search(
            q="paginated report",
            limit=25,
            cursor=payload["next_cursor"],
        )
        self.assertEqual(len(second["results"]), 25)
        self.assertIsNotNone(second["next_cursor"])

    def test_invalid_cursor_is_rejected(self) -> None:
        response = self.client.get(self.url, {"q": "report", "cursor": "not-valid"})
        self.assertEqual(response.status_code, 400)

    def test_invalid_type_is_rejected(self) -> None:
        response = self.client.get(self.url, {"q": "report", "type": "folder"})
        self.assertEqual(response.status_code, 400)

    def test_invalid_mime_group_is_rejected(self) -> None:
        response = self.client.get(self.url, {"q": "report", "mime_group": "music"})
        self.assertEqual(response.status_code, 400)

    def test_sorts_by_name_ascending_by_default(self) -> None:
        payload = self._search(q="report")
        names = [result["name"] for result in payload["results"]]
        self.assertEqual(names, sorted(names, key=str.lower))

    def test_sorts_by_size_descending(self) -> None:
        FsNodeFileFactory(
            name="small report.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.root,
            size=100,
        )
        FsNodeFileFactory(
            name="large report.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.root,
            size=10000,
        )

        payload = self._search(q="report", sort="size", order="desc")
        names = [result["name"] for result in payload["results"]]
        self.assertLess(
            names.index("large report.txt"),
            names.index("small report.txt"),
        )

    def test_sort_cursor_is_preserved_across_pages(self) -> None:
        for index in range(5):
            FsNodeFileFactory(
                name=f"sort report {index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.root,
                size=index * 100,
            )

        first = self._search(q="sort report", sort="size", order="asc", limit=2)
        self.assertEqual(len(first["results"]), 2)
        self.assertIsNotNone(first["next_cursor"])

        second = self._search(
            q="sort report",
            sort="size",
            order="asc",
            limit=2,
            cursor=first["next_cursor"],
        )
        self.assertEqual(len(second["results"]), 2)
        self.assertNotEqual(
            [result["name"] for result in first["results"]],
            [result["name"] for result in second["results"]],
        )
