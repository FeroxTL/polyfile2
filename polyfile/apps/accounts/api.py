import uuid

from django import http
from django.db import transaction
from django_hint import RequestType
from marshmallow import Schema, fields, validate

from polyfile.apps.accounts.models import User, UserBlock, UserSettings
from polyfile.apps.accounts.schemas import (
    AppearanceSettingsSchema,
    PrivacySettingsSchema,
)
from polyfile.apps.accounts.services import update_user_settings
from polyfile.core import exceptions
from polyfile.core.rest.generics import BaseApiView


class UserBlockRequestSchema(Schema):
    username = fields.Str(
        required=True,
        validate=validate.Length(
            min=1, max=User._meta.get_field("username").max_length
        ),
    )


def block_payload(block: UserBlock) -> dict[str, str]:
    return {
        "id": str(block.pk),
        "username": block.blocked.username,
        "created_at": block.created_at.isoformat(),
    }


class UserSettingsApiView(BaseApiView):
    """Base class for reading and updating user settings.

    Supports multiple fields per settings category. Subclasses define:
    - ``serializer_class``: schema used for validation and serialization
    """

    @classmethod
    def get(cls, request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        settings_obj, _created = UserSettings.objects.get_or_create(user=request.user)
        return http.JsonResponse(cls.serializer_class().dump(settings_obj))

    @classmethod
    def patch(cls, request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        validated_data = cls.load_params(request, partial=True)

        # An empty PATCH is ambiguous: "change nothing" or a client bug that
        # never sent the body. Reject it instead of silently writing nothing.
        if not validated_data:
            raise exceptions.BadRequest(
                detail="Request body must contain at least one field to update."
            )

        # Validation already happened in load_params, pass entire dict to service
        settings_obj = update_user_settings(request.user, **validated_data)
        return http.JsonResponse(cls.serializer_class().dump(settings_obj))


class PrivacySettingsApiView(UserSettingsApiView):
    """Read and update current user's privacy settings."""

    serializer_class = PrivacySettingsSchema


class AppearanceSettingsApiView(UserSettingsApiView):
    """Read and update current user's appearance settings."""

    serializer_class = AppearanceSettingsSchema


class MeBlocksApiView(BaseApiView):
    """List and create the current user's blocks."""

    serializer_class = UserBlockRequestSchema

    @staticmethod
    def get(request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        blocks = UserBlock.objects.filter(owner=request.user).select_related("blocked")
        return http.JsonResponse({"items": [block_payload(block) for block in blocks]})

    @classmethod
    def post(cls, request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        params = cls.load_params(request)
        blocked = User.objects.filter(
            username=params["username"], is_active=True
        ).first()
        if blocked is None:
            raise exceptions.FieldValidationError(
                detail={"username": ["No active user with this username."]},
            )
        if blocked.pk == request.user.pk:
            raise exceptions.FieldValidationError(
                detail={"username": ["You cannot block yourself."]},
            )

        # The block row and the teardown commit together: a half-applied block
        # would keep the old grants alive, and ``get_or_create`` would skip the
        # teardown on every retry.
        with transaction.atomic():
            block, created = UserBlock.objects.get_or_create(
                owner=request.user,
                blocked=blocked,
            )
            if created:
                # Safe to import here to avoid an accounts -> storage import at
                # module load.
                from polyfile.apps.storage.node_access import apply_block_effects

                apply_block_effects(request.user, blocked)
        return http.JsonResponse(block_payload(block), status=201 if created else 200)


class MeBlockDetailApiView(BaseApiView):
    """Remove one of the current user's blocks."""

    @staticmethod
    def delete(request: RequestType, block_id: uuid.UUID) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        block = UserBlock.objects.filter(pk=block_id, owner=request.user).first()
        if block is None:
            raise exceptions.NotFound("Block not found")
        block.delete()
        return http.HttpResponse(status=204)
