"""Cursor pagination and server-side sorting of FsNode children listings."""

import uuid
from datetime import timedelta
from functools import cmp_to_key

import factory
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.share.factories import SharedNodeFactory
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import FsNode
from polyfile.apps.storage.pagination import CURSOR_MAX_LENGTH

SORT_FIELDS = ("name", "size", "created_at", "modified_at")
ORDERS = ("asc", "desc")


def _primary(node: FsNode, sort: str):
    if sort == "name":
        return node.name.lower()
    return getattr(node, sort)


def _compare(a: FsNode, b: FsNode, sort: str, order: str) -> int:
    """Mirror the canonical server-side ordering for expected values."""
    if a.is_directory != b.is_directory:
        return -1 if a.is_directory else 1

    left, right = _primary(a, sort), _primary(b, sort)
    if left != right:
        result = -1 if left < right else 1
        return -result if order == "desc" else result

    for a_value, b_value in (
        (a.name.lower(), b.name.lower()),
        (a.name, b.name),
        (str(a.pk), str(b.pk)),
    ):
        if a_value != b_value:
            return -1 if a_value < b_value else 1
    return 0


def expected_order(nodes, sort: str, order: str) -> list[str]:
    """Names in the order the server must return them."""
    ordered = sorted(nodes, key=cmp_to_key(lambda a, b: _compare(a, b, sort, order)))
    return [node.name for node in ordered]


