import json

from django import http
from django.conf import settings
from django.contrib.auth.mixins import LoginRequiredMixin
from django.utils.decorators import method_decorator
from django.views import View
from django.views.decorators.csrf import csrf_exempt
from django_hint import RequestType
from marshmallow import Schema, ValidationError

from polyfile.core.exceptions import (
    BadRequest,
    FieldValidationError,
    HttpException,
    Unauthorized,
)
from polyfile.core.http import json_error_response, wants_html


class AnonymousApiView(View):
    """Base view for anonymous users."""

    @method_decorator(csrf_exempt)
    def dispatch(self, *args, **kwargs) -> http.HttpResponseBase:
        """Handles HttpException and returns appropriate http.JsonResponse."""
        try:
            return super().dispatch(*args, **kwargs)
        except ValidationError as e:
            return json_error_response(
                FieldValidationError(),
                detail=e.normalized_messages(),
            )
        except HttpException as e:
            return json_error_response(e)


# CSRF is enforced by CsrfViewMiddleware for session-authenticated requests;
# browser clients must present the token via the X-CSRFToken header.
class BaseApiView(LoginRequiredMixin, AnonymousApiView):
    """Base view for all api views.

    Subclasses set ``serializer_class`` (a Marshmallow schema used for the
    request body)."""

    serializer_class: type[Schema]

    @classmethod
    def load_params(cls, request: RequestType, partial: bool = False) -> dict:
        """
        Load and validate the JSON request body with ``serializer_class``.

        :raises BadRequest: On malformed JSON.
        :raises FieldValidationError: On invalid fields.
        """
        try:
            body = json.loads(request.body) if request.body.strip() else {}
        except json.JSONDecodeError:
            raise BadRequest("Invalid JSON body")

        try:
            return cls.serializer_class().load(body, partial=partial)
        except ValidationError as e:
            raise FieldValidationError(detail=e.messages)

    @staticmethod
    def json_response(data: dict, status: int = 200) -> http.JsonResponse:
        """Build a JSON response with an explicit Content-Type."""
        return http.JsonResponse(data, status=status)

    def handle_no_permission(self) -> http.HttpResponse:
        if wants_html(self.request):
            return http.HttpResponseRedirect(settings.LOGIN_URL)

        return json_error_response(Unauthorized())


class CreateApiView(BaseApiView):
    """Base view for endpoints that create a resource from a JSON body.

    Subclasses implement :meth:`create`, which returns the
    JSON-serializable response payload. ``POST`` is handled by default and
    wraps :meth:`create` into :meth:`BaseApiView.json_response`.
    """

    @classmethod
    def create(cls, request: RequestType) -> dict:
        """Create the resource and return the JSON-serializable payload."""
        raise NotImplementedError

    @classmethod
    def post(cls, request: RequestType) -> http.HttpResponse:
        """Handle POST by creating the resource and wrapping it in JSON."""
        return cls.json_response(cls.create(request))
