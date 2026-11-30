"""Repository for named HR access roles."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from modules.hr.models.hr_access_role import HrAccessRole

_ENSURE_SQL = """
CREATE TABLE IF NOT EXISTS hr.hr_access_role (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL,
    role_code VARCHAR(80) NOT NULL,
    role_name VARCHAR(150) NOT NULL,
    description TEXT NULL,
    area_actions JSONB NOT NULL DEFAULT '{}'::jsonb,
    nav_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
    sec_role_id UUID NULL,
    is_system BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by UUID NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    deleted_at TIMESTAMPTZ NULL,
    deleted_by UUID NULL,
    version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_hr_access_role_code
    ON hr.hr_access_role (tenant_id, role_code)
    WHERE is_deleted = false;
ALTER TABLE hr.hr_admin_nav_access
    ADD COLUMN IF NOT EXISTS access_role_id UUID NULL;
CREATE INDEX IF NOT EXISTS ix_hr_admin_nav_access_role
    ON hr.hr_admin_nav_access (access_role_id)
    WHERE access_role_id IS NOT NULL AND is_deleted = false;
"""


class HrAccessRoleRepository:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._ensured = False

    def ensure_schema(self) -> None:
        """Ensure role tables exist without DDL on the hot path.

        Running ALTER TABLE on a second connection while this session already
        holds an open transaction deadlocks (AccessExclusiveLock vs row locks).
        Skip DDL entirely when the schema is already present.
        """
        if self._ensured:
            return
        bind = self._db.get_bind()
        with bind.connect() as conn:
            ready = conn.execute(
                text(
                    """
                    select
                      exists (
                        select 1 from information_schema.tables
                        where table_schema = 'hr' and table_name = 'hr_access_role'
                      )
                      and exists (
                        select 1 from information_schema.columns
                        where table_schema = 'hr'
                          and table_name = 'hr_admin_nav_access'
                          and column_name = 'access_role_id'
                      )
                    """
                )
            ).scalar()
            if ready:
                self._ensured = True
                return
            # First-time bootstrap only — never during an open business txn.
            conn = conn.execution_options(isolation_level="AUTOCOMMIT")
            for stmt in _ENSURE_SQL.split(";"):
                sql = stmt.strip()
                if sql:
                    conn.execute(text(sql))
        self._ensured = True

    def get(self, tenant_id: UUID, row_id: UUID) -> HrAccessRole | None:
        self.ensure_schema()
        return self._db.scalar(
            select(HrAccessRole).where(
                HrAccessRole.tenant_id == tenant_id,
                HrAccessRole.id == row_id,
                HrAccessRole.is_deleted.is_(False),
            )
        )

    def get_by_code(self, tenant_id: UUID, role_code: str) -> HrAccessRole | None:
        self.ensure_schema()
        return self._db.scalar(
            select(HrAccessRole).where(
                HrAccessRole.tenant_id == tenant_id,
                HrAccessRole.role_code == role_code,
                HrAccessRole.is_deleted.is_(False),
            )
        )

    def list_rows(self, tenant_id: UUID) -> list[HrAccessRole]:
        self.ensure_schema()
        return list(
            self._db.scalars(
                select(HrAccessRole)
                .where(
                    HrAccessRole.tenant_id == tenant_id,
                    HrAccessRole.is_deleted.is_(False),
                )
                .order_by(HrAccessRole.is_system.desc(), HrAccessRole.role_name.asc())
            ).all()
        )

    def create(
        self,
        *,
        tenant_id: UUID,
        role_code: str,
        role_name: str,
        description: str | None,
        area_actions: dict,
        nav_keys: list[str],
        sec_role_id: UUID | None,
        is_system: bool,
        actor_id: UUID | None,
    ) -> HrAccessRole:
        self.ensure_schema()
        now = datetime.now(timezone.utc)
        row = HrAccessRole(
            id=uuid4(),
            tenant_id=tenant_id,
            role_code=role_code,
            role_name=role_name,
            description=description,
            area_actions=area_actions,
            nav_keys=nav_keys,
            sec_role_id=sec_role_id,
            is_system=is_system,
            created_by=actor_id,
            updated_by=actor_id,
            created_at=now,
            updated_at=now,
        )
        self._db.add(row)
        self._db.flush()
        return row

    def soft_delete(self, row: HrAccessRole, actor_id: UUID | None) -> None:
        row.is_deleted = True
        row.deleted_at = datetime.now(timezone.utc)
        row.deleted_by = actor_id
        row.updated_by = actor_id
        row.version = int(row.version or 1) + 1
        self._db.flush()
