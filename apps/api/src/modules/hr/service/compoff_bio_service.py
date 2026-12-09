"""Comp Off Emp→Mgr→HR allocation + biometric device sync services."""

from __future__ import annotations

import hmac
import logging
import re
import secrets
import socket
import threading
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy.orm import Session

try:
    from zk import ZK
    from zk.exception import ZKErrorResponse, ZKNetworkError
except ModuleNotFoundError:  # optional runtime dep (pyzk) - not always in the API image
    ZK = None  # type: ignore[misc, assignment]

    class ZKErrorResponse(Exception):
        """Fallback when pyzk is not installed."""

    class ZKNetworkError(Exception):
        """Fallback when pyzk is not installed."""

from core.exceptions import AppException, ConflictException, NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.repository.base import hash_token
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.hr.adapters.master_data_port import HrMasterDataAdapter
from modules.hr.domain.enums import AttendanceSource
from modules.hr.domain.exceptions import InvalidLeaveRequestState
from modules.hr.schemas import (
    BiometricDeviceFeedResponse,
    BiometricDeviceLiveLogItem,
    BiometricDeviceResponse,
    BiometricPunchResponse,
)
from modules.hr.repository.attendance_repository import AttendanceRepository
from modules.hr.repository.compoff_bio_repository import (
    BiometricDeviceRepository,
    BiometricPunchRepository,
    CompoffRequestRepository,
)
from modules.hr.repository.employment_repository import EmploymentRepository
from modules.hr.repository.management_group_repository import ManagementGroupRepository
from modules.hr.repository.shift_assignment_repository import ShiftAssignmentRepository
from modules.hr.repository.shift_repository import ShiftRepository
from modules.hr.service.attendance_service import AttendanceService
from modules.hr.service.attendance_policy_apply import AttendancePolicyApplyService
from modules.hr.service.attendance_policy_service import AttendanceRuleService
from modules.hr.service.hr_scope_validator import HrScopeValidator
from modules.hr.service.leave_service import LeaveBalanceService


