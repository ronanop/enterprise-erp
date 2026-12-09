"""Users assigned to an ERP module, mapped to master_employee for pickers."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import AppException
from modules.foundation.domain.erp_modules import ERP_MODULE_KEY_SET
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUser, SecUserModule
from modules.foundation.service.user_employee_link_service import UserEmployeeLinkService


class ModuleMemberService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._user_employees = UserEmployeeLinkService(db)

    def list_user_options(self, ctx: TenantContext, module_key: str) -> list[dict]:
        return [
            {
                "id": user.id,
                "display_name": user.display_name,
                "email": user.email,
            }
            for user in self._list_module_assigned_users(ctx, module_key)
        ]

    def list_member_options(self, ctx: TenantContext, module_key: str) -> list[dict]:
        """Employee options for module assignees (admin + member roles)."""
        if module_key not in ERP_MODULE_KEY_SET:
            return []
        return self._employee_options_for_users(
            ctx, self._list_module_assigned_users(ctx, module_key)
        )

    def list_all_tenant_member_options(self, ctx: TenantContext) -> list[dict]:
        """Employee options for every active login in the tenant (full org roster)."""
        return self._employee_options_for_users(ctx, self._list_active_tenant_users(ctx))

    def _employee_options_for_users(self, ctx: TenantContext, users: list[SecUser]) -> list[dict]:
        options: list[dict] = []
        seen_employee_ids: set[UUID] = set()

        for user in users:
            try:
                employee = self._user_employees.find_employee_for_user(ctx, user)
                if employee is None:
                    # Owner FKs need an employee id — auto-link when possible.
                    employee = self._user_employees.ensure_employee_for_user(
                        ctx,
                        user,
                        bypass_onboarding=True,
                    )
            except AppException:
                continue
            except Exception:
                continue
            if employee is None or employee.id in seen_employee_ids:
                continue
            seen_employee_ids.add(employee.id)
            name = (
                f"{employee.first_name or ''} {employee.last_name or ''}".strip()
                or (user.display_name or "").strip()
                or (user.email or "").strip()
            )
            code = employee.employee_code.strip() if employee.employee_code else ""
            if not name:
                name = code or str(employee.id)
            label = f"{name} ({code})" if code and name != code else name
            options.append(
                {
                    "id": employee.id,
                    "label": label,
                    "email": user.email,
                    "user_id": user.id,
                }
            )

        options.sort(key=lambda row: row["label"].lower())
        return options

    def _list_active_tenant_users(self, ctx: TenantContext) -> list[SecUser]:
        """All active, non-deleted users in the tenant (for owner pickers)."""
        stmt = (
            select(SecUser)
            .where(
                SecUser.tenant_id == ctx.tenant_id,
                SecUser.is_deleted.is_(False),
                SecUser.status == "active",
            )
            .order_by(SecUser.display_name.asc())
        )
        users: list[SecUser] = []
        for user in self._db.scalars(stmt).all():
            email = (user.email or "").strip().lower()
            user_type = (user.user_type or "").strip().lower()
            if email.endswith("@example.com") and user_type not in {
                "super_admin",
                "tenant_admin",
            }:
                continue
            users.append(user)
        return users

    def _list_module_assigned_users(self, ctx: TenantContext, module_key: str) -> list[SecUser]:
        """Users with an org assignment to this module (admin or member)."""
        tenant_id = ctx.tenant_id
        module_user_ids = set(
            self._db.scalars(
                select(SecUserModule.user_id).where(
                    SecUserModule.tenant_id == tenant_id,
                    SecUserModule.module_key == module_key,
                )
            ).all()
        )
        if not module_user_ids:
            return []

        stmt = (
            select(SecUser)
            .where(
                SecUser.tenant_id == tenant_id,
                SecUser.is_deleted.is_(False),
                SecUser.status == "active",
                SecUser.id.in_(module_user_ids),
            )
            .order_by(SecUser.display_name.asc())
        )
        users: list[SecUser] = []
        for user in self._db.scalars(stmt).all():
            email = (user.email or "").strip().lower()
            user_type = (user.user_type or "").strip().lower()
            # Keep platform/tenant admins even on @example.com demo addresses.
            if email.endswith("@example.com") and user_type not in {
                "super_admin",
                "tenant_admin",
            }:
                continue
            users.append(user)
        return users
