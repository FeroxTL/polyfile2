"""Template tags for theme/color mode support."""

from django import template
from django.template.context import Context
from django_hint import RequestType

from polyfile.apps.accounts.models import UserSettings

register = template.Library()


@register.simple_tag(takes_context=True)
def get_user_color_mode(context: Context) -> str:
    """Get the current user's color mode preference.

    Usage: {% load theme_tags %}{% get_user_color_mode as user_color_mode %}

    Returns 'auto', 'light', or 'dark' based on UserSettings.color_mode.
    Falls back to 'auto' for anonymous users or when settings not found.
    """
    request: RequestType | None = context.get("request")

    if not request:
        return "auto"

    user = request.user

    if not user.is_authenticated:
        return "auto"

    settings_obj = UserSettings.objects.filter(user=user).only("color_mode").first()
    return settings_obj.color_mode if settings_obj else "auto"
