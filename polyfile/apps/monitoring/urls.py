from django.urls import path

from polyfile.apps.monitoring.views import server_status_view

urlpatterns = [
    # The whole page lives at /admin/status/, so this pattern is empty.
    path("", server_status_view, name="status"),
]