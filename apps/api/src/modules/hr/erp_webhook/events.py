"""Frozen event_type strings for ERP webhook contract v1."""

ATTENDANCE_PUNCH_UPSERTED = "attendance.punch_upserted"
EMPLOYEE_CREATED = "employee.created"
EMPLOYEE_UPDATED = "employee.updated"
LEAVE_BALANCE_CHANGED = "leave_balance.changed"
LEAVE_STATUS_CHANGED = "leave.status_changed"
ON_DUTY_STATUS_CHANGED = "on_duty.status_changed"
WFH_STATUS_CHANGED = "wfh.status_changed"
ATTENDANCE_CORRECTION_STATUS_CHANGED = "attendance_correction.status_changed"

ALL_EVENT_TYPES = frozenset(
    {
        ATTENDANCE_PUNCH_UPSERTED,
        EMPLOYEE_CREATED,
        EMPLOYEE_UPDATED,
        LEAVE_BALANCE_CHANGED,
        LEAVE_STATUS_CHANGED,
        ON_DUTY_STATUS_CHANGED,
        WFH_STATUS_CHANGED,
        ATTENDANCE_CORRECTION_STATUS_CHANGED,
    }
)

# Contract retry: 5s → 30s → 2m → 10m → 1h (cap), max 8 attempts total.
RETRY_DELAYS_SECONDS = (5, 30, 120, 600, 3600, 3600, 3600)
MAX_ATTEMPTS = 8
