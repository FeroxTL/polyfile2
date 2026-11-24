"""Quota policies, groups, per-user overrides and usage counters.

A quota policy is a complete set of limits. Exactly one policy resolves per
user (override, then group, then the default policy); a missing ``is_default``
policy means "unlimited". Usage is a denormalized per-user counter maintained
by :mod:`polyfile.apps.quota.services` and reconciled by the
``recalculate_quota_usage`` management command.
"""

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q
from django.utils.translation import gettext_lazy as _
from django_hint import StandardModelType


class QuotaPolicy(models.Model, StandardModelType["QuotaPolicy"]):
    """A complete set of per-user limits. ``None`` means unlimited."""

    name = models.CharField(max_length=64, unique=True)
    max_bytes = models.BigIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text=_("Total storage allowed per user, in bytes. Empty means unlimited."),
    )
    max_nodes = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text=_("Total number of nodes (files, directories, trash, retained "
                    "scaffolding). Empty means unlimited."),
    )
    max_file_size = models.BigIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(0)],
        help_text=_("Maximum size of a single uploaded file, in bytes. Empty means unlimited."),
    )
    max_active_shares = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text=_("Maximum number of active public links. Empty means unlimited."),
    )
    max_concurrent_uploads = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text=_("Maximum number of simultaneous upload sessions. Empty means unlimited."),
    )
    is_default = models.BooleanField(
        default=False,
        help_text=_("Apply this policy to users without an override or a group membership."),
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = _("Quota policy")
        verbose_name_plural = _("Quota policies")
        constraints = [
            # Only one default policy at a time (partial unique index).
            models.UniqueConstraint(
                fields=["is_default"],
                condition=Q(is_default=True),
                name="uniq_default_quota_policy",
            ),
        ]

    def __str__(self) -> str:
        return self.name

    def get_limits(self) -> dict[str, int | None]:
        """Return the limit map keyed by API dimension names."""
        return {
            "bytes": self.max_bytes,
            "nodes": self.max_nodes,
            "file_size": self.max_file_size,
            "active_shares": self.max_active_shares,
            "concurrent_uploads": self.max_concurrent_uploads,
        }


class QuotaGroup(models.Model, StandardModelType["QuotaGroup"]):
    """A group applies its policy to every member individually (template)."""

    name = models.CharField(max_length=64, unique=True)
    policy = models.ForeignKey(
        QuotaPolicy,
        on_delete=models.PROTECT,
        related_name="groups",
    )

    class Meta:
        verbose_name = _("Quota group")
        verbose_name_plural = _("Quota groups")

    def __str__(self) -> str:
        return self.name


class QuotaMembership(models.Model, StandardModelType["QuotaMembership"]):
    """Group membership: a user belongs to at most one quota group."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="quota_membership",
    )
    group = models.ForeignKey(
        QuotaGroup,
        on_delete=models.PROTECT,
        related_name="memberships",
    )

    class Meta:
        verbose_name = _("Quota group membership")
        verbose_name_plural = _("Quota group memberships")

    def __str__(self) -> str:
        return f"{self.user} -> {self.group}"


class UserQuotaOverride(models.Model, StandardModelType["UserQuotaOverride"]):
    """A per-user policy override that fully replaces the group/default policy."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="quota_override",
    )
    policy = models.ForeignKey(
        QuotaPolicy,
        on_delete=models.PROTECT,
        related_name="user_overrides",
    )

    class Meta:
        verbose_name = _("User quota override")
        verbose_name_plural = _("User quota overrides")

    def __str__(self) -> str:
        return f"{self.user} -> {self.policy}"


class QuotaUsage(models.Model, StandardModelType["QuotaUsage"]):
    """Denormalized per-user usage counters (O(1) reads, atomic updates)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="quota_usage",
    )
    used_bytes = models.BigIntegerField(default=0)
    used_nodes = models.PositiveBigIntegerField(default=0)
    reserved_bytes = models.BigIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = _("Quota usage")
        verbose_name_plural = _("Quota usage")

    def __str__(self) -> str:
        return f"{self.user}: {self.used_bytes} bytes, {self.used_nodes} nodes"
