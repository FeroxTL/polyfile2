"""Marshmallow schemas for user settings."""

from marshmallow import Schema, fields, validate

from polyfile.apps.accounts.models import UserSettings


class PrivacySettingsSchema(Schema):
    """Schema for privacy settings (used for both request and response)."""
    who_can_share = fields.Str(
        required=True,
        validate=validate.OneOf(UserSettings.WhoCanShare.values),
    )


class AppearanceSettingsSchema(Schema):
    """Schema for appearance settings (used for both request and response)."""
    color_mode = fields.Str(
        required=True,
        validate=validate.OneOf(UserSettings.ColorMode.values),
    )



