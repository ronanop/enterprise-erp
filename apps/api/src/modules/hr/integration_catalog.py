"""Selectable endpoints and employee fields for integration API keys."""

from __future__ import annotations

INTEGRATION_ENDPOINTS: list[dict[str, str]] = [
    {
        "id": "employees",
        "label": "Employees",
        "method": "GET",
        "path": "/api/v1/hrms/integration/employees",
        "description": "List employees with the selected fields",
    },
    {
        "id": "attendance",
        "label": "Attendance",
        "method": "GET",
        "path": "/api/v1/hrms/integration/attendance",
        "description": "List attendance rows (date range + row limit)",
    },
    {
        "id": "requests",
        "label": "ESS Requests",
        "method": "GET",
        "path": "/api/v1/hrms/integration/requests",
        "description": (
            "Leave / OD / WFH / attendance regularization / Comp Off "
            "request status for the employee app"
        ),
    },
    {
        "id": "calendar",
        "label": "Holiday calendar",
        "method": "GET",
        "path": "/api/v1/hrms/integration/calendar",
        "description": (
            "Published holiday calendars and holiday dates "
            "(optional year / date range filter)"
        ),
    },
    {
        "id": "leave_requests_write",
        "label": "Leave requests (write)",
        "method": "POST",
        "path": "/api/v1/hrms/integration/leave-requests",
        "description": "ERP hub: create + cancel leave requests",
    },
    {
        "id": "on_duty_requests_write",
        "label": "On-duty requests (write)",
        "method": "POST",
        "path": "/api/v1/hrms/integration/on-duty-requests",
        "description": "ERP hub: create + cancel on-duty requests",
    },
    {
        "id": "wfh_requests_write",
        "label": "WFH requests (write)",
        "method": "POST",
        "path": "/api/v1/hrms/integration/wfh-requests",
        "description": "ERP hub: create + cancel WFH requests",
    },
    {
        "id": "attendance_corrections_write",
        "label": "Attendance corrections (write)",
        "method": "POST",
        "path": "/api/v1/hrms/integration/attendance-corrections",
        "description": "ERP hub: create + cancel attendance corrections",
    },
]

# Hard cap for attendance_limit on a key (safety).
ATTENDANCE_LIMIT_MIN = 1
ATTENDANCE_LIMIT_MAX = 5000
ATTENDANCE_LIMIT_DEFAULT = 500

INTEGRATION_EMPLOYEE_FIELDS: list[dict[str, str]] = [
    {"id": "employee_code", "label": "Employee ID"},
    {"id": "name", "label": "Name"},
    {"id": "first_name", "label": "First name"},
    {"id": "last_name", "label": "Last name"},
    {"id": "email", "label": "Official email"},
    {"id": "mobile", "label": "Mobile"},
    {"id": "designation", "label": "Designation"},
    {"id": "department", "label": "Department"},
    {"id": "manager", "label": "Reporting manager"},
    {"id": "manager_code", "label": "Reporting manager ID"},
    {"id": "branch", "label": "Branch"},
    {"id": "geofence", "label": "Geofence (branch / location GPS + radius)"},
    {"id": "company", "label": "Entity / Company"},
    {"id": "status", "label": "Employment status"},
    {"id": "date_of_joining", "label": "Date of joining"},
    {"id": "date_of_leaving", "label": "Date of leaving"},
    {"id": "gender", "label": "Gender"},
    {"id": "date_of_birth", "label": "Date of birth"},
    {"id": "employment_type", "label": "Employment type"},
    {"id": "work_location", "label": "Work location"},
    {"id": "is_manager", "label": "Is manager"},
    {"id": "leave_balances", "label": "Leave balances (all types)"},
    {"id": "leave_balance_total", "label": "Leave balance total"},
    {"id": "leave_used_total", "label": "Leave used total"},
    {"id": "salary", "label": "Salary (CTC / gross / structure)"},
    {"id": "payroll", "label": "Payroll (latest run line)"},
    {"id": "payslip", "label": "Payslip (latest)"},
    {"id": "shift", "label": "Shift (current assignment)"},
]

ENDPOINT_IDS = {row["id"] for row in INTEGRATION_ENDPOINTS}
FIELD_IDS = {row["id"] for row in INTEGRATION_EMPLOYEE_FIELDS}

WRITE_ENDPOINT_IDS = {
    "leave_requests_write",
    "on_duty_requests_write",
    "wfh_requests_write",
    "attendance_corrections_write",
}

READ_ENDPOINT_IDS = {"employees", "attendance", "requests", "calendar"}


def normalize_endpoints(raw: list[str] | None) -> list[str]:
    values = [str(v).strip() for v in (raw or []) if str(v).strip()]
    out = [v for v in values if v in ENDPOINT_IDS]
    return list(dict.fromkeys(out))


def normalize_fields(raw: list[str] | None) -> list[str]:
    values = [str(v).strip() for v in (raw or []) if str(v).strip()]
    out = [v for v in values if v in FIELD_IDS]
    return list(dict.fromkeys(out))
