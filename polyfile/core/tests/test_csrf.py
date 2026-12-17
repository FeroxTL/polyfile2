from django.conf import settings
from django.test import Client, TestCase
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import ApiKey


class SessionCsrfEnforcementTests(TestCase):
    """Session-authenticated API mutations must present a CSRF token."""

    def setUp(self) -> None:
        # enforce_csrf_checks mirrors how a real browser behaves: the test
        # client does not set _dont_enforce_csrf_checks itself.
        self.client = Client(enforce_csrf_checks=True)
        self.user = UserFactory()
        self.client.force_login(self.user)
        # The SPA shell seeds the token cookie via @ensure_csrf_cookie.
        browse = self.client.get(reverse("fs_node_browse", kwargs={"path": "/"}))
        self.assertEqual(browse.status_code, 200)
        self.csrf_token = browse.cookies["csrftoken"].value

    def test_get_without_token_is_allowed(self) -> None:
        """Safe methods never need a CSRF token."""
        response = self.client.get(reverse("trash_list"))
        self.assertEqual(response.status_code, 200)

    def test_post_without_token_is_rejected(self) -> None:
        """A cross-site form POST carries the session cookie but no token."""
        response = self.client.post(reverse("trash_empty"))
        self.assertEqual(response.status_code, 403)

    def test_post_with_header_token_succeeds(self) -> None:
        response = self.client.post(
            reverse("trash_empty"), headers={"X-CSRFToken": self.csrf_token},
        )
        self.assertNotEqual(response.status_code, 403)


class ApiKeyCsrfExemptionTests(TestCase):
    """Header-authenticated clients carry no session cookie to protect."""

    def setUp(self) -> None:
        self.client = Client(enforce_csrf_checks=True)
        self.user = UserFactory()
        _, self.token = ApiKey.create_for_user(self.user, "csrf-test")

    def test_api_key_post_bypasses_csrf(self) -> None:
        response = self.client.post(
            reverse("trash_empty"), headers={"X-API-Key": self.token},
        )
        self.assertNotEqual(response.status_code, 403)

    def test_bearer_header_is_also_exempted(self) -> None:
        response = self.client.post(
            reverse("trash_empty"),
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertNotEqual(response.status_code, 403)

    def test_session_request_with_invalid_key_is_rejected(self) -> None:
        """Exemption must not leak to session-only requests: an attacker
        sending a bogus key header still dies at authentication (401), never
        reaches the mutation."""
        self.client.force_login(self.user)
        response = self.client.post(
            reverse("trash_empty"), headers={"X-API-Key": "not-a-key"},
        )
        self.assertEqual(response.status_code, 401)


class SpaSeedsCsrfCookieTests(TestCase):
    """The SPA entry pages seed the csrftoken cookie for the frontend."""

    def setUp(self) -> None:
        self.client.force_login(UserFactory())

    def test_browse_view_sets_csrftoken_cookie(self) -> None:
        response = self.client.get(reverse("fs_node_browse", kwargs={"path": "/"}))
        self.assertIn("csrftoken", response.cookies)

    def test_dashboard_view_sets_csrftoken_cookie(self) -> None:
        response = self.client.get(reverse("trash_dashboard"))
        self.assertIn("csrftoken", response.cookies)


class SessionCookiePolicyTests(TestCase):
    def test_samesite_is_lax(self) -> None:
        """Explicit policy instead of relying on undocumented browser defaults."""
        self.assertEqual(settings.SESSION_COOKIE_SAMESITE, "Lax")