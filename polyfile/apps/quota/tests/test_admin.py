"""Admin integration tests for quota groups, overrides and usage counters."""

from django.test import TestCase
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota.factories import (
    QuotaGroupFactory,
    QuotaMembershipFactory,
    QuotaPolicyFactory,
    QuotaUsageFactory,
)
from polyfile.apps.quota.models import QuotaMembership, QuotaPolicy
from polyfile.apps.storage.factories import FsNodeFileFactory, StorageFactory


class QuotaAdminTestCase(TestCase):
    """Shared setup: a logged-in superuser."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.admin_user = UserFactory(
            storage=self.storage,
            is_staff=True,
            is_superuser=True,
        )
        self.client.force_login(self.admin_user)


class QuotaGroupAdminTests(QuotaAdminTestCase):
    """Groups and their members are manageable in one page."""

    def test_group_with_member_is_created_with_the_inline(self) -> None:
        policy = QuotaPolicyFactory(name="team-policy")
        member = UserFactory(storage=self.storage)

        response = self.client.post(
            reverse("admin:quota_quotagroup_add"),
            {
                "name": "team",
                "policy": policy.pk,
                "memberships-TOTAL_FORMS": "1",
                "memberships-INITIAL_FORMS": "0",
                "memberships-MIN_NUM_FORMS": "0",
                "memberships-MAX_NUM_FORMS": "0",
                "memberships-0-user": member.pk,
                "memberships-0-id": "",
            },
        )

        self.assertEqual(response.status_code, 302)
        membership = QuotaMembership.objects.get(user=member)
        self.assertEqual(membership.group.name, "team")

    def test_a_second_membership_for_the_same_user_is_rejected(self) -> None:
        existing = QuotaGroupFactory(name="existing")
        member = UserFactory(storage=self.storage)
        QuotaMembershipFactory(user=member, group=existing)
        policy = QuotaPolicyFactory(name="another-policy")

        response = self.client.post(
            reverse("admin:quota_quotagroup_add"),
            {
                "name": "another",
                "policy": policy.pk,
                "memberships-TOTAL_FORMS": "1",
                "memberships-INITIAL_FORMS": "0",
                "memberships-MIN_NUM_FORMS": "0",
                "memberships-MAX_NUM_FORMS": "0",
                "memberships-0-user": member.pk,
                "memberships-0-id": "",
            },
        )

        # The OneToOne constraint surfaces as a form error, not a second row.
        self.assertEqual(response.status_code, 200)
        self.assertEqual(QuotaMembership.objects.filter(user=member).count(), 1)


class UserAdminQuotaTests(QuotaAdminTestCase):
    """The user page manages the override and the group membership."""

    def test_change_page_renders_both_quota_inlines(self) -> None:
        user = UserFactory(storage=self.storage)

        response = self.client.get(
            reverse("admin:accounts_user_change", args=[user.pk]),
        )

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "Quota override")
        self.assertContains(response, "Quota group membership")

    def test_assigning_a_group_from_the_user_page(self) -> None:
        user = UserFactory(storage=self.storage)
        group = QuotaGroupFactory(name="team")

        response = self.client.post(
            reverse("admin:accounts_user_change", args=[user.pk]),
            {
                "username": user.username,
                "date_joined_0": "2024-01-01",
                "date_joined_1": "00:00:00",
                # The privacy settings inline ships with the user page too;
                # its management form must be present for the POST to save.
                "settings-TOTAL_FORMS": "0",
                "settings-INITIAL_FORMS": "0",
                "settings-MIN_NUM_FORMS": "0",
                "settings-MAX_NUM_FORMS": "0",
                "quota_override-TOTAL_FORMS": "0",
                "quota_override-INITIAL_FORMS": "0",
                "quota_override-MIN_NUM_FORMS": "0",
                "quota_override-MAX_NUM_FORMS": "0",
                "quota_membership-TOTAL_FORMS": "1",
                "quota_membership-INITIAL_FORMS": "0",
                "quota_membership-MIN_NUM_FORMS": "0",
                "quota_membership-MAX_NUM_FORMS": "0",
                "quota_membership-0-group": group.pk,
                "quota_membership-0-id": "",
            },
        )

        self.assertEqual(response.status_code, 302, response.content)
        self.assertEqual(QuotaMembership.objects.get(user=user).group, group)


class QuotaUsageAdminTests(QuotaAdminTestCase):
    """The recalculate action reconciles the denormalized counters."""

    def test_recalculate_action_fixes_the_counters(self) -> None:
        user = UserFactory(storage=self.storage)
        FsNodeFileFactory(owner=user, storage=self.storage, size=123)
        usage = QuotaUsageFactory(user=user, used_bytes=999, used_nodes=99)

        response = self.client.post(
            reverse("admin:quota_quotausage_changelist"),
            {"action": "recalculate", "_selected_action": [str(usage.pk)]},
        )

        self.assertEqual(response.status_code, 302)
        usage.refresh_from_db()
        self.assertEqual(usage.used_bytes, 123)
        self.assertEqual(usage.used_nodes, 1)


class QuotaPolicyAdminTests(QuotaAdminTestCase):
    """A per-file limit above the total limit is a warning, never a block."""

    def test_redundant_file_size_limit_shows_a_warning(self) -> None:
        response = self.client.post(
            reverse("admin:quota_quotapolicy_add"),
            {"name": "warn-me", "max_bytes": "10", "max_file_size": "20"},
            follow=True,
        )

        self.assertEqual(response.status_code, 200)
        messages = [str(message) for message in response.context["messages"]]
        self.assertTrue(any("per-file limit" in message for message in messages))


class SizeWidgetTests(QuotaAdminTestCase):
    """Hidden byte field only; the script adds the number/unit pair."""

    def test_add_page_renders_the_widget_hook_and_script(self) -> None:
        response = self.client.get(reverse("admin:quota_quotapolicy_add"))

        self.assertEqual(response.status_code, 200)
        # Exactly the two size fields carry the hook; the script is included.
        self.assertEqual(response.content.count(b"data-size-unit-select"), 2)
        self.assertContains(response, "quota/js/size_widget.js")

    def test_size_fields_render_as_hidden_inputs(self) -> None:
        response = self.client.get(reverse("admin:quota_quotapolicy_add"))

        # The server emits only the hidden byte field per size field — the
        # visible number input and unit select are built by size_widget.js.
        # Without JS the field is not editable (accepted trade-off).
        self.assertContains(response, 'type="hidden" name="max_bytes"')
        self.assertContains(response, 'type="hidden" name="max_file_size"')
        self.assertNotContains(response, 'name="max_bytes_display"')
        self.assertEqual(response.content.count(b'name="max_bytes"'), 1)
        self.assertEqual(response.content.count(b'name="max_file_size"'), 1)

    def test_admin_row_is_not_hidden(self) -> None:
        """The widget must keep is_hidden=False so Django admin shows the row."""
        from polyfile.apps.quota.widgets import SizeInput

        widget = SizeInput()
        self.assertFalse(widget.is_hidden)

        response = self.client.get(reverse("admin:quota_quotapolicy_add"))
        # The form row for max_bytes must not carry the "hidden" class.
        self.assertContains(response, '<div class="form-row field-max_bytes">')
        self.assertContains(response, '<div class="form-row field-max_file_size">')
        # Labels are rendered because the field is not hidden.
        self.assertContains(response, '<label for="id_max_bytes"')
        self.assertContains(response, '<label for="id_max_file_size"')

    def test_negative_values_are_rejected(self) -> None:
        response = self.client.post(
            reverse("admin:quota_quotapolicy_add"),
            {"name": "neg", "max_bytes": "-5", "max_file_size": "-1"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(QuotaPolicy.objects.filter(name="neg").exists())
        self.assertContains(response, "greater than or equal to 0")

    def test_change_page_keeps_raw_bytes_in_the_value(self) -> None:
        policy = QuotaPolicyFactory(name="p", max_bytes=10 * 1024 ** 3)

        response = self.client.get(
            reverse("admin:quota_quotapolicy_change", args=[policy.pk]),
        )

        self.assertEqual(response.status_code, 200)
        # The server renders bytes; the script prettifies them client-side.
        self.assertContains(response, f'value="{10 * 1024 ** 3}"')

    def test_plain_byte_values_still_save(self) -> None:
        # No JavaScript: the submitted value is used as-is, like before.
        response = self.client.post(
            reverse("admin:quota_quotapolicy_add"),
            {"name": "raw-bytes", "max_bytes": "1048576"},
        )

        self.assertEqual(response.status_code, 302)
        policy = QuotaPolicy.objects.get(name="raw-bytes")
        self.assertEqual(policy.max_bytes, 1048576)

    def test_blank_size_fields_stay_unlimited(self) -> None:
        response = self.client.post(
            reverse("admin:quota_quotapolicy_add"),
            {"name": "unlimited"},
        )

        self.assertEqual(response.status_code, 302)
        policy = QuotaPolicy.objects.get(name="unlimited")
        self.assertIsNone(policy.max_bytes)
        self.assertIsNone(policy.max_file_size)
