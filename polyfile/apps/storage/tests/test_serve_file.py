"""Serving file nodes: vanished objects answer 404, ``Range`` requests answer 206."""

import tempfile
from datetime import timedelta
from pathlib import Path

from django.http.response import HttpResponseBase
from django.test import TestCase
from django.urls import reverse
from django.utils import timezone
from django.utils.http import http_date

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.storage.factories import FsNodeFileFactory, use_storage
from polyfile.contrib.backends.file_system_backend.backend import FileSystemBackend
from polyfile.contrib.backends.utils import get_storage_path


class ServeMissingObjectTests(TestCase):
    """A complete DB row without its object file on disk answers with 404."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.enterContext(
            use_storage(
                self.temp_dir.name,
                backend=get_storage_path(FileSystemBackend),
            ),
        )
        self.user = UserFactory()
        # Metadata present, but the object file was removed by an external cleanup.
        self.node = FsNodeFileFactory(owner=self.user, object_key="missing.bin")

    def test_download_renders_html_error_page(self) -> None:
        self.client.force_login(self.user)

        response = self.client.get(
            reverse("download_file", args=[self.node.pk]),
            HTTP_ACCEPT="text/html",
        )

        self.assertEqual(response.status_code, 404)
        content = response.content.decode()
        self.assertIn("File content is no longer available", content)
        self.assertIn("Return to your files", content)

    def test_download_returns_json_for_api_clients(self) -> None:
        self.client.force_login(self.user)

        response = self.client.get(
            reverse("download_file", args=[self.node.pk]),
            HTTP_ACCEPT="application/json",
        )

        self.assertEqual(response.status_code, 404)
        data = response.json()
        self.assertEqual(data["error_id"], "NotFound")


class ServeFileRangeTests(TestCase):
    """``Range`` requests answer with 206 and the requested byte window."""

    CONTENT = bytes(range(256)) * 4  # 1024 deterministic bytes

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.enterContext(
            use_storage(
                self.temp_dir.name,
                backend=get_storage_path(FileSystemBackend),
            ),
        )
        self.user = UserFactory()
        self.node = FsNodeFileFactory(
            owner=self.user,
            name="range.bin",
            object_key="range.bin",
            size=len(self.CONTENT),
            mime_type="application/octet-stream",
        )
        Path(self.temp_dir.name, "range.bin").write_bytes(self.CONTENT)

    def _get(self, range_header: str | None = None) -> HttpResponseBase:
        self.client.force_login(self.user)
        headers = {"HTTP_RANGE": range_header} if range_header else {}
        return self.client.get(
            reverse("download_file", args=[self.node.pk]),
            **headers,
        )

    def _body(self, response: HttpResponseBase) -> bytes:
        # FileResponse is streaming: consume it and close the underlying
        # object, otherwise Windows keeps the temp file locked.
        body = b"".join(response.streaming_content)
        response.close()
        return body

    def test_no_range_serves_whole_file(self) -> None:
        response = self._get()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Accept-Ranges"], "bytes")
        self.assertEqual(self._body(response), self.CONTENT)

    def test_open_ended_range_serves_to_eof(self) -> None:
        response = self._get("bytes=1000-")

        self.assertEqual(response.status_code, 206)
        self.assertEqual(
            response.headers["Content-Range"],
            f"bytes 1000-{len(self.CONTENT) - 1}/{len(self.CONTENT)}",
        )
        self.assertEqual(response.headers["Content-Length"], "24")
        self.assertEqual(self._body(response), self.CONTENT[1000:])

    def test_explicit_range_serves_the_window(self) -> None:
        response = self._get("bytes=10-19")

        self.assertEqual(response.status_code, 206)
        self.assertEqual(
            response.headers["Content-Range"],
            f"bytes 10-19/{len(self.CONTENT)}",
        )
        self.assertEqual(response.headers["Content-Length"], "10")
        self.assertEqual(self._body(response), self.CONTENT[10:20])

    def test_full_file_range_request(self) -> None:
        """Video players probe with ``bytes=0-``; it must answer 206."""
        response = self._get("bytes=0-")

        self.assertEqual(response.status_code, 206)
        self.assertEqual(
            response.headers["Content-Range"],
            f"bytes 0-{len(self.CONTENT) - 1}/{len(self.CONTENT)}",
        )
        self.assertEqual(self._body(response), self.CONTENT)

    def test_suffix_range_serves_the_tail(self) -> None:
        response = self._get("bytes=-10")

        self.assertEqual(response.status_code, 206)
        self.assertEqual(
            response.headers["Content-Range"],
            f"bytes {len(self.CONTENT) - 10}-{len(self.CONTENT) - 1}/{len(self.CONTENT)}",
        )
        self.assertEqual(self._body(response), self.CONTENT[-10:])

    def test_suffix_longer_than_the_file_serves_everything(self) -> None:
        response = self._get("bytes=-5000")

        self.assertEqual(response.status_code, 206)
        self.assertEqual(
            response.headers["Content-Range"],
            f"bytes 0-{len(self.CONTENT) - 1}/{len(self.CONTENT)}",
        )
        self.assertEqual(self._body(response), self.CONTENT)

    def test_range_past_the_end_of_the_file_is_unsatisfiable(self) -> None:
        response = self._get("bytes=2000-")

        self.assertEqual(response.status_code, 416)
        self.assertEqual(response.headers["Content-Range"], f"bytes */{len(self.CONTENT)}")

    def test_unusable_range_headers_serve_the_whole_file(self) -> None:
        """Invalid or unsupported syntax is ignored (RFC 9110), not rejected."""
        for header in ("bytes=5-2", "bytes=abc", "bytes=0-1,4-5", "bytes=-", "bytes=-0"):
            with self.subTest(range=header):
                response = self._get(header)

                self.assertEqual(response.status_code, 200)
                self.assertEqual(self._body(response), self.CONTENT)

    def test_end_beyond_the_file_is_clamped(self) -> None:
        response = self._get("bytes=1000-99999")

        self.assertEqual(response.status_code, 206)
        self.assertEqual(
            response.headers["Content-Range"],
            f"bytes 1000-{len(self.CONTENT) - 1}/{len(self.CONTENT)}",
        )
        self.assertEqual(self._body(response), self.CONTENT[1000:])

    def test_if_modified_since_wins_over_range(self) -> None:
        """304 handling stays first, exactly as before Range support."""
        self.client.force_login(self.user)

        response = self.client.get(
            reverse("download_file", args=[self.node.pk]),
            HTTP_IF_MODIFIED_SINCE=http_date((timezone.now() + timedelta(days=1)).timestamp()),
            HTTP_RANGE="bytes=0-9",
        )

        self.assertEqual(response.status_code, 304)