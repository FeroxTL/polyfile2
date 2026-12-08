import uuid

from django import http
from django.db import transaction
from django_hint import RequestType
from marshmallow import Schema, fields, validate

from polyfile.apps.accounts.models import User, UserBlock, UserSettings
from polyfile.core import exceptions
from polyfile.core.rest.generics import BaseApiView


class UserSettingsRequestSchema(Schema):
    who_can_share = fields.Str(
        required=True,
        validate=validate.OneOf(UserSettings.WhoCanShare.values),
    )


class UserBlockRequestSchema(Schema):
    username = fields.Str(
        required=True,
        validate=validate.Length(min=1, max=User._meta.get_field("username").max_length),
    )


def settings_payload(user_settings: UserSettings) -> dict[str, str]:
    return {"who_can_share": user_settings.who_can_share}


def block_payload(block: UserBlock) -> dict[str, str]:
    return {
        "id": str(block.pk),
        "username": block.blocked.username,
        "created_at": block.created_at.isoformat(),
    }


class MeSettingsApiView(BaseApiView):
    """Read and update the current user's privacy settings."""

    serializer_class = UserSettingsRequestSchema

    @staticmethod
    def get(request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        user_settings, _created = UserSettings.objects.get_or_create(user=request.user)
        return http.JsonResponse(settings_payload(user_settings))

    @classmethod
    def patch(cls, request: RequestType) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)
        params = cls.load_params(request)
        user_settings, _created = UserSettings.objects.get_or_create(user=request.user)
        user_settings.who_can_share = params["who_can_share"]
        user_settings.save(update_fields=("who_can_share", "updated_at"))
        return http.JsonResponse(settings_payload(user_settings))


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
        blocked = User.objects.filter(username=params["username"], is_active=True).first()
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
