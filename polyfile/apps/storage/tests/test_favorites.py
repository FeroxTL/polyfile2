"""Tests for the favorites feature."""

import uuid

from django.urls import reverse
from django.utils import timezone

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage import favorites_service
from polyfile.apps.storage.factories import (
    FsNodeDirectoryFactory,
    FsNodeFileFactory,
    StorageFactory,
)
from polyfile.apps.storage.models import UserFsNodeFavorite
from polyfile.core import exceptions
from polyfile.core.tests.utils import JsonApiTestCase


class FavoritesTestCase(JsonApiTestCase):
    """Shared fixtures for favorites tests."""

    def setUp(self) -> None:
        self.storage = StorageFactory()
        self.user = UserFactory(storage=self.storage)
        self.root = FsNodeDirectoryFactory(name="root", owner=self.user, storage=self.storage)
        self.folder = FsNodeDirectoryFactory(name="folder", owner=self.user, storage=self.storage, parent=self.root)
        self.file = FsNodeFileFactory(name="notes.txt", owner=self.user, storage=self.storage, parent=self.root)


class FavoritesServiceTests(FavoritesTestCase):
    """Unit tests for favorites_service."""

    def test_list_favorites_returns_only_owned_active_nodes(self) -> None:
        UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.folder)
        UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)

        favorites = list(favorites_service.list_favorites(self.user))

        self.assertEqual(len(favorites), 2)
        self.assertEqual({fav.fs_node_id for fav in favorites}, {self.folder.pk, self.file.pk})

    def test_list_favorites_excludes_trashed_nodes(self) -> None:
        UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)
        self.file.trashed_at = timezone.now()
        self.file.save(update_fields=["trashed_at"])

        favorites = list(favorites_service.list_favorites(self.user))

        self.assertEqual(favorites, [])

    def test_list_favorites_excludes_foreign_users_favorites(self) -> None:
        other = UserFactory(storage=self.storage)
        other_file = FsNodeFileFactory(name="other.txt", owner=other, storage=self.storage)
        UserFsNodeFavorite.objects.create(user=other, fs_node=other_file)

        favorites = list(favorites_service.list_favorites(self.user))

        self.assertEqual(favorites, [])

    def test_toggle_favorite_creates_and_returns_true(self) -> None:
        favorited, favorite = favorites_service.toggle_favorite(self.user, self.file.pk)

        self.assertTrue(favorited)
        self.assertIsInstance(favorite, UserFsNodeFavorite)
        self.assertEqual(favorite.user, self.user)
        self.assertEqual(favorite.fs_node, self.file)
        self.assertTrue(UserFsNodeFavorite.objects.filter(user=self.user, fs_node=self.file).exists())

    def test_toggle_favorite_again_deletes_and_returns_false(self) -> None:
        UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)

        favorited, favorite = favorites_service.toggle_favorite(self.user, self.file.pk)

        self.assertFalse(favorited)
        self.assertIsNone(favorite)
        self.assertFalse(UserFsNodeFavorite.objects.filter(user=self.user, fs_node=self.file).exists())

    def test_toggle_foreign_node_raises_not_found(self) -> None:
        other = UserFactory(storage=self.storage)
        other_file = FsNodeFileFactory(name="other.txt", owner=other, storage=self.storage)

        with self.assertRaises(exceptions.NotFound):
            favorites_service.toggle_favorite(self.user, other_file.pk)

    def test_toggle_trashed_node_raises_not_found(self) -> None:
        self.file.trashed_at = timezone.now()
        self.file.save(update_fields=["trashed_at"])

        with self.assertRaises(exceptions.NotFound):
            favorites_service.toggle_favorite(self.user, self.file.pk)

    def test_list_favorites_orders_newest_first(self) -> None:
        first = UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.folder)
        second = UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)
        # Ensure distinguishable timestamps.
        UserFsNodeFavorite.objects.filter(pk=first.pk).update(created_at=timezone.now() - timezone.timedelta(hours=1))

        favorites = list(favorites_service.list_favorites(self.user))

        self.assertEqual([fav.pk for fav in favorites], [second.pk, first.pk])

    def test_permanent_deletion_cascades_to_favorite(self) -> None:
        favorite = UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)
        self.file.delete()

        self.assertFalse(UserFsNodeFavorite.objects.filter(pk=favorite.pk).exists())

    def test_str_representation(self) -> None:
        favorite = UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)

        self.assertEqual(str(favorite), f"{self.user} → {self.file}")


