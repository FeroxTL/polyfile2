from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from django.db.models import QuerySet
from django.http import HttpRequest
from django.utils.timezone import now
from django.utils.translation import gettext as _

from polyfile.apps.accounts.models import ApiKey, User, UserSettings
from polyfile.apps.quota.models import QuotaMembership, UserQuotaOverride


class UserSettingsInline(admin.StackedInline):
    """Per-user privacy settings (created lazily, at most one per user)."""

    model = UserSettings
    extra = 0
    max_num = 1
    verbose_name = _("Privacy settings")
    verbose_name_plural = _("Privacy settings")


class UserQuotaOverrideInline(admin.StackedInline):
    """Per-user quota policy override (fully replaces group/default)."""

    model = UserQuotaOverride
    extra = 0
    verbose_name = _("Quota override")
    verbose_name_plural = _("Quota overrides")


class UserQuotaMembershipInline(admin.StackedInline):
    """The user's quota group membership (a user belongs to at most one group)."""

    model = QuotaMembership
    extra = 0
    verbose_name = _("Quota group membership")
    verbose_name_plural = _("Quota group membership")
    raw_id_fields = ("group",)


@admin.register(User)
class StorageAdmin(UserAdmin):
    inlines = (UserSettingsInline, UserQuotaOverrideInline, UserQuotaMembershipInline)
    fieldsets = UserAdmin.fieldsets[:2] + (
            (_('Storage'), {'fields': ('storage_key',)}),
    ) + UserAdmin.fieldsets[2:]
    raw_id_fields = UserAdmin.raw_id_fields
    list_display = ('username', 'email', 'full_name', 'storage_key', 'is_staff')


@admin.register(ApiKey)
class ApiKeyAdmin(admin.ModelAdmin):
    list_display = (
        "name",
        "user",
        "prefix",
        "is_active",
        "created_at",
        "last_used_at",
        "expires_at",
        "revoked_at",
    )
    list_filter = ("revoked_at", "expires_at")
    search_fields = ("name", "=prefix", "user__username")
    raw_id_fields = ("user",)
    readonly_fields = (
        "id",
        "prefix",
        "key_hash",
        "created_at",
        "last_used_at",
    )
    date_hierarchy = "created_at"
    actions = ("revoke",)

    @admin.action(description="Revoke selected API keys")
    def revoke(self, request: HttpRequest, queryset: QuerySet) -> None:
        """Mark selected keys as revoked."""
        updated = queryset.filter(revoked_at__isnull=True).update(
            revoked_at=now(),
        )
        self.message_user(request, f"Revoked {updated} API key(s).")
