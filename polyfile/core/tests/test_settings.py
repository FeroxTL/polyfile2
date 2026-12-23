import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from django.test import SimpleTestCase

PROJECT_ROOT = Path(__file__).resolve().parents[3]


class RuntimeDataDirTests(SimpleTestCase):
    def test_settings_use_polyfile_data_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            env = os.environ.copy()
            env["POLYFILE_DATA_DIR"] = tmp_dir
            env["DJANGO_SETTINGS_MODULE"] = "polyfile.core.settings"
            env["PYTHONPATH"] = os.pathsep.join(
                filter(None, [str(PROJECT_ROOT), env.get("PYTHONPATH", "")])
            )
            env.pop("DATABASE_URL", None)
            # Settings require SECRET_KEY when DEBUG=False (see SecretKeyGuardTests).
            env["SECRET_KEY"] = "subprocess-test-secret"

            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    (
                        "import json; "
                        "from django.conf import settings; "
                        "print(json.dumps({"
                        "'data_dir': str(settings.DATA_DIR), "
                        "'database': settings.DATABASES['default']['NAME'], "
                        "'static_root': str(settings.STATIC_ROOT), "
                        "'media_root': str(settings.MEDIA_ROOT), "
                        "'archive_root': str(settings.ARCHIVE_ROOT), "
                        "'archive_max_size': settings.DIRECTORY_ARCHIVE_MAX_SIZE, "
                        "}))"
                    ),
                ],
                cwd=tmp_dir,
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )

            paths = json.loads(result.stdout)
            expected = Path(tmp_dir).resolve()

            self.assertEqual(Path(paths["data_dir"]), expected)
            self.assertEqual(Path(paths["database"]), expected / "db.sqlite3")
            self.assertEqual(Path(paths["static_root"]), expected / "static")
            self.assertEqual(Path(paths["media_root"]), expected / "media")
            self.assertEqual(Path(paths["archive_root"]), expected / "archives")
            self.assertEqual(paths["archive_max_size"], 10 * 1024 ** 3)
            self.assertTrue((expected / "archives").is_dir())

    def test_settings_default_to_local_directory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            env = os.environ.copy()
            env.pop("POLYFILE_DATA_DIR", None)
            env.pop("DATABASE_URL", None)
            # Settings require SECRET_KEY when DEBUG=False (see SecretKeyGuardTests).
            env["SECRET_KEY"] = "subprocess-test-secret"
            env["DJANGO_SETTINGS_MODULE"] = "polyfile.core.settings"
            env["PYTHONPATH"] = os.pathsep.join(
                filter(None, [str(PROJECT_ROOT), env.get("PYTHONPATH", "")])
            )

            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    (
                        "import json; "
                        "from django.conf import settings; "
                        "print(json.dumps({"
                        "'data_dir': str(settings.DATA_DIR), "
                        "'database': settings.DATABASES['default']['NAME'], "
                        "'static_root': str(settings.STATIC_ROOT), "
                        "'media_root': str(settings.MEDIA_ROOT), "
                        "'archive_root': str(settings.ARCHIVE_ROOT), "
                        "'archive_max_size': settings.DIRECTORY_ARCHIVE_MAX_SIZE, "
                        "}))"
                    ),
                ],
                cwd=tmp_dir,
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )

            paths = json.loads(result.stdout)
            expected = Path(tmp_dir).resolve() / "local"

            self.assertEqual(Path(paths["data_dir"]), expected)
            self.assertEqual(Path(paths["database"]), expected / "db.sqlite3")
            self.assertEqual(Path(paths["static_root"]), expected / "static")
            self.assertEqual(Path(paths["media_root"]), expected / "media")
            self.assertEqual(Path(paths["archive_root"]), expected / "archives")
            self.assertEqual(paths["archive_max_size"], 10 * 1024 ** 3)
            self.assertTrue(expected.is_dir())
            self.assertTrue((expected / "archives").is_dir())


class EnvFileEncodingTests(SimpleTestCase):
    """A .env written by a Windows editor starts with a UTF-8 BOM."""

    def test_env_file_with_bom_is_loaded(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            env_file = Path(tmp_dir) / ".env"
            env_file.write_bytes("\ufeffARCHIVE_ACCEL_PREFIX=/bom-test/\n".encode())
            env = os.environ.copy()
            for key in ("ARCHIVE_ACCEL_PREFIX", "POLYFILE_DATA_DIR", "DATABASE_URL"):
                env.pop(key, None)
            env.update(
                {
                    "POLYFILE_ENV_FILE": str(env_file),
                    "SECRET_KEY": "subprocess-test-secret",
                    "DJANGO_SETTINGS_MODULE": "polyfile.core.settings",
                    "PYTHONPATH": os.pathsep.join(
                        filter(None, [str(PROJECT_ROOT), env.get("PYTHONPATH", "")])
                    ),
                }
            )

            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "from django.conf import settings; print(settings.ARCHIVE_ACCEL_PREFIX)",
                ],
                cwd=tmp_dir,
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )

            self.assertEqual(result.stdout.strip(), "/bom-test/")


