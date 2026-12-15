"""Tenant settings + remote fetch for HRMS integration employee API."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import UUID
from urllib.parse import urljoin, urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.exc import DataError, IntegrityError, ProgrammingError
from sqlalchemy.orm import Session

from core.exceptions import AppException
from modules.foundation.service.hrms_user_sync_service import HrmsUserSyncResult, HrmsUserSyncService
from modules.foundation.service.setting_service import SettingService
from modules.master_data.models.employee import MasterEmployee
from modules.master_data.published import EmployeeCommands
from modules.organization.models.branch import OrgBranch
from modules.organization.models.company import OrgCompany
from modules.organization.models.hierarchy import OrgDepartment
from modules.foundation.hrms_contract import (
    DEFAULT_CORRECTION_PATH,
    DEFAULT_LEAVE_PATH,
    DEFAULT_ON_DUTY_PATH,
    DEFAULT_WFH_PATH,
    KEY_CORRECTION_PATH,
    KEY_LEAVE_PATH,
    KEY_ON_DUTY_PATH,
    KEY_OUTBOUND_ENABLED,
    KEY_WEBHOOK_ENABLED,
    KEY_WEBHOOK_SECRET,
    KEY_WFH_PATH,
)
from modules.platform.encryption import decrypt_field, mask_field
from security.field_crypto import pii_lookup

KEY_BASE_URL = "hrms.integration.base_url"
KEY_API_KEY = "hrms.integration.api_key"
KEY_EMPLOYEES_PATH = "hrms.integration.employees_path"
KEY_ATTENDANCE_PATH = "hrms.integration.attendance_path"
KEY_PAGE_SIZE = "hrms.integration.page_size"
KEY_LAST_SYNC_AT = "hrms.integration.last_sync_at"
KEY_LAST_ATTENDANCE_SYNC_AT = "hrms.integration.last_attendance_sync_at"

DEFAULT_BASE_URL = "https://api.iconnectplus.in"
DEFAULT_EMPLOYEES_PATH = "/api/v1/hrms/integration/employees"
DEFAULT_ATTENDANCE_PATH = "/api/v1/hrms/integration/attendance"
DEFAULT_PAGE_SIZE = 100

_ATTENDANCE_STATUSES = {
    "present",
    "absent",
    "half_day",
    "work_from_home",
    "holiday",
    "late",
    "week_off",
    "on_duty",
    "miss_punch",
}
_ATTENDANCE_SOURCES = {"manual", "biometric", "mobile", "web", "device"}

# Fields compared for incremental skip (ignore volatile server-only keys).
_SYNC_COMPARE_KEYS = (
    "employee_code",
    "name",
    "first_name",
    "last_name",
    "email",
    "mobile",
    "designation",
    "department",
    "manager",
    "manager_code",
    "branch",
    "company",
    "status",
    "date_of_joining",
    "date_of_leaving",
    "gender",
    "date_of_birth",
    "employment_type",
    "work_location",
    "is_manager",
    "leave_balances",
    "leave_balance_total",
    "leave_used_total",
    "bank_account_number",
    "bank_ifsc",
    "bank_name",
    "bank_account_holder",
    "aadhaar_number",
    "pan_number",
    "uan_number",
    "emergency_contact_name",
    "emergency_contact_mobile",
    "education",
    "education_json",
    "skills",
    "skills_json",
    "marital_status",
    "blood_group",
    "nationality",
)


@dataclass(frozen=True)
class HrmsIntegrationSettingsView:
    base_url: str
    employees_path: str
    attendance_path: str
    page_size: int
    has_api_key: bool
    api_key_masked: str
    api_key: str
    webhook_enabled: bool = True
    has_webhook_secret: bool = False
    webhook_secret_masked: str = ""
    outbound_enabled: bool = True
    leave_requests_path: str = DEFAULT_LEAVE_PATH
    on_duty_requests_path: str = DEFAULT_ON_DUTY_PATH
    wfh_requests_path: str = DEFAULT_WFH_PATH
    attendance_corrections_path: str = DEFAULT_CORRECTION_PATH
    webhook_url_hint: str = "/api/v1/hrms/webhooks/events"


@dataclass(frozen=True)
class HrmsIntegrationTestResult:
    ok: bool
    status_code: int
    total: int
    sample_count: int
    message: str
    sample: list[dict[str, Any]]
    attendance_total: int = 0
    attendance_sample_count: int = 0


@dataclass(frozen=True)
class HrmsIntegrationSyncResult:
    fetched: int
    employees_created: int
    employees_updated: int
    employees_unchanged: int
    employees_skipped: int
    user_sync: HrmsUserSyncResult
    attendance_fetched: int = 0
    attendance_upserted: int = 0
    attendance_skipped: int = 0


def _parse_date(value: Any) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    text = str(value).strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def _normalize_remote_payload(data: dict[str, Any]) -> str:
    """Stable JSON for change detection across refreshes."""
    payload: dict[str, Any] = {}
    for key in _SYNC_COMPARE_KEYS:
        if key in data:
            payload[key] = data.get(key)
    # Keep unknown extras too so new HRMS fields still trigger updates.
    for key, value in data.items():
        if key in payload or key in {"id", "updated_at", "created_at", "fetched_at"}:
            continue
        payload[key] = value
    return json.dumps(payload, sort_keys=True, default=str, separators=(",", ":"))


def _payloads_equal(left: dict[str, Any] | None, right: dict[str, Any] | None) -> bool:
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    return _normalize_remote_payload(left) == _normalize_remote_payload(right)


def _normalize_base_url(raw: str) -> str:
    value = (raw or "").strip().rstrip("/")
    if not value:
        raise AppException("Base URL is required")
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise AppException("Base URL must be an absolute http(s) URL")
    return value


def _normalize_path(raw: str, *, default: str = DEFAULT_EMPLOYEES_PATH) -> str:
    value = (raw or default).strip() or default
    if not value.startswith("/"):
        value = f"/{value}"
    return value


def _normalize_api_key(raw: str | None) -> str | None:
    """Strip accidental ``X-HRMS-Api-Key:`` paste prefixes from the secret value."""
    value = (raw or "").strip()
    if not value:
        return None
    lower = value.lower()
    for prefix in ("x-hrms-api-key:", "x-hrms-api-key "):
        if lower.startswith(prefix):
            value = value[len(prefix) :].strip()
            break
    return value or None


def _tls_verify_for_url(url: str) -> bool:
    """Skip TLS verify for lab/self-signed hosts (sslip.io, private LAN IPs)."""
    host = (urlparse(url).hostname or "").lower()
    if not host:
        return True
    if host in {"localhost", "127.0.0.1"} or host.endswith(".sslip.io") or host.endswith(".local"):
        return False
    parts = host.split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        a, b = int(parts[0]), int(parts[1])
        if a == 10 or a == 127 or (a == 192 and b == 168) or (a == 172 and 16 <= b <= 31):
            return False
    return True


def _parse_datetime(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


class HrmsIntegrationSettingsService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._settings = SettingService(db)
        self._employees = EmployeeCommands(db)

    @staticmethod
    def list_configured_tenant_ids(db: Session) -> list[UUID]:
        """Tenants with a non-empty HRMS API key (eligible for scheduled sync)."""
        from modules.foundation.models.config import CfgSetting

        rows = db.scalars(
            select(CfgSetting.tenant_id)
            .where(
                CfgSetting.setting_key == KEY_API_KEY,
                CfgSetting.is_deleted.is_(False),
                CfgSetting.setting_value.is_not(None),
                CfgSetting.setting_value != "",
            )
            .distinct()
        ).all()
        return list(rows)

    @staticmethod
    def _truthy(raw: str | None, *, default: bool = True) -> bool:
        if raw is None or not str(raw).strip():
            return default
        return str(raw).strip().lower() in {"1", "true", "yes", "on"}

    def get(self, tenant_id: UUID) -> HrmsIntegrationSettingsView:
        base = self._raw(tenant_id, KEY_BASE_URL) or DEFAULT_BASE_URL
        path = self._raw(tenant_id, KEY_EMPLOYEES_PATH) or DEFAULT_EMPLOYEES_PATH
        attendance_path = (
            self._raw(tenant_id, KEY_ATTENDANCE_PATH) or DEFAULT_ATTENDANCE_PATH
        )
        page_size_raw = self._raw(tenant_id, KEY_PAGE_SIZE) or str(DEFAULT_PAGE_SIZE)
        try:
            page_size = max(1, min(500, int(page_size_raw)))
        except ValueError:
            page_size = DEFAULT_PAGE_SIZE
        api_key = self._api_key(tenant_id)
        webhook_secret = self._raw(tenant_id, KEY_WEBHOOK_SECRET)
        return HrmsIntegrationSettingsView(
            base_url=base,
            employees_path=path,
            attendance_path=attendance_path,
            page_size=page_size,
            has_api_key=bool(api_key),
            api_key_masked=mask_field(api_key) if api_key else "",
            api_key=api_key or "",
            webhook_enabled=self._truthy(self._raw(tenant_id, KEY_WEBHOOK_ENABLED)),
            has_webhook_secret=bool(webhook_secret),
            webhook_secret_masked=mask_field(webhook_secret) if webhook_secret else "",
            outbound_enabled=self._truthy(self._raw(tenant_id, KEY_OUTBOUND_ENABLED)),
            leave_requests_path=self._raw(tenant_id, KEY_LEAVE_PATH) or DEFAULT_LEAVE_PATH,
            on_duty_requests_path=self._raw(tenant_id, KEY_ON_DUTY_PATH) or DEFAULT_ON_DUTY_PATH,
            wfh_requests_path=self._raw(tenant_id, KEY_WFH_PATH) or DEFAULT_WFH_PATH,
            attendance_corrections_path=(
                self._raw(tenant_id, KEY_CORRECTION_PATH) or DEFAULT_CORRECTION_PATH
            ),
        )

    def save(
        self,
        *,
        tenant_id: UUID,
        actor_id: UUID | None,
        base_url: str,
        employees_path: str,
        page_size: int,
        api_key: str | None,
        attendance_path: str | None = None,
        webhook_enabled: bool | None = None,
        webhook_secret: str | None = None,
        outbound_enabled: bool | None = None,
        leave_requests_path: str | None = None,
        on_duty_requests_path: str | None = None,
        wfh_requests_path: str | None = None,
        attendance_corrections_path: str | None = None,
    ) -> HrmsIntegrationSettingsView:
        base = _normalize_base_url(base_url)
        path = _normalize_path(employees_path)
        att_path = _normalize_path(
            attendance_path or DEFAULT_ATTENDANCE_PATH,
            default=DEFAULT_ATTENDANCE_PATH,
        )
        size = max(1, min(500, int(page_size or DEFAULT_PAGE_SIZE)))

        self._settings.upsert_setting(
            tenant_id=tenant_id,
            setting_key=KEY_BASE_URL,
            setting_value=base,
            updated_by=actor_id,
        )
        self._settings.upsert_setting(
            tenant_id=tenant_id,
            setting_key=KEY_EMPLOYEES_PATH,
            setting_value=path,
            updated_by=actor_id,
        )
        self._settings.upsert_setting(
            tenant_id=tenant_id,
            setting_key=KEY_ATTENDANCE_PATH,
            setting_value=att_path,
            updated_by=actor_id,
        )
        self._settings.upsert_setting(
            tenant_id=tenant_id,
            setting_key=KEY_PAGE_SIZE,
            setting_value=str(size),
            updated_by=actor_id,
        )
        key = _normalize_api_key(api_key)
        if key:
            self._settings.upsert_setting(
                tenant_id=tenant_id,
                setting_key=KEY_API_KEY,
                setting_value=key,
                updated_by=actor_id,
                is_encrypted=True,
            )
        elif not self._api_key(tenant_id):
            raise AppException("API key is required")

        if webhook_enabled is not None:
            self._settings.upsert_setting(
                tenant_id=tenant_id,
                setting_key=KEY_WEBHOOK_ENABLED,
                setting_value="true" if webhook_enabled else "false",
                updated_by=actor_id,
            )
        secret = (webhook_secret or "").strip()
        if secret:
            self._settings.upsert_setting(
                tenant_id=tenant_id,
                setting_key=KEY_WEBHOOK_SECRET,
                setting_value=secret,
                updated_by=actor_id,
                is_encrypted=True,
            )
        if outbound_enabled is not None:
            self._settings.upsert_setting(
                tenant_id=tenant_id,
                setting_key=KEY_OUTBOUND_ENABLED,
                setting_value="true" if outbound_enabled else "false",
                updated_by=actor_id,
            )
        path_updates = (
            (KEY_LEAVE_PATH, leave_requests_path, DEFAULT_LEAVE_PATH),
            (KEY_ON_DUTY_PATH, on_duty_requests_path, DEFAULT_ON_DUTY_PATH),
            (KEY_WFH_PATH, wfh_requests_path, DEFAULT_WFH_PATH),
            (KEY_CORRECTION_PATH, attendance_corrections_path, DEFAULT_CORRECTION_PATH),
        )
        for setting_key, raw_path, default in path_updates:
            if raw_path is None:
                continue
            self._settings.upsert_setting(
                tenant_id=tenant_id,
                setting_key=setting_key,
                setting_value=_normalize_path(raw_path, default=default),
                updated_by=actor_id,
            )

        return self.get(tenant_id)

    def test(self, tenant_id: UUID) -> HrmsIntegrationTestResult:
        rows, total, status = self._fetch_page(tenant_id, page=1)
        sample = []
        for row in rows[:5]:
            data = row.get("data") if isinstance(row, dict) else None
            if not isinstance(data, dict):
                continue
            sample.append(
                {
                    "employee_code": data.get("employee_code"),
                    "name": data.get("name"),
                    "email": data.get("email"),
                    "department": data.get("department"),
                    "status": data.get("status"),
                }
            )
        att_total = 0
        att_sample = 0
        try:
            att_rows, att_total, _ = self._fetch_resource_page(
                tenant_id,
                path=self.get(tenant_id).attendance_path,
                page=1,
                page_size=min(5, self.get(tenant_id).page_size),
            )
            att_sample = len(att_rows)
        except AppException:
            att_total = 0
            att_sample = 0
        msg = (
            f"Connected · {total} employees · {att_total} attendance rows"
            if status == 200
            else f"Remote returned HTTP {status}"
        )
        return HrmsIntegrationTestResult(
            ok=status == 200,
            status_code=status,
            total=total,
            sample_count=len(sample),
            message=msg,
            sample=sample,
            attendance_total=att_total,
            attendance_sample_count=att_sample,
        )

    def sync(self, *, tenant_id: UUID, actor_user_id: UUID | None) -> HrmsIntegrationSyncResult:
        # Always pull the full employee roster (ignore updated_since). Incremental
        # deltas cannot safely prune people who left / moved off the remote host.
        remote_rows = self._fetch_all_employees(tenant_id)
        company_id, branch_id, department_id = self._default_org_scope(tenant_id)
        created = updated = unchanged = skipped = 0
        changed_rows: list[dict[str, Any]] = []
        remote_by_code: dict[str, str] = {}

        for row in remote_rows:
            data = row.get("data") if isinstance(row, dict) else None
            if not isinstance(data, dict):
                skipped += 1
                continue
            code = str(data.get("employee_code") or "").strip()
            if not code:
                skipped += 1
                continue
            email = str(data.get("email") or "").strip().lower()
            if email and "@" in email:
                remote_by_code[code.casefold()] = email

            if self._remote_row_unchanged(
                tenant_id=tenant_id, company_id=company_id, code=code, data=data
            ):
                unchanged += 1
                continue

            try:
                with self._db.begin_nested():
                    result = self._upsert_employee(
                        tenant_id=tenant_id,
                        company_id=company_id,
                        branch_id=branch_id,
                        department_id=department_id,
                        data=data,
                        actor_user_id=actor_user_id,
                    )
            except IntegrityError:
                # Email/code unique clash for one remote row must not abort the whole sync.
                skipped += 1
                continue
            if result == "created":
                created += 1
                changed_rows.append(row)
            elif result == "updated":
                updated += 1
                changed_rows.append(row)
            elif result == "unchanged":
                # Master matched but cache/profile may still need a first write.
                unchanged += 1
                if self._needs_profile_cache_write(
                    tenant_id=tenant_id, company_id=company_id, code=code, data=data
                ):
                    changed_rows.append(row)
            else:
                skipped += 1

        # Drop master rows (and later their ERP logins) that are not on the live HRMS.
        self._prune_employees_absent_from_remote(
            tenant_id=tenant_id,
            remote_by_code=remote_by_code,
            prefer_company_id=company_id,
            actor_user_id=actor_user_id,
        )

        user_sync = HrmsUserSyncService(self._db).sync(
            tenant_id=tenant_id,
            actor_user_id=actor_user_id,
        )
        self._cache_profiles_from_remote(
            tenant_id=tenant_id,
            company_id=company_id,
            remote_rows=changed_rows,
            actor_user_id=actor_user_id,
        )
        self._settings.upsert_setting(
            tenant_id=tenant_id,
            setting_key=KEY_LAST_SYNC_AT,
            setting_value=datetime.now(timezone.utc).isoformat(),
            updated_by=actor_user_id,
        )
        attendance_fetched = attendance_upserted = attendance_skipped = 0
        try:
            with self._db.begin_nested():
                attendance_fetched, attendance_upserted, attendance_skipped = (
                    self._sync_attendance(
                        tenant_id=tenant_id,
                        company_id=company_id,
                        default_branch_id=branch_id,
                        actor_user_id=actor_user_id,
                    )
                )
        except Exception:
            # Attendance schema/host issues must not block employee + login sync.
            pass
        return HrmsIntegrationSyncResult(
            fetched=len(remote_rows),
            employees_created=created,
            employees_updated=updated,
            employees_unchanged=unchanged,
            employees_skipped=skipped,
            user_sync=user_sync,
            attendance_fetched=attendance_fetched,
            attendance_upserted=attendance_upserted,
            attendance_skipped=attendance_skipped,
        )

    def sync_attendance_only(
        self, *, tenant_id: UUID, actor_user_id: UUID | None = None
    ) -> tuple[int, int, int]:
        """Incremental biometric/day attendance pull (for near-realtime Celery poll)."""
        company_id, branch_id, _ = self._default_org_scope(tenant_id)
        return self._sync_attendance(
            tenant_id=tenant_id,
            company_id=company_id,
            default_branch_id=branch_id,
            actor_user_id=actor_user_id,
        )

    def apply_remote_attendance_row(
        self,
        *,
        tenant_id: UUID,
        data: dict[str, Any],
        actor_user_id: UUID | None = None,
    ) -> bool:
        """Upsert one attendance payload (webhook or single GET row). Returns True if applied."""
        from uuid import uuid4

        from modules.hr.models.attendance import HrAttendance
        from modules.hr.models.attendance_punch_event import HrAttendancePunchEvent
        from modules.hr.models.attendance_rule import HrAttendanceRule
        from modules.hr.service.engines.biometric_punch_merge import (
            FULL_DAY_HOURS_DEFAULT,
            HALF_DAY_HOURS_DEFAULT,
            apply_biometric_timeline,
        )

        company_id, default_branch_id, _ = self._default_org_scope(tenant_id)
        code = str(data.get("employee_code") or "").strip()
        att_date = _parse_date(data.get("attendance_date"))
        if not code or att_date is None:
            raise AppException("employee_code and attendance_date are required")

        emp = self._db.scalar(
            select(MasterEmployee)
            .where(
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.company_id == company_id,
                MasterEmployee.employee_code == code,
                MasterEmployee.is_deleted.is_(False),
            )
            .limit(1)
        )
        if emp is None:
            raise AppException(f"Employee {code} not found in ERP")

        incoming: list[datetime | str] = []
        for key in ("check_in_at", "check_out_at"):
            raw = data.get(key)
            if raw:
                incoming.append(raw)
        events = data.get("punch_events")
        if isinstance(events, list):
            for item in events:
                if isinstance(item, dict):
                    raw = (
                        item.get("punched_at")
                        or item.get("punch_time")
                        or item.get("timestamp")
                    )
                    if raw:
                        incoming.append(raw)
                elif item:
                    incoming.append(item)
        if not incoming:
            raise AppException("No punch times in attendance payload")

        default_rule = self._db.scalar(
            select(HrAttendanceRule)
            .where(
                HrAttendanceRule.tenant_id == tenant_id,
                HrAttendanceRule.company_id == company_id,
                HrAttendanceRule.is_deleted.is_(False),
                HrAttendanceRule.is_default.is_(True),
                HrAttendanceRule.status == "active",
            )
            .limit(1)
        )
        half_hours = getattr(default_rule, "half_day_hours", None) or HALF_DAY_HOURS_DEFAULT
        full_hours = getattr(default_rule, "full_day_hours", None) or FULL_DAY_HOURS_DEFAULT
        remote_status = str(data.get("attendance_status") or "").strip().lower()
        preserve = (
            remote_status
            if remote_status in {"holiday", "week_off", "on_duty", "work_from_home"}
            else None
        )
        branch_id = getattr(emp, "branch_id", None) or default_branch_id
        now = datetime.now(timezone.utc)
        existing = self._db.scalar(
            select(HrAttendance)
            .where(
                HrAttendance.tenant_id == tenant_id,
                HrAttendance.company_id == company_id,
                HrAttendance.employee_id == emp.id,
                HrAttendance.attendance_date == att_date,
            )
            .limit(1)
        )
        if existing is not None and getattr(existing, "status", None) == "locked":
            return False
        if existing is None:
            existing = HrAttendance(
                tenant_id=tenant_id,
                company_id=company_id,
                branch_id=branch_id,
                employee_id=emp.id,
                attendance_date=att_date,
                attendance_status="absent",
                source="biometric",
                status="recorded",
                created_at=now,
                created_by=actor_user_id,
                version=1,
            )
            self._db.add(existing)
            self._db.flush()

        existing.is_deleted = False
        existing.deleted_at = None
        existing.deleted_by = None
        if existing.branch_id is None:
            existing.branch_id = branch_id

        day_start = datetime.combine(att_date, datetime.min.time(), tzinfo=timezone.utc)
        day_end = day_start + timedelta(days=1)
        prior_rows = list(
            self._db.scalars(
                select(HrAttendancePunchEvent).where(
                    HrAttendancePunchEvent.tenant_id == tenant_id,
                    HrAttendancePunchEvent.company_id == company_id,
                    HrAttendancePunchEvent.employee_id == emp.id,
                    HrAttendancePunchEvent.is_deleted.is_(False),
                    HrAttendancePunchEvent.punched_at >= day_start,
                    HrAttendancePunchEvent.punched_at < day_end,
                )
            ).all()
        )
        prior_events = [r.punched_at for r in prior_rows if r.punched_at is not None]
        merged = apply_biometric_timeline(
            attendance_date=att_date,
            existing_check_in_at=existing.check_in_at,
            existing_check_out_at=existing.check_out_at,
            existing_source=existing.source,
            existing_status=preserve or existing.attendance_status,
            existing_event_times=prior_events,
            incoming_times=incoming,
            half_day_hours=half_hours,
            full_day_hours=full_hours,
        )
        for spec in merged.events_to_create:
            self._db.add(
                HrAttendancePunchEvent(
                    id=uuid4(),
                    tenant_id=tenant_id,
                    company_id=company_id,
                    branch_id=existing.branch_id or branch_id,
                    employee_id=emp.id,
                    attendance_id=existing.id,
                    punch_action=spec.punch_action,
                    punched_at=spec.punched_at,
                    client_channel="hrms_webhook",
                    capture_mode="none",
                    source="biometric",
                    user_id=actor_user_id,
                    created_at=now,
                    updated_at=now,
                    created_by=actor_user_id,
                    updated_by=actor_user_id,
                    version=1,
                )
            )
        existing.check_in_at = merged.check_in_at
        existing.check_out_at = merged.check_out_at
        existing.total_hours = merged.total_hours
        existing.attendance_status = merged.attendance_status
        if (existing.source or "").strip().lower() not in {"mobile", "web"}:
            existing.source = "biometric"
        existing.updated_at = now
        existing.updated_by = actor_user_id
        self._db.flush()
        return True

    def find_employee_by_code(
        self, tenant_id: UUID, employee_code: str
    ) -> tuple[str | None, dict[str, Any] | None]:
        """Scan remote pages for one employee_code. Returns (remote_id, data)."""
        target = (employee_code or "").strip().lower()
        if not target:
            return None, None
        page_size = 500
        first, total, _ = self._fetch_page_with_size(tenant_id, page=1, page_size=page_size)
        pages = max(1, (total + page_size - 1) // page_size)

        def _match(rows: list[dict[str, Any]]) -> tuple[str | None, dict[str, Any] | None]:
            for row in rows:
                data = row.get("data") if isinstance(row, dict) else None
                if not isinstance(data, dict):
                    continue
                code = str(data.get("employee_code") or "").strip().lower()
                if code == target:
                    remote_id = str(row.get("id") or "").strip() or None
                    return remote_id, data
            return None, None

        hit = _match(first)
        if hit[1] is not None:
            return hit
        for page in range(2, pages + 1):
            page_rows, _, _ = self._fetch_page_with_size(tenant_id, page=page, page_size=page_size)
            hit = _match(page_rows)
            if hit[1] is not None:
                return hit
        return None, None

    def _fetch_page_with_size(
        self,
        tenant_id: UUID,
        *,
        page: int,
        page_size: int,
        updated_since: str | None = None,
    ) -> tuple[list[dict[str, Any]], int, int]:
        _, path, _, _ = self._require_config(tenant_id)
        return self._fetch_resource_page(
            tenant_id,
            path=path,
            page=page,
            page_size=page_size,
            updated_since=updated_since,
        )

    def _remote_row_unchanged(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        code: str,
        data: dict[str, Any],
    ) -> bool:
        """True when cached HRMS snapshot already matches this remote payload."""
        from modules.foundation.models.hrms_user_profile import HrmsUserProfile

        emp = self._db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.company_id == company_id,
                MasterEmployee.employee_code == code,
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if emp is None or emp.user_id is None:
            return False
        cached = self._db.scalar(
            select(HrmsUserProfile).where(
                HrmsUserProfile.tenant_id == tenant_id,
                HrmsUserProfile.user_id == emp.user_id,
                HrmsUserProfile.is_deleted.is_(False),
            )
        )
        if cached is None or not isinstance(cached.raw_json, dict):
            return False
        return _payloads_equal(cached.raw_json, data)

    def _needs_profile_cache_write(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        code: str,
        data: dict[str, Any],
    ) -> bool:
        from modules.foundation.models.hrms_user_profile import HrmsUserProfile

        emp = self._db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.company_id == company_id,
                MasterEmployee.employee_code == code,
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if emp is None:
            return False
        if emp.user_id is None:
            return True
        cached = self._db.scalar(
            select(HrmsUserProfile).where(
                HrmsUserProfile.tenant_id == tenant_id,
                HrmsUserProfile.user_id == emp.user_id,
                HrmsUserProfile.is_deleted.is_(False),
            )
        )
        if cached is None or not isinstance(cached.raw_json, dict):
            return True
        return not _payloads_equal(cached.raw_json, data)

    def _upsert_hr_employee_profile_from_remote(
        self,
        *,
        emp: MasterEmployee,
        data: dict[str, Any],
        actor_user_id: UUID | None,
    ) -> bool:
        """Persist ESS/HR profile fields from remote employee payload.

        Includes DOB/gender (ESS default password), bank, KYC, emergency, education.
        Returns True when anything changed.
        """
        from uuid import uuid4

        from modules.foundation.repository.base import utcnow
        from modules.hr.models import HrEmployeeProfile

        dob = _parse_date(data.get("date_of_birth"))
        gender_raw = str(data.get("gender") or "").strip().lower() or None
        gender = gender_raw if gender_raw in {"male", "female", "other", "unspecified"} else None
        marital = str(data.get("marital_status") or "").strip() or None
        nationality = str(data.get("nationality") or "").strip() or None
        blood = str(data.get("blood_group") or "").strip() or None
        bank_account = str(data.get("bank_account_number") or "").strip() or None
        bank_ifsc = str(data.get("bank_ifsc") or "").strip() or None
        bank_name = str(data.get("bank_name") or "").strip() or None
        bank_holder = str(data.get("bank_account_holder") or "").strip() or None
        aadhaar = str(data.get("aadhaar_number") or "").strip() or None
        pan = str(data.get("pan_number") or "").strip() or None
        uan = str(data.get("uan_number") or "").strip() or None
        emergency_name = str(data.get("emergency_contact_name") or "").strip() or None
        emergency_mobile = str(data.get("emergency_contact_mobile") or "").strip() or None
        education = data.get("education_json")
        if education is None:
            education = data.get("education")
        skills = data.get("skills_json")
        if skills is None:
            skills = data.get("skills")

        has_any = any(
            v is not None
            for v in (
                dob,
                gender,
                marital,
                nationality,
                blood,
                bank_account,
                bank_ifsc,
                bank_name,
                bank_holder,
                aadhaar,
                pan,
                uan,
                emergency_name,
                emergency_mobile,
                education,
                skills,
            )
        )
        if not has_any:
            return False

        profile = self._db.scalar(
            select(HrEmployeeProfile)
            .where(HrEmployeeProfile.employee_id == emp.id)
            .order_by(HrEmployeeProfile.is_deleted.asc(), HrEmployeeProfile.created_at.asc())
            .limit(1)
        )
        created = False
        if profile is None:
            profile = HrEmployeeProfile(
                id=uuid4(),
                employee_id=emp.id,
                tenant_id=emp.tenant_id,
                company_id=emp.company_id,
                branch_id=emp.branch_id,
                status="active",
                face_auth_enabled=False,
                created_by=actor_user_id,
                updated_by=actor_user_id,
            )
            self._db.add(profile)
            created = True

        changed = created
        if profile.is_deleted:
            profile.is_deleted = False
            profile.deleted_at = None
            profile.deleted_by = None
            changed = True
        if profile.status != "active":
            profile.status = "active"
            changed = True
        if profile.company_id != emp.company_id:
            profile.company_id = emp.company_id
            changed = True
        if profile.branch_id != emp.branch_id:
            profile.branch_id = emp.branch_id
            changed = True

        def _set(attr: str, value: Any) -> None:
            nonlocal changed
            if value is None:
                return
            if getattr(profile, attr, None) != value:
                setattr(profile, attr, value)
                changed = True

        _set("date_of_birth", dob)
        _set("gender", gender)
        _set("marital_status", marital)
        _set("nationality", nationality)
        _set("blood_group", blood)
        _set("bank_account_number", bank_account)
        _set("bank_ifsc", bank_ifsc)
        _set("bank_name", bank_name)
        _set("bank_account_holder", bank_holder)
        _set("aadhaar_number", aadhaar)
        _set("pan_number", pan)
        _set("uan_number", uan)
        _set("emergency_contact_name", emergency_name)
        _set("emergency_contact_mobile", emergency_mobile)
        if education is not None and getattr(profile, "education_json", None) != education:
            profile.education_json = education
            changed = True
        if skills is not None and getattr(profile, "skills_json", None) != skills:
            profile.skills_json = skills
            changed = True

        if not changed:
            return False
        profile.updated_at = utcnow()
        if actor_user_id:
            profile.updated_by = actor_user_id
        profile.version = int(profile.version or 1) + 1
        self._db.flush()
        return True

    def _cache_profiles_from_remote(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        remote_rows: list[dict[str, Any]],
        actor_user_id: UUID | None,
    ) -> None:
        from modules.foundation.service.hrms_user_profile_service import HrmsUserProfileService

        profiles = HrmsUserProfileService(self._db)
        for row in remote_rows:
            data = row.get("data") if isinstance(row, dict) else None
            if not isinstance(data, dict):
                continue
            code = str(data.get("employee_code") or "").strip()
            if not code:
                continue
            emp = self._db.scalar(
                select(MasterEmployee).where(
                    MasterEmployee.tenant_id == tenant_id,
                    MasterEmployee.company_id == company_id,
                    MasterEmployee.employee_code == code,
                    MasterEmployee.is_deleted.is_(False),
                )
            )
            # Sync may have placed the person under another company earlier — still attach DOB.
            if emp is None:
                emp = self._db.scalar(
                    select(MasterEmployee)
                    .where(
                        MasterEmployee.tenant_id == tenant_id,
                        MasterEmployee.employee_code == code,
                        MasterEmployee.is_deleted.is_(False),
                    )
                    .order_by(MasterEmployee.created_at.asc())
                    .limit(1)
                )
            if emp is None:
                continue

            # Local/fallback DBs may lag HR profile migrations; never fail employee sync.
            try:
                with self._db.begin_nested():
                    self._upsert_hr_employee_profile_from_remote(
                        emp=emp,
                        data=data,
                        actor_user_id=actor_user_id,
                    )
            except (ProgrammingError, DataError, IntegrityError):
                pass

            if emp.user_id is None:
                continue
            remote_id = str(row.get("id") or "").strip() or None
            try:
                with self._db.begin_nested():
                    profiles.upsert_from_remote_row(
                        tenant_id=tenant_id,
                        user_id=emp.user_id,
                        employee_id=emp.id,
                        remote_id=remote_id,
                        data=data,
                        actor_user_id=actor_user_id,
                    )
            except (ProgrammingError, DataError, IntegrityError):
                pass

    def _raw(self, tenant_id: UUID, key: str) -> str | None:
        row = self._settings._repo.get_by_key(tenant_id, key)
        if row is None:
            return None
        return (row.setting_value or "").strip() or None

    def _api_key(self, tenant_id: UUID) -> str | None:
        raw = self._raw(tenant_id, KEY_API_KEY)
        if not raw:
            return None
        try:
            plain = decrypt_field(raw)
        except Exception:
            # Wrong encryption key after DB/env move — treat as opaque plaintext fallback.
            plain = None
        value = _normalize_api_key(plain or raw)
        # Encrypted blob that cannot be decrypted is unusable as an API header.
        if value and (value.startswith("enc:v1:") or value.startswith("enc:hmac:")):
            return None
        return value

    def _require_config(self, tenant_id: UUID) -> tuple[str, str, int, str]:
        view = self.get(tenant_id)
        api_key = self._api_key(tenant_id)
        if not api_key:
            raise AppException("Configure the HRMS API key first")
        return view.base_url, view.employees_path, view.page_size, api_key

    def _resource_url(self, base_url: str, path: str) -> str:
        return urljoin(f"{base_url}/", path.lstrip("/"))

    def _employees_url(self, base_url: str, path: str) -> str:
        return self._resource_url(base_url, path)

    def _http_get_json(
        self,
        *,
        url: str,
        api_key: str,
        params: dict[str, Any],
        base_url: str,
        timeout: httpx.Timeout | None = None,
    ) -> tuple[dict[str, Any], int]:
        verify = _tls_verify_for_url(url)
        try:
            with httpx.Client(
                timeout=timeout or httpx.Timeout(20.0, connect=8.0),
                verify=verify,
            ) as client:
                response = client.get(
                    url,
                    params=params,
                    headers={
                        "Accept": "application/json",
                        "X-HRMS-Api-Key": api_key,
                    },
                )
        except httpx.ConnectTimeout as exc:
            raise AppException(
                f"HRMS host timed out ({base_url}). Confirm the host is up "
                "and this ERP API container can reach that IP/hostname."
            ) from exc
        except httpx.ConnectError as exc:
            detail = str(exc)[:160]
            raise AppException(
                f"Cannot connect to HRMS at {base_url}. Check the base URL / network / "
                f"firewall/TLS. ({detail})"
            ) from exc
        except httpx.HTTPError as exc:
            raise AppException(f"Could not reach HRMS API: {exc}") from exc

        if response.status_code == 401:
            raise AppException("HRMS API key was rejected (401)")
        if response.status_code >= 400:
            detail = ""
            try:
                body = response.json()
                if isinstance(body, dict):
                    detail = str(body.get("message") or body.get("detail") or "").strip()
            except Exception:
                detail = (response.text or "").strip()[:180]
            suffix = f": {detail}" if detail else ""
            raise AppException(
                f"HRMS API error HTTP {response.status_code} at {url}{suffix}"
            )

        payload = response.json()
        if not isinstance(payload, dict):
            raise AppException("Unexpected HRMS API response shape")
        return payload, response.status_code

    def _parse_list_payload(
        self, payload: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], int]:
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, dict):
            raise AppException("Unexpected HRMS API response shape")
        rows = data.get("rows") or data.get("items") or []
        if not isinstance(rows, list):
            rows = []
        total = int(data.get("total") or len(rows))
        return [r for r in rows if isinstance(r, dict)], total

    def _fetch_resource_page(
        self,
        tenant_id: UUID,
        *,
        path: str,
        page: int,
        page_size: int,
        updated_since: str | None = None,
        extra_params: dict[str, Any] | None = None,
    ) -> tuple[list[dict[str, Any]], int, int]:
        base_url, _, _, api_key = self._require_config(tenant_id)
        url = self._resource_url(base_url, path)
        params: dict[str, Any] = {"page": page, "page_size": page_size}
        if updated_since:
            params["updated_since"] = updated_since
        if extra_params:
            params.update(extra_params)
        payload, status = self._http_get_json(
            url=url, api_key=api_key, params=params, base_url=base_url
        )
        rows, total = self._parse_list_payload(payload)
        return rows, total, status

    def _fetch_page(
        self,
        tenant_id: UUID,
        *,
        page: int,
        updated_since: str | None = None,
    ) -> tuple[list[dict[str, Any]], int, int]:
        base_url, path, page_size, _ = self._require_config(tenant_id)
        return self._fetch_resource_page(
            tenant_id,
            path=path,
            page=page,
            page_size=page_size,
            updated_since=updated_since,
        )

    def _fetch_all(self, tenant_id: UUID) -> list[dict[str, Any]]:
        """Incremental employee pages (honours last-sync watermark)."""
        updated_since = self._raw(tenant_id, KEY_LAST_SYNC_AT)
        return self._fetch_all_employees(tenant_id, updated_since=updated_since)

    def _fetch_all_employees(
        self, tenant_id: UUID, *, updated_since: str | None = None
    ) -> list[dict[str, Any]]:
        first, total, _ = self._fetch_page(
            tenant_id, page=1, updated_since=updated_since
        )
        view = self.get(tenant_id)
        page_size = view.page_size
        all_rows = list(first)
        pages = max(1, (total + page_size - 1) // page_size)
        for page in range(2, pages + 1):
            rows, _, _ = self._fetch_page(
                tenant_id, page=page, updated_since=updated_since
            )
            all_rows.extend(rows)
        return all_rows

    def _prune_employees_absent_from_remote(
        self,
        *,
        tenant_id: UUID,
        remote_by_code: dict[str, str],
        prefer_company_id: UUID,
        actor_user_id: UUID | None,
    ) -> int:
        """Soft-delete master employees that are not exact matches on the live HRMS roster.

        Keeps one row per remote employee code (preferring the default company scope).
        Drops stale codes, wrong emails (e.g. old @cachedigitech.com after host cutover),
        and cross-company duplicate master rows that inflate Organization → Synced users.
        """
        if not remote_by_code:
            return 0
        rows = list(
            self._db.scalars(
                select(MasterEmployee).where(
                    MasterEmployee.tenant_id == tenant_id,
                    MasterEmployee.is_deleted.is_(False),
                )
            ).all()
        )
        pruned = 0
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        keep_ids: set[UUID] = set()
        by_code: dict[str, list[MasterEmployee]] = {}
        for emp in rows:
            code = (emp.employee_code or "").strip().casefold()
            if not code:
                continue
            by_code.setdefault(code, []).append(emp)

        for code, group in by_code.items():
            remote_email = remote_by_code.get(code)
            if not remote_email:
                continue
            matching = [
                emp
                for emp in group
                if (emp.email or "").strip().lower() == remote_email
            ]
            if not matching:
                continue
            preferred = next(
                (emp for emp in matching if emp.company_id == prefer_company_id),
                None,
            )
            keep = preferred or sorted(matching, key=lambda e: e.created_at or datetime.min.replace(tzinfo=timezone.utc))[0]
            keep_ids.add(keep.id)

        for emp in rows:
            if emp.id in keep_ids:
                continue
            try:
                with self._db.begin_nested():
                    self._employees.soft_delete_freeing_identity(
                        emp.id,
                        suffix=f"{stamp}-{pruned}",
                        deleted_by=actor_user_id,
                    )
                pruned += 1
            except IntegrityError:
                # Skip a single prune collision; continue clearing the rest.
                continue
        return pruned

    def _fetch_all_attendance(self, tenant_id: UUID) -> list[dict[str, Any]]:
        view = self.get(tenant_id)
        # Larger pages = fewer round-trips (sync must finish before web proxies reset).
        page_size = max(view.page_size, 200)
        # Overlap watermark so punches written during the previous poll are not skipped.
        updated_since = self._raw(tenant_id, KEY_LAST_ATTENDANCE_SYNC_AT)
        if updated_since:
            parsed = _parse_datetime(updated_since)
            if parsed is not None:
                updated_since = (parsed - timedelta(minutes=2)).isoformat()
        first, total, _ = self._fetch_resource_page(
            tenant_id,
            path=view.attendance_path,
            page=1,
            page_size=page_size,
            updated_since=updated_since,
        )
        all_rows = list(first)
        pages = max(1, (total + page_size - 1) // page_size)
        # Cap pages to avoid multi-hour first sync blocking the request forever.
        max_pages = min(pages, 25)
        for page in range(2, max_pages + 1):
            rows, _, _ = self._fetch_resource_page(
                tenant_id,
                path=view.attendance_path,
                page=page,
                page_size=page_size,
                updated_since=updated_since,
            )
            all_rows.extend(rows)
        return all_rows

    def _sync_attendance(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        default_branch_id: UUID,
        actor_user_id: UUID | None,
    ) -> tuple[int, int, int]:
        from uuid import uuid4

        from modules.hr.models.attendance import HrAttendance
        from modules.hr.models.attendance_punch_event import HrAttendancePunchEvent
        from modules.hr.models.attendance_rule import HrAttendanceRule
        from modules.hr.service.engines.biometric_punch_merge import (
            FULL_DAY_HOURS_DEFAULT,
            HALF_DAY_HOURS_DEFAULT,
            apply_biometric_timeline,
        )

        remote_rows = self._fetch_all_attendance(tenant_id)
        upserted = skipped = 0
        now = datetime.now(timezone.utc)

        emp_cache: dict[str, MasterEmployee | None] = {}
        # Dedupe remote duplicates + pending session inserts before flush.
        pending: dict[tuple[UUID, date], HrAttendance] = {}
        default_rule = self._db.scalar(
            select(HrAttendanceRule)
            .where(
                HrAttendanceRule.tenant_id == tenant_id,
                HrAttendanceRule.company_id == company_id,
                HrAttendanceRule.is_deleted.is_(False),
                HrAttendanceRule.is_default.is_(True),
                HrAttendanceRule.status == "active",
            )
            .limit(1)
        )
        half_hours = (
            getattr(default_rule, "half_day_hours", None) or HALF_DAY_HOURS_DEFAULT
        )
        full_hours = (
            getattr(default_rule, "full_day_hours", None) or FULL_DAY_HOURS_DEFAULT
        )

        def _emp(code: str) -> MasterEmployee | None:
            key = code.lower()
            if key not in emp_cache:
                emp_cache[key] = self._db.scalar(
                    select(MasterEmployee)
                    .where(
                        MasterEmployee.tenant_id == tenant_id,
                        MasterEmployee.company_id == company_id,
                        MasterEmployee.employee_code == code,
                        MasterEmployee.is_deleted.is_(False),
                    )
                    .limit(1)
                )
            return emp_cache[key]

        def _existing_event_times(employee_id: UUID, day: date) -> list[datetime]:
            day_start = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc)
            day_end = day_start + timedelta(days=1)
            rows = list(
                self._db.scalars(
                    select(HrAttendancePunchEvent).where(
                        HrAttendancePunchEvent.tenant_id == tenant_id,
                        HrAttendancePunchEvent.company_id == company_id,
                        HrAttendancePunchEvent.employee_id == employee_id,
                        HrAttendancePunchEvent.is_deleted.is_(False),
                        HrAttendancePunchEvent.punched_at >= day_start,
                        HrAttendancePunchEvent.punched_at < day_end,
                    )
                ).all()
            )
            return [r.punched_at for r in rows if r.punched_at is not None]

        def _collect_incoming(data: dict[str, Any]) -> list[datetime | str]:
            times: list[datetime | str] = []
            for key in ("check_in_at", "check_out_at"):
                raw = data.get(key)
                if raw:
                    times.append(raw)
            events = data.get("punch_events")
            if isinstance(events, list):
                for item in events:
                    if isinstance(item, dict):
                        raw = (
                            item.get("punched_at")
                            or item.get("punch_time")
                            or item.get("timestamp")
                        )
                        if raw:
                            times.append(raw)
                    elif item:
                        times.append(item)
            return times

        for row in remote_rows:
            # Attendance export rows are flat (not always wrapped in data).
            data = row.get("data") if isinstance(row.get("data"), dict) else row
            if not isinstance(data, dict):
                skipped += 1
                continue
            code = str(data.get("employee_code") or "").strip()
            att_date = _parse_date(data.get("attendance_date"))
            if not code or att_date is None:
                skipped += 1
                continue
            emp = _emp(code)
            if emp is None:
                skipped += 1
                continue

            incoming = _collect_incoming(data)
            if not incoming:
                skipped += 1
                continue

            # Preserve intentional non-work statuses from remote when no punches
            # would apply; with punches we always derive from span.
            remote_status = str(data.get("attendance_status") or "").strip().lower()
            preserve = (
                remote_status
                if remote_status in {"holiday", "week_off", "on_duty", "work_from_home"}
                else None
            )

            branch_id = getattr(emp, "branch_id", None) or default_branch_id
            dedupe_key = (emp.id, att_date)

            existing = pending.get(dedupe_key)
            if existing is None:
                existing = self._db.scalar(
                    select(HrAttendance)
                    .where(
                        HrAttendance.tenant_id == tenant_id,
                        HrAttendance.company_id == company_id,
                        HrAttendance.employee_id == emp.id,
                        HrAttendance.attendance_date == att_date,
                    )
                    .limit(1)
                )
            if existing is not None and getattr(existing, "status", None) == "locked":
                skipped += 1
                continue

            if existing is None:
                existing = HrAttendance(
                    tenant_id=tenant_id,
                    company_id=company_id,
                    branch_id=branch_id,
                    employee_id=emp.id,
                    attendance_date=att_date,
                    attendance_status="absent",
                    source="biometric",
                    status="recorded",
                    created_at=now,
                    created_by=actor_user_id,
                    version=1,
                )
                self._db.add(existing)
                self._db.flush()

            pending[dedupe_key] = existing
            existing.is_deleted = False
            existing.deleted_at = None
            existing.deleted_by = None
            if existing.branch_id is None:
                existing.branch_id = branch_id

            prior_events = _existing_event_times(emp.id, att_date)
            merged = apply_biometric_timeline(
                attendance_date=att_date,
                existing_check_in_at=existing.check_in_at,
                existing_check_out_at=existing.check_out_at,
                existing_source=existing.source,
                existing_status=preserve or existing.attendance_status,
                existing_event_times=prior_events,
                incoming_times=incoming,
                half_day_hours=half_hours,
                full_day_hours=full_hours,
            )

            for spec in merged.events_to_create:
                self._db.add(
                    HrAttendancePunchEvent(
                        id=uuid4(),
                        tenant_id=tenant_id,
                        company_id=company_id,
                        branch_id=existing.branch_id or branch_id,
                        employee_id=emp.id,
                        attendance_id=existing.id,
                        punch_action=spec.punch_action,
                        punched_at=spec.punched_at,
                        client_channel="hrms_sync",
                        capture_mode="none",
                        source="biometric",
                        user_id=actor_user_id,
                        created_at=now,
                        updated_at=now,
                        created_by=actor_user_id,
                        updated_by=actor_user_id,
                        version=1,
                    )
                )

            existing.check_in_at = merged.check_in_at
            existing.check_out_at = merged.check_out_at
            existing.total_hours = merged.total_hours
            existing.attendance_status = merged.attendance_status
            # Do not clobber app source once the employee punched via ESS.
            if (existing.source or "").strip().lower() not in {"mobile", "web"}:
                existing.source = "biometric"
            existing.updated_at = now
            existing.updated_by = actor_user_id
            upserted += 1
            if upserted % 200 == 0:
                self._db.flush()

        self._settings.upsert_setting(
            tenant_id=tenant_id,
            setting_key=KEY_LAST_ATTENDANCE_SYNC_AT,
            setting_value=now.isoformat(),
            updated_by=actor_user_id,
        )
        return len(remote_rows), upserted, skipped

    def _default_org_scope(self, tenant_id: UUID) -> tuple[UUID, UUID, UUID]:
        company = self._db.scalar(
            select(OrgCompany)
            .where(OrgCompany.tenant_id == tenant_id, OrgCompany.is_deleted.is_(False))
            .order_by(OrgCompany.created_at.asc())
            .limit(1)
        )
        if company is None:
            raise AppException("Create a company before syncing HRMS employees")
        branch = self._db.scalar(
            select(OrgBranch)
            .where(
                OrgBranch.tenant_id == tenant_id,
                OrgBranch.company_id == company.id,
                OrgBranch.is_deleted.is_(False),
            )
            .order_by(OrgBranch.created_at.asc())
            .limit(1)
        )
        if branch is None:
            raise AppException("Create a branch before syncing HRMS employees")
        department = self._db.scalar(
            select(OrgDepartment)
            .where(
                OrgDepartment.tenant_id == tenant_id,
                OrgDepartment.branch_id == branch.id,
                OrgDepartment.is_deleted.is_(False),
            )
            .order_by(OrgDepartment.created_at.asc())
            .limit(1)
        )
        if department is None:
            # Fall back to any department in the company.
            department = self._db.scalar(
                select(OrgDepartment)
                .where(
                    OrgDepartment.tenant_id == tenant_id,
                    OrgDepartment.company_id == company.id,
                    OrgDepartment.is_deleted.is_(False),
                )
                .order_by(OrgDepartment.created_at.asc())
                .limit(1)
            )
        if department is None:
            raise AppException("Create a department before syncing HRMS employees")
        return company.id, branch.id, department.id

    def _apply_employee_fields(
        self,
        row: MasterEmployee,
        *,
        code: str,
        email: str,
        first: str,
        last: str,
        mobile: str,
        designation: str,
        status: str,
        doj: date,
        dol: date | None,
        is_manager: bool,
        actor_user_id: UUID | None,
        company_id: UUID,
        branch_id: UUID,
        department_id: UUID,
    ) -> bool:
        """Restore + update a master employee row. Returns True when anything changed."""
        changed = False
        if row.is_deleted:
            row.is_deleted = False
            row.deleted_at = None
            row.deleted_by = None
            changed = True

        def _set(attr: str, value: Any) -> None:
            nonlocal changed
            if getattr(row, attr) != value:
                setattr(row, attr, value)
                changed = True

        _set("employee_code", code[:50])
        _set("first_name", first[:100])
        _set("last_name", last[:100])
        _set("email", email[:255])
        _set("mobile", mobile[:30])
        _set("designation", designation[:100])
        _set("status", status)
        _set("date_of_joining", doj)
        _set("date_of_leaving", dol)
        _set("is_manager", is_manager)
        _set("company_id", company_id)
        _set("branch_id", branch_id)
        _set("department_id", department_id)
        if not changed:
            return False
        if actor_user_id:
            row.updated_by = actor_user_id
        row.version = int(row.version or 1) + 1
        return True

    def _employee_by_code(
        self, *, tenant_id: UUID, company_id: UUID, code: str
    ) -> MasterEmployee | None:
        return self._db.scalar(
            select(MasterEmployee)
            .where(
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.company_id == company_id,
                MasterEmployee.employee_code == code,
            )
            .order_by(MasterEmployee.is_deleted.asc(), MasterEmployee.created_at.asc())
            .limit(1)
        )

    def _email_in_use(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        email: str,
        exclude_id: UUID | None,
    ) -> bool:
        email_key = pii_lookup(email)
        if not email_key:
            return False
        stmt = select(MasterEmployee.id).where(
            MasterEmployee.tenant_id == tenant_id,
            MasterEmployee.company_id == company_id,
            MasterEmployee.email_lookup == email_key,
        )
        if exclude_id is not None:
            stmt = stmt.where(MasterEmployee.id != exclude_id)
        return self._db.scalar(stmt.limit(1)) is not None

    def _safe_email_for(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        email: str,
        code: str,
        exclude_id: UUID | None,
    ) -> str:
        """Prefer HRMS email; fall back to code-local when another master row owns it."""
        if not self._email_in_use(
            tenant_id=tenant_id,
            company_id=company_id,
            email=email,
            exclude_id=exclude_id,
        ):
            return email
        return f"{code.lower()}@hr-login.local"

    def _upsert_employee(
        self,
        *,
        tenant_id: UUID,
        company_id: UUID,
        branch_id: UUID,
        department_id: UUID,
        data: dict[str, Any],
        actor_user_id: UUID | None,
    ) -> str:
        code = str(data.get("employee_code") or "").strip()
        email = str(data.get("email") or "").strip().lower()
        if not email or "@" not in email:
            email = f"{code.lower()}@hr-login.local"
        first = str(data.get("first_name") or "").strip()
        last = str(data.get("last_name") or "").strip()
        if not first and data.get("name"):
            parts = str(data.get("name")).strip().split()
            first = parts[0] if parts else code
            last = " ".join(parts[1:]) if len(parts) > 1 else "."
        first = first or code
        last = last or "."
        mobile = str(data.get("mobile") or "0000000000").strip() or "0000000000"
        designation = str(data.get("designation") or "Employee").strip() or "Employee"
        status = str(data.get("status") or "active").strip().lower() or "active"
        if status not in {
            "draft",
            "onboarding",
            "active",
            "probation",
            "on_leave",
            "notice_period",
            "resigned",
            "terminated",
            "ex_employee",
        }:
            status = "active"
        doj = _parse_date(data.get("date_of_joining")) or date.today()
        dol = _parse_date(data.get("date_of_leaving"))
        is_manager = bool(data.get("is_manager"))

        def _fields_for(row_id: UUID | None) -> dict[str, Any]:
            return dict(
                code=code,
                email=self._safe_email_for(
                    tenant_id=tenant_id,
                    company_id=company_id,
                    email=email,
                    code=code,
                    exclude_id=row_id,
                ),
                first=first,
                last=last,
                mobile=mobile,
                designation=designation,
                status=status,
                doj=doj,
                dol=dol,
                is_manager=is_manager,
                actor_user_id=actor_user_id,
                company_id=company_id,
                branch_id=branch_id,
                department_id=department_id,
            )

        def _apply(row: MasterEmployee) -> str:
            was_deleted = bool(row.is_deleted)
            changed = self._apply_employee_fields(row, **_fields_for(row.id))
            if changed:
                self._db.flush()
            if was_deleted:
                return "created"
            return "updated" if changed else "unchanged"

        # Match by code first (live or soft-deleted — unique includes deleted rows).
        existing = self._employee_by_code(
            tenant_id=tenant_id, company_id=company_id, code=code
        )
        # Also match renamed soft-deleted codes: CODE-DEL-xxxxxxxx
        if existing is None:
            existing = self._db.scalar(
                select(MasterEmployee)
                .where(
                    MasterEmployee.tenant_id == tenant_id,
                    MasterEmployee.company_id == company_id,
                    MasterEmployee.employee_code.like(f"{code}-DEL-%"),
                )
                .order_by(MasterEmployee.created_at.desc())
                .limit(1)
            )
        if existing is not None:
            return _apply(existing)

        # Match by email_lookup across live + soft-deleted (unique includes deleted).
        email_key = pii_lookup(email)
        if email_key:
            by_email = self._db.scalar(
                select(MasterEmployee)
                .where(
                    MasterEmployee.tenant_id == tenant_id,
                    MasterEmployee.company_id == company_id,
                    MasterEmployee.email_lookup == email_key,
                )
                .order_by(MasterEmployee.is_deleted.asc(), MasterEmployee.created_at.asc())
                .limit(1)
            )
            if by_email is not None:
                # If this email row would rename onto a code another row already owns,
                # prefer the code owner (avoids uk_master_employee_company_code).
                code_owner = self._employee_by_code(
                    tenant_id=tenant_id, company_id=company_id, code=code
                )
                if code_owner is not None and code_owner.id != by_email.id:
                    return _apply(code_owner)
                return _apply(by_email)

        safe_email = self._safe_email_for(
            tenant_id=tenant_id,
            company_id=company_id,
            email=email,
            code=code,
            exclude_id=None,
        )
        self._employees.create_system_employee(
            created_by=actor_user_id,
            tenant_id=tenant_id,
            company_id=company_id,
            branch_id=branch_id,
            department_id=department_id,
            employee_code=code[:50],
            first_name=first[:100],
            last_name=last[:100],
            email=safe_email[:255],
            mobile=mobile[:30],
            designation=designation[:100],
            date_of_joining=doj,
            date_of_leaving=dol,
            status=status,
            is_manager=is_manager,
        )
        return "created"
