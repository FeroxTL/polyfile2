from django.contrib import admin
from django.contrib.admin.apps import AdminConfig
from django.http.request import HttpRequest
from django.urls import reverse


class StatusAdminSite(admin.AdminSite):
    """Default admin site with a 'Server status' entry in the app list."""

    def get_app_list(self, request: HttpRequest, app_label: str | None = None) -> list[dict]:
        apps = super().get_app_list(request)
        if self.has_permission(request):
            url = reverse("status")
            # First row: an operator looking for the status page finds it
            # without scrolling past every registered model.
            apps.insert(0, {
                "name": "Server status",
                "app_label": "status",
                "app_url": url,
                "models": [{
                    "name": "Server status",
                    "object_name": "server_status",
                    "admin_url": url,
                    "add_url": None,
                    "view_only": True,  # read-only page: the sidebar says "View"
                }],
            })
        return apps


class StatusAdminConfig(AdminConfig):
    """Swaps the built-in admin site for StatusAdminSite (documented hook)."""

    default_site = "polyfile.apps.monitoring.sites.StatusAdminSite"
