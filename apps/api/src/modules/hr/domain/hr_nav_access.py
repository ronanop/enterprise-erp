"""HR Admin sidebar nav keys (must match apps/web hr-nav navKey values)."""

from __future__ import annotations

HR_SIDEBAR_NAV_KEYS: tuple[str, ...] = (
    "dashboard",
    "recruitment",
    "onboarding",
    # Workforce collapsible group (sidebar children)
    "employees",
    "attendance",
    "leave",
    "performance",
    "org-chart",
    "training",
    "payroll-salary-structure",
    "payroll-assign-salary",
    "payroll-run",
    "payroll-payslip",
    "payroll-revised-salary",
    "payroll-incentives",
    "payroll-salary-configuration",
    # Reports collapsible group
    "report-timesheet",
    "report-payroll",
    "report-attendance",
    "report-leave-ot",
    "report-comp-off-attendance",
    "report-cycle-cut",
    "employee-requests",
    "edoc",
    "org-organisation",
    "org-employment",
    "org-leave-setup",
    "org-shifts-roster",
    "it-meeting-room",
    "it-stocks",
    "it-travel",
    "it-requisition",
    "biometric-devices",
    "offboarding",
    "feedback-form",
)

HR_SIDEBAR_NAV_KEY_SET = frozenset(HR_SIDEBAR_NAV_KEYS)

# Legacy keys stored on older access-role / admin rows.
_HR_NAV_KEY_ALIASES: dict[str, str] = {
    "payroll-report-export": "report-payroll",
    "report-ot": "report-leave-ot",
    "report-leave-requests": "report-leave-ot",
}


def normalize_hr_nav_keys(keys: list[str] | None) -> list[str]:
    if not keys:
        return []
    seen: set[str] = set()
    out: list[str] = []
    for raw in keys:
        key = _HR_NAV_KEY_ALIASES.get(str(raw or "").strip(), str(raw or "").strip())
        if key not in HR_SIDEBAR_NAV_KEY_SET or key in seen:
            continue
        seen.add(key)
        out.append(key)
    # Roles saved before Comp Off · Attendance Reg was split still had leave/OT only.
    if "report-leave-ot" in seen and "report-comp-off-attendance" not in seen:
        out.append("report-comp-off-attendance")
    return out


def default_hr_nav_keys() -> list[str]:
    return list(HR_SIDEBAR_NAV_KEYS)
