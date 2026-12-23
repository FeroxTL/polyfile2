import json

from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase

from polyfile.core.exceptions import FsNodeExistsError, NotFound
from polyfile.core.http import (
    error_payload,
    json_error_response,
    vary_on_accept,
    wants_html,
)


class WantsHtmlTests(SimpleTestCase):
    def setUp(self) -> None:
        self.factory = RequestFactory()

    def test_browser_navigation_prefers_html(self) -> None:
        request = self.factory.get(
            "/",
            HTTP_ACCEPT="text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )

        self.assertTrue(wants_html(request))

    def test_json_accept_prefers_json(self) -> None:
        request = self.factory.get("/", HTTP_ACCEPT="application/json")

        self.assertFalse(wants_html(request))

    def test_wildcard_accept_defaults_to_json(self) -> None:
        request = self.factory.get("/", HTTP_ACCEPT="*/*")

        self.assertFalse(wants_html(request))

    def test_format_json_overrides_html_accept(self) -> None:
        request = self.factory.get(
            "/",
            {"format": "json"},
            HTTP_ACCEPT="text/html",
        )

        self.assertFalse(wants_html(request))

    def test_format_html_overrides_json_accept(self) -> None:
        request = self.factory.get(
            "/",
            {"format": "html"},
            HTTP_ACCEPT="application/json",
        )

        self.assertTrue(wants_html(request))

    def test_xhr_header_defaults_to_json(self) -> None:
        request = self.factory.get(
            "/",
            HTTP_ACCEPT="text/html",
            HTTP_X_REQUESTED_WITH="XMLHttpRequest",
        )

        self.assertFalse(wants_html(request))


class VaryOnAcceptTests(SimpleTestCase):
    def test_appends_accept_without_dropping_existing_values(self) -> None:
        response = HttpResponse()
        response["Vary"] = "Cookie"

        result = vary_on_accept(response)

        self.assertIs(result, response)
        self.assertIn("Accept", response["Vary"])
        self.assertIn("Cookie", response["Vary"])

    def test_does_not_duplicate_accept(self) -> None:
        response = HttpResponse()
        vary_on_accept(response)

        vary_on_accept(response)

        self.assertEqual(response["Vary"], "Accept")


class JsonErrorResponseTests(SimpleTestCase):
    def test_payload_merges_extra_and_legacy_detail_key(self) -> None:
        payload = error_payload(
            error_id="PreviewNotReady",
            description="Busy",
            detail="Wait",
            detail_key="message",
            extra={"retry_after": 2},
        )

        self.assertEqual(
            payload,
            {
                "error_id": "PreviewNotReady",
                "description": "Busy",
                "message": "Wait",
                "retry_after": 2,
            },
        )

    def test_exception_response_carries_status_detail_and_extra(self) -> None:
        exc = FsNodeExistsError(detail="taken", extra={"existing_node_id": "id"})

        response = json_error_response(exc)

        self.assertEqual(response.status_code, 409)
        self.assertEqual(
            json.loads(response.content),
            {
                "error_id": "FsNodeExistsError",
                "description": str(exc.description),
                "detail": "taken",
                "existing_node_id": "id",
            },
        )

    def test_detail_override_and_empty_detail_are_preserved(self) -> None:
        response = json_error_response(NotFound(), detail="", detail_key="message")

        payload = json.loads(response.content)
        self.assertEqual(response.status_code, 404)
        self.assertEqual(payload["message"], "")
        self.assertNotIn("detail", payload)
