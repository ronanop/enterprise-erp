"""Shared mocks for AssignmentValidator unit tests."""

from unittest.mock import patch


def no_open_maintenance(validator):
    """Patch maintenance gate so MagicMock DB sessions do not look like an open WO."""
    return patch.object(validator._maintenances, "find_open_for_asset", return_value=None)
