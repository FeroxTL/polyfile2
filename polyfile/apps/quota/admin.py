from django import forms
from django.contrib import admin, messages
from django.db.models import QuerySet
from django.http import HttpRequest
from django.utils.translation import gettext_lazy as _

from polyfile.apps.quota.models import (
    QuotaGroup,
    QuotaMembership,
    QuotaPolicy,
    QuotaUsage,
)
from polyfile.apps.quota.widgets import SizeInput


class QuotaPolicyForm(forms.ModelForm):
    """Size fields render with a unit picker; the stored value stays bytes."""

    class Meta:
        model = QuotaPolicy
        fields = "__all__"
        widgets = {
            "max_bytes": SizeInput(),
            "max_file_size": SizeInput(),
        }


class QuotaMembershipInline(admin.TabularInline):
    model = QuotaMembership
    extra = 0
    raw_id_fields = ("user",)


@admin.register(QuotaPolicy)
class QuotaPolicyAdmin(admin.ModelAdmin):
    form = QuotaPolicyForm
    list_display = (
        "name",
        "max_bytes",
        "max_nodes",
        "max_file_size",
        "max_active_shares",
        "max_concurrent_uploads",
        "is_default",
    )
    list_filter = ("is_default",)
    search_fields = ("name",)

    def save_model(self, request: HttpRequest, obj: QuotaPolicy, form: forms.ModelForm, change: bool) -> None:
        super().save_model(request, obj, form, change)
        # Warn, but do not block: a per-file limit above the total limit is
        # redundant, yet not an error (fixed decision 7 in plans/quotas.md).
        if (
            obj.max_bytes is not None
            and obj.max_file_size is not None
            and obj.max_file_size > obj.max_bytes
        ):
            messages.warning(
                request,
                _("Max file size is larger than the total storage limit, so the "
                  "per-file limit is never reached."),
            )


@admin.register(QuotaGroup)
class QuotaGroupAdmin(admin.ModelAdmin):
    list_display = ("name", "policy", "member_count")
    list_select_related = ("policy",)
    search_fields = ("name",)
    raw_id_fields = ("policy",)
    inlines = (QuotaMembershipInline,)

    @admin.display(description=_("Members"))
    def member_count(self, obj: QuotaGroup | None) -> int:
        return obj.memberships.count() if obj is not None else 0


@admin.register(QuotaUsage)
class QuotaUsageAdmin(admin.ModelAdmin):
    list_display = ("user", "used_bytes", "used_nodes", "reserved_bytes", "updated_at")
    search_fields = ("user__username",)
    raw_id_fields = ("user",)
    readonly_fields = ("used_bytes", "used_nodes", "reserved_bytes", "updated_at")
    actions = ("recalculate",)

    def has_add_permission(self, request: HttpRequest) -> bool:
        return False

    @admin.action(description=_("Recalculate usage counters"))
    def recalculate(self, request: HttpRequest, queryset: QuerySet) -> None:
        """Recompute counters from the actual FsNode rows."""
        from polyfile.apps.quota.services import recalculate_usage

        count = 0
        for user_id in queryset.values_list("user_id", flat=True):
            recalculate_usage(user_id)
            count += 1
        self.message_user(request, _("Recalculated %(count)d usage entries.") % {"count": count})
