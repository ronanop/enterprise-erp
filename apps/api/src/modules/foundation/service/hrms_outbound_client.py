"""ERP → HRMS submit client for leave / OD / WFH / correction."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urljoin
from uuid import UUID, uuid4

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import AppException
from modules.foundation.hrms_contract import (
    DEFAULT_CORRECTION_PATH,
    DEFAULT_LEAVE_PATH,
    DEFAULT_ON_DUTY_PATH,
    DEFAULT_REQUESTS_PATH,
    DEFAULT_WFH_PATH,
    KEY_CORRECTION_PATH,
    KEY_LEAVE_PATH,
    KEY_ON_DUTY_PATH,
    KEY_OUTBOUND_ENABLED,
    KEY_REQUESTS_PATH,
    KEY_WFH_PATH,
    OUTBOUND_CORRECTION,
    OUTBOUND_LEAVE,
    OUTBOUND_ON_DUTY,
    OUTBOUND_WFH,
    STATUS_MAP,
)
from modules.foundation.models.hrms_realtime import HrmsRequestLink
from modules.foundation.service.hrms_integration_settings_service import (
    HrmsIntegrationSettingsService,
    _tls_verify_for_url,
)
from modules.foundation.service.setting_service import SettingService
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.wfh_request import HrWfhRequest
from modules.master_data.models.employee import MasterEmployee
from modules.platform.encryption import decrypt_field

logger = logging.getLogger(__name__)


def _httpx_client(base_url: str, *, timeout: float = 25.0) -> httpx.Client:
    """TLS verify off for lab/self-signed HRMS hosts (sslip.io / private LAN)."""
    return httpx.Client(timeout=timeout, verify=_tls_verify_for_url(base_url))


_REQUEST_TYPE_TO_OUTBOUND = {
    "leave": OUTBOUND_LEAVE,
    "on_duty": OUTBOUND_ON_DUTY,
    "wfh": OUTBOUND_WFH,
    "attendance_correction": OUTBOUND_CORRECTION,
    "leave-requests": OUTBOUND_LEAVE,
    "on-duty-requests": OUTBOUND_ON_DUTY,
    "wfh-requests": OUTBOUND_WFH,
    "regularization": OUTBOUND_CORRECTION,
}

_OUTBOUND_TO_MODEL = {
    OUTBOUND_LEAVE: HrLeaveRequest,
    OUTBOUND_ON_DUTY: HrOnDutyRequest,
    OUTBOUND_WFH: HrWfhRequest,
    OUTBOUND_CORRECTION: HrAttendanceCorrection,
}


class HrmsOutboundClient:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._settings = SettingService(db)
        self._integ = HrmsIntegrationSettingsService(db)

    def _raw(self, tenant_id: UUID, key: str) -> str | None:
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

    def outbound_enabled(self, tenant_id: UUID) -> bool:
        raw = (self._raw(tenant_id, KEY_OUTBOUND_ENABLED) or "true").lower()
        return raw in {"1", "true", "yes", "on"}

    def _path(self, tenant_id: UUID, resource_type: str) -> str:
        defaults = {
            OUTBOUND_LEAVE: (KEY_LEAVE_PATH, DEFAULT_LEAVE_PATH),
            OUTBOUND_ON_DUTY: (KEY_ON_DUTY_PATH, DEFAULT_ON_DUTY_PATH),
            OUTBOUND_WFH: (KEY_WFH_PATH, DEFAULT_WFH_PATH),
            OUTBOUND_CORRECTION: (KEY_CORRECTION_PATH, DEFAULT_CORRECTION_PATH),
        }
        key, default = defaults[resource_type]
        return (self._raw(tenant_id, key) or default).strip()

    def _requests_path(self, tenant_id: UUID) -> str:
        return (self._raw(tenant_id, KEY_REQUESTS_PATH) or DEFAULT_REQUESTS_PATH).strip()

    def _employee_code(self, tenant_id: UUID, employee_id: UUID) -> str:
        emp = self._db.get(MasterEmployee, employee_id)
        if emp is None or emp.tenant_id != tenant_id or emp.is_deleted:
            raise AppException("Employee not found for HRMS outbound")
        return (emp.employee_code or "").strip()

    def _upsert_link(
        self,
        *,
        tenant_id: UUID,
        resource_type: str,
        local_id: UUID,
        employee_code: str,
        document_number: str | None,
        external_id: str | None,
        last_status: str | None,
        last_error: str | None,
    ) -> HrmsRequestLink:
        link = self._db.scalar(
            select(HrmsRequestLink).where(
                HrmsRequestLink.tenant_id == tenant_id,
                HrmsRequestLink.resource_type == resource_type,
                HrmsRequestLink.local_id == local_id,
                HrmsRequestLink.is_deleted.is_(False),
            ).limit(1)
        )
        now = datetime.now(timezone.utc)
        if link is None:
            link = HrmsRequestLink(
                id=uuid4(),
                tenant_id=tenant_id,
                resource_type=resource_type,
                local_id=local_id,
                version=1,
                created_at=now,
                updated_at=now,
            )
            self._db.add(link)
        else:
            link.updated_at = now
        link.employee_code = employee_code
        link.document_number = document_number
        if external_id:
            link.external_id = external_id
        link.last_status = last_status
        link.last_error = last_error
        self._db.flush()
        return link

    def push_request(
        self,
        *,
        tenant_id: UUID,
        resource_type: str,
        local_id: UUID,
        employee_id: UUID,
        document_number: str | None,
        status: str,
        body: dict[str, Any],
    ) -> dict[str, Any]:
        """POST create to HRMS. Never raises to ESS callers — records link error."""
        if not self.outbound_enabled(tenant_id):
            return {"skipped": True, "reason": "outbound_disabled"}
        try:
            view = self._integ.get(tenant_id)
            if not view.api_key:
                raise AppException("HRMS API key not configured")
            employee_code = self._employee_code(tenant_id, employee_id)
            action = str(body.get("action") or "").strip().lower()
            if action == "cancel":
                return self.cancel_request(
                    tenant_id=tenant_id,
                    resource_type=resource_type,
                    local_id=local_id,
                    employee_id=employee_id,
                    document_number=document_number,
                    reason=str(body.get("reason") or "Cancelled from ESS"),
                )

            payload = {
                **{k: v for k, v in body.items() if k != "action"},
                "employee_code": employee_code,
                "external_id": str(local_id),
                "document_number": document_number,
                "status": status,
                "submit": True,
            }
            url = urljoin(
                f"{view.base_url.rstrip('/')}/",
                self._path(tenant_id, resource_type).lstrip("/"),
            )
            with _httpx_client(view.base_url) as client:
                resp = client.post(
                    url,
                    headers={
                        "X-HRMS-Api-Key": view.api_key,
                        "Content-Type": "application/json",
                        "Idempotency-Key": str(local_id),
                    },
                    json=payload,
                )
            if resp.status_code >= 400:
                detail = (resp.text or "")[:400]
                self._upsert_link(
                    tenant_id=tenant_id,
                    resource_type=resource_type,
                    local_id=local_id,
                    employee_code=employee_code,
                    document_number=document_number,
                    external_id=None,
                    last_status=status,
                    last_error=f"HTTP {resp.status_code}: {detail}",
                )
                logger.warning(
                    "HRMS outbound failed type=%s local=%s status=%s",
                    resource_type,
                    local_id,
                    resp.status_code,
                )
                return {"ok": False, "status_code": resp.status_code, "detail": detail}

            data: dict[str, Any] = {}
            try:
                parsed = resp.json()
                if isinstance(parsed, dict):
                    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else parsed
            except Exception:  # noqa: BLE001
                data = {}
            hrms_id = str(
                data.get("id") or data.get("hrms_request_id") or ""
            ).strip() or None
            self._upsert_link(
                tenant_id=tenant_id,
                resource_type=resource_type,
                local_id=local_id,
                employee_code=employee_code,
                document_number=document_number or data.get("document_number"),
                external_id=hrms_id,
                last_status=str(data.get("status") or status),
                last_error=None,
            )
            return {"ok": True, "external_id": hrms_id, "status_code": resp.status_code}
        except Exception as exc:  # noqa: BLE001
            logger.warning("HRMS outbound error type=%s local=%s err=%s", resource_type, local_id, exc)
            try:
                code = self._employee_code(tenant_id, employee_id)
            except Exception:  # noqa: BLE001
                code = ""
            try:
                self._upsert_link(
                    tenant_id=tenant_id,
                    resource_type=resource_type,
                    local_id=local_id,
                    employee_code=code,
                    document_number=document_number,
                    external_id=None,
                    last_status=status,
                    last_error=str(exc)[:500],
                )
            except Exception as link_exc:  # noqa: BLE001
                logger.warning(
                    "HRMS outbound link upsert failed type=%s local=%s err=%s",
                    resource_type,
                    local_id,
                    link_exc,
                )
            return {"ok": False, "detail": str(exc)[:500]}

    def cancel_request(
        self,
        *,
        tenant_id: UUID,
        resource_type: str,
        local_id: UUID,
        employee_id: UUID,
        document_number: str | None,
        reason: str,
    ) -> dict[str, Any]:
        """POST …/{hrms_id}/cancel for draft|submitted rows."""
        if not self.outbound_enabled(tenant_id):
            return {"skipped": True, "reason": "outbound_disabled"}
        view = self._integ.get(tenant_id)
        if not view.api_key:
            return {"ok": False, "detail": "HRMS API key not configured"}
        employee_code = self._employee_code(tenant_id, employee_id)
        link = self._db.scalar(
            select(HrmsRequestLink).where(
                HrmsRequestLink.tenant_id == tenant_id,
                HrmsRequestLink.resource_type == resource_type,
                HrmsRequestLink.local_id == local_id,
                HrmsRequestLink.is_deleted.is_(False),
            ).limit(1)
        )
        hrms_id = (link.external_id if link else None) or None
        if not hrms_id:
            self._upsert_link(
                tenant_id=tenant_id,
                resource_type=resource_type,
                local_id=local_id,
                employee_code=employee_code,
                document_number=document_number,
                external_id=None,
                last_status="cancelled",
                last_error="No HRMS id for cancel",
            )
            return {"ok": False, "detail": "No HRMS id for cancel"}

        path = self._path(tenant_id, resource_type).rstrip("/")
        url = urljoin(f"{view.base_url.rstrip('/')}/", f"{path.lstrip('/')}/{hrms_id}/cancel")
        try:
            with _httpx_client(view.base_url) as client:
                resp = client.post(
                    url,
                    headers={
                        "X-HRMS-Api-Key": view.api_key,
                        "Content-Type": "application/json",
                        "Idempotency-Key": f"{local_id}:cancel",
                    },
                    json={"reason": reason},
                )
            if resp.status_code >= 400:
                detail = (resp.text or "")[:400]
                self._upsert_link(
                    tenant_id=tenant_id,
                    resource_type=resource_type,
                    local_id=local_id,
                    employee_code=employee_code,
                    document_number=document_number,
                    external_id=hrms_id,
                    last_status="cancelled",
                    last_error=f"HTTP {resp.status_code}: {detail}",
                )
                return {"ok": False, "status_code": resp.status_code, "detail": detail}
            self._upsert_link(
                tenant_id=tenant_id,
                resource_type=resource_type,
                local_id=local_id,
                employee_code=employee_code,
                document_number=document_number,
                external_id=hrms_id,
                last_status="cancelled",
                last_error=None,
            )
            return {"ok": True, "status_code": resp.status_code}
        except Exception as exc:  # noqa: BLE001
            self._upsert_link(
                tenant_id=tenant_id,
                resource_type=resource_type,
                local_id=local_id,
                employee_code=employee_code,
                document_number=document_number,
                external_id=hrms_id,
                last_status="cancelled",
                last_error=str(exc)[:500],
            )
            return {"ok": False, "detail": str(exc)[:500]}

    def reconcile_open_statuses(self, *, tenant_id: UUID) -> dict[str, Any]:
        """GET /hrms/integration/requests?updated_since= and apply statuses."""
        from modules.foundation.service.hrms_webhook_service import HrmsWebhookService

        if not self.outbound_enabled(tenant_id):
            return {"checked": 0, "updated": 0, "skipped": True}

        view = self._integ.get(tenant_id)
        if not view.api_key:
            return {"checked": 0, "updated": 0, "reason": "no_api_key"}

        since = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
        path = self._requests_path(tenant_id).lstrip("/")
        url = urljoin(f"{view.base_url.rstrip('/')}/", path)
        checked = 0
        updated = 0
        page = 1
        webhook = HrmsWebhookService(self._db)

        while page <= 20:
            try:
                with _httpx_client(view.base_url) as client:
                    resp = client.get(
                        url,
                        headers={"X-HRMS-Api-Key": view.api_key, "Accept": "application/json"},
                        params={
                            "page": page,
                            "page_size": 100,
                            "updated_since": since,
                        },
                    )
                if resp.status_code >= 400:
                    break
                parsed = resp.json()
                data = parsed.get("data") if isinstance(parsed, dict) else None
                if not isinstance(data, dict):
                    break
                rows = data.get("rows") if isinstance(data.get("rows"), list) else []
                if not rows:
                    break
                for item in rows:
                    if not isinstance(item, dict):
                        continue
                    checked += 1
                    req_type = str(item.get("request_type") or "").strip().lower()
                    resource_type = _REQUEST_TYPE_TO_OUTBOUND.get(req_type)
                    model = _OUTBOUND_TO_MODEL.get(resource_type) if resource_type else None
                    if not resource_type or model is None:
                        continue
                    status_raw = str(item.get("status") or "").strip().lower()
                    if not status_raw:
                        continue
                    mapped = STATUS_MAP.get(status_raw, status_raw)
                    if mapped not in {
                        "submitted",
                        "manager_approved",
                        "approved",
                        "rejected",
                        "cancelled",
                        "draft",
                    }:
                        continue
                    resource = {
                        "status": mapped,
                        "external_id": item.get("remote_id") or item.get("external_id"),
                        "hrms_request_id": item.get("id"),
                        "id": item.get("id"),
                        "document_number": item.get("detail") or item.get("document_number"),
                        "request_type": req_type,
                    }
                    try:
                        webhook._apply_request_status(
                            tenant_id,
                            resource_type=resource_type,
                            model=model,
                            resource=resource,
                        )
                        updated += 1
                    except Exception:  # noqa: BLE001 — row may not exist locally
                        continue
                total = int(data.get("total") or 0)
                if page * 100 >= total:
                    break
                page += 1
            except Exception as exc:  # noqa: BLE001
                logger.warning("HRMS requests reconcile failed tenant=%s err=%s", tenant_id, exc)
                break

        return {"checked": checked, "updated": updated}
