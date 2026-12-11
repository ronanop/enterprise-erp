"""Access-role areas: sidebar nav keys + permission codes for view/edit/delete."""

from __future__ import annotations

from dataclasses import dataclass

from modules.hr.domain.hr_nav_access import HR_SIDEBAR_NAV_KEYS
from modules.hr.permissions import HR_ADMIN_WORKSPACE_PERMISSIONS, HR_PERMISSIONS
from modules.organization.permissions import ORGANIZATION_PERMISSIONS
from modules.payroll.permissions import PAYROLL_PERMISSIONS
from modules.recruitment.permissions import RECRUITMENT_PERMISSIONS

VIEW_ACTIONS = frozenset({"read", "export"})
EDIT_ACTIONS = frozenset(
    {
        "create",
        "update",
        "submit",
        "approve",
        "confirm",
        "lock",
        "verify",
        "assign",
        "return",
        "calculate",
        "issue",
        "publish",
        "schedule",
        "complete",
        "send",
        "advance",
        "apply",
        "post",
        "manage",
    }
)
DELETE_ACTIONS = frozenset({"delete", "close", "reject", "revoke"})

# Always needed so directory / entity pickers work for any access role.
WORKSPACE_BASELINE_PERMISSIONS = [
    "master.employee:read",
    "organization.company:read",
    "organization.branch:read",
    "organization.department:read",
    "organization.location:read",
]


@dataclass(frozen=True)
class AccessAreaDef:
    id: str
    label: str
    description: str
    nav_keys: tuple[str, ...]
    permissions: tuple[tuple[str, str, str, str], ...]  # code, resource, action, module


def _hr_codes(*prefixes: str) -> tuple[tuple[str, str, str, str], ...]:
    out: list[tuple[str, str, str, str]] = []
    for item in HR_PERMISSIONS:
        code = item[0]
        if any(code.startswith(p) for p in prefixes):
            out.append(item)
    return tuple(out)


ACCESS_AREAS: tuple[AccessAreaDef, ...] = (
    AccessAreaDef(
        id="dashboard",
        label="Dashboard",
        description="HR home dashboard",
        nav_keys=("dashboard",),
        permissions=_hr_codes("hr.report:", "hr.employee_profile:read", "hr.employment:read"),
    ),
    AccessAreaDef(
        id="recruitment",
        label="Recruitment",
        description="ATS, job openings, candidates, offers",
        nav_keys=("recruitment",),
        permissions=tuple(RECRUITMENT_PERMISSIONS),
    ),
    AccessAreaDef(
        id="onboarding",
        label="Onboarding",
        description="Digital onboarding workflows",
        nav_keys=("onboarding",),
        permissions=tuple(
            p for p in RECRUITMENT_PERMISSIONS if p[0].startswith("recruitment.onboarding:")
        ),
    ),
    AccessAreaDef(
        id="workforce",
        label="Workforce",
        description="Employees, attendance, leave, org chart, training",
        nav_keys=(
            "employees",
            "attendance",
            "leave",
            "org-chart",
            "training",
            "employee-requests",
            "edoc",
            "biometric-devices",
        ),
        permissions=_hr_codes(
            "hr.employee_profile:",
            "hr.employment:",
            "hr.attendance:",
            "hr.leave:",
            "hr.shift_assignment:",
            "hr.document:",
            "hr.training:",
            "hr.employee_asset:",
            "hr.performance:",
        )
        + (
            ("master.employee:read", "master.employee", "read", "master"),
            ("master.employee:create", "master.employee", "create", "master"),
            ("master.employee:update", "master.employee", "update", "master"),
            ("master.employee:delete", "master.employee", "delete", "master"),
        ),
    ),
    AccessAreaDef(
        id="payroll",
        label="Payroll",
        description="Salary structure, runs, payslips, incentives",
        nav_keys=(
            "payroll-salary-structure",
            "payroll-assign-salary",
            "payroll-run",
            "payroll-payslip",
            "payroll-revised-salary",
            "payroll-incentives",
            "payroll-salary-configuration",
        ),
        permissions=tuple(PAYROLL_PERMISSIONS),
    ),
    AccessAreaDef(
        id="reports",
        label="Reports",
        description="Timesheet, payroll, attendance, leave/OT/OD, comp-off and cycle-cut reports",
        nav_keys=(
            "report-timesheet",
            "report-payroll",
            "report-attendance",
            "report-leave-ot",
            "report-comp-off-attendance",
            "report-cycle-cut",
        ),
        permissions=_hr_codes("hr.report:", "hr.attendance:read", "hr.leave:read")
        + tuple(p for p in PAYROLL_PERMISSIONS if p[0].endswith(":read") or p[0].endswith(":export")),
    ),
    AccessAreaDef(
        id="org_setup",
        label="Org Setup",
        description="Organisation, employment masters, leave setup, shifts",
        nav_keys=(
            "org-organisation",
            "org-employment",
            "org-leave-setup",
            "org-shifts-roster",
        ),
        permissions=tuple(ORGANIZATION_PERMISSIONS)
        + _hr_codes(
            "hr.designation:",
            "hr.job_level:",
            "hr.grade:",
            "hr.shift:",
            "hr.leave_type:",
            "hr.holiday_calendar:",
            "hr.management_group:",
            "hr.weekly_off",
        ),
    ),
    AccessAreaDef(
        id="it_admin",
        label="IT & Admin",
        description="Meeting rooms, stocks, requisitions, biometric, feedback",
        nav_keys=(
            "it-meeting-room",
            "it-stocks",
            "it-travel",
            "it-requisition",
            "biometric-devices",
            "feedback-form",
        ),
        permissions=_hr_codes("hr.employee_asset:"),
    ),
    AccessAreaDef(
        id="offboarding",
        label="Offboarding",
        description="Separations and exit",
        nav_keys=("offboarding",),
        permissions=_hr_codes("hr.separation:"),
    ),
)

