"""Import-layering contract for the storage app.

``schemas`` sits above the services: it imports them (``storage_usage_service``,
``search_service``, ``preview_service``) to build response fields. Any other
module importing ``schemas`` closes a cycle and forces deferred-import
workarounds, so only the HTTP entry points and ``schemas`` itself may import
it. Shared domain values belong in ``constants`` / ``naming`` instead.
"""

import ast
from pathlib import Path

from django.test import SimpleTestCase

STORAGE_DIR = Path(__file__).resolve().parent.parent

# Modules allowed to import ``schemas``: the HTTP entry points and the layer itself.
ENTRY_POINTS = {
    "admin.py",
    "api.py",
    "node_access_api.py",
    "schemas.py",
    "urls.py",
    "views.py",
}


def _imports_schemas(path: Path) -> bool:
    """True when *path* imports ``polyfile.apps.storage.schemas`` in any form.

    ``ast.walk`` also catches function-level imports, so a deferred import
    cannot sneak past the contract.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "polyfile.apps.storage.schemas":
            return True
        if isinstance(node, ast.Import) and any(
            alias.name == "polyfile.apps.storage.schemas" for alias in node.names
        ):
            return True
    return False


class ImportLayeringTests(SimpleTestCase):
    """Contract: services and utils never import the schemas layer."""

    def test_only_entry_points_import_schemas(self) -> None:
        offenders = []
        for path in sorted(STORAGE_DIR.rglob("*.py")):
            if "tests" in path.parts or path.name in ENTRY_POINTS:
                continue
            if _imports_schemas(path):
                offenders.append(path.relative_to(STORAGE_DIR).as_posix())
        self.assertEqual(
            offenders,
            [],
            "Move shared constants/rules out of schemas (e.g. into constants.py "
            "or naming.py): service modules must not import the schemas layer.",
        )
