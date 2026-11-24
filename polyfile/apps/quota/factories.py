import factory

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota.models import (
    QuotaGroup,
    QuotaMembership,
    QuotaPolicy,
    QuotaUsage,
    UserQuotaOverride,
)


class QuotaPolicyFactory(factory.django.DjangoModelFactory):
    """Quota policy factory."""

    name = factory.Sequence(lambda n: f"quota-policy-{n}")

    class Meta:
        model = QuotaPolicy
        django_get_or_create = ("name",)


class QuotaGroupFactory(factory.django.DjangoModelFactory):
    """Quota group factory."""

    name = factory.Sequence(lambda n: f"quota-group-{n}")
    policy = factory.SubFactory(QuotaPolicyFactory)

    class Meta:
        model = QuotaGroup
        django_get_or_create = ("name",)


class QuotaMembershipFactory(factory.django.DjangoModelFactory):
    """Quota group membership factory."""

    user = factory.SubFactory(UserFactory)
    group = factory.SubFactory(QuotaGroupFactory)

    class Meta:
        model = QuotaMembership


class UserQuotaOverrideFactory(factory.django.DjangoModelFactory):
    """Per-user quota override factory."""

    user = factory.SubFactory(UserFactory)
    policy = factory.SubFactory(QuotaPolicyFactory)

    class Meta:
        model = UserQuotaOverride


class QuotaUsageFactory(factory.django.DjangoModelFactory):
    """Quota usage counter factory."""

    user = factory.SubFactory(UserFactory)

    class Meta:
        model = QuotaUsage