class SecretKeyGuardTests(SimpleTestCase):
    """Secret key fallback is allowed for dev/test runs only."""

    @staticmethod
    def _load_settings(
            tmp_dir: Path,
            env_overrides: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess:
        # A plain module import, no manage.py: DEBUG defaults to False and the
        # test-mode marker (a 'test' argv entry) is absent.
        env = os.environ.copy()
        # Hermetic: a developer shell exporting SECRET_KEY/DEBUG (or pointing
        # POLYFILE_ENV_FILE elsewhere) must not leak into this subprocess.
        for key in ("SECRET_KEY", "DEBUG", "POLYFILE_ENV_FILE"):
            env.pop(key, None)
        env.update(
            {
                "DJANGO_SETTINGS_MODULE": "polyfile.core.settings",
                "PYTHONPATH": os.pathsep.join(
                    filter(None, [str(PROJECT_ROOT), env.get("PYTHONPATH", "")])
                ),
            }
        )
        if env_overrides:
            env.update(env_overrides)
        return subprocess.run(
            [
                sys.executable,
                "-c",
                ("from django.conf import settings; "
                 "print(settings.SECRET_KEY); print(settings.API_KEY_HASH_KEY)"),
            ],
            check=False,
            cwd=tmp_dir,
            env=env,
            capture_output=True,
            text=True,
        )

    def test_refuses_to_start_without_secret_key_when_not_debug(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_settings(Path(tmp_dir))

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)

    def test_provided_secret_key_is_used_and_pepper_defaults_to_it(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_settings(
                Path(tmp_dir), {"SECRET_KEY": "prod-secret-1234567890abcdef"}
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        secret_key, pepper = result.stdout.splitlines()
        self.assertEqual(secret_key, "prod-secret-1234567890abcdef")
        self.assertEqual(pepper, secret_key)

    def test_debug_mode_falls_back_to_dev_key(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_settings(Path(tmp_dir), {"DEBUG": "true"})

        self.assertEqual(result.returncode, 0, result.stderr)
        secret_key, pepper = result.stdout.splitlines()
        self.assertTrue(secret_key.startswith("django-insecure-"))
        self.assertEqual(pepper, secret_key)


class AxesProxyTrustGuardTests(SimpleTestCase):
    """Behind a proxy an empty trust list would silently trust spoofed XFF."""

    @staticmethod
    def _load_settings(
            tmp_dir: Path,
            env_overrides: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess:
        # The secret key guard runs before the AXES guards, so every subprocess
        # must carry a key to reach them.
        env = os.environ.copy()
        for key in ("SECRET_KEY", "DEBUG", "POLYFILE_ENV_FILE"):
            env.pop(key, None)
        env.update(
            {
                "DJANGO_SETTINGS_MODULE": "polyfile.core.settings",
                "PYTHONPATH": os.pathsep.join(
                    filter(None, [str(PROJECT_ROOT), env.get("PYTHONPATH", "")])
                ),
                "SECRET_KEY": "subprocess-test-secret",
            }
        )
        if env_overrides:
            env.update(env_overrides)
        return subprocess.run(
            [
                sys.executable,
                "-c",
                ("from django.conf import settings; print(getattr("
                 "settings, 'AXES_IPWARE_PROXY_TRUSTED_IPS', []))"),
            ],
            check=False,
            cwd=tmp_dir,
            env=env,
            capture_output=True,
            text=True,
        )

    def test_refuses_to_start_behind_proxy_without_trust_list(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_settings(Path(tmp_dir), {"AXES_BEHIND_PROXY": "true"})

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("AXES_IPWARE_PROXY_TRUSTED_IPS", result.stderr)

    def test_accepts_explicit_trust_list_behind_proxy(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_settings(
                Path(tmp_dir),
                {
                    "AXES_BEHIND_PROXY": "true",
                    "AXES_IPWARE_PROXY_TRUSTED_IPS": "10.0.0.1,172.16.0.0/12",
                },
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "['10.0.0.1', '172.16.0.0/12']")

    def test_starts_without_trust_list_when_not_behind_proxy(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_settings(Path(tmp_dir))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "[]")


class CookieSecurityFlagsTests(SimpleTestCase):
    """Secure cookies follow DEBUG by default and can be overridden."""

    @staticmethod
    def _load_cookie_flags(
            tmp_dir: Path,
            env_overrides: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess:
        # Hermetic loader (same as the guard tests above): a developer shell's
        # SECRET_KEY/DEBUG or exported cookie flags must not leak in.
        env = os.environ.copy()
        for key in ("SECRET_KEY", "DEBUG", "POLYFILE_ENV_FILE",
                    "SESSION_COOKIE_SECURE", "CSRF_COOKIE_SECURE"):
            env.pop(key, None)
        env.update(
            {
                # The secret-key guard runs first, so every subprocess needs a key.
                "DJANGO_SETTINGS_MODULE": "polyfile.core.settings",
                "PYTHONPATH": os.pathsep.join(
                    filter(None, [str(PROJECT_ROOT), env.get("PYTHONPATH", "")])
                ),
                "SECRET_KEY": "subprocess-test-secret",
            }
        )
        if env_overrides:
            env.update(env_overrides)
        return subprocess.run(
            [
                sys.executable,
                "-c",
                ("from django.conf import settings; print(settings.SESSION_COOKIE_SECURE); "
                 "print(settings.CSRF_COOKIE_SECURE)"),
            ],
            check=False,
            cwd=tmp_dir,
            env=env,
            capture_output=True,
            text=True,
        )

    def test_enabled_by_default_when_not_debug(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_cookie_flags(Path(tmp_dir))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip().splitlines(), ["True", "True"])

    def test_disabled_by_default_in_debug(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_cookie_flags(Path(tmp_dir), {"DEBUG": "true"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip().splitlines(), ["False", "False"])

    def test_env_overrides_for_plain_http_topologies(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._load_cookie_flags(
                Path(tmp_dir),
                {"SESSION_COOKIE_SECURE": "false", "CSRF_COOKIE_SECURE": "false"},
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip().splitlines(), ["False", "False"])
