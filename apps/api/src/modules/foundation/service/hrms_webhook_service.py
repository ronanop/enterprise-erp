"""HRMS → ERP webhook receiver: HMAC verify, idempotent apply, notify app."""

from __future__ import annotations

import hashlib
import hmac
import logging
from datetime import date, datetime, timezone
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import AppException, UnauthorizedException
from modules.foundation.hrms_contract import (
    EVENT_ATTENDANCE_PUNCH,
    EVENT_CORRECTION_STATUS,
    EVENT_EMPLOYEE_CREATED,
    EVENT_EMPLOYEE_UPDATED,
    EVENT_LEAVE_BALANCE,
    EVENT_LEAVE_STATUS,
    EVENT_ON_DUTY_STATUS,
    EVENT_WFH_STATUS,
    KEY_WEBHOOK_ENABLED,
    KEY_WEBHOOK_SECRET,
    MAX_SKEW_SECONDS,
    OUTBOUND_CORRECTION,
    OUTBOUND_LEAVE,
    OUTBOUND_ON_DUTY,
    OUTBOUND_WFH,
    STATUS_MAP,
    WEBHOOK_EVENT_TYPES,
    canonicalize_event_type,
)
from modules.foundation.models.hrms_realtime import HrmsRequestLink, HrmsWebhookEvent
from modules.foundation.service.hrms_realtime_notify import notify_employee_refresh
from modules.foundation.service.setting_service import SettingService
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.wfh_request import HrWfhRequest
from modules.platform.encryption import decrypt_field

logger = logging.getLogger(__name__)


def _parse_date(raw: Any) -> date | None:
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    text = str(raw).strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def _parse_dt(raw: Any) -> datetime | None:
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    text = str(raw).strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        return datetime.fromisoformat(text)
    except ValueError:
        return None


