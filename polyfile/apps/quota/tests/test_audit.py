"""Audit logging tests: every quota rejection leaves one structured record.

The audit channel answers "who, how much, which limit" (plan §17) so operators
can alert on denials without scraping user-facing error responses.
"""

from django.test import TestCase, override_settings

from polyfile.apps.accounts.factories import UserFactory
from polyfile.apps.quota import services
from polyfile.apps.quota.factories import QuotaPolicyFactory
from polyfile.core import exceptions

QUOTA_ON = override_settings(POLYFILE_QUOTA_ENABLED=True)
QUOTA_OFF = override_settings(POLYFILE_QUOTA_ENABLED=False)
AUDIT_LOGGER = "polyfile.apps.quota.audit"


@QUOTA_ON
class RejectionAuditTests(TestCase):
    """A rejection logs user, dimension, limit, used and requested exactly once."""

    def setUp(self) -> None:
        self.user = UserFactory()

    def test_node_rejection_is_audited(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=0)

        with (
            self.assertLogs(AUDIT_LOGGER, level="INFO") as captured,
            self.assertRaises(exceptions.QuotaExceeded),
        ):
            services.consume_nodes(self.user, 1)

        record = captured.records[0]
        self.assertEqual(record.getMessage().count("quota rejection:"), 1)
        self.assertEqual(record.args, (self.user.pk, "nodes", 0, 0, 1))

    def test_bytes_rejection_is_audited(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_bytes=10)

        with (
            self.assertLogs(AUDIT_LOGGER, level="INFO") as captured,
            self.assertRaises(exceptions.QuotaExceeded),
        ):
            services.consume_bytes(self.user, 11)

        record = captured.records[0]
        self.assertEqual(record.args, (self.user.pk, "bytes", 0, 10, 11))

    def test_file_size_rejection_is_audited(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_file_size=5)

        with (
            self.assertLogs(AUDIT_LOGGER, level="INFO") as captured,
            self.assertRaises(exceptions.FileTooLarge),
        ):
            services.check_file_size(self.user, 6)

        record = captured.records[0]
        self.assertEqual(record.args, (self.user.pk, "file_size", None, 5, 6))

    def test_concurrent_upload_rejection_is_audited(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_concurrent_uploads=0)

        with (
            self.assertLogs(AUDIT_LOGGER, level="INFO") as captured,
            self.assertRaises(exceptions.TooManyConcurrentUploads),
        ):
            services.check_concurrent_uploads(self.user)

        record = captured.records[0]
        self.assertEqual(record.args, (self.user.pk, "concurrent_uploads", 0, 0, 1))

    def test_active_shares_rejection_is_audited(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_active_shares=0)

        with (
            self.assertLogs(AUDIT_LOGGER, level="INFO") as captured,
            self.assertRaises(exceptions.QuotaExceeded),
        ):
            services.check_active_shares(self.user)

        record = captured.records[0]
        self.assertEqual(record.args, (self.user.pk, "active_shares", 0, 0, 1))

    def test_successful_consume_writes_no_audit_record(self) -> None:
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=1)

        with (
            self.assertRaises(AssertionError),
            # assertLogs fails when nothing is logged: no record, no noise.
            self.assertLogs(AUDIT_LOGGER, level="INFO"),
        ):
            services.consume_nodes(self.user, 1)


class DisabledQuotaAuditTests(TestCase):
    """With the feature flag off nothing is enforced, so nothing is audited."""

    @QUOTA_OFF
    def test_no_audit_record_when_disabled(self) -> None:
        user = UserFactory()
        QuotaPolicyFactory(name="p", is_default=True, max_nodes=0)

        with (
            self.assertRaises(AssertionError),
            self.assertLogs(AUDIT_LOGGER, level="INFO"),
        ):
            services.consume_nodes(user, 1)
