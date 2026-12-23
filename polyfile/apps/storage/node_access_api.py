import json
import uuid

import marshmallow
from django import http
from marshmallow import Schema, fields, validate, validates_schema

from polyfile.apps.accounts.models import User
from polyfile.apps.storage import node_access
from polyfile.apps.storage.models import NodeAccessGrant
from polyfile.core import exceptions
from polyfile.core.api import BaseApiView


class NodeAccessGrantCreateRequestSchema(Schema):
    """Create or reactivate one personal grant."""

    user_id = fields.Int(required=False, allow_none=True)
    username = fields.Str(required=False, allow_none=True)
    role = fields.Str(
        load_default=NodeAccessGrant.Role.VIEWER,
        validate=validate.OneOf([member.value for member in NodeAccessGrant.Role]),
    )

    @validates_schema
    def validate_recipient(self, data: dict, **kwargs) -> None:
        recipients = (data.get("user_id"), data.get("username"))
        if sum(value is not None for value in recipients) != 1:
            raise marshmallow.ValidationError(
                "Provide exactly one of user_id or username.",
            )


class NodeAccessGrantDetailRequestSchema(Schema):
    """Partial updates of an explicit grant."""

    role = fields.Str(
        required=False,
        validate=validate.OneOf([member.value for member in NodeAccessGrant.Role]),
    )


class NodeAccessGrantByNodeApiView(BaseApiView):
    """CRUD for explicit grants on one node."""

    serializer_class = NodeAccessGrantCreateRequestSchema

    @staticmethod
    def get(request: http.HttpRequest, node_id: uuid.UUID) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        grants = node_access.get_active_node_grants(request.user, node_id)
        return http.JsonResponse({
            "items": [node_access.grant_payload(grant) for grant in grants],
        })

    @staticmethod
    def delete(
        request: http.HttpRequest,
        node_id: uuid.UUID,
        grant_id: uuid.UUID | None = None,
    ) -> http.HttpResponse:
        """Delete one grant, or revoke sharing for every recipient of the node.

        The collection form (no ``grant_id``) is owner-only: accepted grants
        are revoked (their aliases are removed) and pending offers are
        cancelled, while historical declined/left records stay.
        """
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        if grant_id is None:
            grants = list(
                NodeAccessGrant.objects.filter(
                    node_id=node_id, node__owner=request.user,
                )
            )
            removed = 0
            for grant in grants:
                if grant.state == NodeAccessGrant.State.ACCEPTED and grant.revoked_at is None:
                    node_access.revoke_grant(grant)
                    removed += 1
                elif grant.state == NodeAccessGrant.State.PENDING:
                    grant.delete()
                    removed += 1
            return http.JsonResponse({"removed": removed})

        grant = NodeAccessGrant.objects.filter(pk=grant_id, node_id=node_id, node__owner=request.user).first()
        if grant is None:
            raise exceptions.NotFound("Access grant not found")
        if grant.state == NodeAccessGrant.State.ACCEPTED:
            node_access.revoke_grant(grant)
        else:
            grant.delete()
        return http.HttpResponse(status=204)

    @classmethod
    def post(cls, request: http.HttpRequest, node_id: uuid.UUID) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        try:
            params = cls.load_params(request)
        except marshmallow.ValidationError as exc:
            raise exceptions.FieldValidationError(detail=exc.messages)

        user_id = params.get("user_id")
        username = params.get("username")
        if username is not None:
            recipient = User.objects.filter(username=username, is_active=True).first()
            if recipient is None:
                raise exceptions.FieldValidationError(
                    detail={"username": ["No active user with this username."]},
                )
            user_id = recipient.pk

        grant = node_access.create_or_activate_grant(
            request.user,
            node_id,
            user_id=user_id,
            role=params["role"],
        )
        return cls.json_response(node_access.grant_payload(grant), status=201)

    @staticmethod
    def patch(request: http.HttpRequest, node_id: uuid.UUID, grant_id: uuid.UUID) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        grant = NodeAccessGrant.objects.filter(pk=grant_id, node_id=node_id, node__owner=request.user).first()
        if grant is None:
            raise exceptions.NotFound("Access grant not found")
        can_edit = (
            grant.state == NodeAccessGrant.State.PENDING
            or (
                grant.state == NodeAccessGrant.State.ACCEPTED
                and grant.revoked_at is None
            )
        )
        if not can_edit:
            raise exceptions.BadRequest(
                detail="Only a pending or accepted grant can be changed",
            )

        try:
            params = json.loads(request.body)
        except json.JSONDecodeError:
            raise exceptions.BadRequest(detail="Invalid JSON body")

        try:
            params = NodeAccessGrantDetailRequestSchema().load(params)
        except marshmallow.ValidationError as exc:
            raise exceptions.FieldValidationError(detail=exc.messages)

        if "role" in params and params["role"] != grant.role:
            grant.role = params["role"]
        grant.revoked_at = None
        grant.save(update_fields=("role", "revoked_at", "updated_at"))
        return http.JsonResponse(node_access.grant_payload(grant))



