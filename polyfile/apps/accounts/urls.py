from django.urls import path

from polyfile.apps.accounts.api import (
    MeBlockDetailApiView,
    MeBlocksApiView,
    MeSettingsApiView,
)
from polyfile.apps.accounts.views import CustomLoginView

urlpatterns = [
    path("accounts/login/", CustomLoginView.as_view(), name="accounts-login"),
    path("api/v1/me/settings/", MeSettingsApiView.as_view(), name="me_settings"),
    path("api/v1/me/blocks/", MeBlocksApiView.as_view(), name="me_blocks"),
    path(
        "api/v1/me/blocks/<uuid:block_id>/",
        MeBlockDetailApiView.as_view(),
        name="me_block_detail",
    ),
]
