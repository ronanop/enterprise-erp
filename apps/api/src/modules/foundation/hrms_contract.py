"""Frozen HRMS ↔ ERP realtime contract (GET + webhooks + submit).

Mobile/PWA never calls HRMS. ERP is the only server-to-server peer.
Source of truth for names/paths: docs/09_OPS/HRMS_ERP_Integration_API_Contract.md
(HRMS contract v1.1 FREEZE §0, 2026-12-09).
"""

from __future__ import annotations

# --- Webhook event types (HRMS → ERP) — FREEZE final ---
EVENT_ATTENDANCE_PUNCH = "attendance.punch_upserted"
EVENT_EMPLOYEE_CREATED = "employee.created"
EVENT_EMPLOYEE_UPDATED = "employee.updated"
EVENT_LEAVE_BALANCE = "leave_balance.changed"
EVENT_LEAVE_STATUS = "leave.status_changed"
EVENT_ON_DUTY_STATUS = "on_duty.status_changed"
EVENT_WFH_STATUS = "wfh.status_changed"
EVENT_CORRECTION_STATUS = "attendance_correction.status_changed"

# Temporary aliases accepted during rollout (never emit these from ERP docs)
EVENT_ALIASES: dict[str, str] = {
    "employee.upserted": EVENT_EMPLOYEE_UPDATED,
    "leave.balance_changed": EVENT_LEAVE_BALANCE,
    "leave.request_status_changed": EVENT_LEAVE_STATUS,
    "on_duty.request_status_changed": EVENT_ON_DUTY_STATUS,
    "wfh.request_status_changed": EVENT_WFH_STATUS,
    "attendance_correction.request_status_changed": EVENT_CORRECTION_STATUS,
}

WEBHOOK_EVENT_TYPES: frozenset[str] = frozenset(
    {
        EVENT_ATTENDANCE_PUNCH,
        EVENT_EMPLOYEE_CREATED,
        EVENT_EMPLOYEE_UPDATED,
        EVENT_LEAVE_BALANCE,
        EVENT_LEAVE_STATUS,
        EVENT_ON_DUTY_STATUS,
        EVENT_WFH_STATUS,
        EVENT_CORRECTION_STATUS,
        *EVENT_ALIASES.keys(),
    }
)

# --- Outbound resource keys (ERP → HRMS POST paths in settings) ---
OUTBOUND_LEAVE = "leave_requests"
OUTBOUND_ON_DUTY = "on_duty_requests"
OUTBOUND_WFH = "wfh_requests"
OUTBOUND_CORRECTION = "attendance_corrections"

# Prefer /hrms/; /hr/ remains a legacy alias on HRMS
DEFAULT_EMPLOYEES_PATH = "/api/v1/hrms/integration/employees"
DEFAULT_ATTENDANCE_PATH = "/api/v1/hrms/integration/attendance"
DEFAULT_REQUESTS_PATH = "/api/v1/hrms/integration/requests"
DEFAULT_LEAVE_PATH = "/api/v1/hrms/integration/leave-requests"
DEFAULT_ON_DUTY_PATH = "/api/v1/hrms/integration/on-duty-requests"
DEFAULT_WFH_PATH = "/api/v1/hrms/integration/wfh-requests"
DEFAULT_CORRECTION_PATH = "/api/v1/hrms/integration/attendance-corrections"

# Setting keys
KEY_WEBHOOK_SECRET = "hrms.integration.webhook_secret"
KEY_LEAVE_PATH = "hrms.integration.leave_requests_path"
KEY_ON_DUTY_PATH = "hrms.integration.on_duty_requests_path"
KEY_WFH_PATH = "hrms.integration.wfh_requests_path"
KEY_CORRECTION_PATH = "hrms.integration.attendance_corrections_path"
KEY_REQUESTS_PATH = "hrms.integration.requests_path"
KEY_OUTBOUND_ENABLED = "hrms.integration.outbound_enabled"
KEY_WEBHOOK_ENABLED = "hrms.integration.webhook_enabled"

# Status map: HRMS → ERP leave/request statuses
STATUS_MAP: dict[str, str] = {
    "submitted": "submitted",
    "pending": "submitted",
    "manager_approved": "manager_approved",
    "approved": "approved",
    "rejected": "rejected",
    "cancelled": "cancelled",
    "canceled": "cancelled",
    "draft": "draft",
}

SIGNATURE_HEADER = "X-HRMS-Signature"
TENANT_HEADER = "X-Tenant-Id"
TIMESTAMP_HEADER = "X-HRMS-Timestamp"
EVENT_ID_HEADER = "X-HRMS-Event-Id"
MAX_SKEW_SECONDS = 300


def canonicalize_event_type(raw: str) -> str:
    text = (raw or "").strip()
    return EVENT_ALIASES.get(text, text)