class FavoritesApiTests(FavoritesTestCase):
    """REST endpoint tests for favorites."""

    def setUp(self) -> None:
        super().setUp()
        self.client.force_login(self.user)

    def test_list_empty(self) -> None:
        resp = self.client.get(reverse("favorites_list"))

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"favorites": []})

    def test_list_returns_favorites(self) -> None:
        favorite = UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)

        resp = self.client.get(reverse("favorites_list"))

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(len(data["favorites"]), 1)
        self.assertEqual(data["favorites"][0]["id"], str(favorite.pk))
        self.assertEqual(data["favorites"][0]["fs_node"]["id"], str(self.file.pk))
        self.assertEqual(data["favorites"][0]["fs_node"]["name"], "notes.txt")

    def test_list_hides_other_users_favorites(self) -> None:
        other = UserFactory(storage=self.storage)
        other_file = FsNodeFileFactory(name="other.txt", owner=other, storage=self.storage)
        UserFsNodeFavorite.objects.create(user=other, fs_node=other_file)

        resp = self.client.get(reverse("favorites_list"))

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"favorites": []})

    def test_list_hides_trashed_favorites(self) -> None:
        UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)
        self.file.trashed_at = timezone.now()
        self.file.save(update_fields=["trashed_at"])

        resp = self.client.get(reverse("favorites_list"))

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"favorites": []})

    def test_toggle_adds_favorite(self) -> None:
        resp = self.client.post(
            reverse("favorites_toggle"),
            data={"node_id": str(self.file.pk)},
        )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data["favorited"])
        self.assertIsNotNone(data["favorite"])
        self.assertEqual(data["favorite"]["fs_node"]["id"], str(self.file.pk))
        self.assertTrue(UserFsNodeFavorite.objects.filter(user=self.user, fs_node=self.file).exists())

    def test_toggle_removes_favorite(self) -> None:
        UserFsNodeFavorite.objects.create(user=self.user, fs_node=self.file)

        resp = self.client.post(
            reverse("favorites_toggle"),
            data={"node_id": str(self.file.pk)},
        )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertFalse(data["favorited"])
        self.assertIsNone(data["favorite"])
        self.assertFalse(UserFsNodeFavorite.objects.filter(user=self.user, fs_node=self.file).exists())

    def test_toggle_unknown_node_returns_404(self) -> None:
        resp = self.client.post(
            reverse("favorites_toggle"),
            data={"node_id": str(uuid.uuid4())},
        )

        self.assertEqual(resp.status_code, 404)

    def test_toggle_foreign_node_returns_404(self) -> None:
        other = UserFactory(storage=self.storage)
        other_file = FsNodeFileFactory(name="other.txt", owner=other, storage=self.storage)

        resp = self.client.post(
            reverse("favorites_toggle"),
            data={"node_id": str(other_file.pk)},
        )

        self.assertEqual(resp.status_code, 404)

    def test_toggle_trashed_node_returns_404(self) -> None:
        self.file.trashed_at = timezone.now()
        self.file.save(update_fields=["trashed_at"])

        resp = self.client.post(
            reverse("favorites_toggle"),
            data={"node_id": str(self.file.pk)},
        )

        self.assertEqual(resp.status_code, 404)

    def test_toggle_requires_authentication(self) -> None:
        self.client.logout()
        resp = self.client.get(reverse("favorites_list"))
        self.assertEqual(resp.status_code, 401)

    def test_toggle_invalid_body_returns_400(self) -> None:
        resp = self.client.post(reverse("favorites_toggle"), data={})
        self.assertEqual(resp.status_code, 400)
