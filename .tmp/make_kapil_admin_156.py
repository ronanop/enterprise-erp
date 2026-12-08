"""Promote Kapil (VPL5352 / kapilbuddhakoti@cachedigitech.com) to ERP admin on test DB 156."""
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

# Force test production host 156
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
from security.password import PasswordHasher  # noqa: E402

EMAIL = "kapilbuddhakoti@cachedigitech.com"
CODE = "VPL5352"
# Only used if no login exists yet — temp password, must_change=True.
TEMP_PASSWORD = "Cache@Change1!"


def _email_plain(raw: str | None) -> str:
    if not raw:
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
            raise SystemExit(f"Employee {CODE} not found on 156")

        print(
            f"employee: {emp.employee_code} {emp.first_name} {emp.last_name} "
            f"tenant={emp.tenant_id} user_id={emp.user_id}"
        )

        users = UserService(db)
        user: SecUser | None = None

        if emp.user_id:
            user = db.get(SecUser, emp.user_id)

        if user is None:
            # Match by decrypted email within tenant (email column may be encrypted).
            candidates = list(
                db.scalars(
                    select(SecUser).where(
                        SecUser.tenant_id == emp.tenant_id,
                        SecUser.is_deleted.is_(False),
                    )
                ).all()
            )
            for row in candidates:
                if _email_plain(row.email) == EMAIL.lower():
                    user = row
                    break

        created = False
        if user is None:
            created = True
            created_entity = users.create_user(
                tenant_id=emp.tenant_id,
                email=EMAIL.lower(),
                password=TEMP_PASSWORD,
                display_name=f"{emp.first_name} {emp.last_name or ''}".strip() or "Kapil",
                user_type="super_admin",
            )
            user = db.get(SecUser, created_entity.id)
            user.must_change_password = True
            print(f"CREATED login {EMAIL} (temporary password; must change on first login)")
        else:
            print(
                f"existing user: id={user.id} type={user.user_type} "
                f"email={_email_plain(user.email) or user.email} status={user.status}"
            )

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
            print(f"linked employee {CODE} -> user {user.id}")

        role = db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == emp.tenant_id,
                SecRole.role_code == "SUPER_ADMIN",
                SecRole.is_deleted.is_(False),
            )
        )
        if role is None:
            raise SystemExit("SUPER_ADMIN role missing for tenant")
        link = db.scalar(
            select(SecUserRole.id).where(
                SecUserRole.user_id == user.id,
                SecUserRole.role_id == role.id,
            )
        )
        if link is None:
            users.assign_role(
                tenant_id=emp.tenant_id,
                user_id=user.id,
                role_id=role.id,
                assigned_by=None,
            )
            print("assigned SUPER_ADMIN role")
        else:
            print("SUPER_ADMIN role already assigned")

        users.apply_erp_admin_defaults(
            emp.tenant_id,
            user.id,
            default_company_id=emp.company_id,
        )
        print("applied ERP admin defaults (all entities + modules)")

        db.commit()
        print(
            f"OK: {EMAIL} / {CODE} is super_admin on 156 "
            f"(created={created}, user_id={user.id})"
        )
        if created:
            print(f"TEMP PASSWORD: {TEMP_PASSWORD} (must_change_password=True)")
    finally:
        db.close()


if __name__ == "__main__":
    main()
