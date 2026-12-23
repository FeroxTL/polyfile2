"""Contract tests for ``GET /api/v1/quota/`` and ``<user_id>`` variants."""

from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils.timezone import now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota.factories import (
    QuotaGroupFactory,
    QuotaMembershipFactory,
    QuotaPolicyFactory,
    QuotaUsageFactory,
    UserQuotaOverrideFactory,
)
from polyfile.apps.storage.factories import FsNodeFileFactory
from polyfile.apps.storage.models import FsNode

QUOTA_ON = override_settings(POLYFILE_QUOTA_ENABLED=True)
QUOTA_OFF = override_settings(POLYFILE_QUOTA_ENABLED=False)


class QuotaApiTests(TestCase):
    """Pin the quota payload contract for regular and staff users."""

    def setUp(self) -> None:
        self.user = UserFactory()
        self.client.force_login(self.user)

    @staticmethod
    def _url(user_id: int | None = None) -> str:
        if user_id is None:
            return reverse("quota")
        return reverse("quota_by_user", kwargs={"user_id": user_id})

    @QUOTA_OFF
    def test_disabled_by_default(self) -> None:
        response = self.client.get(self._url())

        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["enabled"], False)
        self.assertEqual(data["source"], None)
        self.assertEqual(data["limits"], [])

    @QUOTA_ON
    def test_own_quota_with_default_policy(self) -> None:
        policy = QuotaPolicyFactory(
            name="default-policy", is_default=True, max_bytes=1000, max_nodes=10,
        )
        QuotaUsageFactory(user=self.user, used_bytes=250, used_nodes=2)

        response = self.client.get(self._url())

        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["enabled"], True)
        self.assertEqual(data["source"], f"default:{policy.name}")
        self.assertEqual(data["used_bytes"], 250)
        self.assertEqual(data["limit_bytes"], 1000)

        # No tombstones yet: the pending-deletion totals stay zero.
        self.assertEqual(data["pending_bytes"], 0)
        self.assertEqual(data["pending_files"], 0)

        by_key = {entry["key"]: entry for entry in data["limits"]}
        self.assertEqual(set(by_key), {
            "bytes", "nodes", "active_shares", "concurrent_uploads", "max_file_size",
        })

        storage = by_key["bytes"]
        self.assertEqual(storage["label"], "Storage")
        self.assertEqual(storage["unit"], "bytes")
        self.assertEqual(storage["used"], 250)
        self.assertEqual(storage["limit"], 1000)
        self.assertEqual(storage["remaining"], 750)
        self.assertEqual(storage["percent"], 25.0)

        # A per-file limit is not cumulative: no usage, no percentage.
        max_file_size = by_key["max_file_size"]
        self.assertNotIn("used", max_file_size)
        self.assertEqual(max_file_size["percent"], None)
        self.assertEqual(max_file_size["remaining"], None)

    @QUOTA_ON
    def test_override_beats_group_and_default(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True)
        group = QuotaGroupFactory(name="team", policy=QuotaPolicyFactory(name="group-policy"))
        QuotaMembershipFactory(user=self.user, group=group)
        override_policy = QuotaPolicyFactory(name="vip", max_nodes=7)
        UserQuotaOverrideFactory(user=self.user, policy=override_policy)

        data = self.client.get(self._url()).json()

        self.assertEqual(data["source"], "override:vip")
        nodes = next(entry for entry in data["limits"] if entry["key"] == "nodes")
        self.assertEqual(nodes["limit"], 7)

    @QUOTA_ON
    def test_group_beats_default_policy(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True)
        group = QuotaGroupFactory(name="team", policy=QuotaPolicyFactory(name="group-policy"))

        # Use a second user: the override test already consumed memberships for
        # ``self.user`` and policy rows are cached per request.
        other = UserFactory()
        QuotaMembershipFactory(user=other, group=group)
        self.client.force_login(other)

        data = self.client.get(self._url()).json()

        self.assertEqual(data["source"], "group:team")

    @QUOTA_ON
    def test_staff_views_other_user_quota(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True, max_bytes=500)
        staff = UserFactory(is_staff=True)
        self.client.force_login(staff)

        response = self.client.get(self._url(self.user.pk))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["limit_bytes"], 500)

    @QUOTA_ON
    def test_regular_user_cannot_view_other_user_quota(self) -> None:
        other = UserFactory()

        response = self.client.get(self._url(other.pk))

        self.assertEqual(response.status_code, 403)

    @QUOTA_ON
    def test_unknown_user_is_not_found(self) -> None:
        staff = UserFactory(is_staff=True)
        self.client.force_login(staff)

        response = self.client.get(self._url(999_999))

        self.assertEqual(response.status_code, 404)

    def test_anonymous_is_unauthorized(self) -> None:
        self.client.logout()

        response = self.client.get(self._url())

        self.assertEqual(response.status_code, 401)

    @QUOTA_ON
    def test_pending_deletion_totals(self) -> None:
        """Tombstones awaiting physical deletion are reported; live nodes are not."""
        QuotaPolicyFactory(name="default-policy", is_default=True)
        tombstoned = [
            FsNodeFileFactory(owner=self.user, size=1_000_000),
            FsNodeFileFactory(owner=self.user, size=500_000),
        ]
        trashed_alive = FsNodeFileFactory(owner=self.user, size=10)
        FsNode.objects.filter(pk__in=[node.pk for node in tombstoned]).update(deleted_at=now())
        FsNode.objects.filter(pk=trashed_alive.pk).update(trashed_at=now())

        data = self.client.get(self._url()).json()

        self.assertEqual(data["pending_bytes"], 1_500_000)
        self.assertEqual(data["pending_files"], 2)
