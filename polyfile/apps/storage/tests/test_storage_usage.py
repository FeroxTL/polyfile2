"""Tests for ``GET /api/v1/storage-usage/`` (storage usage listing and aggregates)."""

from django.test import TestCase
from django.urls import reverse
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage import storage_usage_service, trash_service
from polyfile.apps.storage.factories import FsNodeDirectoryFactory, FsNodeFileFactory
from polyfile.apps.storage.models import FsNode

ITEM_KEYS = (
    "can_purge", "created_at", "download_url", "id", "mime_type", "modified_at", "name", "size",
    "state", "type",
)


class StorageUsageApiTests(TestCase):
    """Backend contract for the storage usage listing."""

    def setUp(self) -> None:
        self.user = UserFactory()
        self.client.force_login(self.user)
        self.url = reverse("storage_usage")
        self._make_files()

    def _make_files(self) -> None:
        """Five files across all lifecycle states, with sizes that make each bucket unique."""
        FsNodeFileFactory(
            name="a.pdf", owner=self.user, size=1000, mime_type="application/pdf",
        )
        FsNodeFileFactory(
            name="b.png", owner=self.user, size=2000, mime_type="image/png",
        )
        trashed = FsNodeFileFactory(
            name="c.jpg", owner=self.user, size=500, mime_type="image/jpeg",
        )
        FsNode.objects.filter(pk=trashed.pk).update(trashed_at=now())
        tombstoned = FsNodeFileFactory(
            name="d.zip", owner=self.user, size=300, mime_type="application/zip",
        )
        FsNode.objects.filter(pk=tombstoned.pk).update(deleted_at=now())
        FsNodeFileFactory(
            name="e.txt", owner=self.user, size=400, mime_type="text/plain",
        )

    def _get(self, **params) -> dict:
        response = self.client.get(self.url, params)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_empty_listing(self) -> None:
        # ``setUp`` populates files for ``self.user``; check a fresh account.
        self.client.force_login(UserFactory())
        payload = self._get()

        self.assertEqual(payload["results"], [])
        self.assertEqual(payload["total"], {"bytes": 0, "files": 0})
        # All three state segments are present even when nothing is in them.
        self.assertEqual(
            [bucket["state"] for bucket in payload["by_state"]],
            ["active", "trash", "pending_purge"],
        )
        for bucket in payload["by_state"] + payload["by_type"]:
            self.assertEqual(bucket["bytes"], 0)
            self.assertEqual(bucket["files"], 0)

    def test_mixed_states_breakdown(self) -> None:
        payload = self._get()

        self.assertEqual(payload["total"], {"bytes": 4200, "files": 5})

        states = {b["state"]: b for b in payload["by_state"]}
        self.assertEqual(
            states["active"],
            {"state": "active", "label": "Active", "bytes": 3400, "files": 3},
        )
        self.assertEqual(
            states["trash"],
            {"state": "trash", "label": "Trash", "bytes": 500, "files": 1},
        )
        self.assertEqual(
            states["pending_purge"],
            {"state": "pending_purge", "label": "Pending purge", "bytes": 300, "files": 1},
        )

        groups = {b["group"]: b for b in payload["by_type"]}
        self.assertEqual(groups["documents"]["bytes"], 1000)
        self.assertEqual(groups["images"]["bytes"], 2500)
        self.assertEqual(groups["archives"]["bytes"], 300)
        # text/plain is outside the known groups: it lands in the residual bucket.
        self.assertEqual(groups["other"]["bytes"], 400)

    def test_breakdowns_sum_to_total(self) -> None:
        payload = self._get()

        for field in ("bytes", "files"):
            by_type_sum = sum(bucket[field] for bucket in payload["by_type"])
            by_state_sum = sum(bucket[field] for bucket in payload["by_state"])
            self.assertEqual(by_type_sum, payload["total"][field])
            self.assertEqual(by_state_sum, payload["total"][field])

    def test_group_filter_narrows_listing(self) -> None:
        payload = self._get(group="images")

        names = sorted(item["name"] for item in payload["results"])
        self.assertEqual(names, ["b.png", "c.jpg"])
        # Aggregates describe the whole tree; a filter only narrows the rows.
        self.assertEqual(payload["total"], {"bytes": 4200, "files": 5})

    def test_group_other_bucket_and_cursor_replay(self) -> None:
        payload = self._get(group="other")
        self.assertEqual([item["name"] for item in payload["results"]], ["e.txt"])

        # The cursor is signed per listing: one issued without a group filter
        # must not replay against the filtered one.
        stale = self._get(limit=2)["next_cursor"]
        response = self.client.get(self.url, {"group": "images", "cursor": stale})

        self.assertEqual(response.status_code, 400)
        self.assertIn("cursor", response.json()["detail"])

    def test_invalid_group_rejected(self) -> None:
        response = self.client.get(self.url, {"group": "not-a-group"})

        self.assertEqual(response.status_code, 400)
        self.assertIn("group", response.json()["detail"])

    def test_item_payload_shape_and_states(self) -> None:
        results = {item["name"]: item for item in self._get()["results"]}

        self.assertEqual(sorted(results["a.pdf"].keys()), list(ITEM_KEYS))
        self.assertEqual(results["a.pdf"]["state"], "active")
        self.assertEqual(results["c.jpg"]["state"], "trash")
        self.assertEqual(results["d.zip"]["state"], "pending_purge")
        self.assertEqual(results["a.pdf"]["size"], 1000)

    def test_can_purge_by_state(self) -> None:
        """``can_purge`` gates the UI's permanent-delete action per row."""
        folder = FsNodeDirectoryFactory(name="folder", owner=self.user)
        # A file inside the folder that will be trashed with it.
        FsNodeFileFactory(name="nested.txt", owner=self.user, parent=folder)
        # A file inside a folder that stays active while the first one is trashed.
        active_folder = FsNodeDirectoryFactory(name="active-folder", owner=self.user)
        kept = FsNodeFileFactory(name="kept.txt", owner=self.user, parent=active_folder)
        loose = FsNodeFileFactory(name="loose.txt", owner=self.user)

        # One batch: the folder and ``nested.txt`` become a single non-root
        # trash entry.
        trash_service.trash_fs_node(user=self.user, node_id=folder.pk)
        # ``loose.txt`` has no parent; ``kept.txt`` sits in an active parent —
        # both are purgeable roots.
        FsNode.objects.filter(pk__in=[loose.pk, kept.pk]).update(trashed_at=now())

        results = {item["name"]: item for item in self._get()["results"]}

        self.assertTrue(results["a.pdf"]["can_purge"])
        self.assertTrue(results["loose.txt"]["can_purge"])
        self.assertTrue(results["kept.txt"]["can_purge"])
        self.assertFalse(results["nested.txt"]["can_purge"])
        self.assertFalse(results["d.zip"]["can_purge"])

    def test_directories_and_symlinks_excluded(self) -> None:
        directory = FsNodeDirectoryFactory(name="dir", owner=self.user)
        FsNodeDirectoryFactory(
            name="link",
            type=FsNode.TypeChoices.SYMLINK,
            link_target=directory,
            mime_type=FsNode.SYMLINK_MIME_TYPE,
            owner=self.user,
        )

        payload = self._get()

        names = {item["name"] for item in payload["results"]}
        self.assertNotIn("dir", names)
        self.assertNotIn("link", names)
        # The totals are computed over files only.
        self.assertEqual(payload["total"], {"bytes": 4200, "files": 5})

    def test_pagination_round_trip(self) -> None:
        # Canonical name order over the five files; each page holds ``limit`` rows.
        page1 = self._get(limit=2)
        self.assertEqual([item["name"] for item in page1["results"]], ["a.pdf", "b.png"])
        self.assertIsNotNone(page1["next_cursor"])

        page2 = self._get(limit=2, cursor=page1["next_cursor"])
        self.assertEqual([item["name"] for item in page2["results"]], ["c.jpg", "d.zip"])
        self.assertIsNotNone(page2["next_cursor"])

        page3 = self._get(limit=2, cursor=page2["next_cursor"])
        self.assertEqual([item["name"] for item in page3["results"]], ["e.txt"])
        self.assertIsNone(page3["next_cursor"])

    def test_sort_changes_invalidate_cursor(self) -> None:
        page1 = self._get(sort="size", order="desc", limit=2)
        cursor = page1["next_cursor"]
        self.assertIsNotNone(cursor)

        response = self.client.get(self.url, {"sort": "name", "cursor": cursor})

        self.assertEqual(response.status_code, 400)
        self.assertIn("cursor", response.json()["detail"])

    def test_malformed_cursor_rejected(self) -> None:
        response = self.client.get(self.url, {"cursor": "%%%not-a-cursor%%%"})

        self.assertEqual(response.status_code, 400)
        self.assertIn("cursor", response.json()["detail"])

    def test_limit_bounds(self) -> None:
        for bad_limit in (0, 1001):
            with self.subTest(limit=bad_limit):
                response = self.client.get(self.url, {"limit": bad_limit})

                self.assertEqual(response.status_code, 400)
                self.assertIn("limit", response.json()["detail"])

    def test_listing_is_owner_scoped(self) -> None:
        other_user = UserFactory()
        self.client.force_login(other_user)

        payload = self._get()

        self.assertEqual(payload["results"], [])
        self.assertEqual(payload["total"], {"bytes": 0, "files": 0})

    def test_other_user_cannot_replay_cursor(self) -> None:
        page1 = self._get(limit=2)
        cursor = page1["next_cursor"]

        other_user = UserFactory()
        self.client.force_login(other_user)
        response = self.client.get(self.url, {"cursor": cursor})

        self.assertEqual(response.status_code, 400)


class StorageUsageServiceTests(TestCase):
    """Direct service-level checks for state derivation."""

    def test_node_state_matches_endpoint_buckets(self) -> None:
        active = FsNodeFileFactory(owner=UserFactory())
        trashed = FsNodeFileFactory(owner=UserFactory())
        FsNode.objects.filter(pk=trashed.pk).update(trashed_at=now())
        tombstoned = FsNodeFileFactory(owner=UserFactory())
        FsNode.objects.filter(pk=tombstoned.pk).update(deleted_at=now())

        # ``.update()`` writes to the database only, so re-read before deriving
        # the state from model attributes.
        trashed = FsNode.objects.get(pk=trashed.pk)
        tombstoned = FsNode.objects.get(pk=tombstoned.pk)

        self.assertEqual(storage_usage_service.node_state(active),
                         storage_usage_service.State.ACTIVE)
        self.assertEqual(storage_usage_service.node_state(trashed),
                         storage_usage_service.State.TRASHED)
        self.assertEqual(storage_usage_service.node_state(tombstoned),
                         storage_usage_service.State.PENDING_PURGE)
