"""Safe emit helpers used from HR services (never raise)."""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)


def safe_emit(*, event_type: str, employee_code: str | None, resource: dict[str, Any]) -> None:
    code = str(employee_code or "").strip()
    if not code:
        return
    try:
        from modules.hr.erp_webhook.emitter import emit_erp_event

        emit_erp_event(event_type=event_type, employee_code=code, resource=resource)
    except Exception as exc:
        logger.warning("ERP webhook emit skipped type=%s: %s", event_type, exc)


def employee_code_from_id(db, employee_id) -> str | None:
    try:
        from modules.master_data.models.employee import MasterEmployee

        emp = db.get(MasterEmployee, employee_id)
        return str(emp.employee_code) if emp is not None else None
    except Exception:
        return None


def emit_request_status(
    db,
    *,
    event_type: str,
    request_type: str,
    row,
    previous_status: str | None,
) -> None:
    from modules.ess.integration.employee_resolve import extract_remote_id

    code = employee_code_from_id(db, getattr(row, "employee_id", None))
    start = (
        getattr(row, "start_date", None)
        or getattr(row, "duty_date", None)
        or getattr(row, "wfh_date", None)
        or getattr(row, "attendance_date", None)
    )
    end = getattr(row, "end_date", None) or start
    safe_emit(
        event_type=event_type,
        employee_code=code,
        resource={
            "hrms_request_id": str(getattr(row, "id", "") or ""),
            "id": str(getattr(row, "id", "") or ""),
            "external_id": extract_remote_id(getattr(row, "reason", None)),
            "request_type": request_type,
            "status": str(getattr(row, "status", "") or ""),
            "previous_status": previous_status,
            "document_number": getattr(row, "document_number", None),
            "start_date": start.isoformat() if hasattr(start, "isoformat") else start,
            "end_date": end.isoformat() if hasattr(end, "isoformat") else end,
        },
    )


def emit_leave_balance_changed(db, *, employee_id, balances: list[dict[str, Any]]) -> None:
    from modules.hr.erp_webhook import events as ev

    code = employee_code_from_id(db, employee_id)
    safe_emit(
        event_type=ev.LEAVE_BALANCE_CHANGED,
        employee_code=code,
        resource={"leave_balances": balances},
    )
