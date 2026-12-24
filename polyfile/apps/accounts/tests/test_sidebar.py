"""Tests for the dashboard sidebar menu built by ``get_sidebar_urls``."""

from django.test import TestCase
from django.urls import reverse

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.accounts.utils import get_sidebar_urls


class SidebarUrlsTests(TestCase):
    def test_get_sidebar_urls_includes_storage_management(self) -> None:
        storage = next(
            entry for entry in get_sidebar_urls(UserFactory()) if entry.id == "storage"
        )

        self.assertEqual(storage.name, "Storage management")
        self.assertEqual(storage.url, reverse("storage_dashboard"))
        self.assertEqual(storage.icon, "fa-hard-drive")

    def test_storage_page_requires_login(self) -> None:
        response = self.client.get(reverse("storage_dashboard"))

        self.assertEqual(response.status_code, 302)
        self.assertIn("/accounts/login/", response["Location"])