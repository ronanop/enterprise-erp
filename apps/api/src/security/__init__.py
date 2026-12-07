"""Security package exports (lazy — avoids circular imports with foundation models)."""

from __future__ import annotations

from typing import Any

__all__ = [
    "JWTService",
    "PasswordHasher",
    "RBACEngine",
    "validate_password_policy",
]


def __getattr__(name: str) -> Any:
    if name == "JWTService":
        from security.jwt import JWTService

        return JWTService
    if name == "PasswordHasher":
        from security.password import PasswordHasher

        return PasswordHasher
    if name == "validate_password_policy":
        from security.password import validate_password_policy

        return validate_password_policy
    if name == "RBACEngine":
        from security.rbac import RBACEngine

        return RBACEngine
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
