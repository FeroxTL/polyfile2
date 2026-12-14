from datetime import timedelta

from django.test import SimpleTestCase

from polyfile.core.utils import parse_duration, parse_size, read_storage_backends


class ParseDurationTests(SimpleTestCase):
    def test_parses_supported_units(self) -> None:
        self.assertEqual(parse_duration("30s"), timedelta(seconds=30))
        self.assertEqual(parse_duration("15m"), timedelta(minutes=15))
        self.assertEqual(parse_duration("24h"), timedelta(hours=24))
        self.assertEqual(parse_duration("7d"), timedelta(days=7))

    def test_parses_fractional_values_and_normalizes_input(self) -> None:
        self.assertEqual(parse_duration(" 1.5h "), timedelta(minutes=90))

    def test_rejects_invalid_values(self) -> None:
        for value in ("", "24", "h", "24x", "abc"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_duration(value)


class ParseSizeTests(SimpleTestCase):
    def test_parses_binary_units(self) -> None:
        self.assertEqual(parse_size("512B"), 512)
        self.assertEqual(parse_size("10KB"), 10 * 1024)
        self.assertEqual(parse_size("10MB"), 10 * 1024 ** 2)
        self.assertEqual(parse_size("10GB"), 10 * 1024 ** 3)
        self.assertEqual(parse_size("1TiB"), 1024 ** 4)

    def test_parses_fractional_values_and_normalizes_input(self) -> None:
        self.assertEqual(parse_size(" 1.5 MB "), int(1.5 * 1024 ** 2))

    def test_parses_bare_values_as_bytes(self) -> None:
        self.assertEqual(parse_size("15"), 15)
        self.assertEqual(parse_size(15), 15)

    def test_rejects_invalid_values(self) -> None:
        for value in ("", "GB", "10XB", "-1GB", "nanGB", "infGB", -1):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_size(value)


class ReadStorageBackendsTests(SimpleTestCase):
    def test_builds_nested_dict_from_prefixed_variables(self) -> None:
        environ = {
            "DATABASE_URL": "sqlite:///db.sqlite3",
            "STORAGE_BACKENDS__local__BACKEND": "a.B",
            "STORAGE_BACKENDS__local__OPTIONS__location": "/mnt/storage",
            "STORAGE_BACKENDS__local__OPTIONS__upload_to": "%Y/%m/%d/",
            "STORAGE_BACKENDS__s3__BACKEND": "c.D",
        }

        self.assertEqual(
            read_storage_backends(environ),
            {
                "local": {
                    "BACKEND": "a.B",
                    "OPTIONS": {"location": "/mnt/storage", "upload_to": "%Y/%m/%d/"},
                },
                "s3": {"BACKEND": "c.D"},
            },
        )

    def test_ignores_segment_case(self) -> None:
        # Windows reports every variable name uppercased.
        unix_style = {
            "STORAGE_BACKENDS__local__BACKEND": "a.B",
            "STORAGE_BACKENDS__local__OPTIONS__location": "/mnt/storage",
        }
        windows_style = {key.upper(): value for key, value in unix_style.items()}

        self.assertEqual(read_storage_backends(windows_style), read_storage_backends(unix_style))

    def test_returns_empty_dict_when_nothing_is_configured(self) -> None:
        self.assertEqual(read_storage_backends({"DATABASE_URL": "x"}), {})

    def test_keeps_empty_option_value(self) -> None:
        environ = {
            "STORAGE_BACKENDS__local__BACKEND": "a.B",
            "STORAGE_BACKENDS__local__OPTIONS__upload_to": "",
        }

        self.assertEqual(
            read_storage_backends(environ),
            {"local": {"BACKEND": "a.B", "OPTIONS": {"upload_to": ""}}},
        )

    def test_rejects_invalid_variable_names(self) -> None:
        for var in (
            "STORAGE_BACKENDS",
            "STORAGE_BACKENDS__local",
            "STORAGE_BACKENDS__local__OPTS__location",
            "STORAGE_BACKENDS__local__BACKEND__extra",
            "STORAGE_BACKENDS__local__OPTIONS__nested__key",
            "STORAGE_BACKENDS__local__OPTIONS",
            "STORAGE_BACKENDS____BACKEND",
        ):
            with self.subTest(var=var), self.assertRaises(ValueError):
                read_storage_backends({var: "x"})

    def test_requires_backend(self) -> None:
        with self.assertRaises(ValueError):
            read_storage_backends({"STORAGE_BACKENDS__local__OPTIONS__location": "/mnt/storage"})