class HrmsWebhookService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._settings = SettingService(db)

    def _raw_setting(self, tenant_id: UUID, key: str) -> str | None:
        row = self._settings._repo.get_by_key(tenant_id, key)
        if row is None:
            return None
        raw = (row.setting_value or "").strip()
        if not raw:
            return None
        decrypted = decrypt_field(raw)
        if decrypted:
            return decrypted.strip() or None
        if raw.startswith("enc:v1:") or raw.startswith("enc:hmac:"):
            return None
        return raw

    def webhook_enabled(self, tenant_id: UUID) -> bool:
        raw = (self._raw_setting(tenant_id, KEY_WEBHOOK_ENABLED) or "true").lower()
        return raw in {"1", "true", "yes", "on"}

    def verify_signature(
        self,
        *,
        tenant_id: UUID,
        body: bytes,
        signature_header: str | None,
        timestamp_header: str | None,
    ) -> None:
        secret = self._raw_setting(tenant_id, KEY_WEBHOOK_SECRET)
        if not secret:
            raise AppException("HRMS webhook secret is not configured")
        if not signature_header:
            raise UnauthorizedException("Missing webhook signature")
        if timestamp_header:
            try:
                ts = int(str(timestamp_header).strip())
                now = int(datetime.now(timezone.utc).timestamp())
                if abs(now - ts) > MAX_SKEW_SECONDS:
                    raise UnauthorizedException("Webhook timestamp outside allowed skew")
            except ValueError as exc:
                raise UnauthorizedException("Invalid webhook timestamp") from exc
        provided = signature_header.strip()
        if provided.lower().startswith("sha256="):
            provided = provided.split("=", 1)[1].strip()
        expected = hmac.new(
            secret.encode("utf-8"),
            body,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected, provided):
            raise UnauthorizedException("Invalid webhook signature")

    def process_event(
        self,
        *,
        tenant_id: UUID,
        envelope: dict[str, Any],
    ) -> dict[str, Any]:
        if not self.webhook_enabled(tenant_id):
            raise AppException("HRMS webhooks are disabled for this tenant")

        event_id = str(envelope.get("event_id") or "").strip()
        event_type_raw = str(envelope.get("event_type") or "").strip()
        if not event_id or not event_type_raw:
            raise AppException("event_id and event_type are required")
        if event_type_raw not in WEBHOOK_EVENT_TYPES:
            raise AppException(f"Unsupported event_type: {event_type_raw}")
        event_type = canonicalize_event_type(event_type_raw)

        existing = self._db.scalar(
            select(HrmsWebhookEvent).where(
                HrmsWebhookEvent.tenant_id == tenant_id,
                HrmsWebhookEvent.event_id == event_id,
                HrmsWebhookEvent.is_deleted.is_(False),
            )
        )
        if existing is not None and existing.processed_at is not None:
            return {
                "duplicate": True,
                "event_id": event_id,
                "result": existing.result,
                "detail": existing.detail,
            }

        # FREEZE: primary key is `resource`; accept legacy `payload` during rollout.
        resource = envelope.get("resource")
        if not isinstance(resource, dict):
            resource = envelope.get("payload")
        if not isinstance(resource, dict):
            resource = {
                k: v
                for k, v in envelope.items()
                if k not in {"event_id", "event_type", "occurred_at", "employee_code", "tenant_id"}
            }
        employee_code = str(
            envelope.get("employee_code")
            or resource.get("employee_code")
            or ""
        ).strip() or None

        now = datetime.now(timezone.utc)
        row = existing or HrmsWebhookEvent(
            id=uuid4(),
            tenant_id=tenant_id,
            event_id=event_id,
            event_type=event_type,
            version=1,
            created_at=now,
            updated_at=now,
        )
        row.employee_code = employee_code
        row.payload_json = resource
        row.updated_at = now
        if existing is None:
            self._db.add(row)

        try:
            result, detail, scope = self._dispatch(tenant_id, event_type, resource, employee_code)
            row.result = result
            row.detail = detail
            row.processed_at = datetime.now(timezone.utc)
            self._db.flush()
            if employee_code and scope:
                notify_employee_refresh(
                    self._db,
                    tenant_id=tenant_id,
                    employee_code=employee_code,
                    title="iConnect+ update",
                    body=detail or event_type,
                    scope=scope,
                )
            return {
                "duplicate": False,
                "event_id": event_id,
                "result": result,
                "detail": detail,
            }
        except Exception as exc:
            # Persist idempotent error row and ACK 2xx so HRMS stops retrying on apply misses.
            # Envelope/auth failures still raise before this point.
            logger.warning(
                "HRMS webhook apply failed event_id=%s type=%s err=%s",
                event_id,
                event_type,
                exc,
            )
            row.result = "error"
            row.detail = str(exc)[:500]
            row.processed_at = datetime.now(timezone.utc)
            self._db.flush()
            return {
                "duplicate": False,
                "event_id": event_id,
                "result": "error",
                "detail": str(exc)[:500],
            }

    def _dispatch(
        self,
        tenant_id: UUID,
        event_type: str,
        resource: dict[str, Any],
        employee_code: str | None,
    ) -> tuple[str, str, str]:
        if event_type == EVENT_ATTENDANCE_PUNCH:
            self._apply_attendance(tenant_id, resource, employee_code)
            return "applied", "Attendance updated", "attendance"
        if event_type in {EVENT_EMPLOYEE_CREATED, EVENT_EMPLOYEE_UPDATED}:
            self._apply_employee(tenant_id, resource)
            return "applied", "Employee upserted", "home"
        if event_type == EVENT_LEAVE_BALANCE:
            self._apply_leave_balance(tenant_id, resource, employee_code)
            return "applied", "Leave balances updated", "leave"
        if event_type == EVENT_LEAVE_STATUS:
            self._apply_request_status(
                tenant_id,
                resource_type=OUTBOUND_LEAVE,
                model=HrLeaveRequest,
                resource=resource,
                employee_code=employee_code,
            )
            return "applied", "Leave status updated", "leave"
        if event_type == EVENT_ON_DUTY_STATUS:
            self._apply_request_status(
                tenant_id,
                resource_type=OUTBOUND_ON_DUTY,
                model=HrOnDutyRequest,
                resource=resource,
                employee_code=employee_code,
            )
            return "applied", "On-duty status updated", "od"
        if event_type == EVENT_WFH_STATUS:
            self._apply_request_status(
                tenant_id,
                resource_type=OUTBOUND_WFH,
                model=HrWfhRequest,
                resource=resource,
                employee_code=employee_code,
            )
            return "applied", "WFH status updated", "wfh"
        if event_type == EVENT_CORRECTION_STATUS:
            self._apply_request_status(
                tenant_id,
                resource_type=OUTBOUND_CORRECTION,
                model=HrAttendanceCorrection,
                resource=resource,
                employee_code=employee_code,
            )
            return "applied", "Correction status updated", "corrections"
        raise AppException(f"Unhandled event_type: {event_type}")

    def _apply_attendance(
        self,
        tenant_id: UUID,
        resource: dict[str, Any],
        employee_code: str | None,
    ) -> None:
        from modules.foundation.service.hrms_integration_settings_service import (
            HrmsIntegrationSettingsService,
        )

        data = dict(resource)
        if employee_code and not data.get("employee_code"):
            data["employee_code"] = employee_code
        # Contract uses attendance_status; merge path also accepts status.
        if data.get("attendance_status") and not data.get("status"):
            data["status"] = data["attendance_status"]
        HrmsIntegrationSettingsService(self._db).apply_remote_attendance_row(
            tenant_id=tenant_id,
            data=data,
            actor_user_id=None,
        )

    def _apply_employee(self, tenant_id: UUID, resource: dict[str, Any]) -> None:
        from modules.foundation.service.hrms_integration_settings_service import (
            HrmsIntegrationSettingsService,
        )

        svc = HrmsIntegrationSettingsService(self._db)
        company_id, branch_id, department_id = svc._default_org_scope(tenant_id)
        data = resource.get("data") if isinstance(resource.get("data"), dict) else resource
        if not isinstance(data, dict):
            raise AppException("employee resource must be an object")
        svc._upsert_employee(
            tenant_id=tenant_id,
            company_id=company_id,
            branch_id=branch_id,
            department_id=department_id,
            data=data,
            actor_user_id=None,
        )

    def _apply_leave_balance(
        self,
        tenant_id: UUID,
        resource: dict[str, Any],
        employee_code: str | None,
    ) -> None:
        from modules.foundation.models.hrms_user_profile import HrmsUserProfile
        from modules.foundation.models.security import SecUser
        from modules.foundation.service.hrms_user_profile_service import (
            _normalize_leave_balances,
        )
        from modules.master_data.models.employee import MasterEmployee

        code = employee_code or str(resource.get("employee_code") or "").strip()
        if not code:
            raise AppException("employee_code required for leave_balance.changed")
        emp = self._db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.employee_code == code,
                MasterEmployee.is_deleted.is_(False),
            ).limit(1)
        )
        if emp is None:
            raise AppException(f"Employee {code} not found")
        user = self._db.scalar(
            select(SecUser).where(
                SecUser.tenant_id == tenant_id,
                SecUser.employee_id == emp.id,
                SecUser.is_deleted.is_(False),
            ).limit(1)
        )
        if user is None:
            raise AppException(f"No ERP user linked for {code}")
        balances = resource.get("leave_balances") or resource.get("balances") or []
        cleaned = _normalize_leave_balances(balances)
        row = self._db.scalar(
            select(HrmsUserProfile).where(
                HrmsUserProfile.tenant_id == tenant_id,
                HrmsUserProfile.user_id == user.id,
                HrmsUserProfile.is_deleted.is_(False),
            ).limit(1)
        )
        now = datetime.now(timezone.utc)
        if row is None:
            row = HrmsUserProfile(
                id=uuid4(),
                tenant_id=tenant_id,
                user_id=user.id,
                employee_id=emp.id,
                employee_code=code,
                version=1,
            )
            self._db.add(row)
        row.leave_balances = cleaned
        if resource.get("leave_balance_total") is not None:
            row.leave_balance_total = float(resource.get("leave_balance_total") or 0)
        if resource.get("leave_used_total") is not None:
            row.leave_used_total = float(resource.get("leave_used_total") or 0)
        row.leave_fetched_at = now
        row.updated_at = now
        self._db.flush()

    def _apply_request_status(
        self,
        tenant_id: UUID,
        *,
        resource_type: str,
        model: type,
        resource: dict[str, Any],
        payload: dict[str, Any] | None = None,
        employee_code: str | None = None,
    ) -> None:
        data = resource if isinstance(resource, dict) else (payload or {})
        status_raw = str(data.get("status") or "").strip().lower()
        status = STATUS_MAP.get(status_raw, status_raw)
        if status not in {
            "submitted",
            "manager_approved",
            "approved",
            "rejected",
            "cancelled",
            "draft",
        }:
            raise AppException(f"Unsupported status: {status_raw}")

        # Match order (contract): 1) external_id  2) hrms_request_id  3) document_number
        # Fallback: employee_code + request dates (covers missing outbound link).
        external_id = str(data.get("external_id") or data.get("erp_id") or data.get("local_id") or "").strip()
        hrms_request_id = str(
            data.get("hrms_request_id") or data.get("id") or ""
        ).strip()
        document_number = str(
            data.get("document_number") or data.get("erp_document_number") or data.get("detail") or ""
        ).strip()
        code = str(employee_code or data.get("employee_code") or "").strip()

        link: HrmsRequestLink | None = None
        local_id: UUID | None = None

        if external_id:
            try:
                local_id = UUID(external_id)
            except ValueError:
                local_id = None
            if local_id is None:
                link = self._db.scalar(
                    select(HrmsRequestLink).where(
                        HrmsRequestLink.tenant_id == tenant_id,
                        HrmsRequestLink.resource_type == resource_type,
                        HrmsRequestLink.external_id == external_id,
                        HrmsRequestLink.is_deleted.is_(False),
                    ).limit(1)
                )
            else:
                link = self._db.scalar(
                    select(HrmsRequestLink).where(
                        HrmsRequestLink.tenant_id == tenant_id,
                        HrmsRequestLink.resource_type == resource_type,
                        HrmsRequestLink.local_id == local_id,
                        HrmsRequestLink.is_deleted.is_(False),
                    ).limit(1)
                )

        if link is None and hrms_request_id:
            link = self._db.scalar(
                select(HrmsRequestLink).where(
                    HrmsRequestLink.tenant_id == tenant_id,
                    HrmsRequestLink.resource_type == resource_type,
                    HrmsRequestLink.external_id == hrms_request_id,
                    HrmsRequestLink.is_deleted.is_(False),
                ).limit(1)
            )

        if link is None and document_number:
            link = self._db.scalar(
                select(HrmsRequestLink).where(
                    HrmsRequestLink.tenant_id == tenant_id,
                    HrmsRequestLink.resource_type == resource_type,
                    HrmsRequestLink.document_number == document_number,
                    HrmsRequestLink.is_deleted.is_(False),
                ).limit(1)
            )

        if local_id is None and link is not None:
            local_id = link.local_id

        row = None
        if local_id is not None:
            row = self._db.get(model, local_id)
            if row is not None and getattr(row, "tenant_id", None) != tenant_id:
                row = None
        if row is None and document_number and hasattr(model, "document_number"):
            row = self._db.scalar(
                select(model).where(
                    model.tenant_id == tenant_id,
                    model.document_number == document_number,
                    model.is_deleted.is_(False),
                ).limit(1)
            )
        if row is None and code:
            row = self._match_request_by_employee_dates(
                tenant_id,
                model=model,
                resource_type=resource_type,
                employee_code=code,
                data=data,
            )
        if row is None:
            raise AppException("Matching ERP request not found for status webhook")

        row.status = status
        if hasattr(row, "decided_at") and status in {"approved", "rejected", "cancelled"}:
            row.decided_at = datetime.now(timezone.utc)
        if link is None:
            now = datetime.now(timezone.utc)
            link = HrmsRequestLink(
                id=uuid4(),
                tenant_id=tenant_id,
                resource_type=resource_type,
                local_id=row.id,
                document_number=getattr(row, "document_number", None),
                employee_code=code or None,
                version=1,
                created_at=now,
                updated_at=now,
            )
            self._db.add(link)
        # Store HRMS id as external_id when we learn it; keep ERP UUID on local_id.
        if hrms_request_id:
            link.external_id = hrms_request_id
        if code:
            link.employee_code = code
        link.last_status = status
        link.last_error = None
        self._db.flush()

    def _match_request_by_employee_dates(
        self,
        tenant_id: UUID,
        *,
        model: type,
        resource_type: str,
        employee_code: str,
        data: dict[str, Any],
    ):
        from modules.master_data.models.employee import MasterEmployee

        emp = self._db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.employee_code == employee_code,
                MasterEmployee.is_deleted.is_(False),
            ).limit(1)
        )
        if emp is None or not hasattr(model, "employee_id"):
            return None

        q = select(model).where(
            model.tenant_id == tenant_id,
            model.employee_id == emp.id,
            model.is_deleted.is_(False),
        )

        if resource_type == OUTBOUND_ON_DUTY and hasattr(model, "duty_date"):
            duty = _parse_date(data.get("duty_date") or data.get("start_date"))
            if duty is None:
                return None
            q = q.where(model.duty_date == duty)
        elif resource_type == OUTBOUND_WFH and hasattr(model, "wfh_date"):
            wfh = _parse_date(data.get("wfh_date") or data.get("start_date") or data.get("duty_date"))
            if wfh is None:
                return None
            q = q.where(model.wfh_date == wfh)
        elif resource_type == OUTBOUND_LEAVE and hasattr(model, "start_date"):
            start = _parse_date(data.get("start_date"))
            end = _parse_date(data.get("end_date") or data.get("start_date"))
            if start is None:
                return None
            q = q.where(model.start_date == start)
            if end is not None and hasattr(model, "end_date"):
                q = q.where(model.end_date == end)
        elif resource_type == OUTBOUND_CORRECTION and hasattr(model, "attendance_date"):
            att = _parse_date(
                data.get("attendance_date") or data.get("start_date") or data.get("duty_date")
            )
            if att is None:
                return None
            q = q.where(model.attendance_date == att)
        else:
            return None

        return self._db.scalar(q.order_by(model.created_at.desc()).limit(1))
