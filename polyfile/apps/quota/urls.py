from django.urls import path

from polyfile.apps.quota.api import QuotaApiView

urlpatterns = [
    path('v1/quota/', QuotaApiView.as_view(), name='quota'),
    path('v1/quota/<int:user_id>/', QuotaApiView.as_view(), name='quota_by_user'),
]
