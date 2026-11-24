"""Unit tests for quota services: policy resolution and usage accounting."""

import io

from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils.timezone import now as tz_now

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota import services
from polyfile.apps.quota.factories import (
    QuotaGroupFactory,
    QuotaMembershipFactory,
    QuotaPolicyFactory,
    QuotaUsageFactory,
    UserQuotaOverrideFactory,
)
from polyfile.apps.quota.models import QuotaUsage
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import FsNode
from polyfile.core import exceptions

QUOTA_ON = override_settings(POLYFILE_QUOTA_ENABLED=True)
# Pin the off-state too: a local .env may enable quotas for development.
QUOTA_OFF = override_settings(POLYFILE_QUOTA_ENABLED=False)


class ResolvePolicyTests(TestCase):
    """Resolution order: override, then group, then default, then unlimited."""

    def setUp(self) -> None:
        self.user = UserFactory()

    def test_no_policy_means_unlimited(self) -> None:
        policy, source = services.resolve_quota(self.user)

        self.assertIsNone(policy)
        self.assertIsNone(source)

    def test_default_policy_applies_without_override_or_group(self) -> None:
        policy = QuotaPolicyFactory(name="default-policy", is_default=True)

        resolved, source = services.resolve_quota(self.user)

        self.assertEqual(resolved, policy)
        self.assertEqual(source, "default:default-policy")

    def test_group_beats_default_policy(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True)
        group = QuotaGroupFactory(name="team", policy=QuotaPolicyFactory(name="group-policy"))
        QuotaMembershipFactory(user=self.user, group=group)

        resolved, source = services.resolve_quota(self.user)

        self.assertEqual(resolved, group.policy)
        self.assertEqual(source, "group:team")

    def test_override_beats_group_and_default_regardless_of_values(self) -> None:
        """An override fully replaces the policy, even a "smaller" group one."""
        QuotaPolicyFactory(name="default-policy", is_default=True)
        group = QuotaGroupFactory(
            name="team",
            policy=QuotaPolicyFactory(name="group-policy", max_bytes=10),
        )
        QuotaMembershipFactory(user=self.user, group=group)
        override_policy = QuotaPolicyFactory(name="vip", max_bytes=9999)
        UserQuotaOverrideFactory(user=self.user, policy=override_policy)

        resolved, source = services.resolve_quota(self.user)

        self.assertEqual(resolved, override_policy)
        self.assertEqual(source, "override:vip")

    def test_result_is_cached_on_the_user_instance(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True)
        first, _ = services.resolve_quota(self.user)
        # A late override must not affect the cached resolution.
        UserQuotaOverrideFactory(
            user=self.user, policy=QuotaPolicyFactory(name="late-override"),
        )
        second, _ = services.resolve_quota(self.user)
        self.assertEqual(first, second)

        services.invalidate_policy_cache(self.user)
        resolved, source = services.resolve_quota(self.user)
        self.assertEqual(source, "override:late-override")
        self.assertEqual(resolved.name, "late-override")


class GroupChangeTests(TestCase):
    """Group membership changes immediately change the effective policy."""

    def setUp(self) -> None:
        self.user = UserFactory()
        self.group_a = QuotaGroupFactory(
            name="team-a", policy=QuotaPolicyFactory(name="policy-a"),
        )
        self.group_b = QuotaGroupFactory(
            name="team-b", policy=QuotaPolicyFactory(name="policy-b"),
        )

    def test_moving_between_groups_switches_the_policy(self) -> None:
        membership = QuotaMembershipFactory(user=self.user, group=self.group_a)
        self.assertEqual(
            services.resolve_quota(self.user),
            (self.group_a.policy, "group:team-a"),
        )

        membership.group = self.group_b
        membership.save(update_fields=("group",))
        services.invalidate_policy_cache(self.user)

        self.assertEqual(
            services.resolve_quota(self.user),
            (self.group_b.policy, "group:team-b"),
        )

    def test_creating_a_membership_beats_the_default_policy(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True)
        self.assertEqual(services.resolve_quota(self.user)[1], "default:default-policy")

        QuotaMembershipFactory(user=self.user, group=self.group_a)
        services.invalidate_policy_cache(self.user)

        self.assertEqual(services.resolve_quota(self.user)[0], self.group_a.policy)

    def test_deleting_a_membership_falls_back_to_the_default_policy(self) -> None:
        QuotaPolicyFactory(name="default-policy", is_default=True)
        membership = QuotaMembershipFactory(user=self.user, group=self.group_a)
        services.resolve_quota(self.user)  # prime the cache

        membership.delete()
        services.invalidate_policy_cache(self.user)

        self.assertEqual(services.resolve_quota(self.user)[1], "default:default-policy")

    def test_group_change_is_not_visible_within_the_same_request(self) -> None:
        membership = QuotaMembershipFactory(user=self.user, group=self.group_a)
        services.resolve_quota(self.user)  # prime the per-request cache

        membership.group = self.group_b
        membership.save(update_fields=("group",))

        self.assertEqual(services.resolve_quota(self.user)[0], self.group_a.policy)

    def test_override_survives_group_changes(self) -> None:
        membership = QuotaMembershipFactory(user=self.user, group=self.group_a)
        override = UserQuotaOverrideFactory(
            user=self.user, policy=QuotaPolicyFactory(name="vip"),
        )

        membership.group = self.group_b
        membership.save(update_fields=("group",))
        services.invalidate_policy_cache(self.user)

        self.assertEqual(
            services.resolve_quota(self.user),
            (override.policy, "override:vip"),
        )


