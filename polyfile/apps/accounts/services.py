"""Services for user settings management."""

from django.db import transaction

from polyfile.apps.accounts.models import User, UserSettings


def update_user_settings(user: User, **validated_data) -> UserSettings:
    """Update user's settings.
    
    Accepts validated data as keyword arguments. Returns the updated model object,
    serialization is handled by the view layer using appropriate schema.
    """
    with transaction.atomic():
        settings_obj, _created = UserSettings.objects.get_or_create(user=user)

        # Update all provided fields
        update_fields = set(validated_data.keys())
        for field, value in validated_data.items():
            setattr(settings_obj, field, value)

        settings_obj.save(update_fields=list(update_fields) + ["updated_at"])
    
    return settings_obj
