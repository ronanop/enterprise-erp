"""Assign HR module users (members) from the HRMS module admin panel."""

from __future__ import annotations

import logging
import re
import secrets
import string
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.config import settings
from core.exceptions import AppException, NotFoundException
from modules.foundation.domain.erp_modules import (
    ERP_MODULE_KEYS,
    MODULE_ROLE_ADMIN,
    MODULE_ROLE_MEMBER,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.audit import AuditEvent, AuditLog
from modules.foundation.models.security import SecRole, SecUser, SecUserModule, SecUserOrgScope, SecUserRole
from modules.foundation.repository.user_module_repository import UserModuleRepository
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.foundation.service.rbac_service import RBACService
from modules.foundation.service.user_service import UserService
from modules.hr.domain.access_role_catalog import SYSTEM_ADMIN_ROLE_CODE
from modules.hr.domain.hr_nav_access import default_hr_nav_keys, normalize_hr_nav_keys
from modules.hr.permissions import HR_SUPERADMIN_PERMISSION
from modules.hr.repository.hr_access_role_repository import HrAccessRoleRepository
from modules.hr.repository.hr_admin_nav_access_repository import HrAdminNavAccessRepository
from modules.hr.schemas import (
    HrActivityLogRecord,
    HrAdminEntityOption,
    HrAdminPasswordResponse,
    HrAdminRecord,
    HrNavAccessRecord,
)
from modules.hr.service.access_role_service import AccessRoleService
from modules.master_data.published import EmployeeCommands, EmployeeRead
from modules.hr.service.hr_module_admin import HrModuleAdminService
from modules.organization.models.company import OrgCompany
from modules.organization.repository.org_scope_repository import OrgScopeRepository
from security.password import PasswordHasher
from shared.email_utils import send_smtp_email

logger = logging.getLogger(__name__)

HR_MODULE_KEY = "hr"
HR_MEMBER_ROLE_CODE = "HR_EMPLOYEE"
HR_ADMIN_ROLE_CODE = "HR_ADMIN"
_PASSWORD_SPECIAL = "!@#$%&*"
_SENSITIVE_KEYS = {"password", "password_hash", "token", "secret", "otp"}


# Give access must attach the HR Admin workspace pack (payroll/recruitment/org masters),
# not the limited employee self-service pack.


def generate_hr_login_password(length: int = 12) -> str:
    """Random password that meets foundation policy (upper, lower, digit, special, 8+)."""
    if length < 8:
        length = 8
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


_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.I,
)
_SKIP_BRIEF_KEYS = _SENSITIVE_KEYS | {
    "by",
    "user_id",
    "actor_id",
    "tenant_id",
    "performed_by",
    "employee_id",
    "entity_id",
    "record_id",
    "id",
}


def _brief_payload(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, dict):
        parts: list[str] = []
        for key, raw in list(value.items())[:10]:
            key_l = str(key).lower()
            if key_l in _SKIP_BRIEF_KEYS:
                continue
            if isinstance(raw, dict):
                parts.append(str(key))
            elif isinstance(raw, list):
                parts.append(f"{key}={len(raw)}")
            else:
                text = str(raw).strip()
                if _UUID_RE.match(text):
                    continue
                parts.append(f"{key}={raw}")
        return ", ".join(parts)[:200]
    return str(value)[:200]