class CompoffRequestService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = CompoffRequestRepository(db)
        self._balances = LeaveBalanceService(db)
        self._rules = AttendanceRuleService(db)
        self._scope = HrScopeValidator(db)
        self._master = HrMasterDataAdapter(db)
        self._audit = PlatformAuditFacade(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Comp Off request not found")
        return row

    def suggest_days(self, ctx: TenantContext, company_id: UUID, hours: Decimal) -> Decimal:
        rule = self._rules.get_active(ctx, company_id)
        half = Decimal(str(getattr(rule, "compoff_half_day_hours", 4) or 4)) if rule else Decimal("4")
        full = Decimal(str(getattr(rule, "compoff_full_day_hours", 8) or 8)) if rule else Decimal("8")
        if hours >= full:
            return Decimal("1")
        if hours >= half:
            return Decimal("0.5")
        return Decimal("0")

    def create(
        self,
        ctx: TenantContext,
        *,
        branch_id: UUID,
        employee_id: UUID,
        earned_date: date,
        extra_hours: Decimal | float,
        company_id: UUID | None = None,
        requested_days: Decimal | float | None = None,
        reason: str | None = None,
        status: str = "draft",
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        self._master.get_employee(ctx, employee_id)
        hours = Decimal(str(extra_hours))
        if hours <= 0:
            raise AppException("extra_hours must be positive")
        days = Decimal(str(requested_days)) if requested_days is not None else self.suggest_days(ctx, cid, hours)
        if days <= 0:
            raise AppException("Hours below Comp Off half-day threshold")
        return self._repo.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            employee_id=employee_id,
            earned_date=earned_date,
            extra_hours=hours,
            requested_days=days,
            reason=reason,
            status=status,
        )

    def submit(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        if row.status != "draft":
            raise InvalidLeaveRequestState("Only draft Comp Off requests can be submitted")
        updated = self._repo.update(ctx, row_id, status="submitted")
        try:
            from modules.hr.service.hr_notify import notify_employee

            notify_employee(
                self._db,
                tenant_id=ctx.tenant_id,
                employee_id=row.employee_id,
                template_code="hr.compoff_submitted",
                template_name="Comp Off Submitted",
                event_type="hr.compoff_submitted",
                title="Comp Off request submitted",
                body=f"Comp Off for {row.earned_date} ({row.requested_days} day(s)) pending manager approval.",
                kind="compoff",
            )
        except Exception:
            pass
        return updated

    def manager_approve(self, ctx: TenantContext, row_id: UUID, *, approver_employee_id: UUID | None = None):
        row = self.get(ctx, row_id)
        if row.status != "submitted":
            raise InvalidLeaveRequestState("Only submitted Comp Off requests can be manager-approved")
        updated = self._repo.update(
            ctx,
            row_id,
            status="manager_approved",
            manager_approver_id=approver_employee_id,
        )
        try:
            from modules.ess.integration.writeback import push_decision_for_row

            push_decision_for_row(
                resource="compoff",
                row=updated or row,
                status="manager_approved",
            )
        except Exception:
            pass
        return updated

    def approve(self, ctx: TenantContext, row_id: UUID, *, approver_employee_id: UUID | None = None):
        row = self.get(ctx, row_id)
        if row.status not in {"submitted", "manager_approved"}:
            raise InvalidLeaveRequestState("Comp Off must be submitted or manager-approved for HR allocation")
        self._balances.credit_compoff(
            ctx,
            branch_id=row.branch_id,
            employee_id=row.employee_id,
            days=row.requested_days,
            company_id=row.company_id,
            reason=f"compoff_request:{row.id}:{row.earned_date.isoformat()}",
            earned_date=row.earned_date,
        )
        updated = self._repo.update(
            ctx,
            row_id,
            status="approved",
            hr_approver_id=approver_employee_id,
            decided_at=datetime.now(timezone.utc),
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_compoff_request",
            entity_id=row_id,
            operation="approve",
            performed_by=ctx.user_id,
        )
        try:
            from modules.ess.integration.writeback import push_decision_for_row

            push_decision_for_row(resource="compoff", row=updated or row, status="approved")
        except Exception:
            pass
        try:
            from modules.hr.service.hr_notify import notify_employee

            notify_employee(
                self._db,
                tenant_id=ctx.tenant_id,
                employee_id=row.employee_id,
                template_code="hr.compoff_approved",
                template_name="Comp Off Allocated",
                event_type="hr.compoff_approved",
                title="Comp Off allocated",
                body=f"{row.requested_days} Comp Off day(s) credited for {row.earned_date}.",
                kind="compoff",
            )
        except Exception:
            pass
        return updated

    def reject(self, ctx: TenantContext, row_id: UUID, *, approver_employee_id: UUID | None = None):
        row = self.get(ctx, row_id)
        if row.status not in {"submitted", "manager_approved"}:
            raise InvalidLeaveRequestState("Only submitted/manager-approved Comp Off can be rejected")
        updated = self._repo.update(
            ctx,
            row_id,
            status="rejected",
            hr_approver_id=approver_employee_id,
            decided_at=datetime.now(timezone.utc),
        )
        try:
            from modules.ess.integration.writeback import push_decision_for_row

            push_decision_for_row(resource="compoff", row=updated or row, status="rejected")
        except Exception:
            pass
        return updated


logger = logging.getLogger(__name__)

# Devices with a manual (UI) punch pull currently running in this API process.
# A ZK full-log dump takes ~2-3 minutes, so the HTTP endpoint returns
# immediately and the pull runs as a background job instead of holding the
# request open until proxies (Next rewrite / Traefik) cut it with a 500.
_DOWNLOAD_JOBS: set[UUID] = set()
_DOWNLOAD_JOBS_LOCK = threading.Lock()

_DEVICE_LOCAL_TZ = timezone(timedelta(hours=5, minutes=30))
# ZK returns the full device history on every pull; we keep the last
# BIO_LOG_LOOKBACK_DAYS (default 30) locally. This used to be today-only,
# so any day the sync was down (device/API/network) never arrived later.
_LOG_LOOKBACK_DAYS = 0  # fallback when settings are unavailable; see _effective_lookback_days


def _effective_lookback_days(requested: int | None = None) -> int:
    """Lookback window for a pull: explicit request > BIO_LOG_LOOKBACK_DAYS > legacy."""
    value = requested
    if value is None:
        try:
            from core.config import settings

            value = int(settings.biometric_log_lookback_days or 0)
        except Exception:  # noqa: BLE001 - settings import must never break a pull
            value = _LOG_LOOKBACK_DAYS
    return max(0, min(int(value), 180))
# Re-scan a small overlap behind the watermark so missed / same-second punches
# are not permanently skipped after a partial sync.
_WATERMARK_OVERLAP = timedelta(minutes=5)
# K40 devices can store 50k–80k+ punches; full get_attendance may take ~2 minutes.
_ZK_PULL_TIMEOUT_SEC = 180


def _today_cutoff(now_local: datetime | None = None) -> datetime:
    """Start of today in device-local TZ (IST)."""
    now = now_local or datetime.now(_DEVICE_LOCAL_TZ)
    if now.tzinfo is None:
        now = now.replace(tzinfo=_DEVICE_LOCAL_TZ)
    else:
        now = now.astimezone(_DEVICE_LOCAL_TZ)
    return now.replace(hour=0, minute=0, second=0, microsecond=0)


_IPV4 = re.compile(
    r"^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$"
)


def _clean_ipv4(value: str | None, label: str) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    if not _IPV4.match(text):
        raise AppException(f"{label} must be an IPv4 address")
    return text


def _clean_comm_password(value: str | None) -> str | None:
    """ZKTeco Comm. password: empty or 0 means no password. Otherwise 1–6 digits."""
    if value is None:
        return None
    text = str(value).strip()
    if not text or text == "0":
        return "0"
    if not text.isdigit() or len(text) > 6:
        raise AppException("Communication password must be 0, or 1 to 6 digits")
    return text


class BiometricDeviceService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = BiometricDeviceRepository(db)
        self._punches = BiometricPunchRepository(db)
        self._attendance = AttendanceRepository(db)
        self._attendance_svc = AttendanceService(db)
        self._policy = AttendancePolicyApplyService(db)
        self._scope = HrScopeValidator(db)
        self._master = HrMasterDataAdapter(db)
        self._employment = EmploymentRepository(db)
        self._mgmt = ManagementGroupRepository(db)
        self._shift_assignments = ShiftAssignmentRepository(db)
        self._shifts = ShiftRepository(db)
        self._audit = PlatformAuditFacade(db)

    @staticmethod
    def _probe_device(ip: str | None, port: int | None) -> tuple[bool, str]:
        """Fast TCP reachability check for Status (Active = port open)."""
        if not ip or not port:
            return False, "Configure IP and port to connect to the device."
        host = str(ip).strip()
        port_i = int(port)
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(2.0)
        try:
            sock.connect((host, port_i))
            return True, f"Device reachable at {host}:{port_i}"
        except OSError as exc:
            return False, f"Cannot reach {host}:{port_i} - {exc}"
        except Exception as exc:  # noqa: BLE001 - probe must never fail the feed
            return False, f"Cannot reach {host}:{port_i} - {exc}"
        finally:
            try:
                sock.close()
            except OSError:
                pass

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Biometric device not found")
        return row

    def ping(self, ctx: TenantContext, row_id: UUID) -> dict:
        """Fast TCP reachability for the Status column (connected vs unreachable)."""
        device = self.get(ctx, row_id)
        reachable, message = self._probe_device(device.ip_address, device.port)
        return {
            "device_id": device.id,
            "reachable": reachable,
            "message": message,
        }

    def ping_all(self, ctx: TenantContext, company_id: UUID | None = None) -> list[dict]:
        """Probe every registered device once (Status column batch, in parallel)."""
        rows = self.list(ctx, company_id)

        def _one(device) -> dict:
            enabled = str(getattr(device, "status", "") or "").lower() == "active"
            if not enabled:
                return {
                    "device_id": device.id,
                    "reachable": False,
                    "enabled": False,
                    "message": "Device is disabled",
                }
            reachable, message = self._probe_device(device.ip_address, device.port)
            return {
                "device_id": device.id,
                "reachable": reachable,
                "enabled": True,
                "message": message,
            }

        if not rows:
            return []
        # Parallel probes so 3 devices finish in ~2s (not 6s sequential).
        with ThreadPoolExecutor(max_workers=min(8, len(rows))) as pool:
            return list(pool.map(_one, rows))

    def live_feed(
        self,
        ctx: TenantContext,
        row_id: UUID,
        *,
        days: int = 14,
        skip_probe: bool = False,
    ) -> BiometricDeviceFeedResponse:
        """Punch list from DB; optional short TCP probe for reachability banner."""
        from sqlalchemy import func, select

        from modules.hr.models.biometric_punch import HrBiometricPunch
        from modules.master_data.models.employee import MasterEmployee

        device = self.get(ctx, row_id)
        today = datetime.now(_DEVICE_LOCAL_TZ).date()
        window_days = max(1, min(days, 90))
        cutoff = today - timedelta(days=window_days)

        # Cap the drawer payload — show recent history without killing the Next proxy.
        punch_rows = self._punches.list_for_device(
            ctx,
            device_id=device.id,
            date_from=cutoff,
            date_to=today,
            limit=250,
        )
        today_punch_count = int(
            self._db.scalar(
                select(func.count())
                .select_from(HrBiometricPunch)
                .where(
                    HrBiometricPunch.device_id == device.id,
                    HrBiometricPunch.is_deleted.is_(False),
                    HrBiometricPunch.attendance_date == today,
                )
            )
            or 0
        )

        emp_ids = {p.employee_id for p in punch_rows if p.employee_id}
        emp_by_id: dict[UUID, MasterEmployee] = {}
        if emp_ids:
            for row in self._db.scalars(
                select(MasterEmployee).where(
                    MasterEmployee.id.in_(emp_ids),
                    MasterEmployee.is_deleted.is_(False),
                )
            ).all():
                emp_by_id[row.id] = row

        device_meta = {
            str(device.device_code): (
                str(device.device_name or "").strip() or None,
                str(device.location_text or "").strip() or None,
            ),
            str(device.id): (
                str(device.device_name or "").strip() or None,
                str(device.location_text or "").strip() or None,
            ),
        }
        punches: list[BiometricPunchResponse] = []
        for p in punch_rows:
            emp_name: str | None = None
            emp_code: str | None = p.employee_code_raw
            if p.employee_id and p.employee_id in emp_by_id:
                emp = emp_by_id[p.employee_id]
                emp_name = " ".join(
                    x for x in (emp.first_name, emp.last_name) if x
                ).strip() or None
                emp_code = str(emp.employee_code or p.employee_code_raw) or None
            punches.append(
                self._punch_to_response(
                    p,
                    device_meta=device_meta,
                    emp_code=emp_code,
                    emp_name=emp_name,
                )
            )

        punch_total = len(punch_rows)
        # Silent UI refreshes skip TCP probe so the drawer stays fast.
        if skip_probe:
            reachable = True
            probe_msg = (
                f"Showing saved punches for {device.ip_address or 'device'}"
                f"{f':{device.port}' if device.port else ''}"
            )
        else:
            reachable, probe_msg = self._probe_device(device.ip_address, device.port)
        if punch_total == 0:
            reachability_message = (
                f"{probe_msg} No punches saved in ERP for this device (last {window_days} days). "
                "Click Fetch punches to pull logs from the machine into the database."
            )
        else:
            reachability_message = (
                f"{probe_msg} Showing latest {punch_total} punch(es) already saved in ERP "
                f"(last {window_days} days). Background sync pulls new machine logs; "
                "this feed refreshes from ERP every 1 min."
            )
        return BiometricDeviceFeedResponse(
            device=BiometricDeviceResponse.model_validate(device),
            reachable=reachable,
            reachability_message=reachability_message,
            today_ingested_count=0,
            today_punch_count=today_punch_count,
            punches=punches,
            ingested_records=[],
        )

    def _device_meta_map(self, ctx: TenantContext, company_id: UUID | None) -> dict[str, tuple[str | None, str | None]]:
        """device_code → (device_name, location_text)."""
        out: dict[str, tuple[str | None, str | None]] = {}
        for d in self._repo.list_rows(ctx, company_id):
            code = str(getattr(d, "device_code", "") or "").strip()
            if not code:
                continue
            name = str(getattr(d, "device_name", "") or "").strip() or None
            loc = str(getattr(d, "location_text", "") or "").strip() or None
            out[code] = (name, loc)
            if d.id is not None:
                out[str(d.id)] = (name, loc)
        return out

    def _punch_to_response(
        self,
        p,
        *,
        device_meta: dict[str, tuple[str | None, str | None]],
        emp_code: str | None = None,
        emp_name: str | None = None,
    ) -> BiometricPunchResponse:
        meta = device_meta.get(str(p.device_code or "")) or (
            device_meta.get(str(p.device_id)) if p.device_id else None
        )
        device_name = meta[0] if meta else None
        device_location = meta[1] if meta else None
        if not device_name and str(p.device_code or "").upper() == "ESS":
            device_name = "ESS Integration"
        return BiometricPunchResponse(
            id=p.id,
            device_id=p.device_id,
            device_code=p.device_code,
            device_name=device_name,
            device_location=device_location,
            employee_id=p.employee_id,
            employee_code=emp_code or p.employee_code_raw,
            employee_name=emp_name,
            employee_code_raw=p.employee_code_raw,
            punched_at=p.punched_at,
            attendance_date=p.attendance_date,
            notes=p.notes,
        )

    def list_employee_punches(
        self,
        ctx: TenantContext,
        *,
        employee_id: UUID,
        company_id: UUID | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        limit: int = 500,
    ) -> list[BiometricPunchResponse]:
        cid = self._scope.resolve_company_id(ctx, company_id)
        rows = self._punches.list_for_employee(
            ctx,
            company_id=cid,
            employee_id=employee_id,
            date_from=date_from,
            date_to=date_to,
            limit=limit,
        )
        device_meta = self._device_meta_map(ctx, cid)
        emp_name: str | None = None
        emp_code: str | None = None
        try:
            emp = self._master.get_employee(ctx, employee_id)
            emp_name = " ".join(
                x for x in (getattr(emp, "first_name", None), getattr(emp, "last_name", None)) if x
            ).strip() or None
            emp_code = str(getattr(emp, "employee_code", None) or "") or None
        except Exception:
            pass
        return [
            self._punch_to_response(p, device_meta=device_meta, emp_code=emp_code, emp_name=emp_name)
            for p in rows
        ]

    def list_punches_for_range(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        limit: int = 5000,
    ) -> list[BiometricPunchResponse]:
        cid = self._scope.resolve_company_id(ctx, company_id)
        rows = self._punches.list_for_date_range(
            ctx,
            company_id=cid,
            date_from=date_from,
            date_to=date_to,
            limit=limit,
        )
        device_meta = self._device_meta_map(ctx, cid)
        return [self._punch_to_response(p, device_meta=device_meta) for p in rows]

    def resolve_shift_for_employee(
        self,
        ctx: TenantContext,
        company_id: UUID,
        employee_id: UUID,
        attendance_date: date,
    ) -> UUID | None:
        """Prefer active assignment → management-group default → general shift."""
        assignments = self._shift_assignments.list_for_employee(ctx, employee_id)
        active = []
        for a in assignments:
            if a.status not in {"active", "approved"}:
                continue
            if a.effective_from > attendance_date:
                continue
            if a.effective_to is not None and a.effective_to < attendance_date:
                continue
            active.append(a)
        if active:
            active.sort(key=lambda r: r.effective_from, reverse=True)
            return active[0].shift_id

        employment = self._employment.get_by_employee_id(ctx, employee_id)
        if employment and employment.management_group_id:
            group = self._mgmt.get(ctx, employment.management_group_id)
            if group and group.default_shift_id:
                return group.default_shift_id

        for shift in self._shifts.list_rows(ctx, company_id):
            if shift.status != "active":
                continue
            if str(shift.shift_type).lower() == "general":
                return shift.id
        for shift in self._shifts.list_rows(ctx, company_id):
            if shift.status == "active":
                return shift.id
        return None

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        # Do not run ensure_adms_columns here — ALTER can block for minutes while a
        # Celery ZK pull holds locks, which made the Biometric devices page time out.
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    @staticmethod
    def _normalize_sync_mode(value: str | None) -> str:
        mode = (value or "pull").strip().lower()
        if mode not in {"pull", "adms", "both"}:
            raise AppException("Sync mode must be pull, adms, or both")
        return mode

    @staticmethod
    def _normalize_serial(value: str | None) -> str | None:
        sn = (value or "").strip().upper()
        return sn or None

    def _validate_sync_requirements(
        self,
        *,
        sync_mode: str,
        ip_address: str | None,
        port: int | None,
        serial_number: str | None,
    ) -> None:
        if sync_mode in {"pull", "both"}:
            if not ip_address or not port:
                raise AppException("IP and port are required for pull / both sync modes")
        if sync_mode in {"adms", "both"} and not serial_number:
            raise AppException("Serial number is required for ADMS / both sync modes")

    def create(
        self,
        ctx: TenantContext,
        *,
        branch_id: UUID,
        device_code: str,
        device_name: str,
        company_id: UUID | None = None,
        device_model: str = "fingerprint_k40_timelabs",
        ip_address: str | None = None,
        port: int | None = None,
        subnet_mask: str | None = None,
        gateway: str | None = None,
        comm_password: str | None = None,
        location_text: str | None = None,
        serial_number: str | None = None,
        sync_mode: str = "pull",
        status: str = "active",
        generate_api_key: bool = True,
    ):
        # Module-wide HR admins resolve company_id as None — create must use branch.company_id.
        self._repo.ensure_adms_columns()
        self._scope.validate_branch_access(ctx, branch_id)
        cid = self._scope.resolve_create_company_id(
            ctx, branch_id=branch_id, company_id=company_id
        )
        if device_model not in {"fingerprint_k40_timelabs", "fingerprint_k40_zkteco_pro"}:
            raise AppException(f"Unsupported biometric device model: {device_model}")
        code = (device_code or "").strip()
        if not code:
            raise AppException("Device code is required")
        if ip_address is not None and not str(ip_address).strip():
            ip_address = None
        if port is not None and (port < 1 or port > 65535):
            raise AppException("Port must be between 1 and 65535")
        subnet_clean = _clean_ipv4(subnet_mask, "Subnet mask")
        gateway_clean = _clean_ipv4(gateway, "Gateway")
        comm_clean = _clean_comm_password(comm_password)
        mode = self._normalize_sync_mode(sync_mode)
        serial = self._normalize_serial(serial_number)
        ip_clean = ip_address.strip() if ip_address else None
        self._validate_sync_requirements(
            sync_mode=mode, ip_address=ip_clean, port=port, serial_number=serial
        )
        if serial:
            clash = self._repo.get_by_serial(serial)
            if clash is not None:
                raise ConflictException(
                    f"Serial '{serial}' is already registered on device {clash.device_code}"
                )

        existing = self._repo.get_by_code_including_deleted(ctx, cid, code)
        if existing is not None and not getattr(existing, "is_deleted", False):
            raise ConflictException(
                f"Device code '{code}' is already registered. Use a different code "
                f"(e.g. K40-02) or open the existing device."
            )

        plaintext: str | None = None
        api_key_hash = None
        if generate_api_key:
            plaintext = secrets.token_urlsafe(32)
            api_key_hash = hash_token(plaintext)

        # Soft-deleted row still holds the unique (company_id, device_code) — revive it.
        if existing is not None and getattr(existing, "is_deleted", False):
            existing.is_deleted = False
            existing.deleted_at = None
            existing.deleted_by = None
            existing.branch_id = branch_id
            existing.device_name = device_name
            existing.device_model = device_model
            existing.ip_address = ip_clean
            existing.port = port
            existing.subnet_mask = subnet_clean
            existing.gateway = gateway_clean
            existing.comm_password = comm_clean
            existing.location_text = location_text
            existing.serial_number = serial
            existing.sync_mode = mode
            existing.status = status
            if api_key_hash is not None:
                existing.api_key_hash = api_key_hash
            existing.updated_by = ctx.user_id
            self._db.flush()
            return existing, plaintext

        row = self._repo.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            device_code=code,
            device_name=device_name,
            device_model=device_model,
            ip_address=ip_clean,
            port=port,
            subnet_mask=subnet_clean,
            gateway=gateway_clean,
            comm_password=comm_clean,
            location_text=location_text,
            serial_number=serial,
            sync_mode=mode,
            status=status,
            api_key_hash=api_key_hash,
        )
        return row, plaintext

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        row = self.get(ctx, row_id)

        if "branch_id" in fields and fields["branch_id"] is not None:
            self._scope.validate_branch_access(ctx, fields["branch_id"])

        if "device_model" in fields and fields["device_model"] is not None:
            if fields["device_model"] not in {
                "fingerprint_k40_timelabs",
                "fingerprint_k40_zkteco_pro",
            }:
                raise AppException(f"Unsupported biometric device model: {fields['device_model']}")

        if "device_code" in fields and fields["device_code"] is not None:
            code = str(fields["device_code"]).strip()
            if not code:
                raise AppException("Device code is required")
            if code != row.device_code:
                clash = self._repo.get_by_code(ctx, row.company_id, code)
                if clash is not None and clash.id != row.id:
                    raise ConflictException(
                        f"Device code '{code}' is already registered. Use a different code."
                    )
            fields["device_code"] = code

        if "device_name" in fields and fields["device_name"] is not None:
            name = str(fields["device_name"]).strip()
            if not name:
                raise AppException("Device name is required")
            fields["device_name"] = name

        if "ip_address" in fields:
            ip = fields["ip_address"]
            if ip is not None and not str(ip).strip():
                fields["ip_address"] = None
            elif ip is not None:
                fields["ip_address"] = str(ip).strip()

        if "port" in fields and fields["port"] is not None:
            port = fields["port"]
            if port < 1 or port > 65535:
                raise AppException("Port must be between 1 and 65535")

        if "subnet_mask" in fields:
            fields["subnet_mask"] = _clean_ipv4(fields["subnet_mask"], "Subnet mask")
        if "gateway" in fields:
            fields["gateway"] = _clean_ipv4(fields["gateway"], "Gateway")
        if "comm_password" in fields:
            fields["comm_password"] = _clean_comm_password(fields["comm_password"])
        if "location_text" in fields:
            loc = fields["location_text"]
            if loc is None or not str(loc).strip():
                fields["location_text"] = None
            else:
                fields["location_text"] = str(loc).strip()

        if "sync_mode" in fields and fields["sync_mode"] is not None:
            fields["sync_mode"] = self._normalize_sync_mode(fields["sync_mode"])
        if "serial_number" in fields:
            fields["serial_number"] = self._normalize_serial(fields["serial_number"])
            serial = fields["serial_number"]
            if serial:
                clash = self._repo.get_by_serial(serial)
                if clash is not None and clash.id != row_id:
                    raise ConflictException(
                        f"Serial '{serial}' is already registered on device {clash.device_code}"
                    )

        next_mode = fields.get("sync_mode", row.sync_mode if row else "pull")
        next_ip = fields["ip_address"] if "ip_address" in fields else (row.ip_address if row else None)
        next_port = fields["port"] if "port" in fields else (row.port if row else None)
        next_serial = (
            fields["serial_number"]
            if "serial_number" in fields
            else (row.serial_number if row else None)
        )
        self._validate_sync_requirements(
            sync_mode=self._normalize_sync_mode(str(next_mode or "pull")),
            ip_address=str(next_ip).strip() if next_ip else None,
            port=int(next_port) if next_port is not None else None,
            serial_number=str(next_serial).strip().upper() if next_serial else None,
        )

        updated = self._repo.update(ctx, row_id, **fields)
        if updated is None:
            raise NotFoundException("Biometric device not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_biometric_device",
            entity_id=row_id,
            operation="update",
            performed_by=ctx.user_id,
        )
        return updated

    def delete(self, ctx: TenantContext, row_id: UUID) -> None:
        if not self._repo.soft_delete(ctx, row_id):
            raise NotFoundException("Biometric device not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_biometric_device",
            entity_id=row_id,
            operation="delete",
            performed_by=ctx.user_id,
        )

    def validate_download(self, ctx: TenantContext, row_id: UUID):
        """Fast, network-free checks so the UI fails instantly on misconfiguration."""
        device = self.get(ctx, row_id)
        mode = str(getattr(device, "sync_mode", None) or "pull").lower()
        if mode == "adms" and (not device.ip_address or not device.port):
            raise AppException(
                "This device is ADMS-only without LAN IP. Punches arrive when the machine "
                "pushes to the ADMS server URL — set IP/port (or sync mode both) to Fetch."
            )
        if device.status != "active":
            raise AppException("Biometric device is inactive")
        if ZK is None:
            raise AppException(
                "Biometric ZK library (pyzk) is not installed on this API server. "
                "Install pyzk to fetch device punches."
            )
        if not device.ip_address or not device.port:
            raise AppException("Set the device IP address and port before fetching punches.")
        return device

    def download_logs(
        self, ctx: TenantContext, row_id: UUID, *, lookback_days: int | None = None
    ) -> dict:
        """Pull attendance from the K40 over TCP and store it as biometric attendance.

        Manual Fetch is the admin's recovery action, so it backfills the
        whole lookback window instead of only what is newer than the last
        saved punch (device_sync dedupes, so re-sent logs are harmless).
        """
        device = self.validate_download(ctx, row_id)
        return self._fetch_punches_for_device(
            ctx, device, lookback_days=lookback_days, full_backfill=True
        )

    # -- Background manual download (long ZK pull must not hold HTTP open) --

    @classmethod
    def begin_download_job(cls, row_id: UUID) -> bool:
        """Claim the per-device background slot. False when a pull already runs."""
        with _DOWNLOAD_JOBS_LOCK:
            if row_id in _DOWNLOAD_JOBS:
                return False
            _DOWNLOAD_JOBS.add(row_id)
            return True

    @classmethod
    def end_download_job(cls, row_id: UUID) -> None:
        with _DOWNLOAD_JOBS_LOCK:
            _DOWNLOAD_JOBS.discard(row_id)

    @classmethod
    def run_download_job(
        cls, ctx: TenantContext, row_id: UUID, lookback_days: int | None = None
    ) -> None:
        """BackgroundTasks entrypoint: own DB session, commit, always release slot."""
        from database.session import SessionLocal

        db = SessionLocal()
        try:
            result = cls(db).download_logs(ctx, row_id, lookback_days=lookback_days)
            db.commit()
            logger.info("biometric background download done device=%s result=%s", row_id, result)
        except Exception:  # noqa: BLE001 - background job must not crash the API
            db.rollback()
            logger.exception("biometric background download failed device=%s", row_id)
        finally:
            db.close()
            cls.end_download_job(row_id)

    def _fetch_punches_for_device(
        self,
        ctx: TenantContext,
        device,
        *,
        lookback_days: int | None = None,
        full_backfill: bool = False,
    ) -> dict:
        # One pull per device at a time across API + Celery processes. Without
        # this, a manual Fetch and the 60s Celery pull dump the same 50k+ log
        # history twice and fight over punch upserts for minutes.
        from sqlalchemy import text

        lock_key = f"bio_pull:{device.id}"
        acquired = False
        try:
            acquired = bool(
                self._db.execute(
                    text("SELECT pg_try_advisory_lock(hashtext(:k))"), {"k": lock_key}
                ).scalar()
            )
        except Exception:  # noqa: BLE001 - non-Postgres/test session: proceed unlocked
            acquired = True
        if not acquired:
            raise AppException(
                f"Punch fetch already in progress for {device.device_code}. "
                "Wait for it to finish (a few minutes), then check the live feed."
            )
        try:
            return self._fetch_punches_for_device_locked(
                ctx, device, lookback_days=lookback_days, full_backfill=full_backfill
            )
        finally:
            if acquired:
                try:
                    self._db.execute(
                        text("SELECT pg_advisory_unlock(hashtext(:k))"), {"k": lock_key}
                    )
                except Exception:  # noqa: BLE001 - session is closing anyway
                    try:
                        self._db.rollback()
                    except Exception:  # noqa: BLE001
                        pass

    def _fetch_punches_for_device_locked(
        self,
        ctx: TenantContext,
        device,
        *,
        lookback_days: int | None = None,
        full_backfill: bool = False,
    ) -> dict:
        """TCP pull + ingest for one registered device row.

        Used for sync_mode pull/both, and as LAN catch-up for ADMS devices that still
        have IP/port (ADMS cloud push remains primary for pure ADMS).
        """
        if device.status != "active":
            raise AppException("Biometric device is inactive")
        if ZK is None:
            raise AppException(
                "Biometric ZK library (pyzk) is not installed on this API server. "
                "Install pyzk to fetch device punches."
            )
        if not device.ip_address or not device.port:
            raise AppException("Set the device IP address and port before fetching punches.")
        password = int(str(device.comm_password or "0").strip() or "0")
        host = str(device.ip_address).strip()
        port_i = int(device.port)
        # In-process pull (Windows multiprocessing Queue was hanging on large logs).
        # The device still dumps its full history; locally we keep the
        # lookback window (default 30 days) so days missed by an earlier
        # sync outage can still be recovered by a later pull.
        now_local = datetime.now(_DEVICE_LOCAL_TZ)
        effective_days = _effective_lookback_days(lookback_days)
        cutoff = _today_cutoff(now_local)
        if effective_days > 0:
            cutoff = min(cutoff, now_local - timedelta(days=effective_days))

        def _pull_filtered() -> list[dict]:
            # Fail fast when the device is offline — do not burn 60s×2 ZK timeouts
            # (that blocked the API/Celery and made /biometric-devices time out).
            reachable, probe_msg = self._probe_device(host, port_i)
            if not reachable:
                raise AppException(probe_msg)

            last_err: Exception | None = None
            # TCP first; UDP only if connect/handshake fails. Do not double-pull
            # 50k–80k logs (each dump can take 1–3 minutes on K40 Pro).
            # Connect/handshake uses a shorter timeout; large dumps still need headroom.
            for force_udp in (False, True):
                conn = None
                try:
                    terminal = ZK(
                        host,
                        port=port_i,
                        timeout=15,
                        password=password,
                        force_udp=force_udp,
                        ommit_ping=True,
                    )
                    conn = terminal.connect()
                    raw = conn.get_attendance() or []
                    logs: list[dict] = []
                    for log in raw:
                        user_id = str(getattr(log, "user_id", "") or "").strip()
                        stamped = getattr(log, "timestamp", None)
                        if not user_id or stamped is None:
                            continue
                        if not isinstance(stamped, datetime):
                            continue
                        if stamped.tzinfo is None:
                            stamped = stamped.replace(tzinfo=_DEVICE_LOCAL_TZ)
                        if stamped < cutoff:
                            continue
                        logs.append({"user_id": user_id, "timestamp": stamped})
                    return logs
                except (OSError, ZKNetworkError, ZKErrorResponse, Exception) as exc:  # noqa: BLE001
                    last_err = exc
                finally:
                    if conn is not None:
                        try:
                            conn.disconnect()
                        except (OSError, ZKNetworkError, ZKErrorResponse):
                            pass
            raise AppException(
                f"Cannot fetch punches from {host}:{port_i}. {last_err}"
            )

        # Run inline — ThreadPoolExecutor.__exit__ waits for the worker and on
        # Windows a timed-out ZK dump can block the API for minutes after timeout.
        try:
            raw_rows = _pull_filtered()
        except AppException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise AppException(
                f"Timed out or failed fetching punches from {host}:{port_i} "
                f"(device may hold 50k+ logs; today's punches are kept). "
                f"{exc}"
            ) from exc

        # Incremental watermark with overlap so partial syncs can catch up.
        # A full backfill (manual Fetch) ignores the watermark and re-sends
        # the whole window; device_sync dedupes punches already stored, and
        # attendance days are rebuilt from every forwarded punch.
        last_saved = self._punches.max_punched_at_for_device(device.id)
        if last_saved is not None and last_saved.tzinfo is None:
            last_saved = last_saved.replace(tzinfo=_DEVICE_LOCAL_TZ)
        watermark = cutoff
        if last_saved is not None and not full_backfill:
            candidate = last_saved - _WATERMARK_OVERLAP
            if candidate > cutoff:
                watermark = candidate

        punch_payloads: list[dict] = []
        logs_on_device = 0
        logs_already_saved = 0
        logs_new = 0
        for log in raw_rows:
            user_id = str(log.get("user_id") or "").strip()
            stamped = log.get("timestamp")
            if not user_id or stamped is None or not isinstance(stamped, datetime):
                continue
            if stamped.tzinfo is None:
                stamped = stamped.replace(tzinfo=_DEVICE_LOCAL_TZ)
            logs_on_device += 1
            if stamped < watermark:
                logs_already_saved += 1
                continue
            logs_new += 1
            punch_payloads.append(
                {
                    "employee_code": user_id.strip().upper(),
                    "attendance_date": stamped.astimezone(_DEVICE_LOCAL_TZ).date(),
                    "check_in_at": stamped,
                    "check_out_at": None,
                    "punch_events": [stamped],
                    "notes": f"biometric:{device.device_code}",
                }
            )

        if punch_payloads:
            result = self.device_sync(
                ctx,
                punches=punch_payloads,
                device_code=device.device_code,
                company_id=device.company_id,
                device_id=device.id,
                branch_id=device.branch_id,
            )
        else:
            result = {
                "created": 0,
                "updated": 0,
                "skipped": 0,
                "punch_created": 0,
                "punch_existing": 0,
                "total": 0,
            }
        # Relink unmatched punches only inside the same lookback window.
        relinked = self._relink_unmatched_punches(
            ctx, device, since=cutoff.date()
        )
        result["created"] = int(result.get("created") or 0) + int(relinked.get("created") or 0)
        result["updated"] = int(result.get("updated") or 0) + int(relinked.get("updated") or 0)
        result["relinked"] = int(relinked.get("relinked") or 0)
        # logs_read = new punches considered for ingest (keeps older UI fields working).
        result["logs_read"] = logs_new
        result["logs_on_device"] = logs_on_device
        result["logs_already_saved"] = logs_already_saved
        result["logs_new"] = logs_new
        result["lookback_days"] = effective_days
        result["lookback"] = "today" if effective_days == 0 else f"{effective_days}d"
        result["full_backfill"] = bool(full_backfill)
        result["since"] = watermark.isoformat()
        return result

    @classmethod
    def fetch_punches_all_active(cls, db: Session) -> dict:
        """Fetch today's punches from every active device with IP/port.

        Includes pull / both, and ADMS rows that still have LAN IP (catch-up).
        Pure ADMS (no IP) continues to rely on device push to the ADMS endpoint.
        """
        from uuid import uuid4

        from sqlalchemy import or_, select

        from modules.hr.models.biometric_device import HrBiometricDevice

        svc = cls(db)
        # Avoid DDL here — Celery already has a long-lived session; ALTER would
        # fight with concurrent API list/connectivity.
        devices = list(
            db.scalars(
                select(HrBiometricDevice).where(
                    HrBiometricDevice.is_deleted.is_(False),
                    HrBiometricDevice.status == "active",
                    HrBiometricDevice.ip_address.is_not(None),
                    HrBiometricDevice.port.is_not(None),
                    or_(
                        HrBiometricDevice.sync_mode.in_(("pull", "both", "adms")),
                        HrBiometricDevice.sync_mode.is_(None),
                    ),
                )
            ).all()
        )
        # Detach snapshot so we can commit/rollback per device without expiring the loop.
        device_snapshots = [
            {
                "id": d.id,
                "tenant_id": d.tenant_id,
                "company_id": d.company_id,
                "branch_id": d.branch_id,
                "device_code": d.device_code,
                "ip_address": d.ip_address,
                "port": d.port,
            }
            for d in devices
        ]
        system_user = uuid4()
        summary = {
            "devices": len(device_snapshots),
            "ok": 0,
            "failed": 0,
            "logs_read": 0,
            "created": 0,
            "updated": 0,
            "skipped": 0,
            "errors": [],
        }
        for snap in device_snapshots:
            # Re-load in a short transaction so ZK network I/O does not hold row locks
            # across every device (that blocked API /biometric-devices for minutes).
            device = db.get(HrBiometricDevice, snap["id"])
            if device is None or device.is_deleted or device.status != "active":
                continue
            ctx = TenantContext(
                tenant_id=device.tenant_id,
                user_id=system_user,
                user_type="super_admin",
                company_id=device.company_id,
                branch_id=device.branch_id,
            )
            try:
                result = svc._fetch_punches_for_device(ctx, device)
                db.commit()
                summary["ok"] += 1
                summary["logs_read"] += int(result.get("logs_read") or 0)
                summary["created"] += int(result.get("created") or 0)
                summary["updated"] += int(result.get("updated") or 0)
                summary["skipped"] += int(result.get("skipped") or 0)
            except Exception as exc:
                db.rollback()
                summary["failed"] += 1
                summary["errors"].append(
                    f"{snap['device_code']} ({snap['ip_address']}:{snap['port']}): {exc}"
                )
        return summary

    def rotate_api_key(self, ctx: TenantContext, device_id: UUID) -> str:
        row = self._repo.get(ctx, device_id)
        if row is None:
            raise NotFoundException("Biometric device not found")
        plaintext = secrets.token_urlsafe(32)
        self._repo.update(ctx, device_id, api_key_hash=hash_token(plaintext))
        return plaintext

    def verify_device_api_key(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None,
        device_code: str,
        api_key: str,
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        device = self._repo.get_by_code(ctx, cid, device_code)
        if device is None:
            raise NotFoundException(f"Biometric device '{device_code}' not found")
        if device.status != "active":
            raise AppException("Biometric device is inactive")
        if not device.api_key_hash:
            raise AppException("Device has no API key configured")
        if not hmac.compare_digest(hash_token(api_key), device.api_key_hash):
            raise AppException("Invalid device API key")
        return device

    def device_sync(
        self,
        ctx: TenantContext,
        *,
        punches: list[dict],
        device_code: str | None = None,
        company_id: UUID | None = None,
        api_key: str | None = None,
        device_id: UUID | None = None,
        branch_id: UUID | None = None,
    ) -> dict:
        """Store every punch, then rebuild each emp+date from ALL devices + attendance policy."""
        cid = self._scope.resolve_company_id(ctx, company_id)
        device = None
        # Trusted internal callers (LAN pull / ADMS ingest) pass device_id after
        # already resolving the device. External HTTP sync must send API key.
        if device_id is not None and not api_key:
            device = self._repo.get(ctx, device_id)
            if device is None:
                raise NotFoundException("Biometric device not found")
            if device.status != "active":
                raise AppException("Biometric device is inactive")
        elif device_code:
            if not api_key:
                raise AppException("Device API key is required for attendance device sync")
            device = self.verify_device_api_key(
                ctx, company_id=cid, device_code=device_code, api_key=api_key
            )
        elif api_key:
            raise AppException("device_code is required when providing a device API key")

        resolved_device_id = device_id or (device.id if device else None)
        resolved_device_code = (device.device_code if device else None) or device_code or "UNKNOWN"
        resolved_branch_id = branch_id or (device.branch_id if device else None)

        punch_created = 0
        punch_existing = 0
        skipped = 0
        rebuild_keys: set[tuple[UUID, date, UUID]] = set()  # emp_id, date, branch_id

        for punch in punches:
            employee_id = punch.get("employee_id")
            employee_code = punch.get("employee_code")
            attendance_date = punch.get("attendance_date")
            if (not employee_id and not employee_code) or not attendance_date:
                skipped += 1
                continue
            if isinstance(attendance_date, str):
                attendance_date = date.fromisoformat(attendance_date[:10])

            emp = None
            code_raw = str(employee_code or "").strip().upper()
            try:
                if employee_id:
                    emp = self._master.get_employee(ctx, UUID(str(employee_id)))
                    code_raw = str(getattr(emp, "employee_code", None) or code_raw).strip().upper()
                else:
                    # Exact + digit rematch (CDPL5356 → CT5356) so machine prefixes still map.
                    emp = self._master.resolve_by_machine_code(ctx, cid, code_raw)
            except Exception:
                emp = None

            events = punch.get("punch_events") or []
            if not isinstance(events, list):
                events = []
            stamps: list[datetime] = []
            for ev in events:
                if isinstance(ev, datetime):
                    stamps.append(ev)
                else:
                    try:
                        stamps.append(datetime.fromisoformat(str(ev).replace("Z", "+00:00")))
                    except ValueError:
                        continue
            for key in ("check_in_at", "check_out_at"):
                raw = punch.get(key)
                if isinstance(raw, datetime):
                    stamps.append(raw)
                elif raw:
                    try:
                        stamps.append(datetime.fromisoformat(str(raw).replace("Z", "+00:00")))
                    except ValueError:
                        pass
            # Deduplicate while preserving order
            seen: set[datetime] = set()
            unique_stamps: list[datetime] = []
            for ts in stamps:
                if ts.tzinfo is None:
                    ts = ts.replace(tzinfo=_DEVICE_LOCAL_TZ)
                if ts in seen:
                    continue
                seen.add(ts)
                unique_stamps.append(ts)
            if not unique_stamps:
                skipped += 1
                continue

            emp_branch = resolved_branch_id
            if emp is not None:
                emp_branch = UUID(str(punch.get("branch_id") or emp.branch_id or resolved_branch_id))
            if emp_branch is None:
                skipped += 1
                continue

            for stamped in unique_stamps:
                day = stamped.date() if attendance_date is None else attendance_date
                # Prefer the punch's own calendar day when events span midnights.
                day = stamped.astimezone(_DEVICE_LOCAL_TZ).date()
                _, created_flag = self._punches.upsert(
                    ctx,
                    company_id=cid,
                    branch_id=emp_branch,
                    device_id=resolved_device_id,
                    device_code=str(resolved_device_code),
                    employee_id=emp.id if emp else None,
                    employee_code_raw=code_raw or "UNKNOWN",
                    punched_at=stamped,
                    attendance_date=day,
                    notes=punch.get("notes") or f"biometric:{resolved_device_code}",
                )
                if created_flag:
                    punch_created += 1
                else:
                    punch_existing += 1
                if emp is not None:
                    rebuild_keys.add((emp.id, day, emp_branch))

        created = 0
        updated = 0
        for emp_id, att_date, emp_branch in rebuild_keys:
            result = self._rebuild_attendance_day(
                ctx,
                company_id=cid,
                branch_id=emp_branch,
                employee_id=emp_id,
                attendance_date=att_date,
            )
            if result == "created":
                created += 1
            elif result == "updated":
                updated += 1
            elif result == "skipped":
                skipped += 1

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_attendance",
            entity_id=cid,
            operation="device_sync",
            performed_by=ctx.user_id,
            new_value={
                "created": created,
                "updated": updated,
                "skipped": skipped,
                "punch_created": punch_created,
                "punch_existing": punch_existing,
                "device_code": resolved_device_code,
            },
        )
        return {
            "created": created,
            "updated": updated,
            "skipped": skipped,
            "punch_created": punch_created,
            "punch_existing": punch_existing,
            "total": len(punches),
        }

    def _relink_unmatched_punches(
        self,
        ctx: TenantContext,
        device,
        *,
        since: date | None = None,
    ) -> dict:
        """Attach HR employees to stored punches that have no employee_id yet, then rebuild days."""
        from modules.hr.repository.base import utcnow

        unmatched = self._punches.list_unmatched_for_device(ctx, device_id=device.id)
        if since is not None:
            unmatched = [
                p
                for p in unmatched
                if (p.attendance_date or (p.punched_at.date() if p.punched_at else None))
                and (p.attendance_date or p.punched_at.date()) >= since
            ]
        if not unmatched:
            return {"relinked": 0, "created": 0, "updated": 0}

        cid = device.company_id
        rebuild_keys: set[tuple[UUID, date, UUID]] = set()
        relinked = 0
        code_cache: dict[str, object | None] = {}

        for punch in unmatched:
            code = str(punch.employee_code_raw or "").strip().upper()
            if not code:
                continue
            if code not in code_cache:
                try:
                    code_cache[code] = self._master.resolve_by_machine_code(ctx, cid, code)
                except Exception:
                    code_cache[code] = None
            emp = code_cache[code]
            if emp is None:
                continue
            punch.employee_id = emp.id
            punch.updated_at = utcnow()
            punch.updated_by = ctx.user_id
            punch.version = int(punch.version or 1) + 1
            relinked += 1
            emp_branch = UUID(str(getattr(emp, "branch_id", None) or punch.branch_id or device.branch_id))
            day = punch.attendance_date or punch.punched_at.date()
            rebuild_keys.add((emp.id, day, emp_branch))

        if relinked:
            self._punches.db.flush()

        created = 0
        updated = 0
        for emp_id, att_date, emp_branch in rebuild_keys:
            result = self._rebuild_attendance_day(
                ctx,
                company_id=cid,
                branch_id=emp_branch,
                employee_id=emp_id,
                attendance_date=att_date,
            )
            if result == "created":
                created += 1
            elif result == "updated":
                updated += 1

        return {"relinked": relinked, "created": created, "updated": updated}

    def _rebuild_attendance_day(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        branch_id: UUID,
        employee_id: UUID,
        attendance_date: date,
    ) -> str:
        """Merge all stored punches for emp+date and apply attendance policy / shift."""
        punch_rows = self._punches.list_for_employee_date(
            ctx,
            company_id=company_id,
            employee_id=employee_id,
            attendance_date=attendance_date,
        )
        if not punch_rows:
            return "skipped"

        events = [p.punched_at for p in punch_rows]
        device_codes = sorted({p.device_code for p in punch_rows if p.device_code})
        device_meta = self._device_meta_map(ctx, company_id)
        first_loc = ""
        for p in punch_rows:
            meta = device_meta.get(str(p.device_code or ""))
            if meta and meta[1]:
                first_loc = meta[1]
                break
        shift_id = self.resolve_shift_for_employee(
            ctx, company_id, employee_id, attendance_date
        )
        rule = self._policy.resolve_rule_for_employee(ctx, company_id, employee_id)
        aggregated = self._policy.aggregate_punches(rule, events=events)
        applied = self._policy.apply_to_fields(
            ctx,
            company_id,
            employee_id,
            {
                "check_in_at": aggregated.get("check_in_at"),
                "check_out_at": aggregated.get("check_out_at"),
                "total_hours": aggregated.get("total_hours"),
                "attendance_status": "present",
                "shift_id": shift_id,
            },
            rule=rule,
            punch_events=events,
        )

        # Prior days with only one punch → miss_punch; same-day stays present/late until checkout.
        status = applied.get("attendance_status") or "present"
        if (
            applied.get("check_in_at")
            and not applied.get("check_out_at")
            and status in {"present", "late"}
            and len(events) == 1
            and attendance_date < date.today()
        ):
            status = "miss_punch"

        note_parts = [
            f"biometric:{','.join(device_codes)}" if device_codes else "biometric",
            f"punches={len(events)}",
        ]
        if first_loc:
            note_parts.append(f"Location: {first_loc}")
        if aggregated.get("sessions"):
            note_parts.append(f"mode_sessions={len(aggregated['sessions'])}")
        if shift_id:
            note_parts.append(f"shift={shift_id}")

        fields = {
            "attendance_status": status,
            "source": AttendanceSource.BIOMETRIC.value,
            "check_in_at": applied.get("check_in_at"),
            # Keep None so rebuild can clear a stale checkout when only one punch remains.
            "check_out_at": applied.get("check_out_at"),
            "total_hours": (
                Decimal(str(applied["total_hours"]))
                if applied.get("total_hours") is not None
                else None
            ),
            "late_minutes": applied.get("late_minutes"),
            "shift_id": shift_id,
            "notes": " | ".join(note_parts),
        }

        existing = self._attendance.get_for_employee_date(
            ctx,
            company_id=company_id,
            employee_id=employee_id,
            attendance_date=attendance_date,
        )

        if existing:
            if getattr(existing, "status", None) == "locked":
                # Self-heal only the frozen-incomplete class: the auto-lock
                # locked the day while it still had no checkout, and the
                # missing punches have since arrived. Completing such a day
                # is data arrival, not a manual override, so unlock just
                # this row and let the normal update path re-derive it.
                # Completed/manual locks (checkout already present) stay
                # untouched.
                heal = (
                    getattr(existing, "source", None) == AttendanceSource.BIOMETRIC.value
                    and getattr(existing, "check_out_at", None) is None
                    and applied.get("check_out_at") is not None
                )
                if not heal:
                    return "skipped"
                existing.status = "recorded"
                self._db.flush()
            # Pass explicit keys (including None) so update merge can replace stale values.
            updated_row = self._attendance_svc.update(ctx, existing.id, **fields)
            result = "updated"
            att_row = updated_row or existing
        else:
            create_fields = {k: v for k, v in fields.items() if v is not None}
            att_row = self._attendance_svc.create(
                ctx,
                company_id=company_id,
                branch_id=branch_id,
                employee_id=employee_id,
                attendance_date=attendance_date,
                status="recorded",
                **create_fields,
            )
            result = "created"

        try:
            from modules.hr.erp_webhook import events as ev
            from modules.hr.erp_webhook.hooks import employee_code_from_id, safe_emit

            code = employee_code_from_id(self._db, employee_id)
            safe_emit(
                event_type=ev.ATTENDANCE_PUNCH_UPSERTED,
                employee_code=code,
                resource={
                    "attendance_date": attendance_date.isoformat(),
                    "check_in_at": (
                        att_row.check_in_at.isoformat() if getattr(att_row, "check_in_at", None) else None
                    ),
                    "check_out_at": (
                        att_row.check_out_at.isoformat()
                        if getattr(att_row, "check_out_at", None)
                        else None
                    ),
                    "attendance_status": str(getattr(att_row, "attendance_status", None) or status),
                    "status": str(getattr(att_row, "attendance_status", None) or status),
                    "source": str(getattr(att_row, "source", None) or AttendanceSource.BIOMETRIC.value),
                    "hrms_attendance_id": str(getattr(att_row, "id", "") or ""),
                    "rebuild_result": result,
                },
            )
        except Exception:
            pass
        return result

    def adms_setup_info(self, public_base_url: str | None = None) -> dict:
        """URL + instructions for ZK Cloud/ADMS server field."""
        from core.config import settings

        base = (public_base_url or settings.frontend_url or "").rstrip("/")
        # Devices hit the API host; prefer FRONTEND when same-origin, else API root.
        # ZK appends /iclock/cdata itself when Cloud Server = http://host[:port]
        server = base
        return {
            "enabled": True,
            "server_url": server,
            "path_hint": "/iclock",
            "instructions": [
                "Register the device with Sync mode = ADMS or Both and enter its Serial Number.",
                f"On the ZK machine: Comm → Cloud / ADMS → Server address = {server}",
                "Leave Cloud server path as /iclock (default). Port must reach this HRMS API.",
                "Delhi LAN devices can stay on Pull; Mumbai remote devices use ADMS push.",
            ],
        }

    def resolve_adms_device(self, serial_number: str):
        self._repo.ensure_adms_columns()
        device = self._repo.get_by_serial(serial_number)
        if device is None:
            return None
        mode = str(getattr(device, "sync_mode", None) or "pull").lower()
        if mode not in {"adms", "both"}:
            return None
        return device

    def adms_handshake(self, serial_number: str) -> str:
        """ZK GET /iclock/cdata?options=all — return option block."""
        device = self.resolve_adms_device(serial_number)
        sn = (serial_number or "").strip().upper() or "UNKNOWN"
        if device is None:
            # Still acknowledge so device retries; do not ingest until registered.
            return (
                f"GET OPTION FROM: {sn}\n"
                "Stamp=0\nOpStamp=0\nErrorDelay=60\nDelay=30\n"
                "TransTimes=00:00;14:05\nTransInterval=1\n"
                "TransFlag=1111000000\nTimeZone=5.5\nRealtime=1\nEncrypt=0\n"
            )
        stamp = str(getattr(device, "adms_stamp", None) or "0")
        return (
            f"GET OPTION FROM: {sn}\n"
            f"Stamp={stamp}\n"
            f"OpStamp={stamp}\n"
            "ErrorDelay=60\n"
            "Delay=30\n"
            "TransTimes=00:00;14:05\n"
            "TransInterval=1\n"
            "TransFlag=1111000000\n"
            "TimeZone=5.5\n"
            "Realtime=1\n"
            "Encrypt=0\n"
        )

    def adms_getrequest(self, serial_number: str) -> str:
        """ZK polls for commands — none queued yet."""
        _ = self.resolve_adms_device(serial_number)
        return "OK"

    @staticmethod
    def _parse_adms_attlog_line(line: str) -> tuple[str, datetime] | None:
        raw = (line or "").strip()
        if not raw:
            return None
        # Tab or multi-space separated: PIN TIME STATUS VERIFY ...
        parts = re.split(r"[\t]+", raw) if "\t" in raw else raw.split()
        if len(parts) < 2:
            return None
        pin = parts[0].strip()
        # TIME may be "YYYY-MM-DD HH:MM:SS" (two tokens) or one ISO token
        if len(parts) >= 3 and re.match(r"^\d{4}-\d{2}-\d{2}$", parts[1]):
            time_raw = f"{parts[1]} {parts[2]}"
        else:
            time_raw = parts[1]
        try:
            stamped = datetime.fromisoformat(time_raw.replace("/", "-"))
        except ValueError:
            try:
                stamped = datetime.strptime(time_raw, "%Y-%m-%d %H:%M:%S")
            except ValueError:
                return None
        if stamped.tzinfo is None:
            stamped = stamped.replace(tzinfo=_DEVICE_LOCAL_TZ)
        if not pin:
            return None
        return pin, stamped

    def adms_ingest_attlog(
        self,
        *,
        serial_number: str,
        body: str,
        stamp: str | None = None,
    ) -> str:
        """Ingest ATTLOG POST body; return ZK-style OK:N."""
        from uuid import uuid4

        from modules.hr.repository.base import utcnow

        device = self.resolve_adms_device(serial_number)
        if device is None:
            return "OK:0"

        punches: list[dict] = []
        for line in (body or "").splitlines():
            parsed = self._parse_adms_attlog_line(line)
            if not parsed:
                continue
            pin, stamped = parsed
            punches.append(
                {
                    "employee_code": pin.strip().upper(),
                    "attendance_date": stamped.astimezone(_DEVICE_LOCAL_TZ).date(),
                    "check_in_at": stamped,
                    "check_out_at": None,
                    "punch_events": [stamped],
                    "notes": f"adms:{device.device_code}",
                }
            )

        ctx = TenantContext(
            tenant_id=device.tenant_id,
            user_id=uuid4(),
            user_type="system",
            company_id=device.company_id,
            branch_id=device.branch_id,
            tenant_wide=True,
            all_companies=True,
        )
        if punches:
            self.device_sync(
                ctx,
                punches=punches,
                device_code=device.device_code,
                company_id=device.company_id,
                device_id=device.id,
                branch_id=device.branch_id,
            )

        device.last_adms_at = utcnow()
        if stamp:
            device.adms_stamp = str(stamp)[:64]
        elif punches:
            device.adms_stamp = str(int(datetime.now(timezone.utc).timestamp()))
        self._db.flush()
        self._db.commit()
        return f"OK:{len(punches)}"
