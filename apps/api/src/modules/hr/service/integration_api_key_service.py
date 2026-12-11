"""Create/manage integration API keys and serve scoped employee data."""

from __future__ import annotations

import secrets
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import AppException, ForbiddenException, NotFoundException, UnauthorizedException
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.repository.base import hash_token
from modules.hr.integration_catalog import (
    ATTENDANCE_LIMIT_DEFAULT,
    ATTENDANCE_LIMIT_MAX,
    ATTENDANCE_LIMIT_MIN,
    INTEGRATION_EMPLOYEE_FIELDS,
    INTEGRATION_ENDPOINTS,
    READ_ENDPOINT_IDS,
    WRITE_ENDPOINT_IDS,
    normalize_endpoints,
    normalize_fields,
)
from modules.hr.models.attendance import HrAttendance
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.compoff_request import HrCompoffRequest
from modules.hr.models.employee_profile import HrEmployeeProfile
from modules.hr.models.employment import HrEmployment
from modules.hr.models.holiday_calendar import HrHolidayCalendar
from modules.hr.models.integration_api_key import HrIntegrationApiKey
from modules.hr.models.leave_balance import HrLeaveBalance
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.leave_type import HrLeaveType
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.shift import HrShift
from modules.hr.models.shift_assignment import HrShiftAssignment
from modules.hr.models.wfh_request import HrWfhRequest
from modules.hr.repository.integration_api_key_repository import HrIntegrationApiKeyRepository
from modules.hr.schemas import (
    HrIntegrationApiKeyCreated,
    HrIntegrationApiKeyRecord,
    HrIntegrationAttendanceRow,
    HrIntegrationCalendarSummary,
    HrIntegrationCatalog,
    HrIntegrationEmployeeRow,
    HrIntegrationHolidayRow,
    HrIntegrationRequestRow,
    strip_ess_remote_marker,
)
from modules.ess.integration.employee_resolve import extract_remote_id
from modules.master_data.models.employee import MasterEmployee
from modules.organization.models.branch import OrgBranch
from modules.organization.models.company import OrgCompany
from modules.organization.models.hierarchy import OrgDepartment, OrgLocation
from modules.payroll.models.employee_salary import PayEmployeeSalary
from modules.payroll.models.payroll_period import PayPayrollPeriod
from modules.payroll.models.payroll_run import PayPayrollRun
from modules.payroll.models.payroll_run_line import PayPayrollRunLine
from modules.payroll.models.payslip import PayPayslip
from modules.payroll.models.salary_structure import PaySalaryStructure


