"""Align Kapil VPL5352 login to employee email and ensure ERP admin on test DB 156."""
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
from modules.foundation.models.security import SecRole, SecUser, SecUserRole  # noqa: E402
from modules.foundation.service.user_service import UserService  # noqa: E402
from modules.master_data.models.employee import MasterEmployee  # noqa: E402
from modules.master_data.published import EmployeeCommands  # noqa: E402
from security.field_crypto import decrypt_str, is_encrypted  # noqa: E402

CODE = "VPL5352"
TARGET_EMAIL = "kapil.budhlakoti@vyuha.ai"
TEMP_PASSWORD = "Cache@Change1!"


def plain(raw) -> str:
    if raw is None:
        return ""
    text = str(raw)
    if is_encrypted(text):
        try:
            return (decrypt_str(text) or "").strip().lower()
        except Exception:  # noqa: BLE001
            return ""
    return text.strip().lower()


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

        emp_email = plain(emp.email)
        print(f"employee: {emp.employee_code} {emp.first_name} {emp.last_name}")
        print(f"employee_email: {emp_email or '(empty)'}")
        print(f"user_id: {emp.user_id}")

        if emp_email and emp_email != TARGET_EMAIL.lower():
            print(f"NOTE: employee email is {emp_email}, target login {TARGET_EMAIL}")

        users = UserService(db)
        user: SecUser | None = db.get(SecUser, emp.user_id) if emp.user_id else None

        # Prefer existing linked user; else find by either email.
        if user is None:
            for row in db.scalars(
                select(SecUser).where(
                    SecUser.tenant_id == emp.tenant_id,
                    SecUser.is_deleted.is_(False),
                )
            ).all():
                e = plain(row.email)
                if e in {TARGET_EMAIL.lower(), "kapilbuddhakoti@cachedigitech.com", emp_email}:
                    user = row
                    break

        created = False
        if user is None:
            created = True
            entity = users.create_user(
                tenant_id=emp.tenant_id,
                email=TARGET_EMAIL.lower(),
                password=TEMP_PASSWORD,
                display_name=f"{emp.first_name} {emp.last_name or ''}".strip() or "Kapil",
                user_type="super_admin",
            )
            user = db.get(SecUser, entity.id)
            user.must_change_password = True
            print(f"CREATED login {TARGET_EMAIL}")
        else:
            print(f"existing login: {plain(user.email)} type={user.user_type} id={user.id}")

        # Point login email to employee email (vyuha.ai).
        # Avoid unique conflict if another user already owns it.
        conflict = None
        for row in db.scalars(
            select(SecUser).where(
                SecUser.tenant_id == emp.tenant_id,
                SecUser.is_deleted.is_(False),
                SecUser.id != user.id,
            )
        ).all():
            if plain(row.email) == TARGET_EMAIL.lower():
                conflict = row
                break
        if conflict is not None:
            raise SystemExit(
                f"Another user already has {TARGET_EMAIL}: {conflict.id} "
                f"(type={conflict.user_type})"
            )

        # foundation.sec_user.email is plain String (not EncryptedString).
        user.email = TARGET_EMAIL.lower()
        user.is_deleted = False
        user.deleted_at = None
        user.deleted_by = None
        user.status = "active"
        user.user_type = "super_admin"
        user.failed_login_count = 0
        user.locked_until = None
        user.display_name = f"{emp.first_name} {emp.last_name or ''}".strip() or user.display_name
        user.employee_id = emp.id

        if emp.user_id != user.id:
            EmployeeCommands(db).link_user(emp.id, user.id)
            print(f"linked {CODE} -> {user.id}")

        role = db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == emp.tenant_id,
                SecRole.role_code == "SUPER_ADMIN",
                SecRole.is_deleted.is_(False),
            )
        )
        if role is None:
            raise SystemExit("SUPER_ADMIN role missing")
        if (
            db.scalar(
                select(SecUserRole.id).where(
                    SecUserRole.user_id == user.id,
                    SecUserRole.role_id == role.id,
                )
            )
            is None
        ):
            users.assign_role(
                tenant_id=emp.tenant_id,
                user_id=user.id,
                role_id=role.id,
                assigned_by=None,
            )
            print("assigned SUPER_ADMIN")
        else:
            print("SUPER_ADMIN already assigned")

        users.apply_erp_admin_defaults(
            emp.tenant_id,
            user.id,
            default_company_id=emp.company_id,
        )
        db.commit()

        # verify
        db.refresh(user)
        print("OK")
        print("login_email:", plain(user.email))
        print("user_type:", user.user_type)
        print("status:", user.status)
        print("created:", created)
        if created or user.must_change_password:
            print(f"temp_password_if_needed: {TEMP_PASSWORD} must_change={user.must_change_password}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