class PaginationTestBase(TestCase):
    """Shared user and directory fixtures."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.user = UserFactory(storage=self.storage)
        self.client.force_login(self.user)
        self.parent = FsNodeDirectoryFactory(
            name="parent",
            owner=self.user,
            storage=self.storage,
        )

    def _children(self, parent: FsNode | None = None) -> list[FsNode]:
        return list(FsNode.active.filter(owner=self.user, parent=parent or self.parent))

    def _list_url(self) -> str:
        return reverse("fs_node")

    def _walk(self, params: dict) -> tuple[list[str], list[dict]]:
        """Follow `next_cursor` until the end; return names and raw payloads."""
        names: list[str] = []
        payloads: list[dict] = []
        cursor = None

        while True:
            query = dict(params)
            if cursor:
                query["cursor"] = cursor
            response = self.client.get(self._list_url(), query)
            self.assertEqual(response.status_code, 200, response.content)
            payload = response.json()
            payloads.append(payload)
            names.extend(child["name"] for child in payload["children"])
            cursor = payload["next_cursor"]
            if cursor is None:
                return names, payloads


class FsNodePaginationApiTests(PaginationTestBase):
    """`GET /api/v1/fs-node/` page walking, ordering and error handling."""

    def test_walks_all_pages_without_duplicates_or_gaps(self) -> None:
        FsNodeFileFactory.create_batch(
            250,
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
            name=factory.Sequence(lambda n: f"file-{n:04d}.txt"),
        )
        self.assertEqual(len(self._children()), 250)

        names, payloads = self._walk({"path": "/parent", "limit": 100})

        self.assertEqual(len(names), 250)
        self.assertEqual(len(set(names)), 250)
        self.assertEqual(names, sorted(names, key=str.lower))
        self.assertEqual(len(payloads), 3)
        self.assertIsNone(payloads[-1]["next_cursor"])

    def test_defaults_to_name_ascending_and_200_rows(self) -> None:
        FsNodeFileFactory.create_batch(
            205,
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
            name=factory.Sequence(lambda n: f"file-{n:04d}.txt"),
        )

        response = self.client.get(self._list_url(), {"path": "/parent"})
        self.assertEqual(response.status_code, 200)
        payload = response.json()

        self.assertEqual(len(payload["children"]), 200)
        self.assertIsNotNone(payload["next_cursor"])

    def test_uuid_route_supports_pagination(self) -> None:
        for index in range(3):
            FsNodeFileFactory(
                name=f"file-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )

        response = self.client.get(
            reverse("fs_node_by_id", kwargs={"node_id": self.parent.pk}),
            {"limit": 2},
        )
        self.assertEqual(response.status_code, 200, response.content)
        payload = response.json()
        self.assertEqual([child["name"] for child in payload["children"]], ["file-0.txt", "file-1.txt"])
        self.assertIsNotNone(payload["next_cursor"])

    def test_all_sort_orders_match_canonical_order(self) -> None:
        children = self._make_mixed_children()

        for sort in SORT_FIELDS:
            for order in ORDERS:
                with self.subTest(sort=sort, order=order):
                    names, _ = self._walk({
                        "path": "/parent",
                        "limit": 2,
                        "sort": sort,
                        "order": order,
                    })
                    self.assertEqual(names, expected_order(children, sort, order))

    def test_directories_stay_first_for_every_sort(self) -> None:
        self._make_mixed_children()

        for sort in ("size", "created_at", "modified_at"):
            for order in ORDERS:
                with self.subTest(sort=sort, order=order):
                    response = self.client.get(self._list_url(), {
                        "path": "/parent",
                        "sort": sort,
                        "order": order,
                    })
                    types = [child["type"] for child in response.json()["children"]]
                    directories = types.count(FsNode.TypeChoices.DIRECTORY.value)
                    self.assertEqual(
                        types,
                        [FsNode.TypeChoices.DIRECTORY.value] * directories
                        + [FsNode.TypeChoices.FILE.value] * (len(types) - directories),
                    )

    def test_equal_sizes_fall_back_to_name_and_id(self) -> None:
        for name in ("b.txt", "a.txt", "C.txt"):
            FsNodeFileFactory(
                name=name,
                size=10,
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )

        names, _ = self._walk({"path": "/parent", "limit": 2, "sort": "size"})

        self.assertEqual(names, ["a.txt", "b.txt", "C.txt"])

    def test_mutation_between_pages_keeps_keyset_stable(self) -> None:
        nodes = [
            FsNodeFileFactory(
                name=f"file-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )
            for index in range(6)
        ]

        first = self.client.get(self._list_url(), {"path": "/parent", "limit": 3}).json()
        first_names = [child["name"] for child in first["children"]]
        self.assertEqual(first_names, ["file-0.txt", "file-1.txt", "file-2.txt"])

        # Remove a row that was already returned and insert one before and one
        # after the cursor position.
        FsNode.active.filter(pk=nodes[1].pk).update(deleted_at=now())
        FsNodeFileFactory(
            name="aaa.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
        )
        FsNodeFileFactory(
            name="file-2a.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
        )

        second = self.client.get(
            self._list_url(),
            {"path": "/parent", "limit": 3, "cursor": first["next_cursor"]},
        ).json()
        second_names = [child["name"] for child in second["children"]]

        self.assertEqual(second_names, ["file-2a.txt", "file-3.txt", "file-4.txt"])
        self.assertFalse(set(first_names) & set(second_names))
        self.assertNotIn("aaa.txt", second_names)

    def test_foreign_cursor_is_rejected(self) -> None:
        other = FsNodeDirectoryFactory(name="other", owner=self.user, storage=self.storage)
        for index in range(3):
            FsNodeFileFactory(
                name=f"other-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=other,
            )
            FsNodeFileFactory(
                name=f"here-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )

        cursor = self.client.get(
            self._list_url(),
            {"path": "/other", "limit": 1},
        ).json()["next_cursor"]

        response = self.client.get(
            self._list_url(),
            {"path": "/parent", "limit": 1, "cursor": cursor},
        )
        self.assertEqual(response.status_code, 400)

    def test_cursor_of_another_user_is_rejected(self) -> None:
        other_user = UserFactory(storage=self.storage)
        other_root = FsNodeDirectoryFactory(
            name="foreign",
            owner=other_user,
            storage=self.storage,
        )
        for index in range(3):
            FsNodeFileFactory(
                name=f"foreign-{index}.txt",
                owner=other_user,
                storage=self.storage,
                parent=other_root,
            )
            FsNodeFileFactory(
                name=f"here-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )

        # The cursor must be issued by the dashboard for the same user.
        self.client.force_login(other_user)
        cursor = self.client.get(
            self._list_url(),
            {"path": "/foreign", "limit": 1},
        ).json()["next_cursor"]
        self.client.force_login(self.user)

        response = self.client.get(
            self._list_url(),
            {"path": "/parent", "limit": 1, "cursor": cursor},
        )
        self.assertEqual(response.status_code, 400)

    def test_cursor_is_bound_to_sort(self) -> None:
        for index in range(3):
            FsNodeFileFactory(
                name=f"file-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )

        cursor = self.client.get(
            self._list_url(),
            {"path": "/parent", "limit": 1, "sort": "name"},
        ).json()["next_cursor"]

        response = self.client.get(
            self._list_url(),
            {"path": "/parent", "limit": 1, "sort": "size", "cursor": cursor},
        )
        self.assertEqual(response.status_code, 400)

    def test_malformed_cursors_are_rejected(self) -> None:
        FsNodeFileFactory(
            name="file.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
        )

        for cursor in ("not-base64!", "e30", "a" * (CURSOR_MAX_LENGTH + 1)):
            with self.subTest(cursor=cursor[:16]):
                response = self.client.get(
                    self._list_url(),
                    {"path": "/parent", "cursor": cursor},
                )
                self.assertEqual(response.status_code, 400)

    def test_empty_cursor_means_first_page(self) -> None:
        FsNodeFileFactory(
            name="file.txt",
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
        )

        response = self.client.get(self._list_url(), {"path": "/parent", "cursor": ""})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [child["name"] for child in response.json()["children"]],
            ["file.txt"],
        )

    def test_limit_bounds_are_enforced(self) -> None:
        for value in ("0", "1001", "-1", "abc", "1.5"):
            with self.subTest(limit=value):
                response = self.client.get(
                    self._list_url(),
                    {"path": "/parent", "limit": value},
                )
                self.assertEqual(response.status_code, 400)

    def test_unknown_sort_and_order_are_rejected(self) -> None:
        for params in (
            {"sort": "owner"},
            {"order": "sideways"},
        ):
            with self.subTest(params=params):
                response = self.client.get(self._list_url(), {"path": "/parent", **params})
                self.assertEqual(response.status_code, 400)

    def test_query_count_does_not_grow_with_pages(self) -> None:
        FsNodeFileFactory.create_batch(
            6,
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
            name=factory.Sequence(lambda n: f"file-{n:04d}.txt"),
        )

        with CaptureQueriesContext(connection) as first:
            first_response = self.client.get(self._list_url(), {"path": "/parent", "limit": 3})
        with CaptureQueriesContext(connection) as second:
            self.client.get(
                self._list_url(),
                {
                    "path": "/parent",
                    "limit": 3,
                    "cursor": first_response.json()["next_cursor"],
                },
            )

        self.assertEqual(len(first), len(second))

    def _make_mixed_children(self) -> list[FsNode]:
        FsNodeDirectoryFactory(name="Beta", owner=self.user, storage=self.storage, parent=self.parent)
        FsNodeDirectoryFactory(name="alpha", owner=self.user, storage=self.storage, parent=self.parent)

        children: list[FsNode] = []
        for index, (name, size) in enumerate(
            (("b.txt", 10), ("A.txt", 10), ("c.txt", 5), ("d.txt", 100)),
        ):
            children.append(
                FsNodeFileFactory(
                    name=name,
                    size=size,
                    owner=self.user,
                    storage=self.storage,
                    parent=self.parent,
                ),
            )

        # Force distinct timestamps so date sorts are deterministic.
        base = now() - timedelta(days=10)
        all_children = list(FsNode.active.filter(owner=self.user, parent=self.parent))
        for index, node in enumerate(all_children):
            FsNode.objects.filter(pk=node.pk).update(
                created_at=base + timedelta(hours=index),
                modified_at=base + timedelta(days=index),
            )
        return list(FsNode.active.filter(owner=self.user, parent=self.parent))


class SharePaginationApiTests(PaginationTestBase):
    """The public share listing shares the same cursor machinery."""

    @staticmethod
    def _detail_url(share_token: uuid.UUID, path: str = "/") -> str:
        return reverse(
            "share-api-detail-path",
            kwargs={"share_token": str(share_token), "path": path},
        )

    def test_share_listing_walks_pages_in_the_same_order_as_dashboard(self) -> None:
        for index in range(5):
            FsNodeFileFactory(
                name=f"file-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )
        share = SharedNodeFactory(owner=self.user, root_fs_node=self.parent)
        self.client.logout()

        names: list[str] = []
        cursor = None
        while True:
            query = {"limit": 2}
            if cursor:
                query["cursor"] = cursor
            response = self.client.get(self._detail_url(share.token), query)
            self.assertEqual(response.status_code, 200, response.content)
            payload = response.json()
            names.extend(child["name"] for child in payload["children"])
            cursor = payload["next_cursor"]
            if cursor is None:
                break

        self.assertEqual(names, expected_order(self._children(), "name", "asc"))

    def test_share_listing_supports_sorting(self) -> None:
        children = self._make_share_children()
        share = SharedNodeFactory(owner=self.user, root_fs_node=self.parent)
        self.client.logout()

        response = self.client.get(
            self._detail_url(share.token),
            {"sort": "size", "order": "desc"},
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(
            [child["name"] for child in response.json()["children"]],
            expected_order(children, "size", "desc"),
        )

    def test_cursor_from_another_share_is_rejected(self) -> None:
        for index in range(3):
            FsNodeFileFactory(
                name=f"file-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )
        other_dir = FsNodeDirectoryFactory(name="other", owner=self.user, storage=self.storage)
        for index in range(2):
            FsNodeFileFactory(
                name=f"other-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=other_dir,
            )

        share = SharedNodeFactory(owner=self.user, root_fs_node=self.parent)
        other_share = SharedNodeFactory(owner=self.user, root_fs_node=other_dir)
        self.client.logout()

        cursor = self.client.get(
            self._detail_url(other_share.token),
            {"limit": 1},
        ).json()["next_cursor"]

        response = self.client.get(
            self._detail_url(share.token),
            {"limit": 1, "cursor": cursor},
        )
        self.assertEqual(response.status_code, 400)

    def test_share_cursor_works_for_anonymous_and_nested_directories(self) -> None:
        nested = FsNodeDirectoryFactory(
            name="nested",
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
        )
        for index in range(4):
            FsNodeFileFactory(
                name=f"nested-{index}.txt",
                owner=self.user,
                storage=self.storage,
                parent=nested,
            )
        share = SharedNodeFactory(owner=self.user, root_fs_node=self.parent)
        self.client.logout()

        first = self.client.get(
            self._detail_url(share.token, "/nested"),
            {"limit": 2},
        )
        self.assertEqual(first.status_code, 200, first.content)
        second = self.client.get(
            self._detail_url(share.token, "/nested"),
            {"limit": 2, "cursor": first.json()["next_cursor"]},
        )
        self.assertEqual(second.status_code, 200, second.content)

        names = [
            child["name"]
            for payload in (first.json(), second.json())
            for child in payload["children"]
        ]
        self.assertEqual(names, [f"nested-{index}.txt" for index in range(4)])
        self.assertIsNone(second.json()["next_cursor"])

    def test_share_root_does_not_leak_parent_id(self) -> None:
        nested = FsNodeDirectoryFactory(
            name="nested",
            owner=self.user,
            storage=self.storage,
            parent=self.parent,
        )
        share = SharedNodeFactory(owner=self.user, root_fs_node=nested)
        self.client.logout()

        response = self.client.get(self._detail_url(share.token), {"limit": 1})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["current"]["parent_id"])
        self.assertEqual(response.json()["ancestors"], [])

    def _make_share_children(self) -> list[FsNode]:
        FsNodeDirectoryFactory(name="dir", owner=self.user, storage=self.storage, parent=self.parent)
        for index, size in enumerate((10, 5, 30)):
            FsNodeFileFactory(
                name=f"file-{index}.txt",
                size=size,
                owner=self.user,
                storage=self.storage,
                parent=self.parent,
            )
        return list(FsNode.active.filter(owner=self.user, parent=self.parent))