class HrSuperadminService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._users = UserService(db)
        self._audit = PlatformAuditFacade(db)
        self._scopes = OrgScopeRepository(db)
        self._modules = UserModuleRepository(db)
        self._rbac = RBACService(db)
        self._nav = HrAdminNavAccessRepository(db)

    def _role(self, tenant_id: UUID, code: str) -> SecRole:
        role = self._db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == tenant_id,
                SecRole.role_code == code,
                SecRole.is_deleted.is_(False),
            )
        )
        if role is None:
            raise AppException(f"Role {code} is not configured")
        return role

    def _has_role(self, tenant_id: UUID, user_id: UUID, role_code: str) -> bool:
        role = self._db.scalar(
            select(SecRole.id).where(
                SecRole.tenant_id == tenant_id,
                SecRole.role_code == role_code,
                SecRole.is_deleted.is_(False),
            )
        )
        if role is None:
            return False
        link = self._db.scalar(
            select(SecUserRole.id).where(
                SecUserRole.user_id == user_id,
                SecUserRole.role_id == role,
            )
        )
        return link is not None

    def _is_hr_module_member(self, tenant_id: UUID, user_id: UUID) -> bool:
        # Passwords tab lists both member + admin assignees; reset must accept both.
        # ERP admins get module_key=hr with role=admin via apply_erp_admin_defaults.
        row = self._modules.get_assignment(tenant_id, user_id, HR_MODULE_KEY)
        return row is not None and row.role in {MODULE_ROLE_MEMBER, MODULE_ROLE_ADMIN}

    def _is_org_hr_module_admin(self, tenant_id: UUID, user_id: UUID) -> bool:
        return self._modules.is_module_admin(tenant_id, user_id, HR_MODULE_KEY)

    def _ensure_role_link(
        self,
        *,
        tenant_id: UUID,
        user_id: UUID,
        role_code: str,
        assigned_by: UUID | None,
    ) -> None:
        if self._has_role(tenant_id, user_id, role_code):
            return
        role = self._role(tenant_id, role_code)
        self._users.assign_role(
            tenant_id=tenant_id,
            user_id=user_id,
            role_id=role.id,
            assigned_by=assigned_by,
        )

    def _revoke_role_link(
        self, tenant_id: UUID, user_id: UUID, role_code: str, revoked_by: UUID | None = None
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
        self._users.revoke_role(
            tenant_id=tenant_id,
            user_id=user_id,
            role_id=role.id,
        )

    def _employee(self, ctx: TenantContext, employee_id: UUID) -> EmployeeRead:
        emp = self._db.scalar(
            select(EmployeeRead).where(
                EmployeeRead.id == employee_id,
                EmployeeRead.tenant_id == ctx.tenant_id,
                EmployeeRead.is_deleted.is_(False),
            )
        )
        if emp is None:
            raise NotFoundException("Employee not found")
        return emp

    def _send_login_password_email(
        self,
        *,
        display_name: str,
        email: str,
        password: str,
        role_name: str | None = None,
        required: bool = True,
    ) -> bool:
        """Email HRMS login credentials. Returns True when SMTP accepted the message.

        When ``required=False`` (role assign path), SMTP failures are logged and
        ignored so access is still granted — password can be resent from Passwords.
        """
        to_addr = (email or "").strip()
        if not to_addr or "@" not in to_addr:
            if required:
                raise AppException("Employee has no email - cannot send login password")
            logger.warning("Skip login password email: missing/invalid address")
            return False
        if not settings.smtp_configured:
            if required:
                raise AppException(
                    "Email is not configured (SMTP). Cannot send login password by mail."
                )
            logger.warning("Skip login password email: SMTP not configured")
            return False
        login_url = f"{(settings.frontend_url or 'http://localhost:3000').rstrip('/')}/login"
        name = (display_name or "").strip() or "there"
        role = (role_name or "").strip() or "HRMS"
        body = (
            f"Hello {name},\n\n"
            f"You have been assigned the {role} role for iConnect Plus HRMS.\n\n"
            f"Login ID (email): {to_addr}\n"
            f"Password: {password}\n\n"
            f"Sign in at: {login_url}\n"
            f"Please change your password after first sign-in.\n\n"
            f"- iConnect Plus Team"
        )
        try:
            send_smtp_email(
                to_address=to_addr,
                subject="Your iConnect Plus HRMS login password",
                body_text=body,
            )
            return True
        except Exception as exc:
            logger.warning("HR login password email failed for %s: %s", to_addr, exc)
            if required:
                raise AppException(
                    f"Could not send login password email to {to_addr}. Check SMTP settings."
                ) from exc
            return False

    def _to_record(
        self,
        emp: EmployeeRead,
        user: SecUser,
        *,
        login_created: bool,
        temporary_password: str | None = None,
        email_sent: bool = False,
        company_ids: list[UUID] | None = None,
    ) -> HrAdminRecord:
        nav_keys, nav_unrestricted, access_role_id, access_role_name = self._nav_fields(
            emp.tenant_id, user.id
        )
        return HrAdminRecord(
            employee_id=emp.id,
            employee_code=emp.employee_code,
            display_name=f"{emp.first_name} {emp.last_name}".strip(),
            email=user.email,
            designation=emp.designation or "",
            user_id=user.id,
            login_created=login_created,
            # Never return the password to the UI once emailed.
            temporary_password=None if email_sent else temporary_password,
            email_sent=email_sent,
            company_ids=(
                company_ids
                if company_ids is not None
                else self._company_ids_for_user(user.id, emp.tenant_id)
            ),
            nav_keys=nav_keys,
            nav_unrestricted=nav_unrestricted,
            access_role_id=access_role_id,
            access_role_name=access_role_name,
            is_org_module_admin=self._is_org_hr_module_admin(emp.tenant_id, user.id),
        )

    def _nav_fields(
        self, tenant_id: UUID, user_id: UUID
    ) -> tuple[list[str], bool, UUID | None, str | None]:
        HrAccessRoleRepository(self._db).ensure_schema()
        row = self._nav.get(tenant_id, user_id)
        access_role_id = getattr(row, "access_role_id", None) if row else None
        access_role_name: str | None = None
        if access_role_id is not None:
            role = HrAccessRoleRepository(self._db).get(tenant_id, access_role_id)
            if role is not None:
                access_role_name = role.role_name
        if row is None:
            return default_hr_nav_keys(), True, access_role_id, access_role_name
        return (
            normalize_hr_nav_keys(list(row.nav_keys or [])),
            False,
            access_role_id,
            access_role_name,
        )

    def _default_access_role_id(self, ctx: TenantContext) -> UUID:
        admin = AccessRoleService(self._db).ensure_system_admin_role(ctx)
        return admin.id

    def _apply_access_role(
        self,
        ctx: TenantContext,
        user_id: UUID,
        access_role_id: UUID | None,
    ) -> tuple[list[str], UUID, str]:
        role_id = access_role_id or self._default_access_role_id(ctx)
        nav, rid, name = AccessRoleService(self._db).apply_to_user(
            ctx, user_id=user_id, access_role_id=role_id
        )
        self._nav.upsert(
            tenant_id=ctx.tenant_id,
            user_id=user_id,
            nav_keys=nav,
            actor_id=ctx.user_id,
            access_role_id=rid,
            set_access_role=True,
        )
        return nav, rid, name

    def _is_unrestricted_viewer(self, ctx: TenantContext) -> bool:
        if ctx.user_id is None:
            return False
        if ctx.user_type in {"super_admin", "tenant_admin"}:
            return True
        if HrModuleAdminService(self._db).is_admin(ctx):
            return True
        return self._rbac.has_permission(ctx.user_id, ctx.tenant_id, HR_SUPERADMIN_PERMISSION)

    def my_nav_access(self, ctx: TenantContext) -> HrNavAccessRecord:
        if ctx.user_id is None:
            return HrNavAccessRecord(unrestricted=False, nav_keys=[])
        if self._is_unrestricted_viewer(ctx):
            return HrNavAccessRecord(unrestricted=True, nav_keys=default_hr_nav_keys())
        # Heal older Give-access grants that only got HR_EMPLOYEE and have no access role yet.
        if self._is_hr_module_member(ctx.tenant_id, ctx.user_id):
            _keys, _unrestricted, access_role_id, _name = self._nav_fields(
                ctx.tenant_id, ctx.user_id
            )
            if access_role_id is None and not self._has_role(
                ctx.tenant_id, ctx.user_id, HR_ADMIN_ROLE_CODE
            ):
                self._apply_access_role(ctx, ctx.user_id, None)
                self._db.flush()
        keys, unrestricted, _rid, _rname = self._nav_fields(ctx.tenant_id, ctx.user_id)
        return HrNavAccessRecord(unrestricted=unrestricted, nav_keys=keys)

    def set_nav_keys(
        self,
        ctx: TenantContext,
        employee_id: UUID,
        nav_keys: list[str],
    ) -> HrAdminRecord:
        emp = self._employee(ctx, employee_id)
        user = self._require_hr_member(ctx, emp)
        _k, _u, access_role_id, _n = self._nav_fields(ctx.tenant_id, user.id)
        if access_role_id is None:
            self._apply_access_role(ctx, user.id, None)
        keys = normalize_hr_nav_keys(nav_keys)
        self._nav.upsert(
            tenant_id=ctx.tenant_id,
            user_id=user.id,
            nav_keys=keys,
            actor_id=ctx.user_id,
        )
        self._rbac.invalidate_user(user.id)
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.hr_admin.nav_updated",
            user_id=user.id,
            details_json={"by": str(ctx.user_id), "employee_id": str(emp.id), "keys": keys},
        )
        return self._to_record(emp, user, login_created=False)

    def set_access_role(
        self,
        ctx: TenantContext,
        employee_id: UUID,
        access_role_id: UUID,
    ) -> HrAdminRecord:
        emp = self._employee(ctx, employee_id)
        user = self._require_hr_member(ctx, emp)
        self._apply_access_role(ctx, user.id, access_role_id)
        role_row = HrAccessRoleRepository(self._db).get(ctx.tenant_id, access_role_id)
        if role_row is not None and role_row.role_code == SYSTEM_ADMIN_ROLE_CODE:
            self._ensure_module_admins(ctx, user.id)
        self._rbac.invalidate_user(user.id)
        self._users.revoke_all_sessions(ctx.tenant_id, user.id, revoked_by=ctx.user_id)
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.hr_admin.access_role_updated",
            user_id=user.id,
            details_json={
                "by": str(ctx.user_id),
                "employee_id": str(emp.id),
                "access_role_id": str(access_role_id),
            },
        )
        return self._to_record(emp, user, login_created=False)

    def _company_ids_for_user(self, user_id: UUID, tenant_id: UUID | None = None) -> list[UUID]:
        stmt = select(SecUserOrgScope.company_id).where(SecUserOrgScope.user_id == user_id)
        if tenant_id is not None:
            stmt = stmt.where(SecUserOrgScope.tenant_id == tenant_id)
        rows = self._db.scalars(stmt).all()
        unique: list[UUID] = []
        seen: set[UUID] = set()
        for company_id in rows:
            if company_id in seen:
                continue
            seen.add(company_id)
            unique.append(company_id)
        return unique

    def _resolve_company_ids(
        self,
        ctx: TenantContext,
        emp: EmployeeRead,
        company_ids: list[UUID] | None,
        *,
        require_nonempty: bool = False,
    ) -> list[UUID]:
        requested = list(company_ids or [])
        if not requested and emp.company_id:
            requested = [emp.company_id]
        unique: list[UUID] = []
        seen: set[UUID] = set()
        for company_id in requested:
            if company_id in seen:
                continue
            seen.add(company_id)
            unique.append(company_id)
        if require_nonempty and not unique:
            raise AppException("Assign at least one entity")
        for company_id in unique:
            company = self._db.scalar(
                select(OrgCompany).where(
                    OrgCompany.id == company_id,
                    OrgCompany.tenant_id == ctx.tenant_id,
                    OrgCompany.is_deleted.is_(False),
                )
            )
            if company is None:
                raise AppException("Entity not found")
        return unique

    def _apply_entity_scopes(
        self,
        ctx: TenantContext,
        user_id: UUID,
        company_ids: list[UUID],
        *,
        default_company_id: UUID | None,
    ) -> list[UUID]:
        applied = self._scopes.replace_company_scopes(
            ctx,
            user_id=user_id,
            company_ids=company_ids,
            default_company_id=default_company_id,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="sec_user_org_scope",
            entity_id=user_id,
            operation="update",
            performed_by=ctx.user_id,
            new_value={"company_ids": [str(cid) for cid in applied]},
        )
        return applied

    def list_entities(self, ctx: TenantContext) -> list[HrAdminEntityOption]:
        rows = self._db.scalars(
            select(OrgCompany)
            .where(
                OrgCompany.tenant_id == ctx.tenant_id,
                OrgCompany.is_deleted.is_(False),
            )
            .order_by(OrgCompany.company_name)
        ).all()
        return [
            HrAdminEntityOption(
                id=row.id,
                company_code=row.company_code,
                company_name=row.company_name,
                legal_name=row.legal_name or "",
                status=row.status,
            )
            for row in rows
        ]

    def list_admins(self, ctx: TenantContext) -> list[HrAdminRecord]:
        rows = self._db.execute(
            select(EmployeeRead, SecUser)
            .join(SecUser, SecUser.id == EmployeeRead.user_id)
            .join(SecUserModule, SecUserModule.user_id == SecUser.id)
            .where(
                EmployeeRead.tenant_id == ctx.tenant_id,
                EmployeeRead.is_deleted.is_(False),
                SecUser.is_deleted.is_(False),
                SecUserModule.module_key == HR_MODULE_KEY,
                SecUserModule.role.in_([MODULE_ROLE_MEMBER, MODULE_ROLE_ADMIN]),
            )
            .order_by(EmployeeRead.first_name, EmployeeRead.last_name)
        ).all()
        return [self._to_record(emp, user, login_created=False) for emp, user in rows]

    def _assert_not_superadmin(self, ctx: TenantContext, user: SecUser) -> None:
        if user.user_type == "super_admin":
            raise AppException("Cannot assign HR Admin to a Superadmin account")
        super_role = self._db.scalar(
            select(SecRole).where(
                SecRole.tenant_id == ctx.tenant_id,
                SecRole.role_code == "SUPER_ADMIN",
                SecRole.is_deleted.is_(False),
            )
        )
        if super_role:
            super_link = self._db.scalar(
                select(SecUserRole).where(
                    SecUserRole.user_id == user.id,
                    SecUserRole.role_id == super_role.id,
                )
            )
            if super_link:
                raise AppException("Cannot assign HR Admin to a Superadmin account")

    def _require_hr_member(self, ctx: TenantContext, emp: EmployeeRead) -> SecUser:
        if not emp.user_id:
            raise AppException("Employee has no login account")
        user = self._db.get(SecUser, emp.user_id)
        if user is None or user.is_deleted:
            raise NotFoundException("Login user not found")
        if not self._is_hr_module_member(ctx.tenant_id, user.id):
            raise AppException("Employee is not assigned to the HR module")
        return user

    def _apply_password(self, ctx: TenantContext, user: SecUser, password: str) -> None:
        user.password_hash = PasswordHasher.hash_password(password)
        user.must_change_password = True
        user.updated_by = ctx.user_id
        self._users.revoke_all_sessions(ctx.tenant_id, user.id, revoked_by=ctx.user_id)
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.hr_admin.password_reset",
            user_id=user.id,
            details_json={"by": str(ctx.user_id), "email": user.email},
        )

    def assign(
        self,
        ctx: TenantContext,
        employee_id: UUID,
        company_ids: list[UUID] | None = None,
        access_role_id: UUID | None = None,
    ) -> HrAdminRecord:
        emp = self._employee(ctx, employee_id)
        login_created = False
        temporary_password: str | None = None
        email_sent = False

        user: SecUser | None = None
        if emp.user_id:
            user = self._db.get(SecUser, emp.user_id)
        if user is None or user.is_deleted:
            email = (emp.email or "").strip().lower()
            if not email:
                raise AppException("Employee has no email - cannot create HR module login")
            existing = self._db.scalar(
                select(SecUser).where(
                    SecUser.tenant_id == ctx.tenant_id,
                    SecUser.email == email,
                    SecUser.is_deleted.is_(False),
                )
            )
            if existing:
                user = existing
                EmployeeCommands(self._db).link_user(emp.id, existing.id, updated_by=ctx.user_id)
            else:
                temporary_password = generate_hr_login_password()
                created = self._users.create_user(
                    tenant_id=ctx.tenant_id,
                    email=email,
                    password=temporary_password,
                    display_name=f"{emp.first_name} {emp.last_name}".strip(),
                    user_type="employee",
                    created_by=ctx.user_id,
                )
                user = self._db.get(SecUser, created.id)
                assert user is not None
                user.must_change_password = True
                EmployeeCommands(self._db).link_user(emp.id, user.id, updated_by=ctx.user_id)
                login_created = True
                # Defer email until after role/module grants so SMTP hangs/failures
                # cannot roll back the access assignment.

        assert user is not None
        self._assert_not_superadmin(ctx, user)

        # Membership first. Assigning an access role must never silently demote
        # an existing module admin (Org Users owns module-admin grants) — the old
        # admin→member conversion made people "lose" admin without anyone asking.
        existing = self._modules.get_assignment(ctx.tenant_id, user.id, HR_MODULE_KEY)
        if existing is None:
            self._modules.add_member(
                tenant_id=ctx.tenant_id,
                user_id=user.id,
                module_key=HR_MODULE_KEY,
                assigned_by=ctx.user_id,
            )

        _nav, applied_role_id, _role_name = self._apply_access_role(
            ctx, user.id, access_role_id
        )
        # The system "Admin" role means full admin (like a super admin): grant
        # module-admin on every product module alongside the access role.
        role_row = HrAccessRoleRepository(self._db).get(ctx.tenant_id, applied_role_id)
        if role_row is not None and role_row.role_code == SYSTEM_ADMIN_ROLE_CODE:
            self._ensure_module_admins(ctx, user.id)

        if company_ids:
            applied = self._apply_entity_scopes(
                ctx,
                user.id,
                self._resolve_company_ids(ctx, emp, company_ids),
                default_company_id=emp.company_id,
            )
        else:
            # No explicit entity selection — keep scopes the user already has
            # instead of silently replacing them with just the home company.
            applied = self._company_ids_for_user(user.id, ctx.tenant_id)
            if not applied:
                applied = self._apply_entity_scopes(
                    ctx,
                    user.id,
                    self._resolve_company_ids(ctx, emp, None),
                    default_company_id=emp.company_id,
                )
        self._rbac.invalidate_user(user.id)
        self._users.revoke_all_sessions(
            ctx.tenant_id, user.id, revoked_by=ctx.user_id
        )
        # Do not SMTP here — mail hangs/timeouts were rolling back the whole
        # assign. Password is returned in the API; use Passwords tab to email later.
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.module_user.assigned",
            user_id=user.id,
            details_json={"by": str(ctx.user_id), "employee_id": str(emp.id)},
        )
        return self._to_record(
            emp,
            user,
            login_created=login_created,
            temporary_password=temporary_password,
            email_sent=False,
            company_ids=applied,
        )

    def _ensure_module_admins(self, ctx: TenantContext, user_id: UUID) -> None:
        """Grant module-admin on every product module (system Admin = full admin)."""
        for module_key in ERP_MODULE_KEYS:
            row = self._modules.get_assignment(ctx.tenant_id, user_id, module_key)
            if row is None:
                self._modules.add_member(
                    tenant_id=ctx.tenant_id,
                    user_id=user_id,
                    module_key=module_key,
                    assigned_by=ctx.user_id,
                    role=MODULE_ROLE_ADMIN,
                )
            elif (row.role or MODULE_ROLE_MEMBER) != MODULE_ROLE_ADMIN:
                self._modules.update_role(row, MODULE_ROLE_ADMIN)

    def set_entities(
        self,
        ctx: TenantContext,
        employee_id: UUID,
        company_ids: list[UUID],
    ) -> HrAdminRecord:
        emp = self._employee(ctx, employee_id)
        user = self._require_hr_member(ctx, emp)
        _k, _u, access_role_id, _n = self._nav_fields(ctx.tenant_id, user.id)
        if access_role_id is None:
            self._apply_access_role(ctx, user.id, None)
        ids = self._resolve_company_ids(ctx, emp, company_ids, require_nonempty=True)
        applied = self._apply_entity_scopes(
            ctx, user.id, ids, default_company_id=emp.company_id
        )
        # Always re-auth so Redis session company / all_companies cannot outlive new scopes.
        self._users.revoke_all_sessions(ctx.tenant_id, user.id, revoked_by=ctx.user_id)
        self._rbac.invalidate_user(user.id)
        return self._to_record(emp, user, login_created=False, company_ids=applied)

    def reset_password(self, ctx: TenantContext, employee_id: UUID) -> HrAdminPasswordResponse:
        emp = self._employee(ctx, employee_id)
        user = self._require_hr_member(ctx, emp)
        password = generate_hr_login_password()
        self._apply_password(ctx, user, password)
        display_name = f"{emp.first_name} {emp.last_name}".strip()
        _keys, _unrestricted, _rid, access_role_name = self._nav_fields(
            ctx.tenant_id, user.id
        )
        # Never fail the reset when SMTP is down — return the temp password instead.
        email_sent = self._send_login_password_email(
            display_name=display_name,
            email=user.email,
            password=password,
            role_name=access_role_name,
            required=False,
        )
        return HrAdminPasswordResponse(
            employee_id=emp.id,
            display_name=display_name,
            email=user.email,
            temporary_password=None if email_sent else password,
            email_sent=email_sent,
        )

    def revoke(self, ctx: TenantContext, employee_id: UUID) -> None:
        emp = self._employee(ctx, employee_id)
        if not emp.user_id:
            raise AppException("Employee has no login account")

        if self._is_org_hr_module_admin(ctx.tenant_id, emp.user_id):
            raise AppException(
                "Cannot revoke Organization-assigned HR module admin from this panel"
            )

        row = self._modules.get_assignment(ctx.tenant_id, emp.user_id, HR_MODULE_KEY)
        if row is not None and row.role == MODULE_ROLE_MEMBER:
            self._modules.delete_assignment(row)

        self._revoke_role_link(ctx.tenant_id, emp.user_id, HR_ADMIN_ROLE_CODE, revoked_by=ctx.user_id)
        self._revoke_role_link(ctx.tenant_id, emp.user_id, HR_MEMBER_ROLE_CODE, revoked_by=ctx.user_id)
        self._revoke_role_link(
            ctx.tenant_id, emp.user_id, SYSTEM_ADMIN_ROLE_CODE, revoked_by=ctx.user_id
        )
        # Drop any custom HRAR_* role links for this user.
        for role in HrAccessRoleRepository(self._db).list_rows(ctx.tenant_id):
            if role.sec_role_id:
                self._users.revoke_role(
                    tenant_id=ctx.tenant_id,
                    user_id=emp.user_id,
                    role_id=role.sec_role_id,
                )
        self._nav.soft_delete(ctx.tenant_id, emp.user_id, ctx.user_id)
        home = [emp.company_id] if emp.company_id else []
        self._apply_entity_scopes(
            ctx, emp.user_id, home, default_company_id=emp.company_id
        )
        self._rbac.invalidate_user(emp.user_id)
        self._users.revoke_all_sessions(
            ctx.tenant_id, emp.user_id, revoked_by=ctx.user_id
        )
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="hr.module_user.revoked",
            user_id=emp.user_id,
            details_json={"by": str(ctx.user_id), "employee_id": str(emp.id)},
        )

    def list_activity(self, ctx: TenantContext, *, limit: int = 200) -> list[HrActivityLogRecord]:
        cap = max(1, min(limit, 500))
        logs = list(
            self._db.scalars(
                select(AuditLog)
                .where(AuditLog.tenant_id == ctx.tenant_id)
                .order_by(AuditLog.performed_at.desc())
                .limit(cap)
            ).all()
        )
        events = list(
            self._db.scalars(
                select(AuditEvent)
                .where(AuditEvent.tenant_id == ctx.tenant_id)
                .order_by(AuditEvent.performed_at.desc())
                .limit(cap)
            ).all()
        )
        actor_ids = {row.performed_by for row in logs if row.performed_by} | {
            row.user_id for row in events if row.user_id
        }
        email_by_id: dict[UUID, str] = {}
        name_by_id: dict[UUID, str] = {}
        if actor_ids:
            users = self._db.scalars(select(SecUser).where(SecUser.id.in_(actor_ids))).all()
            for user in users:
                email_by_id[user.id] = user.email
                name_by_id[user.id] = user.display_name

        combined: list[HrActivityLogRecord] = []
        for row in logs:
            combined.append(
                HrActivityLogRecord(
                    id=row.id,
                    occurred_at=row.performed_at,
                    kind="change",
                    action=row.operation,
                    entity_name=row.entity_name,
                    actor_name=name_by_id.get(row.performed_by) if row.performed_by else None,
                    actor_email=email_by_id.get(row.performed_by) if row.performed_by else None,
                    summary=_brief_payload(row.new_value or row.old_value),
                )
            )
        for row in events:
            combined.append(
                HrActivityLogRecord(
                    id=row.id,
                    occurred_at=row.performed_at,
                    kind="event",
                    action=row.event_type,
                    entity_name=None,
                    actor_name=name_by_id.get(row.user_id) if row.user_id else None,
                    actor_email=email_by_id.get(row.user_id) if row.user_id else None,
                    summary=_brief_payload(row.details_json),
                )
            )
        combined.sort(key=lambda item: item.occurred_at, reverse=True)
        return combined[:cap]
