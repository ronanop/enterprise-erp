"""Password hashing and policy validation."""

import re
import secrets
import string

import bcrypt

from modules.foundation.domain.exceptions import InvalidPasswordPolicyException

_PASSWORD_POLICY = re.compile(
    r"^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$"
)
_PASSWORD_SPECIAL = "!#$%*-_=+"


class PasswordHasher:
    @staticmethod
    def hash_password(plain: str, validate: bool = True) -> str:
        if validate:
            validate_password_policy(plain)
        salt = bcrypt.gensalt()
        return bcrypt.hashpw(plain.encode(), salt).decode()

    @staticmethod
    def verify_password(plain: str, hashed: str) -> bool:
        return bcrypt.checkpw(plain.encode(), hashed.encode())


def validate_password_policy(password: str) -> None:
    if not _PASSWORD_POLICY.match(password):
        raise InvalidPasswordPolicyException()


def generate_temporary_password(length: int = 14) -> str:
    """Cryptographically random temporary password that meets policy (no '@')."""
    if length < 10:
        length = 10
    required = [
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.digits),
        secrets.choice(_PASSWORD_SPECIAL),
    ]
    pool = string.ascii_letters + string.digits + _PASSWORD_SPECIAL
    required.extend(secrets.choice(pool) for _ in range(length - len(required)))
    secrets.SystemRandom().shuffle(required)
    return "".join(required)