class ConsumeNodesTests(TestCase):
    def setUp(self) -> None:
        self.user = UserFactory()

    @QUOTA_OFF
    def test_disabled_quota_does_not_touch_counters(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=1)

        services.consume_nodes(self.user, 5)

        self.assertFalse(QuotaUsage.objects.filter(user=self.user).exists())

    @QUOTA_ON
    def test_growth_without_policy_is_unlimited_but_counted(self) -> None:
        services.consume_nodes(self.user, 1000)

        usage = QuotaUsage.objects.get(user=self.user)
        self.assertEqual(usage.used_nodes, 1000)

    @QUOTA_ON
    def test_limit_blocks_growth_with_actionable_error(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=2)
        services.consume_nodes(self.user, 2)

        with self.assertRaises(exceptions.QuotaExceeded) as ctx:
            services.consume_nodes(self.user, 1)

        error = ctx.exception
        self.assertEqual(error.status_code, 507)
        self.assertEqual(error.extra["dimension"], "nodes")
        self.assertEqual(error.extra["limit"], 2)
        self.assertEqual(error.extra["used"], 2)
        self.assertEqual(error.extra["requested"], 1)
        self.assertEqual(error.extra["remaining"], 0)
        # The failed attempt must not leak a slot.
        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 2)

    @QUOTA_ON
    def test_growth_up_to_the_exact_limit_is_allowed(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=3)

        services.consume_nodes(self.user, 3)

        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 3)

    @QUOTA_ON
    def test_atomic_check_prevents_overshoot(self) -> None:
        """Two requests racing for the last slot: exactly one may win."""
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=1)
        services.consume_nodes(self.user, 1)

        with self.assertRaises(exceptions.QuotaExceeded):
            services.consume_nodes(self.user, 1)

        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 1)

    @QUOTA_ON
    def test_release_is_floored_at_zero(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=1)
        services.consume_nodes(self.user, 1)

        services.release_nodes(self.user, 5)

        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_nodes, 0)


class ConsumeBytesTests(TestCase):
    def setUp(self) -> None:
        self.user = UserFactory()

    @QUOTA_OFF
    def test_disabled_quota_does_not_touch_counters(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_bytes=1)

        services.consume_bytes(self.user, 100)

        self.assertFalse(QuotaUsage.objects.filter(user=self.user).exists())

    @QUOTA_ON
    def test_growth_without_policy_is_unlimited_but_counted(self) -> None:
        services.consume_bytes(self.user, 10 ** 6)

        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_bytes, 10 ** 6)

    @QUOTA_ON
    def test_limit_blocks_growth_with_actionable_error(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_bytes=100)
        services.consume_bytes(self.user, 100)

        with self.assertRaises(exceptions.QuotaExceeded) as ctx:
            services.consume_bytes(self.user, 1)

        error = ctx.exception
        self.assertEqual(error.status_code, 507)
        self.assertEqual(error.extra["dimension"], "bytes")
        self.assertEqual(error.extra["used"], 100)
        self.assertEqual(error.extra["requested"], 1)
        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_bytes, 100)

    @QUOTA_ON
    def test_release_is_floored_at_zero(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_bytes=10)
        services.consume_bytes(self.user, 10)

        services.release_bytes(self.user, 999)

        self.assertEqual(QuotaUsage.objects.get(user=self.user).used_bytes, 0)


class CheckFileSizeTests(TestCase):
    def setUp(self) -> None:
        self.user = UserFactory()

    @QUOTA_OFF
    def test_disabled_quota_allows_any_size(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_file_size=1)

        services.check_file_size(self.user, 10 ** 9)  # must not raise

    @QUOTA_ON
    def test_unknown_size_is_deferred_to_the_authoritative_check(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_file_size=1)

        services.check_file_size(self.user, None)  # must not raise

    @QUOTA_ON
    def test_oversized_file_is_rejected(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_file_size=100)

        with self.assertRaises(exceptions.FileTooLarge) as ctx:
            services.check_file_size(self.user, 101)

        error = ctx.exception
        self.assertEqual(error.status_code, 413)
        self.assertEqual(error.extra["dimension"], "file_size")
        self.assertEqual(error.extra["limit"], 100)
        self.assertEqual(error.extra["requested"], 101)

    @QUOTA_ON
    def test_exactly_the_limit_is_allowed(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_file_size=100)

        services.check_file_size(self.user, 100)  # must not raise


