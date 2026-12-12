from django.urls import path

from polyfile.apps.accounts.api import (
    AppearanceSettingsApiView,
    MeBlockDetailApiView,
    MeBlocksApiView,
    PrivacySettingsApiView,
)
from polyfile.apps.accounts.views import CustomLoginView

urlpatterns = [
    path("accounts/login/", CustomLoginView.as_view(), name="accounts-login"),
    path(
        "api/v1/me/settings/privacy/",
        PrivacySettingsApiView.as_view(),
        name="me_settings_privacy",
    ),
    path(
        "api/v1/me/settings/appearance/",
        AppearanceSettingsApiView.as_view(),
        name="me_settings_appearance",
    ),
    path("api/v1/me/blocks/", MeBlocksApiView.as_view(), name="me_blocks"),
    path(
        "api/v1/me/blocks/<uuid:block_id>/",
        MeBlockDetailApiView.as_view(),
        name="me_block_detail",
    ),
]