class NodeAccessGrantsListApiView(BaseApiView):
    """Incoming and outgoing grants with status filtering."""

    DEFAULT_STATUSES = ("pending", "accepted")
    ALLOWED_STATUSES = (
        "pending",
        "accepted",
        "declined",
        "left",
        "revoked",
        "expired",
        "unavailable",
        "all",
    )

    @classmethod
    def get(cls, request: http.HttpRequest) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        direction = request.GET.get("direction", "incoming")
        if direction not in ("incoming", "outgoing"):
            raise exceptions.BadRequest(detail="direction must be incoming or outgoing")

        status_param = request.GET.get("status")
        if not status_param and direction == "outgoing":
            statuses = cls.ALLOWED_STATUSES[:-1]
        else:
            statuses = cls.DEFAULT_STATUSES if not status_param else tuple(
                value for value in status_param.split(",") if value
            )
        unknown = [value for value in statuses if value not in cls.ALLOWED_STATUSES]
        if unknown:
            raise exceptions.BadRequest(
                detail=f"Unknown status: {', '.join(unknown)}",
            )
        if "all" in statuses:
            statuses = cls.ALLOWED_STATUSES[:-1]

        grants = cls._collect(request.user, direction, statuses)
        return http.JsonResponse({
            "items": [node_access.grant_payload(grant) for grant in grants],
        })

    @classmethod
    def _collect(cls, actor: User, direction: str, statuses: tuple[str, ...]) -> list[NodeAccessGrant]:
        if direction == "outgoing":
            items = list(node_access.get_outgoing_grants(actor))
        else:
            items = []
            for status in ("pending", "accepted"):
                if status not in statuses:
                    continue
                if status == "pending":
                    items.extend(node_access.get_incoming_offers(actor))
                else:
                    items.extend(node_access.get_incoming_grants(actor))
            for state in (
                NodeAccessGrant.State.DECLINED,
                NodeAccessGrant.State.LEFT,
            ):
                if state.value in statuses:
                    items.extend(
                        NodeAccessGrant.objects.filter(user=actor, state=state)
                        .select_related("node", "node__owner", "user")
                        .order_by("-updated_at")
                    )

        filtered = [
            grant for grant in items
            if node_access.grant_status(grant) in statuses
        ]
        return sorted(filtered, key=lambda grant: grant.updated_at, reverse=True)


class NodeAccessGrantActionApiView(BaseApiView):
    """Recipient actions on one grant."""

    ACTIONS = {
        "accept": node_access.accept_grant,
        "decline": node_access.decline_grant,
        "leave": node_access.leave_grant,
    }

    @classmethod
    def post(
        cls,
        request: http.HttpRequest,
        grant_id: uuid.UUID,
        action: str,
    ) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        handler = cls.ACTIONS.get(action)
        if handler is None:
            raise exceptions.NotFound("Unknown access grant action")
        grant = handler(request.user, grant_id)
        return http.JsonResponse(node_access.grant_payload(grant))


class NodeAccessGrantsIncomingApiView(BaseApiView):
    """Backward-compatible accepted-only inbox.

    The unified ``/api/v1/access-grants/`` endpoint exposes pending offers and
    historical states; this alias keeps the old UI listing only usable folders.
    """

    @staticmethod
    def get(request: http.HttpRequest) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        grants = node_access.get_incoming_grants(request.user)
        return http.JsonResponse({
            "items": [node_access.grant_payload(grant) for grant in grants],
        })


class NodeAccessGrantsOutgoingApiView(BaseApiView):
    @staticmethod
    def get(request: http.HttpRequest) -> http.HttpResponse:
        assert request.user.is_authenticated
        node_access.ensure_sharing_enabled()
        grants = node_access.get_outgoing_grants(request.user)
        return http.JsonResponse({"items": [node_access.grant_payload(grant) for grant in grants]})


