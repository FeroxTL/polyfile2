from django import http
from django.contrib.auth import get_user_model
from django_hint import RequestType

from polyfile.apps.accounts.models import User
from polyfile.apps.quota import services
from polyfile.core import exceptions
from polyfile.core.rest.generics import BaseApiView

UserModel = get_user_model()


class QuotaApiView(BaseApiView):
    """Return the quota status: own quota, or any user's for staff."""

    @staticmethod
    def get(request: RequestType, user_id: int | None = None) -> http.HttpResponse:
        assert request.user.is_authenticated and isinstance(request.user, User)

        target: User = request.user
        if user_id is not None:
            if not request.user.is_staff:
                raise exceptions.PermissionDenied(detail="Only staff can view other users' quotas.")
            try:
                target = UserModel.objects.get(pk=user_id)
            except UserModel.DoesNotExist:
                raise exceptions.NotFound("User not found.")

        return http.JsonResponse(data=services.build_quota_payload(target))
