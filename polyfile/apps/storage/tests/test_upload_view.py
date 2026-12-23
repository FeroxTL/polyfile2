"""Integration tests for the token-gated upload endpoint (replay fix).

The session is claimed via an atomic conditional UPDATE before any body is
streamed, so a parallel request carrying the same token cannot start a second
pass over the node (double quota charge, shared object writes).
"""

import re
from unittest.mock import patch

from django.http import HttpResponse
from django.test import TestCase
from django.urls import reverse

from polyfile.apps.storage.factories import FsNodeFileFactory, UserFactory
from polyfile.apps.storage.models import TempUpload


class UploadTokenGateTests(TestCase):
    def setUp(self) -> None:
        self.user = UserFactory()
        self.file = FsNodeFileFactory(name="report.txt", owner=self.user)

    def _post(self, temp_upload: TempUpload, body: bytes = b"content") -> HttpResponse:
        return self.client.post(
            reverse("upload_file", kwargs={"token": str(temp_upload.token)}),
            data=body,
            content_type="application/octet-stream",
        )

    def test_streaming_starts_only_after_the_session_is_claimed(self) -> None:
        """save_upload must see a PROCESSING row, not UPLOADING: the claim is
        what makes a raced second request impossible."""
        temp_upload = TempUpload.objects.create(fs_node=self.file)
        captured_status = []

        def _inspect_state(**_kwargs) -> None:
            captured_status.append(
                TempUpload.objects.get(pk=temp_upload.pk).status,
            )

        with patch(
            "polyfile.apps.storage.upload_service.save_upload",
            side_effect=_inspect_state,
        ):
            response = self._post(temp_upload)

        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(captured_status, [TempUpload.Status.PROCESSING])
        temp_upload.refresh_from_db()
        self.assertEqual(temp_upload.status, TempUpload.Status.COMPLETE)

    def test_concurrent_second_request_is_rejected_with_409(self) -> None:
        """Simulates an in-flight first request: the row is already PROCESSING,
        so a replay of the same token gets 409 and touches nothing else."""
        temp_upload = TempUpload.objects.create(fs_node=self.file)
        TempUpload.objects.filter(pk=temp_upload.pk).update(
            status=TempUpload.Status.PROCESSING,
        )

        response = self._post(temp_upload)

        self.assertEqual(response.status_code, 409, response.content)
        self.assertEqual(response.json()["error_id"], "UploadInProgressConflict")
        temp_upload.refresh_from_db()
        self.assertEqual(temp_upload.status, TempUpload.Status.PROCESSING)

    def test_failed_pass_releases_the_claim_for_retry(self) -> None:
        """A non-quota error mid-upload returns the session to UPLOADING so a
        client retry is not locked out (parity with the pre-gate behavior)."""
        temp_upload = TempUpload.objects.create(fs_node=self.file)

        with patch(
            "polyfile.apps.storage.upload_service.save_upload",
            side_effect=OSError("connection dropped mid-stream"),
        ):
            try:
                self._post(temp_upload)
            except OSError:
                pass  # the test client may re-raise; either way the claim must be released

        temp_upload.refresh_from_db()
        self.assertEqual(temp_upload.status, TempUpload.Status.UPLOADING)

    def test_first_upload_object_key_carries_a_unique_suffix(self) -> None:
        """Even a first upload writes under a suffixed key: two racing passes
        cannot share the physical object."""
        temp_upload = TempUpload.objects.create(fs_node=self.file)

        self._post(temp_upload)

        self.file.refresh_from_db()
        self.assertRegex(
            self.file.object_key,
            rf"{re.escape(str(self.file.pk))}-[0-9a-f]{{12}}-",
        )