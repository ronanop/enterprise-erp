"""External biometric punches bridge (SAP / device server → local HRMS)."""

from __future__ import annotations

__all__ = ["BiometricBridgePullService"]


def __getattr__(name: str):
    if name == "BiometricBridgePullService":
        from modules.hr.biometric_bridge.pull_service import BiometricBridgePullService

        return BiometricBridgePullService
    raise AttributeError(name)