ACCESS_AREA_BY_ID = {a.id: a for a in ACCESS_AREAS}
SYSTEM_ADMIN_ROLE_CODE = "HRAR_ADMIN"
ACCESS_ROLE_CODE_PREFIX = "HRAR_"


def filter_permissions_for_actions(
    permissions: tuple[tuple[str, str, str, str], ...],
    *,
    view: bool,
    edit: bool,
    delete: bool,
) -> list[str]:
    allowed: set[str] = set()
    if view:
        allowed |= VIEW_ACTIONS
    if edit:
        allowed |= EDIT_ACTIONS
    if delete:
        allowed |= DELETE_ACTIONS
    if not allowed:
        return []
    return [code for code, _res, action, _mod in permissions if action in allowed]


def resolve_permissions_and_nav(
    area_actions: dict[str, dict[str, bool]],
    nav_keys: list[str] | None = None,
) -> tuple[list[str], list[str]]:
    """Build permission codes + effective nav keys from area toggles."""
    perm_set: set[str] = set()
    nav_set: set[str] = set()
    any_enabled = False

    for area in ACCESS_AREAS:
        actions = area_actions.get(area.id) or {}
        view = bool(actions.get("view"))
        edit = bool(actions.get("edit"))
        delete = bool(actions.get("delete"))
        if not (view or edit or delete):
            continue
        any_enabled = True
        nav_set.update(area.nav_keys)
        perm_set.update(
            filter_permissions_for_actions(
                area.permissions, view=view, edit=edit, delete=delete
            )
        )

    if any_enabled:
        perm_set.update(WORKSPACE_BASELINE_PERMISSIONS)

    if nav_keys is not None:
        # Explicit sidebar selection wins (still clamped to known keys).
        from modules.hr.domain.hr_nav_access import normalize_hr_nav_keys

        return sorted(perm_set), normalize_hr_nav_keys(nav_keys)

    from modules.hr.domain.hr_nav_access import normalize_hr_nav_keys

    return sorted(perm_set), normalize_hr_nav_keys(list(nav_set))


def full_admin_area_actions() -> dict[str, dict[str, bool]]:
    return {a.id: {"view": True, "edit": True, "delete": True} for a in ACCESS_AREAS}


def full_admin_permissions() -> list[str]:
    return list(dict.fromkeys(HR_ADMIN_WORKSPACE_PERMISSIONS + WORKSPACE_BASELINE_PERMISSIONS))


def full_admin_nav_keys() -> list[str]:
    return list(HR_SIDEBAR_NAV_KEYS)


def area_catalog_payload() -> list[dict]:
    return [
        {
            "id": a.id,
            "label": a.label,
            "description": a.description,
            "nav_keys": list(a.nav_keys),
            "supports_delete": any(p[2] in DELETE_ACTIONS for p in a.permissions),
        }
        for a in ACCESS_AREAS
    ]