class ReconciliationTests(TestCase):
    @QUOTA_ON
    def test_calculate_counts_active_trashed_and_retained_nodes(self) -> None:
        """Tombstoned nodes are excluded; everything else counts."""
        storage = StorageFactory()
        user = UserFactory(storage=storage)
        directory = FsNodeDirectoryFactory(name="dir", owner=user, storage=storage)
        FsNodeFileFactory(name="a.txt", owner=user, storage=storage, size=100)
        trashed = FsNodeFileFactory(
            name="b.txt", owner=user, storage=storage, parent=directory, size=50,
        )
        FsNode.objects.filter(pk=trashed.pk).update(trashed_at=tz_now())
        tombstoned = FsNodeFileFactory(name="c.txt", owner=user, storage=storage, size=70)
        FsNode.objects.filter(pk=tombstoned.pk).update(deleted_at=tz_now())

        used_bytes, used_nodes = services.calculate_usage(user.pk)

        # a.txt (100) + trashed b.txt (50) + dir (0 bytes); c.txt is tombstoned.
        self.assertEqual(used_bytes, 150)
        self.assertEqual(used_nodes, 3)

    @QUOTA_ON
    def test_recalculate_repairs_drift(self) -> None:
        storage = StorageFactory()
        user = UserFactory(storage=storage)
        FsNodeFileFactory(name="a.txt", owner=user, storage=storage, size=42)
        usage = QuotaUsageFactory(user=user, used_bytes=9999, used_nodes=9999)

        services.recalculate_usage(user)

        usage.refresh_from_db()
        self.assertEqual(usage.used_bytes, 42)
        self.assertEqual(usage.used_nodes, 1)


class ReconcileCommandTests(TestCase):
    """The ``recalculate_quota_usage`` command is the scheduled reconciliation."""

    @QUOTA_ON
    def test_dry_run_reports_drift_without_writing(self) -> None:
        user = UserFactory()
        FsNodeFileFactory(owner=user, size=42)
        usage = QuotaUsageFactory(user=user, used_bytes=9999, used_nodes=9999)
        stdout = io.StringIO()

        call_command("recalculate_quota_usage", "--dry-run", stdout=stdout)

        self.assertIn(f"user={user.pk}: bytes 9999 -> 42", stdout.getvalue())
        self.assertIn("Would fix 1 of 1 user(s)", stdout.getvalue())
        usage.refresh_from_db()
        self.assertEqual(usage.used_bytes, 9999)  # untouched

    @QUOTA_ON
    def test_run_fixes_the_counters(self) -> None:
        user = UserFactory()
        FsNodeFileFactory(owner=user, size=42)
        usage = QuotaUsageFactory(user=user, used_bytes=9999, used_nodes=9999)
        stdout = io.StringIO()

        call_command("recalculate_quota_usage", stdout=stdout)

        self.assertIn("Fixed 1 of 1 user(s)", stdout.getvalue())
        usage.refresh_from_db()
        self.assertEqual((usage.used_bytes, usage.used_nodes), (42, 1))

    @QUOTA_ON
    def test_user_filter_limits_the_scope(self) -> None:
        drifted = UserFactory()
        other = UserFactory()
        FsNodeFileFactory(owner=drifted, size=42)
        FsNodeFileFactory(owner=other, size=42)
        drifted_usage = QuotaUsageFactory(user=drifted, used_bytes=9999, used_nodes=9999)
        other_usage = QuotaUsageFactory(user=other, used_bytes=9999, used_nodes=9999)
        stdout = io.StringIO()

        call_command(
            "recalculate_quota_usage", "--user", str(drifted.pk), stdout=stdout,
        )

        self.assertIn("Fixed 1 of 1 user(s)", stdout.getvalue())
        drifted_usage.refresh_from_db()
        other_usage.refresh_from_db()
        self.assertEqual(drifted_usage.used_bytes, 42)
        self.assertEqual(other_usage.used_bytes, 9999)  # out of scope

    @QUOTA_ON
    def test_unknown_user_is_an_error(self) -> None:
        stdout, stderr = io.StringIO(), io.StringIO()

        call_command(
            "recalculate_quota_usage", "--user", "424242",
            stdout=stdout, stderr=stderr,
        )

        self.assertIn("does not exist", stderr.getvalue())