class HrIntegrationApiKeyService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = HrIntegrationApiKeyRepository(db)

    def catalog(self) -> HrIntegrationCatalog:
        return HrIntegrationCatalog(
            endpoints=INTEGRATION_ENDPOINTS,
            fields=INTEGRATION_EMPLOYEE_FIELDS,
        )

    def list_keys(self, ctx: TenantContext) -> list[HrIntegrationApiKeyRecord]:
        return [self._to_record(row) for row in self._repo.list_active(ctx.tenant_id)]

    def create(
        self,
        ctx: TenantContext,
        *,
        name: str,
        endpoints: list[str],
        fields: list[str],
        company_ids: list[UUID] | None = None,
        notes: str | None = None,
        expires_at: datetime | None = None,
        ttl_days: int | None = None,
        attendance_limit: int | None = None,
    ) -> HrIntegrationApiKeyCreated:
        label = (name or "").strip()
        if not label:
            raise AppException("API key name is required")
        eps = normalize_endpoints(endpoints)
        flds = normalize_fields(fields)
        if not eps:
            raise AppException("Select at least one endpoint")
        if "employees" in eps and not flds:
            raise AppException("Select at least one employee data field")
        # Allow read-only, write-only, or mixed keys (ERP hub needs write scopes).
        if not (set(eps) & (READ_ENDPOINT_IDS | WRITE_ENDPOINT_IDS)):
            raise AppException("Select at least one endpoint")

        resolved_limit: int | None = None
        if "attendance" in eps:
            resolved_limit = (
                ATTENDANCE_LIMIT_DEFAULT
                if attendance_limit is None
                else int(attendance_limit)
            )
            if resolved_limit < ATTENDANCE_LIMIT_MIN or resolved_limit > ATTENDANCE_LIMIT_MAX:
                raise AppException(
                    f"Attendance limit must be between {ATTENDANCE_LIMIT_MIN} and {ATTENDANCE_LIMIT_MAX}"
                )

        resolved_expiry = expires_at
        if resolved_expiry is None and ttl_days is not None:
            if ttl_days < 1 or ttl_days > 3650:
                raise AppException("TTL must be between 1 and 3650 days")
            resolved_expiry = datetime.now(timezone.utc) + timedelta(days=ttl_days)
        if resolved_expiry is not None:
            if resolved_expiry.tzinfo is None:
                resolved_expiry = resolved_expiry.replace(tzinfo=timezone.utc)
            if resolved_expiry <= datetime.now(timezone.utc):
                raise AppException("Expiry must be in the future")

        plaintext = f"hrms_{secrets.token_urlsafe(32)}"
        prefix = plaintext[:12]
        row = self._repo.create(
            tenant_id=ctx.tenant_id,
            name=label,
            key_prefix=prefix,
            key_hash=hash_token(plaintext),
            endpoints=eps,
            fields=flds,
            company_ids=[str(x) for x in (company_ids or [])],
            notes=(notes or "").strip() or None,
            expires_at=resolved_expiry,
            actor_id=ctx.user_id,
            attendance_limit=resolved_limit,
        )
        self._db.commit()
        return HrIntegrationApiKeyCreated(
            **self._to_record(row).model_dump(),
            api_key=plaintext,
        )

    def revoke(self, ctx: TenantContext, key_id: UUID) -> None:
        row = self._repo.get(ctx.tenant_id, key_id)
        if row is None:
            raise NotFoundException("API key not found")
        self._repo.revoke(row, ctx.user_id)
        self._db.commit()

    def resolve_key(self, plaintext: str | None) -> HrIntegrationApiKey:
        raw = (plaintext or "").strip()
        if not raw.startswith("hrms_"):
            raise UnauthorizedException("Invalid API key")
        prefix = raw[:12]
        row = self._repo.find_by_prefix(prefix)
        if row is None or row.key_hash != hash_token(raw):
            raise UnauthorizedException("Invalid API key")
        if row.status != "active" or row.is_deleted:
            raise UnauthorizedException("API key revoked")
        if row.expires_at and row.expires_at <= datetime.now(timezone.utc):
            raise UnauthorizedException("API key expired")
        self._repo.touch_last_used(row)
        self._db.commit()
        return row

    def list_employees(
        self,
        row: HrIntegrationApiKey,
        *,
        page: int = 1,
        page_size: int = 100,
    ) -> tuple[list[HrIntegrationEmployeeRow], int]:
        if "employees" not in (row.endpoints or []):
            raise ForbiddenException("This API key cannot access the employees endpoint")
        fields = normalize_fields(row.fields)
        if not fields:
            raise ForbiddenException("This API key has no employee fields enabled")

        company_filter = [UUID(str(x)) for x in (row.company_ids or []) if str(x).strip()]
        stmt = select(MasterEmployee).where(
            MasterEmployee.tenant_id == row.tenant_id,
            MasterEmployee.is_deleted.is_(False),
        )
        if company_filter:
            stmt = stmt.where(MasterEmployee.company_id.in_(company_filter))
        stmt = stmt.order_by(MasterEmployee.employee_code.asc())

        employees = list(self._db.scalars(stmt).all())
        total = len(employees)
        start = max(0, (page - 1) * page_size)
        page_rows = employees[start : start + page_size]

        emp_ids = [e.id for e in page_rows]
        dept_ids = {e.department_id for e in page_rows if e.department_id}
        branch_ids = {e.branch_id for e in page_rows if getattr(e, "branch_id", None)}
        company_ids = {e.company_id for e in page_rows if e.company_id}
        manager_ids = {e.reporting_manager_id for e in page_rows if e.reporting_manager_id}
        need_profile = bool({"gender", "date_of_birth"} & set(fields))
        need_employment = bool({"employment_type", "work_location"} & set(fields))
        need_leaves = bool({"leave_balances", "leave_balance_total", "leave_used_total"} & set(fields))
        need_salary = "salary" in fields
        need_payroll = "payroll" in fields
        need_payslip = "payslip" in fields
        need_shift = "shift" in fields
        today = datetime.now(timezone.utc).date()

        dept_map = {
            d.id: d.department_name
            for d in self._db.scalars(
                select(OrgDepartment).where(OrgDepartment.id.in_(dept_ids))
            ).all()
        } if dept_ids else {}
        branch_map = {
            b.id: b
            for b in self._db.scalars(select(OrgBranch).where(OrgBranch.id.in_(branch_ids))).all()
        } if branch_ids else {}
        # Geofence travels with the branch selection (existing keys get it
        # without recreation) and can also be selected on its own.
        need_geofence = bool({"branch", "geofence"} & set(fields))
        locations_by_company: dict[UUID, list[OrgLocation]] = {}
        locations_by_branch: dict[UUID, list[OrgLocation]] = {}
        if need_geofence and company_ids:
            fence_locations = self._db.scalars(
                select(OrgLocation).where(
                    OrgLocation.tenant_id == row.tenant_id,
                    OrgLocation.company_id.in_(company_ids),
                    OrgLocation.is_deleted.is_(False),
                    OrgLocation.status == "active",
                    OrgLocation.latitude.isnot(None),
                    OrgLocation.longitude.isnot(None),
                    OrgLocation.geofence_radius_meters.isnot(None),
                )
            ).all()
            for loc in fence_locations:
                locations_by_company.setdefault(loc.company_id, []).append(loc)
                locations_by_branch.setdefault(loc.branch_id, []).append(loc)
        company_map = {
            c.id: c.company_name
            for c in self._db.scalars(select(OrgCompany).where(OrgCompany.id.in_(company_ids))).all()
        } if company_ids else {}
        managers = (
            list(
                self._db.scalars(
                    select(MasterEmployee).where(MasterEmployee.id.in_(manager_ids))
                ).all()
            )
            if manager_ids
            else []
        )
        manager_name_map = {
            m.id: f"{m.first_name} {m.last_name}".strip() for m in managers
        }
        manager_code_map = {m.id: m.employee_code for m in managers}

        profile_map: dict[UUID, HrEmployeeProfile] = {}
        if need_profile and emp_ids:
            for p in self._db.scalars(
                select(HrEmployeeProfile).where(
                    HrEmployeeProfile.employee_id.in_(emp_ids),
                    HrEmployeeProfile.is_deleted.is_(False),
                )
            ).all():
                profile_map[p.employee_id] = p

        employment_map: dict[UUID, HrEmployment] = {}
        if need_employment and emp_ids:
            for em in self._db.scalars(
                select(HrEmployment).where(
                    HrEmployment.employee_id.in_(emp_ids),
                    HrEmployment.is_deleted.is_(False),
                )
            ).all():
                # Prefer the first open/active row per employee
                if em.employee_id not in employment_map:
                    employment_map[em.employee_id] = em

        leave_by_emp: dict[UUID, list[dict[str, object]]] = {eid: [] for eid in emp_ids}
        if need_leaves and emp_ids:
            year = datetime.now(timezone.utc).year
            type_rows = {
                t.id: t
                for t in self._db.scalars(
                    select(HrLeaveType).where(
                        HrLeaveType.tenant_id == row.tenant_id,
                        HrLeaveType.is_deleted.is_(False),
                    )
                ).all()
            }
            balances = self._db.scalars(
                select(HrLeaveBalance).where(
                    HrLeaveBalance.employee_id.in_(emp_ids),
                    HrLeaveBalance.balance_year == year,
                    HrLeaveBalance.is_deleted.is_(False),
                )
            ).all()
            for bal in balances:
                lt = type_rows.get(bal.leave_type_id)
                leave_by_emp.setdefault(bal.employee_id, []).append(
                    {
                        "leave_type_code": lt.leave_type_code if lt else str(bal.leave_type_id),
                        "leave_type_name": lt.leave_type_name if lt else None,
                        "opening_balance": float(bal.opening_balance or 0),
                        "accrued": float(bal.accrued or 0),
                        "used": float(bal.used or 0),
                        "closing_balance": float(bal.closing_balance or 0),
                        "year": bal.balance_year,
                    }
                )

        salary_by_emp: dict[UUID, dict[str, object]] = {}
        if need_salary and emp_ids:
            salaries = list(
                self._db.scalars(
                    select(PayEmployeeSalary)
                    .where(
                        PayEmployeeSalary.employee_id.in_(emp_ids),
                        PayEmployeeSalary.is_deleted.is_(False),
                        PayEmployeeSalary.status.in_(("active", "ended")),
                    )
                    .order_by(PayEmployeeSalary.effective_from.desc())
                ).all()
            )
            structure_ids = {s.salary_structure_id for s in salaries if s.salary_structure_id}
            structure_map = {
                s.id: s
                for s in (
                    self._db.scalars(
                        select(PaySalaryStructure).where(PaySalaryStructure.id.in_(structure_ids))
                    ).all()
                    if structure_ids
                    else []
                )
            }
            for sal in salaries:
                if sal.employee_id in salary_by_emp:
                    continue
                structure = structure_map.get(sal.salary_structure_id)
                salary_by_emp[sal.employee_id] = {
                    "ctc_amount": float(sal.ctc_amount or 0),
                    "gross_amount": float(sal.gross_amount or 0),
                    "currency_code": sal.currency_code,
                    "status": sal.status,
                    "effective_from": sal.effective_from.isoformat() if sal.effective_from else None,
                    "effective_to": sal.effective_to.isoformat() if sal.effective_to else None,
                    "structure_code": structure.structure_code if structure else None,
                    "structure_name": structure.structure_name if structure else None,
                }

        payroll_by_emp: dict[UUID, dict[str, object]] = {}
        if need_payroll and emp_ids:
            lines = list(
                self._db.scalars(
                    select(PayPayrollRunLine)
                    .where(
                        PayPayrollRunLine.employee_id.in_(emp_ids),
                        PayPayrollRunLine.is_deleted.is_(False),
                        PayPayrollRunLine.status != "cancelled",
                    )
                    .order_by(PayPayrollRunLine.created_at.desc())
                ).all()
            )
            run_ids = {ln.payroll_run_id for ln in lines if ln.payroll_run_id}
            runs = {
                r.id: r
                for r in (
                    self._db.scalars(select(PayPayrollRun).where(PayPayrollRun.id.in_(run_ids))).all()
                    if run_ids
                    else []
                )
            }
            period_ids = {r.payroll_period_id for r in runs.values() if r.payroll_period_id}
            periods = {
                p.id: p
                for p in (
                    self._db.scalars(
                        select(PayPayrollPeriod).where(PayPayrollPeriod.id.in_(period_ids))
                    ).all()
                    if period_ids
                    else []
                )
            }
            for ln in lines:
                if ln.employee_id in payroll_by_emp:
                    continue
                run = runs.get(ln.payroll_run_id)
                period = periods.get(run.payroll_period_id) if run else None
                payroll_by_emp[ln.employee_id] = {
                    "run_number": run.document_number if run else None,
                    "run_date": run.run_date.isoformat() if run and run.run_date else None,
                    "run_status": run.status if run else None,
                    "period_code": period.period_code if period else None,
                    "period_name": period.period_name if period else None,
                    "payroll_year": period.payroll_year if period else None,
                    "payroll_month": period.payroll_month if period else None,
                    "paid_days": float(ln.paid_days or 0),
                    "lop_days": float(ln.lop_days or 0),
                    "leave_days": float(ln.leave_days or 0),
                    "gross_earnings": float(ln.gross_earnings or 0),
                    "total_deductions": float(ln.total_deductions or 0),
                    "net_pay": float(ln.net_pay or 0),
                    "employer_contribution": float(ln.employer_contribution or 0),
                    "status": ln.status,
                    "component_breakdown": ln.component_breakdown_json or None,
                }

        payslip_by_emp: dict[UUID, dict[str, object]] = {}
        if need_payslip and emp_ids:
            slips = list(
                self._db.scalars(
                    select(PayPayslip)
                    .where(
                        PayPayslip.employee_id.in_(emp_ids),
                        PayPayslip.is_deleted.is_(False),
                        PayPayslip.status != "void",
                    )
                    .order_by(PayPayslip.created_at.desc())
                ).all()
            )
            for slip in slips:
                if slip.employee_id in payslip_by_emp:
                    continue
                payslip_by_emp[slip.employee_id] = {
                    "document_number": slip.document_number,
                    "gross_salary": float(slip.gross_salary or 0),
                    "total_deductions": float(slip.total_deductions or 0),
                    "net_salary": float(slip.net_salary or 0),
                    "payment_status": slip.payment_status,
                    "delivery_status": slip.delivery_status,
                    "status": slip.status,
                    "issued_at": slip.issued_at.isoformat() if slip.issued_at else None,
                    "payslip": slip.payslip_json or None,
                }

        shift_by_emp: dict[UUID, dict[str, object]] = {}
        if need_shift and emp_ids:
            assignments = list(
                self._db.scalars(
                    select(HrShiftAssignment)
                    .where(
                        HrShiftAssignment.employee_id.in_(emp_ids),
                        HrShiftAssignment.is_deleted.is_(False),
                        HrShiftAssignment.status.in_(("active", "approved")),
                        HrShiftAssignment.effective_from <= today,
                    )
                    .order_by(HrShiftAssignment.effective_from.desc())
                ).all()
            )
            shift_ids = {a.shift_id for a in assignments if a.shift_id}
            shift_map = {
                s.id: s
                for s in (
                    self._db.scalars(select(HrShift).where(HrShift.id.in_(shift_ids))).all()
                    if shift_ids
                    else []
                )
            }
            for asn in assignments:
                if asn.employee_id in shift_by_emp:
                    continue
                if asn.effective_to and asn.effective_to < today:
                    continue
                sh = shift_map.get(asn.shift_id)
                shift_by_emp[asn.employee_id] = {
                    "shift_code": sh.shift_code if sh else None,
                    "shift_name": sh.shift_name if sh else None,
                    "shift_type": sh.shift_type if sh else None,
                    "start_time": sh.start_time.isoformat() if sh and sh.start_time else None,
                    "end_time": sh.end_time.isoformat() if sh and sh.end_time else None,
                    "is_overnight": bool(sh.is_overnight) if sh else None,
                    "grace_minutes": sh.grace_minutes if sh else None,
                    "break_minutes": sh.break_minutes if sh else None,
                    "effective_from": asn.effective_from.isoformat() if asn.effective_from else None,
                    "effective_to": asn.effective_to.isoformat() if asn.effective_to else None,
                    "assignment_status": asn.status,
                }

        out: list[HrIntegrationEmployeeRow] = []
        for emp in page_rows:
            payload: dict[str, object] = {}
            profile = profile_map.get(emp.id)
            employment = employment_map.get(emp.id)
            leaves = leave_by_emp.get(emp.id, [])

            if "employee_code" in fields:
                payload["employee_code"] = emp.employee_code
            if "name" in fields:
                payload["name"] = f"{emp.first_name} {emp.last_name}".strip()
            if "first_name" in fields:
                payload["first_name"] = emp.first_name
            if "last_name" in fields:
                payload["last_name"] = emp.last_name
            if "email" in fields:
                payload["email"] = emp.email
            if "mobile" in fields:
                payload["mobile"] = emp.mobile
            if "designation" in fields:
                payload["designation"] = emp.designation
            if "department" in fields:
                payload["department"] = dept_map.get(emp.department_id) or None
            if "manager" in fields:
                payload["manager"] = (
                    manager_name_map.get(emp.reporting_manager_id)
                    if emp.reporting_manager_id
                    else None
                )
            if "manager_code" in fields:
                payload["manager_code"] = (
                    manager_code_map.get(emp.reporting_manager_id)
                    if emp.reporting_manager_id
                    else None
                )
            if "branch" in fields:
                bid = getattr(emp, "branch_id", None)
                branch_obj = branch_map.get(bid) if bid else None
                payload["branch"] = branch_obj.branch_name if branch_obj else None
            if need_geofence:
                fences: list[dict[str, object]] = []
                bid = getattr(emp, "branch_id", None)
                branch_obj = branch_map.get(bid) if bid else None
                if (
                    branch_obj is not None
                    and branch_obj.latitude is not None
                    and branch_obj.longitude is not None
                    and branch_obj.geofence_radius_meters
                ):
                    fences.append(
                        {
                            "name": branch_obj.branch_name,
                            "source": "branch",
                            "branch_id": str(branch_obj.id),
                            "latitude": float(branch_obj.latitude),
                            "longitude": float(branch_obj.longitude),
                            "radius_meters": int(branch_obj.geofence_radius_meters),
                        }
                    )
                emp_locations = (
                    locations_by_branch.get(bid)
                    if bid
                    else None
                ) or locations_by_company.get(emp.company_id, [])
                for loc in emp_locations:
                    fences.append(
                        {
                            "name": loc.location_name,
                            "source": "location",
                            "location_id": str(loc.id),
                            "branch_id": str(loc.branch_id),
                            "latitude": float(loc.latitude),
                            "longitude": float(loc.longitude),
                            "radius_meters": int(loc.geofence_radius_meters),
                        }
                    )
                payload["geofence"] = {"fences": fences}
            if "company" in fields:
                payload["company"] = company_map.get(emp.company_id) or None
            if "status" in fields:
                payload["status"] = emp.status
            if "date_of_joining" in fields:
                payload["date_of_joining"] = (
                    emp.date_of_joining.isoformat() if emp.date_of_joining else None
                )
            if "date_of_leaving" in fields:
                payload["date_of_leaving"] = (
                    emp.date_of_leaving.isoformat() if emp.date_of_leaving else None
                )
            if "gender" in fields:
                payload["gender"] = profile.gender if profile else None
            if "date_of_birth" in fields:
                payload["date_of_birth"] = (
                    profile.date_of_birth.isoformat()
                    if profile and profile.date_of_birth
                    else None
                )
            if "employment_type" in fields:
                payload["employment_type"] = employment.employment_type if employment else None
            if "work_location" in fields:
                payload["work_location"] = (
                    employment.work_location_text if employment else None
                )
            if "is_manager" in fields:
                payload["is_manager"] = bool(emp.is_manager)
            if "leave_balances" in fields:
                payload["leave_balances"] = leaves
            if "leave_balance_total" in fields:
                payload["leave_balance_total"] = round(
                    sum(float(x.get("closing_balance") or 0) for x in leaves), 2
                )
            if "leave_used_total" in fields:
                payload["leave_used_total"] = round(
                    sum(float(x.get("used") or 0) for x in leaves), 2
                )
            if "salary" in fields:
                payload["salary"] = salary_by_emp.get(emp.id)
            if "payroll" in fields:
                payload["payroll"] = payroll_by_emp.get(emp.id)
            if "payslip" in fields:
                payload["payslip"] = payslip_by_emp.get(emp.id)
            if "shift" in fields:
                payload["shift"] = shift_by_emp.get(emp.id)
            out.append(HrIntegrationEmployeeRow(id=str(emp.id), data=payload))
        return out, total

    def list_attendance(
        self,
        row: HrIntegrationApiKey,
        *,
        page: int = 1,
        page_size: int | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
    ) -> tuple[list[HrIntegrationAttendanceRow], int, int]:
        """Return attendance rows for the key's companies, capped by attendance_limit."""
        if "attendance" not in (row.endpoints or []):
            raise ForbiddenException("This API key cannot access the attendance endpoint")

        limit = int(row.attendance_limit or ATTENDANCE_LIMIT_DEFAULT)
        limit = max(ATTENDANCE_LIMIT_MIN, min(ATTENDANCE_LIMIT_MAX, limit))
        requested = page_size if page_size is not None else limit
        page_size_eff = max(1, min(int(requested), limit))

        company_filter = [UUID(str(x)) for x in (row.company_ids or []) if str(x).strip()]
        stmt = (
            select(HrAttendance, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == HrAttendance.employee_id)
            .where(
                HrAttendance.tenant_id == row.tenant_id,
                HrAttendance.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if company_filter:
            stmt = stmt.where(HrAttendance.company_id.in_(company_filter))
        if date_from is not None:
            stmt = stmt.where(HrAttendance.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrAttendance.attendance_date <= date_to)

        stmt = stmt.order_by(
            HrAttendance.attendance_date.desc(),
            MasterEmployee.employee_code.asc(),
        )
        pairs = list(self._db.execute(stmt).all())
        total = len(pairs)
        start = max(0, (page - 1) * page_size_eff)
        page_pairs = pairs[start : start + page_size_eff]

        company_ids = {att.company_id for att, _emp in page_pairs if att.company_id}
        company_map = {
            c.id: c.company_name
            for c in self._db.scalars(select(OrgCompany).where(OrgCompany.id.in_(company_ids))).all()
        } if company_ids else {}

        out: list[HrIntegrationAttendanceRow] = []
        for att, emp in page_pairs:
            name = f"{emp.first_name or ''} {emp.last_name or ''}".strip() or emp.employee_code
            out.append(
                HrIntegrationAttendanceRow(
                    id=str(att.id),
                    employee_code=str(emp.employee_code or ""),
                    employee_name=name,
                    attendance_date=att.attendance_date.isoformat()
                    if isinstance(att.attendance_date, date)
                    else str(att.attendance_date),
                    attendance_status=str(att.attendance_status or ""),
                    check_in_at=att.check_in_at.isoformat() if att.check_in_at else None,
                    check_out_at=att.check_out_at.isoformat() if att.check_out_at else None,
                    total_hours=float(att.total_hours) if att.total_hours is not None else None,
                    late_minutes=att.late_minutes,
                    overtime_minutes=att.overtime_minutes,
                    source=str(att.source or "") or None,
                    company=company_map.get(att.company_id) if att.company_id else None,
                )
            )
        return out, total, limit

    @staticmethod
    def _iter_holiday_entries(raw: object) -> list[dict]:
        """Normalize holidays_json (list or {holidays|dates}) into dict rows."""
        if not raw:
            return []
        items: list = []
        if isinstance(raw, list):
            items = raw
        elif isinstance(raw, dict):
            nested = raw.get("holidays") or raw.get("dates")
            if isinstance(nested, list):
                items = nested
        out: list[dict] = []
        for item in items:
            if isinstance(item, dict):
                out.append(item)
            elif isinstance(item, str) and item.strip():
                out.append({"date": item.strip()[:10], "title": "Holiday", "name": "Holiday"})
        return out

    def list_calendar(
        self,
        row: HrIntegrationApiKey,
        *,
        year: int | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        status: str | None = None,
    ) -> tuple[list[HrIntegrationCalendarSummary], list[HrIntegrationHolidayRow]]:
        """Return holiday calendars + flat holiday dates for the key's companies."""
        if "calendar" not in (row.endpoints or []):
            raise ForbiddenException("This API key cannot access the calendar endpoint")

        status_filter = (status or "published").strip().lower() or "published"
        if status_filter == "all":
            status_filter = ""

        company_filter = [UUID(str(x)) for x in (row.company_ids or []) if str(x).strip()]
        stmt = select(HrHolidayCalendar).where(
            HrHolidayCalendar.tenant_id == row.tenant_id,
            HrHolidayCalendar.is_deleted.is_(False),
        )
        if company_filter:
            stmt = stmt.where(HrHolidayCalendar.company_id.in_(company_filter))
        if year is not None:
            stmt = stmt.where(HrHolidayCalendar.calendar_year == int(year))
        if status_filter:
            stmt = stmt.where(HrHolidayCalendar.status == status_filter)
        stmt = stmt.order_by(
            HrHolidayCalendar.calendar_year.desc(),
            HrHolidayCalendar.calendar_code.asc(),
        )
        calendars = list(self._db.scalars(stmt).all())

        company_ids = {c.company_id for c in calendars if c.company_id}
        company_map = {
            c.id: c.company_name
            for c in self._db.scalars(select(OrgCompany).where(OrgCompany.id.in_(company_ids))).all()
        } if company_ids else {}

        summaries: list[HrIntegrationCalendarSummary] = []
        holidays: list[HrIntegrationHolidayRow] = []
        for cal in calendars:
            company_name = company_map.get(cal.company_id) if cal.company_id else None
            entries = self._iter_holiday_entries(cal.holidays_json)
            kept = 0
            for idx, entry in enumerate(entries):
                day_raw = str(entry.get("date") or entry.get("holiday_date") or "")[:10]
                if not day_raw:
                    continue
                try:
                    day = date.fromisoformat(day_raw)
                except ValueError:
                    continue
                if date_from is not None and day < date_from:
                    continue
                if date_to is not None and day > date_to:
                    continue
                title = str(entry.get("title") or entry.get("name") or "Holiday").strip() or "Holiday"
                holiday_type = str(
                    entry.get("holiday_type") or entry.get("type") or "national"
                ).strip().lower() or "national"
                kind_raw = str(entry.get("kind") or "").strip().lower()
                kind = (
                    kind_raw
                    if kind_raw in {"mandatory", "optional"}
                    else ("optional" if holiday_type == "optional" else "mandatory")
                )
                half_day = bool(entry.get("half_day"))
                session_raw = str(
                    entry.get("half_day_session") or entry.get("half_day_period") or ""
                ).strip().lower()
                half_session = (
                    session_raw
                    if half_day and session_raw in {"morning", "afternoon"}
                    else ("morning" if half_day else None)
                )
                holiday_id = str(entry.get("id") or f"{cal.id}:{day_raw}:{idx}")
                holidays.append(
                    HrIntegrationHolidayRow(
                        id=holiday_id,
                        calendar_id=str(cal.id),
                        calendar_code=str(cal.calendar_code or ""),
                        calendar_name=str(cal.calendar_name or ""),
                        calendar_year=int(cal.calendar_year),
                        date=day_raw,
                        title=title,
                        name=title,
                        holiday_type=holiday_type,
                        kind=kind,
                        half_day=half_day,
                        half_day_session=half_session,
                        remarks=str(entry.get("remarks") or entry.get("notes") or "").strip()
                        or None,
                        company=company_name,
                        status=str(cal.status or ""),
                    )
                )
                kept += 1
            summaries.append(
                HrIntegrationCalendarSummary(
                    id=str(cal.id),
                    calendar_code=str(cal.calendar_code or ""),
                    calendar_name=str(cal.calendar_name or ""),
                    calendar_year=int(cal.calendar_year),
                    status=str(cal.status or ""),
                    company=company_name,
                    holiday_count=kept,
                )
            )

        holidays.sort(key=lambda h: (h.date, h.calendar_code, h.title))
        return summaries, holidays

    def list_requests(
        self,
        row: HrIntegrationApiKey,
        *,
        page: int = 1,
        page_size: int = 100,
        request_type: str | None = None,
        status: str | None = None,
        updated_since: datetime | None = None,
        employee_code: str | None = None,
    ) -> tuple[list[HrIntegrationRequestRow], int]:
        """Return ESS-style request statuses for employee-app consumers."""
        if "requests" not in (row.endpoints or []):
            raise ForbiddenException("This API key cannot access the requests endpoint")

        page_size_eff = max(1, min(int(page_size or 100), 500))
        company_filter = [UUID(str(x)) for x in (row.company_ids or []) if str(x).strip()]
        type_filter = (request_type or "").strip().lower() or None
        status_filter = (status or "").strip().lower() or None
        code_filter = (employee_code or "").strip().upper() or None

        sources: list[tuple[str, type, object]] = [
            ("leave", HrLeaveRequest, lambda r: (r.start_date, r.end_date, f"{r.document_number}")),
            (
                "on_duty",
                HrOnDutyRequest,
                lambda r: (
                    r.duty_date,
                    getattr(r, "end_date", None) or r.duty_date,
                    getattr(r, "portion", None),
                ),
            ),
            (
                "wfh",
                HrWfhRequest,
                lambda r: (
                    r.wfh_date,
                    getattr(r, "end_date", None) or r.wfh_date,
                    getattr(r, "portion", None),
                ),
            ),
            (
                "attendance_correction",
                HrAttendanceCorrection,
                lambda r: (r.attendance_date, r.attendance_date, f"{r.field_name}→{r.new_value}"),
            ),
            (
                "compoff",
                HrCompoffRequest,
                lambda r: (r.earned_date, r.earned_date, f"{r.requested_days} day(s)"),
            ),
        ]
        if type_filter:
            aliases = {
                "leave-requests": "leave",
                "leave_requests": "leave",
                "on-duty": "on_duty",
                "on-duty-requests": "on_duty",
                "onduty": "on_duty",
                "wfh-requests": "wfh",
                "attendance-corrections": "attendance_correction",
                "regularization": "attendance_correction",
                "compoff-requests": "compoff",
                "comp_off": "compoff",
            }
            wanted = aliases.get(type_filter, type_filter)
            sources = [s for s in sources if s[0] == wanted]

        out: list[HrIntegrationRequestRow] = []
        for rtype, model, meta_fn in sources:
            stmt = (
                select(model, MasterEmployee)
                .join(MasterEmployee, MasterEmployee.id == model.employee_id)
                .where(
                    model.tenant_id == row.tenant_id,
                    model.is_deleted.is_(False),
                    MasterEmployee.is_deleted.is_(False),
                )
            )
            if company_filter:
                stmt = stmt.where(model.company_id.in_(company_filter))
            if status_filter:
                stmt = stmt.where(model.status == status_filter)
            if updated_since is not None:
                stmt = stmt.where(model.updated_at >= updated_since)
            if code_filter:
                stmt = stmt.where(MasterEmployee.employee_code == code_filter)
            pairs = list(self._db.execute(stmt).all())
            company_ids = {req.company_id for req, _emp in pairs if getattr(req, "company_id", None)}
            company_map = {
                c.id: c.company_name
                for c in self._db.scalars(select(OrgCompany).where(OrgCompany.id.in_(company_ids))).all()
            } if company_ids else {}
            for req, emp in pairs:
                start_d, end_d, detail = meta_fn(req)
                raw_reason = getattr(req, "reason", None)
                name = f"{emp.first_name or ''} {emp.last_name or ''}".strip() or emp.employee_code
                decided = getattr(req, "decided_at", None)
                updated = getattr(req, "updated_at", None)
                out.append(
                    HrIntegrationRequestRow(
                        id=str(req.id),
                        remote_id=extract_remote_id(raw_reason),
                        request_type=rtype,
                        employee_code=str(emp.employee_code or ""),
                        employee_name=name,
                        status=str(req.status or ""),
                        start_date=start_d.isoformat() if hasattr(start_d, "isoformat") else (str(start_d) if start_d else None),
                        end_date=end_d.isoformat() if hasattr(end_d, "isoformat") else (str(end_d) if end_d else None),
                        detail=str(detail) if detail is not None else None,
                        reason=strip_ess_remote_marker(raw_reason),
                        decided_at=decided.isoformat() if decided is not None else None,
                        updated_at=updated.isoformat() if updated is not None else None,
                        company=company_map.get(req.company_id) if getattr(req, "company_id", None) else None,
                    )
                )

        out.sort(key=lambda r: r.updated_at or "", reverse=True)
        total = len(out)
        start = max(0, (page - 1) * page_size_eff)
        return out[start : start + page_size_eff], total

    def _to_record(self, row: HrIntegrationApiKey) -> HrIntegrationApiKeyRecord:
        return HrIntegrationApiKeyRecord(
            id=row.id,
            name=row.name,
            key_prefix=row.key_prefix,
            endpoints=list(row.endpoints or []),
            fields=list(row.fields or []),
            company_ids=[UUID(str(x)) for x in (row.company_ids or []) if str(x).strip()],
            status=row.status,
            notes=row.notes,
            created_at=row.created_at,
            last_used_at=row.last_used_at,
            expires_at=row.expires_at,
            attendance_limit=row.attendance_limit,
        )
