import subprocess
import sys
from pathlib import Path

from django.test import SimpleTestCase

PROJECT_ROOT = Path(__file__).resolve().parents[3]


class RuffLintingTests(SimpleTestCase):
    def test_ruff_linting(self) -> None:
        """Run ruff to check for linting errors in the project."""
        result = subprocess.run(
            [sys.executable, "-m", "ruff", "check", str(PROJECT_ROOT)],
            check=False,
            capture_output=True,
            text=True,
        )

        self.assertEqual(
            result.returncode,
            0,
            f"Ruff found linting issues:\n{result.stdout}",
        )
