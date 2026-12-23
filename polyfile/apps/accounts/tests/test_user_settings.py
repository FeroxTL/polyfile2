"""Tests for UserSettings API with separate privacy and appearance endpoints."""

from django.test import TestCase
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory


class PrivacySettingsApiViewTest(TestCase):
    """Test /api/v1/me/settings/privacy/ endpoint."""

    def setUp(self) -> None:
        self.client = self.client_class()  # type: ignore[attr-defined]
        self.user = UserFactory(username="privacy-test-user")
        # Use force_login to bypass django-axes authentication backend
        self.client.force_login(self.user)

    def test_get_privacy_settings(self) -> None:
        """GET should return who_can_share."""
        response = self.client.get(reverse("me_settings_privacy"))

        self.assertEqual(response.status_code, 200)
        data = response.json()

        self.assertIn("who_can_share", data)
        self.assertNotIn("color_mode", data)  # Should only have privacy settings
        self.assertEqual(data["who_can_share"], "everyone")  # default

    def test_patch_updates_who_can_share(self) -> None:
        """PATCH should update who_can_share."""
        response = self.client.patch(
            reverse("me_settings_privacy"),
            data={"who_can_share": "nobody"},
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        data = response.json()

        self.assertIn("who_can_share", data)
        self.assertNotIn("color_mode", data)
        self.assertEqual(data["who_can_share"], "nobody")

    def test_patch_invalid_who_can_share(self) -> None:
        """PATCH should reject invalid who_can_share."""
        response = self.client.patch(
            reverse("me_settings_privacy"),
            data={"who_can_share": "invalid"},
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)

    def test_patch_empty_body_is_rejected(self) -> None:
        """PATCH with an empty body must not be treated as a no-op update."""
        response = self.client.patch(
            reverse("me_settings_privacy"),
            data={},
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error_id"], "BadRequest")


class AppearanceSettingsApiViewTest(TestCase):
    """Test /api/v1/me/settings/appearance/ endpoint."""

    def setUp(self) -> None:
        self.client = self.client_class()  # type: ignore[attr-defined]
        self.user = UserFactory(username="appearance-test-user")
        # Use force_login to bypass django-axes authentication backend
        self.client.force_login(self.user)

    def test_get_appearance_settings(self) -> None:
        """GET should return color_mode."""
        response = self.client.get(reverse("me_settings_appearance"))

        self.assertEqual(response.status_code, 200)
        data = response.json()

        self.assertIn("color_mode", data)
        self.assertNotIn("who_can_share", data)  # Should only have appearance settings
        self.assertEqual(data["color_mode"], "auto")  # default

    def test_patch_updates_color_mode(self) -> None:
        """PATCH should update color_mode."""
        for mode in ["light", "dark", "auto"]:
            response = self.client.patch(
                reverse("me_settings_appearance"),
                data={"color_mode": mode},
                content_type="application/json",
            )

            self.assertEqual(response.status_code, 200)
            data = response.json()

            self.assertIn("color_mode", data)
            self.assertNotIn("who_can_share", data)
            self.assertEqual(data["color_mode"], mode)

    def test_patch_invalid_color_mode(self) -> None:
        """PATCH should reject invalid color_mode."""
        response = self.client.patch(
            reverse("me_settings_appearance"),
            data={"color_mode": "invalid"},
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)

    def test_patch_empty_body_is_rejected(self) -> None:
        """PATCH with an empty body must not be treated as a no-op update."""
        response = self.client.patch(
            reverse("me_settings_appearance"),
            data={},
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error_id"], "BadRequest")


class PrivacyIsolationTest(TestCase):
    """Test that privacy and appearance settings are isolated."""

    def setUp(self) -> None:
        self.client = self.client_class()  # type: ignore[attr-defined]
        self.user = UserFactory(username="isolation-test-user")
        # Use force_login to bypass django-axes authentication backend
        self.client.force_login(self.user)

    def test_updating_privacy_does_not_affect_appearance(self) -> None:
        """Updating privacy settings should not change appearance settings."""
        # Update privacy
        response = self.client.patch(
            reverse("me_settings_privacy"),
            data={"who_can_share": "nobody"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)

        # Check appearance is still default
        response = self.client.get(reverse("me_settings_appearance"))
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["color_mode"], "auto")

    def test_updating_appearance_does_not_affect_privacy(self) -> None:
        """Updating appearance settings should not change privacy settings."""
        # Update appearance
        response = self.client.patch(
            reverse("me_settings_appearance"),
            data={"color_mode": "dark"},
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)

        # Check privacy is still default
        response = self.client.get(reverse("me_settings_privacy"))
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["who_can_share"], "everyone")
