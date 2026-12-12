"""Tests for the ``get_user_color_mode`` template tag.

The API endpoints (see ``test_user_settings``) and the rendered context on the
file-list view (see ``polyfile/core/tests/test_fs_node_browse``) are covered
each in their own layer. This file pins down the tag's fallback behaviour —
anonymous visitors, missing settings rows and requests without a user — in
isolation so it cannot silently regress into returning ``None``.
"""

from django.contrib.auth.models import AnonymousUser
from django.template import Context
from django.test import RequestFactory, TestCase

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.models import UserSettings
from polyfile.apps.accounts.templatetags.theme_tags import get_user_color_mode


class GetUserColorModeTagTest(TestCase):
    def setUp(self) -> None:
        self.factory = RequestFactory()
        self.user = UserFactory(username="color-mode-user")

    def test_missing_request_returns_auto(self) -> None:
        """No request in the context (e.g. rendered outside a view)."""
        result = get_user_color_mode(Context())

        self.assertEqual(result, "auto")

    def test_anonymous_user_returns_auto(self) -> None:
        """An unauthenticated visitor has no stored preference.

        The auth middleware always binds ``request.user`` (real requests), so an
        anonymous request carries an ``AnonymousUser`` whose ``is_authenticated``
        is ``False`` — the same object a real visit produces.
        """
        request = self.factory.get("/files/")
        request.user = AnonymousUser()

        result = get_user_color_mode(Context({"request": request}))

        self.assertEqual(result, "auto")

    def test_authenticated_user_without_settings_row_returns_auto(self) -> None:
        """A logged-in user with no ``UserSettings`` row falls back to auto."""
        request = self.factory.get("/files/")
        request.user = self.user  # plain attribute assigned by auth middleware

        result = get_user_color_mode(Context({"request": request}))

        self.assertEqual(result, "auto")

    def test_authenticated_user_returns_stored_color_mode(self) -> None:
        """A stored light/dark preference must be surfaced verbatim."""
        settings_obj = UserSettings.objects.create(user=self.user)
        request = self.factory.get("/files/")
        request.user = self.user

        for mode in ("light", "dark", "auto"):
            settings_obj.color_mode = mode
            settings_obj.save(update_fields=["color_mode"])

            result = get_user_color_mode(Context({"request": request}))

            self.assertEqual(result, mode)

    def test_stored_auto_is_returned(self) -> None:
        """An explicit auto preference is returned as-is (the caller then omits data-bs-theme)."""
        # Create the stored row; the value must be surfaced verbatim by the tag.
        UserSettings.objects.create(user=self.user, color_mode="auto")

        request = self.factory.get("/files/")
        request.user = self.user

        result = get_user_color_mode(Context({"request": request}))

        self.assertEqual(result, "auto")
