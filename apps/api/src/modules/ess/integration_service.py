"""ESS → HRMS pull integration — read-only DTOs keyed by employee_code."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.exceptions import UnauthorizedException
from modules.ess.admin_service import INTEGRATION_KEY_SETTING
from modules.foundation.models.config import CfgSetting
from modules.foundation.models.device_token import NtfDeviceToken
from modules.foundation.models.notification import NtfEvent
from modules.foundation.models.security import SecUser
from modules.hr.models.attendance import HrAttendance
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.compoff_request import HrCompoffRequest
from modules.hr.models.employee_document import HrEmployeeDocument
from modules.hr.models.employee_profile import HrEmployeeProfile
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.wfh_request import HrWfhRequest
from modules.master_data.models.employee import MasterEmployee
from modules.payroll.models.payslip import PayPayslip
from modules.platform.encryption import decrypt_field


def _mask_id(value: str | None, *, keep: int = 4) -> str | None:
    if value is None or value == "":
        return value
    if len(value) <= keep:
        return "*" * len(value)
    return ("*" * (len(value) - keep)) + value[-keep:]


def _payslip_period_meta(payslip_json: dict | None) -> dict[str, Any]:
    pj = payslip_json if isinstance(payslip_json, dict) else {}
    period = pj.get("period") if isinstance(pj.get("period"), dict) else {}
    return {
        "period_name": period.get("name"),
        "period_start": period.get("start"),
        "period_end": period.get("end"),
    }


class EssIntegrationService:
    def __init__(self, db: Session) -> None:
        self._db = db

    def resolve_tenant_id(self, api_key: str | None, *, tenant_hint: UUID | None = None) -> UUID:
        key = (api_key or "").strip()
        if not key:
            raise UnauthorizedException("Missing X-ESS-Integration-Key")
        stmt = select(CfgSetting).where(
            CfgSetting.setting_key == INTEGRATION_KEY_SETTING,
            CfgSetting.is_deleted.is_(False),
        )
        if tenant_hint is not None:
            stmt = stmt.where(CfgSetting.tenant_id == tenant_hint)
        rows = list(self._db.scalars(stmt).all())
        for row in rows:
            raw = (row.setting_value or "").strip()
            if not raw:
                continue
            plain = (decrypt_field(raw) or raw).strip()
            if plain == key:
                return row.tenant_id
        raise UnauthorizedException("Invalid ESS integration key")

    def health(self, tenant_id: UUID) -> dict[str, Any]:
        return {
            "ok": True,
            "tenant_id": str(tenant_id),
            "service": "ess-integration",
            "checked_at": datetime.utcnow().isoformat() + "Z",
        }

    def list_attendance(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrAttendance, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrAttendance.employee_id)
            .where(
                HrAttendance.tenant_id == tenant_id,
                HrAttendance.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrAttendance.updated_at >= updated_since)
        if from_date:
            stmt = stmt.where(HrAttendance.attendance_date >= from_date)
        if to_date:
            stmt = stmt.where(HrAttendance.attendance_date <= to_date)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrAttendance.updated_at,
            mapper=lambda att, emp: {
                "id": str(att.id),
                "employee_code": emp.employee_code,
                "attendance_date": att.attendance_date.isoformat(),
                "check_in_at": att.check_in_at.isoformat() if att.check_in_at else None,
                "check_out_at": att.check_out_at.isoformat() if att.check_out_at else None,
                "attendance_status": att.attendance_status,
                "source": att.source,
                "total_hours": float(att.total_hours) if att.total_hours is not None else None,
                "updated_at": att.updated_at.isoformat() if att.updated_at else None,
            },
        )

    def list_leave_requests(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrLeaveRequest, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrLeaveRequest.employee_id)
            .where(
                HrLeaveRequest.tenant_id == tenant_id,
                HrLeaveRequest.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrLeaveRequest.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrLeaveRequest.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "document_number": row.document_number,
                "start_date": row.start_date.isoformat(),
                "end_date": row.end_date.isoformat(),
                "days_count": float(row.days_count),
                "status": row.status,
                "reason": row.reason,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_wfh_requests(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrWfhRequest, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrWfhRequest.employee_id)
            .where(
                HrWfhRequest.tenant_id == tenant_id,
                HrWfhRequest.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrWfhRequest.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrWfhRequest.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "wfh_date": row.wfh_date.isoformat(),
                "end_date": row.end_date.isoformat() if row.end_date else None,
                "portion": row.portion,
                "status": row.status,
                "reason": row.reason,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_on_duty_requests(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrOnDutyRequest, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrOnDutyRequest.employee_id)
            .where(
                HrOnDutyRequest.tenant_id == tenant_id,
                HrOnDutyRequest.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrOnDutyRequest.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrOnDutyRequest.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "duty_date": row.duty_date.isoformat(),
                "end_date": row.end_date.isoformat() if row.end_date else None,
                "portion": row.portion,
                "duty_location": row.duty_location,
                "status": row.status,
                "reason": row.reason or row.purpose,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_compoff_requests(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrCompoffRequest, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrCompoffRequest.employee_id)
            .where(
                HrCompoffRequest.tenant_id == tenant_id,
                HrCompoffRequest.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrCompoffRequest.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrCompoffRequest.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "earned_date": row.earned_date.isoformat(),
                "extra_hours": float(row.extra_hours),
                "requested_days": float(row.requested_days),
                "status": row.status,
                "reason": row.reason,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_attendance_corrections(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrAttendanceCorrection, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrAttendanceCorrection.employee_id)
            .where(
                HrAttendanceCorrection.tenant_id == tenant_id,
                HrAttendanceCorrection.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrAttendanceCorrection.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrAttendanceCorrection.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "attendance_date": row.attendance_date.isoformat(),
                "field_name": row.field_name,
                "old_value": row.old_value,
                "new_value": row.new_value,
                "status": row.status,
                "reason": row.reason,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_payslips(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(PayPayslip, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == PayPayslip.employee_id)
            .where(
                PayPayslip.tenant_id == tenant_id,
                PayPayslip.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
                PayPayslip.status == "issued",
            )
        )
        if updated_since:
            stmt = stmt.where(PayPayslip.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=PayPayslip.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "document_number": row.document_number,
                "payroll_period_id": str(row.payroll_period_id),
                **_payslip_period_meta(row.payslip_json),
                "gross_salary": float(row.gross_salary),
                "total_deductions": float(row.total_deductions),
                "net_salary": float(row.net_salary),
                "issued_at": row.issued_at.isoformat() if row.issued_at else None,
                "delivery_status": row.delivery_status,
                "payment_status": row.payment_status,
                "status": row.status,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_profiles(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        """Bank / KYC (masked) / emergency / education profile fields for HRMS sync."""
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrEmployeeProfile, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrEmployeeProfile.employee_id)
            .where(
                HrEmployeeProfile.tenant_id == tenant_id,
                HrEmployeeProfile.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(HrEmployeeProfile.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrEmployeeProfile.updated_at,
            mapper=lambda profile, emp: {
                "id": str(profile.id),
                "employee_code": emp.employee_code,
                "bank": {
                    "bank_account_number": getattr(profile, "bank_account_number", None),
                    "bank_ifsc": getattr(profile, "bank_ifsc", None),
                    "bank_name": getattr(profile, "bank_name", None),
                    "bank_account_holder": getattr(profile, "bank_account_holder", None),
                },
                "kyc": {
                    "aadhaar_number": _mask_id(getattr(profile, "aadhaar_number", None)),
                    "pan_number": _mask_id(getattr(profile, "pan_number", None)),
                    "uan_number": getattr(profile, "uan_number", None),
                },
                "emergency": {
                    "name": getattr(profile, "emergency_contact_name", None),
                    "mobile": getattr(profile, "emergency_contact_mobile", None),
                },
                "education": getattr(profile, "education_json", None),
                "skills": getattr(profile, "skills_json", None),
                "status": profile.status,
                "updated_at": profile.updated_at.isoformat() if profile.updated_at else None,
            },
        )

    def list_documents(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        """Employee-uploaded document metadata (no binary payload)."""
        page, page_size = self._page(page, page_size)
        stmt = (
            select(HrEmployeeDocument, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrEmployeeDocument.employee_id)
            .where(
                HrEmployeeDocument.tenant_id == tenant_id,
                HrEmployeeDocument.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
                HrEmployeeDocument.status != "archived",
            )
        )
        if updated_since:
            stmt = stmt.where(HrEmployeeDocument.updated_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=HrEmployeeDocument.updated_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code,
                "document_number": row.document_number,
                "document_type": row.document_type,
                "document_name": row.document_name,
                "issued_on": row.issued_on.isoformat() if row.issued_on else None,
                "expires_on": row.expires_on.isoformat() if row.expires_on else None,
                "verification_status": row.verification_status,
                "status": row.status,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            },
        )

    def list_notifications(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        page, page_size = self._page(page, page_size)
        stmt = (
            select(NtfEvent, MasterEmployee)
            .outerjoin(
                MasterEmployee,
                (MasterEmployee.user_id == NtfEvent.recipient_user_id)
                & (MasterEmployee.tenant_id == tenant_id)
                & (MasterEmployee.is_deleted.is_(False)),
            )
            .where(NtfEvent.tenant_id == tenant_id)
        )
        if updated_since:
            stmt = stmt.where(NtfEvent.created_at >= updated_since)
        return self._paged(
            stmt,
            page,
            page_size,
            order_col=NtfEvent.created_at,
            mapper=lambda row, emp: {
                "id": str(row.id),
                "employee_code": emp.employee_code if emp else None,
                "recipient_user_id": str(row.recipient_user_id) if row.recipient_user_id else None,
                "event_type": row.event_type,
                "title": (row.payload_json or {}).get("title") or row.event_type,
                "body": (row.payload_json or {}).get("body") or "",
                "kind": (row.payload_json or {}).get("kind") or row.event_type,
                "status": row.status,
                "read": row.read_at is not None or row.status in {"delivered", "read"},
                "read_at": row.read_at.isoformat() if row.read_at else None,
                "created_at": row.created_at.isoformat() if row.created_at else None,
            },
        )

    def list_device_tokens(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
    ) -> dict[str, Any]:
        """Active push device registrations (token suffix only — not full secrets)."""
        page, page_size = self._page(page, page_size)
        stmt = (
            select(NtfDeviceToken, MasterEmployee, SecUser)
            .outerjoin(
                MasterEmployee,
                (MasterEmployee.user_id == NtfDeviceToken.user_id)
                & (MasterEmployee.tenant_id == tenant_id)
                & (MasterEmployee.is_deleted.is_(False)),
            )
            .outerjoin(SecUser, SecUser.id == NtfDeviceToken.user_id)
            .where(
                NtfDeviceToken.tenant_id == tenant_id,
                NtfDeviceToken.is_deleted.is_(False),
            )
        )
        if updated_since:
            stmt = stmt.where(NtfDeviceToken.updated_at >= updated_since)
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(NtfDeviceToken.updated_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        items = []
        for tok, emp, user in rows:
            items.append(
                {
                    "id": str(tok.id),
                    "employee_code": emp.employee_code if emp else None,
                    "user_email": user.email if user else None,
                    "platform": tok.platform,
                    "is_active": bool(tok.is_active),
                    "token_suffix": (tok.token or "")[-12:],
                    "updated_at": tok.updated_at.isoformat() if tok.updated_at else None,
                }
            )
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}

    @staticmethod
    def _page(page: int, page_size: int) -> tuple[int, int]:
        return max(1, page), min(max(1, page_size), 500)

    def _paged(self, stmt, page: int, page_size: int, *, order_col, mapper) -> dict[str, Any]:
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(order_col.desc()).offset((page - 1) * page_size).limit(page_size)
        ).all()
        items = [mapper(a, b) for a, b in rows]
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}
