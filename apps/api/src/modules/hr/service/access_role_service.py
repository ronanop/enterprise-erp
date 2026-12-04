"""Create / update named HR access roles and sync foundation SecRole permissions."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from core.exceptions import AppException, ConflictException, NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecPermission, SecRole, SecRolePermission, SecUserRole
from modules.foundation.service.rbac_service import RBACService
from modules.hr.domain.access_role_catalog import (
    ACCESS_AREA_BY_ID,
    ACCESS_ROLE_CODE_PREFIX,
    SYSTEM_ADMIN_ROLE_CODE,
    area_catalog_payload,
    full_admin_area_actions,
    full_admin_nav_keys,
    full_admin_permissions,
    resolve_permissions_and_nav,
)
from modules.hr.domain.hr_nav_access import normalize_hr_nav_keys
from modules.hr.repository.hr_access_role_repository import HrAccessRoleRepository
from modules.hr.schemas import HrAccessRoleRecord
from modules.platform.compat.audit_facade import PlatformAuditFacade


def _slugify(name: str) -> str:
    raw = re.sub(r"[^a-zA-Z0-9]+", "_", (name or "").strip().upper()).strip("_")
    return raw[:40] or "ROLE"


_PERMISSION_CATALOG_CACHE: dict[str, tuple[str, str, str]] | None = None


def _permission_catalog() -> dict[str, tuple[str, str, str]]:
    """code -> (resource, action, module) from every module permission list."""
    global _PERMISSION_CATALOG_CACHE
    if _PERMISSION_CATALOG_CACHE is not None:
        return _PERMISSION_CATALOG_CACHE
    catalog: dict[str, tuple[str, str, str]] = {}
    try:
        from modules.hr.permissions import HR_PERMISSIONS
        from modules.organization.permissions import ORGANIZATION_PERMISSIONS
        from modules.payroll.permissions import PAYROLL_PERMISSIONS
        from modules.recruitment.permissions import RECRUITMENT_PERMISSIONS

        for listing in (
            HR_PERMISSIONS,
            ORGANIZATION_PERMISSIONS,
            PAYROLL_PERMISSIONS,
            RECRUITMENT_PERMISSIONS,
        ):
            for code, resource, action, module in listing:
                catalog.setdefault(code, (resource, action, module))
    except Exception:  # pragma: no cover - catalog is best-effort
        pass
    _PERMISSION_CATALOG_CACHE = catalog
    return catalog


class AccessRoleService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = HrAccessRoleRepository(db)
        self._rbac = RBACService(db)
        self._audit = PlatformAuditFacade(db)

    def catalog(self) -> dict:
        return {"areas": area_catalog_payload(), "nav_keys": full_admin_nav_keys()}

    def ensure_system_admin_role(self, ctx: TenantContext) -> HrAccessRoleRecord:
        self._repo.ensure_schema()
        existing = self._repo.get_by_code(ctx.tenant_id, SYSTEM_ADMIN_ROLE_CODE)
        if existing is not None:
            # System Admin is locked to full access — heal any earlier edit that
            # trimmed its sidebar keys so "Admin" always means full access.
            full_nav = full_admin_nav_keys()
            if list(existing.nav_keys or []) != full_nav:
                existing.nav_keys = full_nav
            full_actions = full_admin_area_actions()
            if dict(existing.area_actions or {}) != full_actions:
                existing.area_actions = full_actions
            self._sync_sec_role(
                ctx,
                existing,
                permissions=full_admin_permissions(),
                role_name=existing.role_name or "Admin",
            )
            return self._to_record(existing)

        area_actions = full_admin_area_actions()
        nav_keys = full_admin_nav_keys()
        sec_role = self._ensure_sec_role(
            tenant_id=ctx.tenant_id,
            role_code=SYSTEM_ADMIN_ROLE_CODE,
            role_name="Admin",
            description="Full HRMS sidebar and workspace access",
            actor_id=ctx.user_id,
            is_system=True,
        )
        self._replace_role_permissions(
            tenant_id=ctx.tenant_id,
            role_id=sec_role.id,
            permission_codes=full_admin_permissions(),
            granted_by=ctx.user_id,
        )
        row = self._repo.create(
            tenant_id=ctx.tenant_id,
            role_code=SYSTEM_ADMIN_ROLE_CODE,
            role_name="Admin",
            description="Full HRMS access (all menus, view / edit / delete)",
            area_actions=area_actions,
            nav_keys=nav_keys,
            sec_role_id=sec_role.id,
            is_system=True,
            actor_id=ctx.user_id,
        )
        return self._to_record(row)

    def list_roles(self, ctx: TenantContext) -> list[HrAccessRoleRecord]:
        self.ensure_system_admin_role(ctx)
        return [self._to_record(r) for r in self._repo.list_rows(ctx.tenant_id)]

    def get(self, ctx: TenantContext, role_id: UUID) -> HrAccessRoleRecord:
        row = self._repo.get(ctx.tenant_id, role_id)
        if row is None:
            raise NotFoundException("Access role not found")
        return self._to_record(row)

    def create(
        self,
        ctx: TenantContext,
        *,
        role_name: str,
        description: str | None,
        area_actions: dict[str, dict[str, bool]],
        nav_keys: list[str] | None,
    ) -> HrAccessRoleRecord:
        name = (role_name or "").strip()
        if not name:
            raise AppException("Role name is required")
        actions = self._normalize_area_actions(area_actions)
        perms, nav = resolve_permissions_and_nav(actions, nav_keys)
        if not perms:
            raise AppException("Enable at least one View / Edit / Delete action")

        code = f"{ACCESS_ROLE_CODE_PREFIX}{_slugify(name)}"
        if self._repo.get_by_code(ctx.tenant_id, code) is not None:
            code = f"{code}_{str(uuid4())[:8].upper()}"

        sec_role = self._ensure_sec_role(
            tenant_id=ctx.tenant_id,
            role_code=code,
            role_name=name,
            description=description,
            actor_id=ctx.user_id,
            is_system=False,
        )
        self._replace_role_permissions(
            tenant_id=ctx.tenant_id,
            role_id=sec_role.id,
            permission_codes=perms,
            granted_by=ctx.user_id,
        )
        row = self._repo.create(
            tenant_id=ctx.tenant_id,
            role_code=code,
            role_name=name,
            description=(description or "").strip() or None,
            area_actions=actions,
            nav_keys=nav,
            sec_role_id=sec_role.id,
            is_system=False,
            actor_id=ctx.user_id,
        )
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.access_role.created",
            user_id=ctx.user_id,
            details_json={"role_id": str(row.id), "role_code": code},
        )
        return self._to_record(row)

    def update(
        self,
        ctx: TenantContext,
        role_id: UUID,
        *,
        role_name: str | None = None,
        description: str | None = None,
        area_actions: dict[str, dict[str, bool]] | None = None,
        nav_keys: list[str] | None = None,
    ) -> HrAccessRoleRecord:
        row = self._repo.get(ctx.tenant_id, role_id)
        if row is None:
            raise NotFoundException("Access role not found")

        if role_name is not None:
            name = role_name.strip()
            if not name:
                raise AppException("Role name is required")
            if not row.is_system:
                row.role_name = name
        if description is not None:
            row.description = description.strip() or None

        previous_nav = list(row.nav_keys or [])
        actions = (
            self._normalize_area_actions(area_actions)
            if area_actions is not None
            else dict(row.area_actions or {})
        )
        if row.is_system:
            # System Admin is locked: full areas, full permissions, full sidebar.
            # (Trim the sidebar via a custom role instead of editing Admin.)
            actions = full_admin_area_actions()
            perms = full_admin_permissions()
            nav = full_admin_nav_keys()
        else:
            perms, nav = resolve_permissions_and_nav(actions, nav_keys)
            if not perms:
                raise AppException("Enable at least one View / Edit / Delete action")

        row.area_actions = actions
        row.nav_keys = nav
        row.updated_by = ctx.user_id
        row.updated_at = datetime.now(timezone.utc)
        row.version = int(row.version or 1) + 1

        self._sync_sec_role(ctx, row, permissions=perms, role_name=row.role_name)
        self._db.flush()
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.access_role.updated",
            user_id=ctx.user_id,
            details_json={"role_id": str(row.id)},
        )
        # Invalidate users currently on this role (keeps personal sidebar tweaks).
        self._invalidate_assignees(ctx.tenant_id, row.id, previous_nav_keys=previous_nav)
        return self._to_record(row)

    def delete(self, ctx: TenantContext, role_id: UUID) -> None:
        row = self._repo.get(ctx.tenant_id, role_id)
        if row is None:
            raise NotFoundException("Access role not found")
        if row.is_system:
            raise ConflictException("The Admin system role cannot be deleted")
        # Block delete if still assigned.
        from modules.hr.models.hr_admin_nav_access import HrAdminNavAccess

        in_use = self._db.scalar(
            select(HrAdminNavAccess.id).where(
                HrAdminNavAccess.tenant_id == ctx.tenant_id,
                HrAdminNavAccess.access_role_id == row.id,
                HrAdminNavAccess.is_deleted.is_(False),
            )
        )
        if in_use is not None:
            raise ConflictException("Role is assigned to users — reassign them first")

        self._repo.soft_delete(row, ctx.user_id)
        if row.sec_role_id:
            sec = self._db.get(SecRole, row.sec_role_id)
            if sec is not None and not sec.is_system_role:
                sec.is_deleted = True
                sec.deleted_at = datetime.now(timezone.utc)
                sec.deleted_by = ctx.user_id
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.access_role.deleted",
            user_id=ctx.user_id,
            details_json={"role_id": str(role_id)},
        )

    def apply_to_user(
        self,
        ctx: TenantContext,
        *,
        user_id: UUID,
        access_role_id: UUID,
    ) -> tuple[list[str], UUID, str]:
        """Attach access role SecRole + return (nav_keys, role_id, role_name)."""
        role = self._repo.get(ctx.tenant_id, access_role_id)
        if role is None:
            raise NotFoundException("Access role not found")
        if role.sec_role_id is None:
            self._sync_sec_role(
                ctx,
                role,
                permissions=(
                    full_admin_permissions()
                    if role.is_system
                    else resolve_permissions_and_nav(dict(role.area_actions or {}), list(role.nav_keys or []))[0]
                ),
                role_name=role.role_name,
            )
        assert role.sec_role_id is not None

        self._clear_hr_access_roles(ctx.tenant_id, user_id, keep_sec_role_id=role.sec_role_id)
        self._ensure_user_role_link(
            tenant_id=ctx.tenant_id,
            user_id=user_id,
            role_id=role.sec_role_id,
            assigned_by=ctx.user_id,
        )
        # Drop legacy blanket HR_ADMIN when a custom (non-system) role is applied.
        if not role.is_system:
            self._revoke_role_code(ctx.tenant_id, user_id, "HR_ADMIN", ctx.user_id)
        else:
            # System Admin also ensures classic HR_ADMIN pack for older checks.
            self._ensure_role_code(ctx.tenant_id, user_id, "HR_ADMIN", ctx.user_id)

        self._rbac.invalidate_user(user_id)
        nav = normalize_hr_nav_keys(list(role.nav_keys or [])) or full_admin_nav_keys()
        return nav, role.id, role.role_name

    def _invalidate_assignees(
        self,
        tenant_id: UUID,
        access_role_id: UUID,
        *,
        previous_nav_keys: list[str] | None = None,
    ) -> None:
        from modules.hr.models.hr_admin_nav_access import HrAdminNavAccess

        role = self._repo.get(tenant_id, access_role_id)
        new_nav = list(role.nav_keys or []) if role else []
        previous = list(previous_nav_keys or [])
        rows = self._db.scalars(
            select(HrAdminNavAccess).where(
                HrAdminNavAccess.tenant_id == tenant_id,
                HrAdminNavAccess.access_role_id == access_role_id,
                HrAdminNavAccess.is_deleted.is_(False),
            )
        ).all()
        for row in rows:
            # Propagate the role's new sidebar only to assignees who still use the
            # role default; a person's fine-tuned sidebar (People tab) is kept.
            if list(row.nav_keys or []) == previous:
                row.nav_keys = new_nav
            self._rbac.invalidate_user(row.user_id)

    def _normalize_area_actions(
        self, area_actions: dict[str, dict[str, bool]] | None
    ) -> dict[str, dict[str, bool]]:
        out: dict[str, dict[str, bool]] = {}
        raw = area_actions or {}
        for area_id in ACCESS_AREA_BY_ID:
            actions = raw.get(area_id) or {}
            view = bool(actions.get("view"))
            edit = bool(actions.get("edit"))
            delete = bool(actions.get("delete"))
            # Edit/delete imply view for usable screens.
            if edit or delete:
                view = True
            out[area_id] = {"view": view, "edit": edit, "delete": delete}
        return out

    def _sync_sec_role(
        self,
        ctx: TenantContext,
        row,
        *,
        permissions: list[str],
        role_name: str,
    ) -> None:
        sec = None
        if row.sec_role_id:
            sec = self._db.get(SecRole, row.sec_role_id)
        if sec is None or sec.is_deleted:
            sec = self._ensure_sec_role(
                tenant_id=ctx.tenant_id,
                role_code=row.role_code,
                role_name=role_name,
                description=row.description,
                actor_id=ctx.user_id,
                is_system=bool(row.is_system),
            )
            row.sec_role_id = sec.id
        else:
            sec.role_name = role_name
            sec.description = row.description
            sec.updated_by = ctx.user_id
            sec.updated_at = datetime.now(timezone.utc)
        self._replace_role_permissions(
            tenant_id=ctx.tenant_id,
            role_id=sec.id,
            permission_codes=permissions,
            granted_by=ctx.user_id,
        )

    def _ensure_sec_role(
        self,
        *,
        tenant_id: UUID,
        role_code: str,
        role_name: str,
        description: str | None,
        actor_id: UUID | None,
        is_system: bool,
    ) -> SecRole:
        row = self._db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == tenant_id,
                SecRole.role_code == role_code,
                SecRole.is_deleted.is_(False),
            )
        )
        if row is not None:
            return row
        # Revive soft-deleted code if present.
        any_row = self._db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == tenant_id,
                SecRole.role_code == role_code,
            )
        )
        now = datetime.now(timezone.utc)
        if any_row is not None:
            any_row.is_deleted = False
            any_row.deleted_at = None
            any_row.deleted_by = None
            any_row.role_name = role_name
            any_row.description = description
            any_row.status = "active"
            any_row.updated_by = actor_id
            any_row.updated_at = now
            return any_row
        row = SecRole(
            id=uuid4(),
            tenant_id=tenant_id,
            role_code=role_code,
            role_name=role_name,
            description=description,
            is_system_role=is_system,
            status="active",
            created_by=actor_id,
            updated_by=actor_id,
            created_at=now,
            updated_at=now,
        )
        self._db.add(row)
        self._db.flush()
        return row

    def _ensure_permission_rows(self, permission_codes: list[str], *, actor_id: UUID | None) -> None:
        """Create/reactivate sec_permission catalog rows for codes being granted.

        Without this, codes missing from the catalog were silently dropped and a
        "full" role quietly granted less than it promised.
        """
        codes = {str(c).strip() for c in permission_codes if str(c).strip()}
        if not codes:
            return
        existing = {
            row.permission_code: row
            for row in self._db.scalars(
                select(SecPermission).where(SecPermission.permission_code.in_(codes))
            ).all()
        }
        catalog = _permission_catalog()
        now = datetime.now(timezone.utc)
        changed = False
        for code in codes:
            row = existing.get(code)
            if row is not None:
                if not row.is_active:
                    row.is_active = True
                    changed = True
                continue
            resource, action, module = catalog.get(code, ("", "", ""))
            if not resource:
                head, _, act = code.partition(":")
                resource = head
                action = act or "read"
                module = head.split(".", 1)[0] if "." in head else head
            self._db.add(
                SecPermission(
                    id=uuid4(),
                    permission_code=code,
                    resource=resource,
                    action=action,
                    module=module,
                    description=None,
                    is_active=True,
                    created_at=now,
                    created_by=actor_id,
                )
            )
            changed = True
        if changed:
            self._db.flush()

    def _replace_role_permissions(
        self,
        *,
        tenant_id: UUID,
        role_id: UUID,
        permission_codes: list[str],
        granted_by: UUID | None,
    ) -> None:
        self._ensure_permission_rows(permission_codes, actor_id=granted_by)
        self._db.execute(
            delete(SecRolePermission).where(
                SecRolePermission.tenant_id == tenant_id,
                SecRolePermission.role_id == role_id,
            )
        )
        if not permission_codes:
            return
        perms = list(
            self._db.scalars(
                select(SecPermission).where(
                    SecPermission.permission_code.in_(permission_codes),
                    SecPermission.is_active.is_(True),
                )
            ).all()
        )
        now = datetime.now(timezone.utc)
        for perm in perms:
            self._db.add(
                SecRolePermission(
                    id=uuid4(),
                    tenant_id=tenant_id,
                    role_id=role_id,
                    permission_id=perm.id,
                    granted_at=now,
                    granted_by=granted_by,
                )
            )
        self._db.flush()

    def _clear_hr_access_roles(
        self,
        tenant_id: UUID,
        user_id: UUID,
        *,
        keep_sec_role_id: UUID,
    ) -> None:
        roles = self._repo.list_rows(tenant_id)
        for role in roles:
            if role.sec_role_id is None or role.sec_role_id == keep_sec_role_id:
                continue
            link = self._db.scalar(
                select(SecUserRole).where(
                    SecUserRole.tenant_id == tenant_id,
                    SecUserRole.user_id == user_id,
                    SecUserRole.role_id == role.sec_role_id,
                )
            )
            if link is not None:
                self._db.delete(link)
        self._db.flush()

    def _ensure_user_role_link(
        self,
        *,
        tenant_id: UUID,
        user_id: UUID,
        role_id: UUID,
        assigned_by: UUID | None,
    ) -> None:
        existing = self._db.scalar(
            select(SecUserRole).where(
                SecUserRole.tenant_id == tenant_id,
                SecUserRole.user_id == user_id,
                SecUserRole.role_id == role_id,
            )
        )
        if existing is not None:
            return
        self._db.add(
            SecUserRole(
                id=uuid4(),
                tenant_id=tenant_id,
                user_id=user_id,
                role_id=role_id,
                assigned_at=datetime.now(timezone.utc),
                assigned_by=assigned_by,
            )
        )
        self._db.flush()

    def _ensure_role_code(
        self,
        tenant_id: UUID,
        user_id: UUID,
        role_code: str,
        assigned_by: UUID | None,
    ) -> None:
        role = self._db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == tenant_id,
                SecRole.role_code == role_code,
                SecRole.is_deleted.is_(False),
            )
        )
        if role is None:
            return
        self._ensure_user_role_link(
            tenant_id=tenant_id,
            user_id=user_id,
            role_id=role.id,
            assigned_by=assigned_by,
        )

    def _revoke_role_code(
        self,
        tenant_id: UUID,
        user_id: UUID,
        role_code: str,
        revoked_by: UUID | None,
    ) -> None:
        _ = revoked_by
        role = self._db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == tenant_id,
                SecRole.role_code == role_code,
                SecRole.is_deleted.is_(False),
            )
        )
        if role is None:
            return
        link = self._db.scalar(
            select(SecUserRole).where(
                SecUserRole.tenant_id == tenant_id,
                SecUserRole.user_id == user_id,
                SecUserRole.role_id == role.id,
            )
        )
        if link is not None:
            self._db.delete(link)
            self._db.flush()

    def _to_record(self, row) -> HrAccessRoleRecord:
        return HrAccessRoleRecord(
            id=row.id,
            role_code=row.role_code,
            role_name=row.role_name,
            description=row.description,
            area_actions=dict(row.area_actions or {}),
            nav_keys=list(row.nav_keys or []),
            is_system=bool(row.is_system),
            sec_role_id=row.sec_role_id,
        )
