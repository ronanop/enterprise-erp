"""Comp Off request + biometric device / punch repositories."""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.biometric_device import HrBiometricDevice
from modules.hr.models.biometric_punch import HrBiometricPunch
from modules.hr.models.compoff_request import HrCompoffRequest
from modules.hr.repository.base import HrScopedRepository, utcnow


class CompoffRequestRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> HrCompoffRequest | None:
        stmt = select(HrCompoffRequest).where(
            HrCompoffRequest.id == row_id,
            HrCompoffRequest.is_deleted.is_(False),
        )
        stmt = self.apply_hr_filter(stmt, HrCompoffRequest, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_rows(self, ctx: TenantContext, company_id: UUID | None):
        stmt = select(HrCompoffRequest).where(HrCompoffRequest.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrCompoffRequest.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrCompoffRequest, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> HrCompoffRequest:
        row = HrCompoffRequest(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> HrCompoffRequest | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row


_ENSURE_BIO_DEVICE_ADMS_SQL = """
ALTER TABLE hr.hr_biometric_device
    ADD COLUMN IF NOT EXISTS serial_number VARCHAR(64) NULL;
ALTER TABLE hr.hr_biometric_device
    ADD COLUMN IF NOT EXISTS sync_mode VARCHAR(20) NOT NULL DEFAULT 'pull';
ALTER TABLE hr.hr_biometric_device
    ADD COLUMN IF NOT EXISTS last_adms_at TIMESTAMPTZ NULL;
ALTER TABLE hr.hr_biometric_device
    ADD COLUMN IF NOT EXISTS adms_stamp VARCHAR(64) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uk_hr_bio_device_serial
    ON hr.hr_biometric_device (serial_number)
    WHERE serial_number IS NOT NULL AND is_deleted = false;
"""

# Process-wide: DDL once. Per-request flags re-ran ALTER on every list and could
# wait minutes for AccessExclusiveLock while Celery held a long ZK transaction.
_ADMS_COLUMNS_ENSURED = False


class BiometricDeviceRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def ensure_adms_columns(self) -> None:
        global _ADMS_COLUMNS_ENSURED
        if _ADMS_COLUMNS_ENSURED:
            return
        from sqlalchemy import text

        # DDL on a side connection so we never commit/rollback the request session
        # mid-flight (that was expiring ORM rows and making list/connectivity flaky).
        bind = self.db.get_bind()
        with bind.connect() as conn:
            conn = conn.execution_options(isolation_level="AUTOCOMMIT")
            for stmt in _ENSURE_BIO_DEVICE_ADMS_SQL.split(";"):
                sql = stmt.strip()
                if sql:
                    conn.execute(text(sql))
        _ADMS_COLUMNS_ENSURED = True

    def get(self, ctx: TenantContext, row_id: UUID) -> HrBiometricDevice | None:
        stmt = select(HrBiometricDevice).where(
            HrBiometricDevice.id == row_id,
            HrBiometricDevice.is_deleted.is_(False),
        )
        # Devices are company masters (IP/port) — do not hide by session branch.
        stmt = self.apply_hr_filter(stmt, HrBiometricDevice, ctx, branch_scoped=False)
        return self.db.scalar(stmt)

    def list_rows(self, ctx: TenantContext, company_id: UUID | None):
        stmt = select(HrBiometricDevice).where(HrBiometricDevice.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrBiometricDevice.company_id == company_id)
        # Devices are company masters — do not hide by session branch.
        stmt = self.apply_hr_filter(stmt, HrBiometricDevice, ctx, branch_scoped=False)
        return list(self.db.scalars(stmt).all())

    def get_by_code(self, ctx: TenantContext, company_id: UUID, device_code: str):
        stmt = select(HrBiometricDevice).where(
            HrBiometricDevice.company_id == company_id,
            HrBiometricDevice.device_code == device_code,
            HrBiometricDevice.is_deleted.is_(False),
        )
        stmt = self.apply_hr_filter(stmt, HrBiometricDevice, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def get_by_serial(self, serial_number: str) -> HrBiometricDevice | None:
        """ADMS lookup — device identifies itself by ZK serial (no JWT)."""
        self.ensure_adms_columns()
        sn = (serial_number or "").strip().upper()
        if not sn:
            return None
        return self.db.scalar(
            select(HrBiometricDevice).where(
                func.upper(HrBiometricDevice.serial_number) == sn,
                HrBiometricDevice.is_deleted.is_(False),
                HrBiometricDevice.status == "active",
            )
        )

    def get_by_code_including_deleted(
        self, ctx: TenantContext, company_id: UUID, device_code: str
    ) -> HrBiometricDevice | None:
        """Unique (company_id, device_code) is company-wide — do not branch-filter."""
        stmt = select(HrBiometricDevice).where(
            HrBiometricDevice.tenant_id == ctx.tenant_id,
            HrBiometricDevice.company_id == company_id,
            HrBiometricDevice.device_code == device_code,
        )
        return self.db.scalar(stmt)

    def create(self, ctx: TenantContext, **fields) -> HrBiometricDevice:
        row = HrBiometricDevice(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> HrBiometricDevice | None:
        """Apply PATCH fields as given (including explicit None to clear nullable cols)."""
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete(self, ctx: TenantContext, row_id: UUID) -> bool:
        row = self.get(ctx, row_id)
        if row is None:
            return False
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return True


class BiometricPunchRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def find_live(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        device_code: str,
        employee_code_raw: str,
        punched_at: datetime,
        device_id: UUID | None = None,
    ) -> HrBiometricPunch | None:
        # Prefer stable device_id match so renamed device codes do not re-insert.
        if device_id is not None:
            by_id = select(HrBiometricPunch).where(
                HrBiometricPunch.company_id == company_id,
                HrBiometricPunch.device_id == device_id,
                HrBiometricPunch.employee_code_raw == employee_code_raw,
                HrBiometricPunch.punched_at == punched_at,
                HrBiometricPunch.is_deleted.is_(False),
            )
            by_id = self.apply_hr_filter(by_id, HrBiometricPunch, ctx, branch_scoped=True)
            found = self.db.scalar(by_id)
            if found is not None:
                return found
        stmt = select(HrBiometricPunch).where(
            HrBiometricPunch.company_id == company_id,
            HrBiometricPunch.device_code == device_code,
            HrBiometricPunch.employee_code_raw == employee_code_raw,
            HrBiometricPunch.punched_at == punched_at,
            HrBiometricPunch.is_deleted.is_(False),
        )
        stmt = self.apply_hr_filter(stmt, HrBiometricPunch, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def max_punched_at_for_device(self, device_id: UUID) -> datetime | None:
        """Latest punch already stored for this device (incremental sync watermark)."""
        return self.db.scalar(
            select(func.max(HrBiometricPunch.punched_at)).where(
                HrBiometricPunch.device_id == device_id,
                HrBiometricPunch.is_deleted.is_(False),
            )
        )

    def upsert(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        branch_id: UUID,
        device_id: UUID | None,
        device_code: str,
        employee_id: UUID | None,
        employee_code_raw: str,
        punched_at: datetime,
        attendance_date: date,
        notes: str | None = None,
    ) -> tuple[HrBiometricPunch, bool]:
        """Insert punch if new. Returns (row, created)."""
        existing = self.find_live(
            ctx,
            company_id=company_id,
            device_code=device_code,
            employee_code_raw=employee_code_raw,
            punched_at=punched_at,
            device_id=device_id,
        )
        if existing is not None:
            # Backfill employee match if a later sync resolves the code.
            if employee_id and existing.employee_id is None:
                existing.employee_id = employee_id
                existing.updated_at = utcnow()
                existing.updated_by = ctx.user_id
                existing.version = int(existing.version or 1) + 1
                self.db.flush()
            # Keep device_code current when the device was renamed after first sync.
            if existing.device_code != device_code:
                existing.device_code = device_code
                existing.updated_at = utcnow()
                existing.updated_by = ctx.user_id
                existing.version = int(existing.version or 1) + 1
                self.db.flush()
            return existing, False

        row = HrBiometricPunch(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=company_id,
            branch_id=branch_id,
            device_id=device_id,
            device_code=device_code,
            employee_id=employee_id,
            employee_code_raw=employee_code_raw,
            punched_at=punched_at,
            attendance_date=attendance_date,
            notes=notes,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self.db.add(row)
        try:
            # Savepoint so a duplicate key does not abort the whole sync batch.
            with self.db.begin_nested():
                self.db.flush()
        except IntegrityError:
            existing = self.find_live(
                ctx,
                company_id=company_id,
                device_code=device_code,
                employee_code_raw=employee_code_raw,
                punched_at=punched_at,
                device_id=device_id,
            )
            if existing is not None:
                return existing, False
            raise
        return row, True

    def list_for_employee_date(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        employee_id: UUID,
        attendance_date: date,
    ) -> list[HrBiometricPunch]:
        stmt = (
            select(HrBiometricPunch)
            .where(
                HrBiometricPunch.company_id == company_id,
                HrBiometricPunch.employee_id == employee_id,
                HrBiometricPunch.attendance_date == attendance_date,
                HrBiometricPunch.is_deleted.is_(False),
            )
            .order_by(HrBiometricPunch.punched_at.asc())
        )
        stmt = self.apply_hr_filter(stmt, HrBiometricPunch, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def list_for_employee(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None,
        employee_id: UUID,
        date_from: date | None = None,
        date_to: date | None = None,
        limit: int = 500,
    ) -> list[HrBiometricPunch]:
        stmt = select(HrBiometricPunch).where(
            HrBiometricPunch.employee_id == employee_id,
            HrBiometricPunch.is_deleted.is_(False),
        )
        if company_id is not None:
            stmt = stmt.where(HrBiometricPunch.company_id == company_id)
        if date_from is not None:
            stmt = stmt.where(HrBiometricPunch.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrBiometricPunch.attendance_date <= date_to)
        stmt = self.apply_hr_filter(stmt, HrBiometricPunch, ctx, branch_scoped=True)
        stmt = stmt.order_by(HrBiometricPunch.punched_at.desc()).limit(max(1, min(limit, 2000)))
        return list(self.db.scalars(stmt).all())

    def list_for_device(
        self,
        ctx: TenantContext,
        *,
        device_id: UUID,
        date_from: date | None = None,
        date_to: date | None = None,
        limit: int = 200,
    ) -> list[HrBiometricPunch]:
        # Device feed is machine-centric: show every punch for this device across
        # employee branches (punch.branch_id follows the employee, not the device).
        stmt = select(HrBiometricPunch).where(
            HrBiometricPunch.device_id == device_id,
            HrBiometricPunch.is_deleted.is_(False),
        )
        if date_from is not None:
            stmt = stmt.where(HrBiometricPunch.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrBiometricPunch.attendance_date <= date_to)
        stmt = self.apply_hr_filter(stmt, HrBiometricPunch, ctx, branch_scoped=False)
        stmt = stmt.order_by(HrBiometricPunch.punched_at.desc()).limit(max(1, min(limit, 1000)))
        return list(self.db.scalars(stmt).all())

    def list_unmatched_for_device(
        self,
        ctx: TenantContext,
        *,
        device_id: UUID,
        limit: int = 5000,
    ) -> list[HrBiometricPunch]:
        """Punches stored for this device that never resolved to an HR employee."""
        stmt = (
            select(HrBiometricPunch)
            .where(
                HrBiometricPunch.device_id == device_id,
                HrBiometricPunch.employee_id.is_(None),
                HrBiometricPunch.is_deleted.is_(False),
            )
            .order_by(HrBiometricPunch.punched_at.asc())
            .limit(max(1, min(limit, 20000)))
        )
        stmt = self.apply_hr_filter(stmt, HrBiometricPunch, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def list_for_date_range(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None,
        date_from: date | None = None,
        date_to: date | None = None,
        limit: int = 5000,
    ) -> list[HrBiometricPunch]:
        """All punches in a date window (attendance register enrichment)."""
        stmt = select(HrBiometricPunch).where(HrBiometricPunch.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrBiometricPunch.company_id == company_id)
        if date_from is not None:
            stmt = stmt.where(HrBiometricPunch.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrBiometricPunch.attendance_date <= date_to)
        stmt = self.apply_hr_filter(stmt, HrBiometricPunch, ctx, branch_scoped=True)
        stmt = stmt.order_by(HrBiometricPunch.punched_at.asc()).limit(max(1, min(limit, 10000)))
        return list(self.db.scalars(stmt).all())
