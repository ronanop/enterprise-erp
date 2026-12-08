"""Update Shraddha Gupta CDPL2002 email on test DB 156."""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(r"d:\erp-main\enterprise-erp")
API = ROOT / "apps" / "api"
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

url = os.environ.get("DATABASE_URL", "")
if "172.16.200.159" in url:
    os.environ["DATABASE_URL"] = url.replace("172.16.200.159", "172.16.200.156")
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")

sys.path.insert(0, str(API))
sys.path.insert(0, str(API / "src"))
os.chdir(API)

from sqlalchemy import func, select  # noqa: E402

from database.session import SessionLocal  # noqa: E402
from modules.foundation.models.security import SecUser  # noqa: E402
from modules.master_data.models.employee import MasterEmployee  # noqa: E402
from security.field_crypto import decrypt_str, encrypt_str, is_encrypted, pii_lookup  # noqa: E402

CODE = "CDPL2002"
OLD = "shraddha.gupta@cachedigitech.com"
NEW = "shraddha@cachedigitech.com"


def plain(raw) -> str:
    if raw is None:
        return ""
    text = str(raw)
    if is_encrypted(text):
        try:
            return (decrypt_str(text) or "").strip()
        except Exception as exc:  # noqa: BLE001
            return f"<err:{exc}>"
    return text.strip()


def main() -> None:
    db = SessionLocal()
    try:
        emp = db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.is_deleted.is_(False),
                func.upper(
                    func.regexp_replace(MasterEmployee.employee_code, "[^A-Za-z0-9]", "", "g")
                )
                == CODE.upper(),
            )
        )
        if emp is None:
            raise SystemExit(f"Employee {CODE} not found")

        before = plain(emp.email)
        print(f"employee: {emp.employee_code} {emp.first_name} {emp.last_name}")
        print(f"email_before: {before}")
        print(f"user_id: {emp.user_id}")

        # Update employee email (EncryptedString / text enc1)
        # Prefer ORM EncryptedDate-style if mapped; else encrypt_str for text.
        from modules.master_data.models.employee import MasterEmployee as ME

        email_col = ME.__table__.c.email.type
        print("email_col_type:", type(email_col).__name__)

        # Set plain — if EncryptedString, bind encrypts; if Text, store enc1 ourselves when needed.
        try:
            from security.encrypted_types import EncryptedString

            if isinstance(email_col, EncryptedString) or email_col.__class__.__name__ == "EncryptedString":
                emp.email = NEW.lower()
            else:
                # text column historically encrypted
                current = str(emp.email or "")
                if is_encrypted(current) or not current:
                    emp.email = encrypt_str(NEW.lower())
                else:
                    emp.email = NEW.lower()
        except Exception:
            emp.email = encrypt_str(NEW.lower())

        # email_lookup if present
        if hasattr(emp, "email_lookup"):
            try:
                emp.email_lookup = pii_lookup(NEW.lower())
            except Exception as exc:  # noqa: BLE001
                print("email_lookup skip:", exc)

        # Update linked login if it matches old email (or any shraddha.gupta)
        user = db.get(SecUser, emp.user_id) if emp.user_id else None
        if user is None:
            for row in db.scalars(
                select(SecUser).where(
                    SecUser.tenant_id == emp.tenant_id,
                    SecUser.is_deleted.is_(False),
                )
            ).all():
                e = plain(row.email).lower()
                if e in {OLD.lower(), NEW.lower()}:
                    user = row
                    break

        if user is not None:
            login_before = plain(user.email)
            print(f"login_before: {login_before}")
            # conflict check
            for row in db.scalars(
                select(SecUser).where(
                    SecUser.tenant_id == emp.tenant_id,
                    SecUser.is_deleted.is_(False),
                    SecUser.id != user.id,
                )
            ).all():
                if plain(row.email).lower() == NEW.lower():
                    raise SystemExit(f"Conflict: another user already has {NEW}: {row.id}")
            user.email = NEW.lower()  # sec_user.email is plain String
            if emp.user_id != user.id:
                emp.user_id = user.id
                user.employee_id = emp.id
            print(f"login_after: {NEW.lower()}")
        else:
            print("no linked/login user found — employee email only")

        db.commit()
        db.refresh(emp)
        print("email_after:", plain(emp.email))
        print("OK")
    finally:
        db.close()


if __name__ == "__main__":
    main()
