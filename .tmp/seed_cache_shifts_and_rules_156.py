"""Seed CACHE screenshot shifts + wire attendance rules on test DB 156.

- Creates CS, ES, NEC, ST(A), ST(B), ST(C), ST(D) (skips General / SHIFT-001)
- Updates default attendance rule to screenshot Advance Settings:
  absent < 4h, half day < 8.5h, in-after 11:00 → half_day
- Re-applies hours status on recent biometric attendance for Cache companies
"""

from __future__ import annotations

import os
import sys
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

ROOT = Path(r"d:\erp-main\enterprise-erp")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    os.environ.setdefault(k.strip(), v.strip())
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from core.config import settings  # noqa: E402
from modules.foundation.domain.value_objects import TenantContext  # noqa: E402
from modules.hr.models.attendance_rule import HrAttendanceRule  # noqa: E402
from modules.hr.models.shift import HrShift  # noqa: E402
from modules.hr.service.attendance_service import AttendanceService  # noqa: E402
from modules.organization.models.company import OrgCompany  # noqa: E402
from modules.organization.models.branch import OrgBranch  # noqa: E402

# Screenshot shifts (General / GS / SHIFT-001 left alone)
SHIFTS = [
    {
        "shift_code": "CS",
        "shift_name": "Client",
        "shift_type": "general",
        "start_time": time(8, 30),
        "end_time": time(18, 0),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": False,
        "punch_start": "05:00",
    },
    {
        "shift_code": "ES",
        "shift_name": "Exceptional Shift",
        "shift_type": "general",
        "start_time": time(10, 0),
        "end_time": time(18, 0),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": False,
        "punch_start": "09:00",
    },
    {
        "shift_code": "NEC",
        "shift_name": "NEC",
        "shift_type": "night",
        "start_time": time(22, 30),
        "end_time": time(11, 0),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": True,
        "punch_start": "21:00",
    },
    {
        "shift_code": "ST(A)",
        "shift_name": "Service Team A",
        "shift_type": "morning",
        "start_time": time(7, 30),
        "end_time": time(16, 0),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": False,
        "punch_start": "07:00",
    },
    {
        "shift_code": "ST(B)",
        "shift_name": "Service Team B",
        "shift_type": "general",
        "start_time": time(10, 0),
        "end_time": time(18, 30),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": False,
        "punch_start": "09:00",
    },
    {
        "shift_code": "ST(C)",
        "shift_name": "Service Team C",
        "shift_type": "evening",
        "start_time": time(14, 30),
        "end_time": time(23, 0),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": False,
        "punch_start": "14:00",
    },
    {
        "shift_code": "ST(D)",
        "shift_name": "Service Team D",
        "shift_type": "night",
        "start_time": time(22, 0),
        "end_time": time(6, 30),
        "grace_minutes": 15,
        "break_minutes": 0,
        "is_overnight": True,
        "punch_start": "21:00",
    },
]

TARGET_COMPANY_CODES = ("CACHETECH", "DEMOCO")


def _ctx(tenant_id, user_id) -> TenantContext:
    return TenantContext(
        tenant_id=tenant_id,
        user_id=user_id,
        user_type="super_admin",
        all_companies=True,
        tenant_wide=True,
        admin_module_keys=frozenset({"hr"}),
    )


def main() -> None:
    engine = create_engine(settings.database_url, pool_pre_ping=True, connect_args={"connect_timeout": 15})
    SessionLocal = sessionmaker(bind=engine)
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    with SessionLocal() as db:
        companies = (
            db.query(OrgCompany)
            .filter(
                OrgCompany.is_deleted.is_(False),
                OrgCompany.company_code.in_(list(TARGET_COMPANY_CODES)),
            )
            .all()
        )
        if not companies:
            raise SystemExit("No target companies found")

        for company in companies:
            print(f"\n=== {company.company_code} / {company.company_name} ({company.currency_code}) ===")
            branch = (
                db.query(OrgBranch)
                .filter(
                    OrgBranch.is_deleted.is_(False),
                    OrgBranch.company_id == company.id,
                )
                .order_by(OrgBranch.created_at.asc())
                .first()
            )
            branch_id = branch.id if branch else None
            admin_id = company.updated_by or company.created_by

            # Existing general shift
            existing_codes = {
                s.shift_code
                for s in db.query(HrShift)
                .filter(
                    HrShift.is_deleted.is_(False),
                    HrShift.company_id == company.id,
                )
                .all()
            }
            print(" existing shifts:", sorted(existing_codes))

            created = 0
            updated = 0
            shift_rows: list[HrShift] = []
            for spec in SHIFTS:
                code = spec["shift_code"]
                row = (
                    db.query(HrShift)
                    .filter(
                        HrShift.company_id == company.id,
                        HrShift.shift_code == code,
                        HrShift.is_deleted.is_(False),
                    )
                    .one_or_none()
                )
                if row is None:
                    row = HrShift(
                        id=uuid4(),
                        tenant_id=company.tenant_id,
                        company_id=company.id,
                        branch_id=branch_id,
                        shift_code=code,
                        shift_name=spec["shift_name"],
                        shift_type=spec["shift_type"],
                        start_time=spec["start_time"],
                        end_time=spec["end_time"],
                        grace_minutes=spec["grace_minutes"],
                        break_minutes=spec["break_minutes"],
                        is_overnight=spec["is_overnight"],
                        status="active",
                        created_by=admin_id,
                        updated_by=admin_id,
                        created_at=now,
                        updated_at=now,
                        version=1,
                    )
                    db.add(row)
                    created += 1
                else:
                    row.shift_name = spec["shift_name"]
                    row.shift_type = spec["shift_type"]
                    row.start_time = spec["start_time"]
                    row.end_time = spec["end_time"]
                    row.grace_minutes = spec["grace_minutes"]
                    row.break_minutes = spec["break_minutes"]
                    row.is_overnight = spec["is_overnight"]
                    row.status = "active"
                    row.updated_at = now
                    row.updated_by = admin_id
                    row.version = int(row.version or 1) + 1
                    updated += 1
                shift_rows.append(row)

            db.flush()
            print(f" shifts created={created} updated={updated}")

            # Build per-shift arrival windows using punch_start → ok_until 11:00 for day shifts;
            # night shifts keep overnight-friendly windows (ok until shift_start+grace conceptually).
            windows = []
            for spec, row in zip(SHIFTS, shift_rows):
                punch = spec["punch_start"]
                if spec["is_overnight"]:
                    # Night: allow punch from punch_start; after shift start+1h still half_day
                    ok_until = (
                        datetime.combine(date.today(), spec["start_time"]) + timedelta(hours=1)
                    ).strftime("%H:%M")
                else:
                    ok_until = "11:00"
                windows.append(
                    {
                        "shift_id": str(row.id),
                        "shift_code": row.shift_code,
                        "window_start": punch,
                        "ok_until": ok_until,
                        "after_status": "half_day",
                    }
                )

            rule = (
                db.query(HrAttendanceRule)
                .filter(
                    HrAttendanceRule.company_id == company.id,
                    HrAttendanceRule.is_deleted.is_(False),
                    HrAttendanceRule.is_default.is_(True),
                )
                .order_by(HrAttendanceRule.updated_at.desc())
                .first()
            )
            if rule is None:
                rule = (
                    db.query(HrAttendanceRule)
                    .filter(
                        HrAttendanceRule.company_id == company.id,
                        HrAttendanceRule.is_deleted.is_(False),
                    )
                    .first()
                )

            if rule is None:
                rule = HrAttendanceRule(
                    id=uuid4(),
                    tenant_id=company.tenant_id,
                    company_id=company.id,
                    branch_id=branch_id,
                    rule_code="AR-CACHE",
                    rule_name="Cache Attendance Policy",
                    created_by=admin_id,
                    updated_by=admin_id,
                    created_at=now,
                    updated_at=now,
                    version=1,
                )
                db.add(rule)
                print(" created new attendance rule AR-CACHE")
            else:
                print(f" updating rule {rule.rule_code} ({rule.id})")

            # Screenshot Advance Settings mapping
            rule.half_day_hours = Decimal("4.00")  # absent if < 4h (240 min)
            rule.full_day_hours = Decimal("8.50")  # half day if < 8.5h (510 min)
            rule.compoff_half_day_hours = Decimal("4.00")
            rule.compoff_full_day_hours = Decimal("8.50")
            rule.grace_minutes = 15
            rule.late_mark_after_minutes = 15
            rule.early_leave_half_day_minutes = 120
            rule.punch_mode = "first_in_last_out"
            rule.arrival_policy_enabled = True
            rule.applies_to_all_shifts = True
            rule.arrival_window_start = time(10, 0)
            rule.arrival_ok_until = time(11, 0)
            rule.arrival_after_status = "half_day"
            rule.shift_windows_json = windows
            rule.is_default = True
            rule.status = "active"
            rule.updated_at = now
            rule.updated_by = admin_id
            rule.version = int(rule.version or 1) + 1

            db.flush()

            # Re-apply hours statuses for last 14 days so list shows present/half_day/absent
            ctx = _ctx(company.tenant_id, admin_id or uuid4())
            svc = AttendanceService(db)
            today = date.today()
            total_updated = 0
            for i in range(0, 14):
                day = today - timedelta(days=i)
                result = svc.reapply_hours_statuses(
                    ctx,
                    company_id=company.id,
                    attendance_date=day,
                )
                n = int((result or {}).get("updated") or (result or {}).get("reapplied") or 0)
                # result shape may vary
                if isinstance(result, dict):
                    for key in ("updated", "reapplied", "changed", "count"):
                        if key in result and result[key] is not None:
                            try:
                                n = int(result[key])
                                break
                            except (TypeError, ValueError):
                                pass
                    print(f"  reapply {day}: {result}")
                total_updated += n
            print(f" reapply total hint={total_updated}")

        db.commit()
        print("\nDONE — committed to", settings.database_url.split("@")[-1])

        # Verify
        for company in companies:
            shifts = (
                db.query(HrShift)
                .filter(HrShift.company_id == company.id, HrShift.is_deleted.is_(False))
                .order_by(HrShift.shift_code)
                .all()
            )
            print(f"\n{company.company_code} shifts:")
            for s in shifts:
                print(
                    f"  {s.shift_code:8} | {s.shift_name:22} | {s.start_time}-{s.end_time} | "
                    f"{s.shift_type} overnight={s.is_overnight}"
                )
            rule = (
                db.query(HrAttendanceRule)
                .filter(
                    HrAttendanceRule.company_id == company.id,
                    HrAttendanceRule.is_deleted.is_(False),
                    HrAttendanceRule.is_default.is_(True),
                )
                .first()
            )
            if rule:
                print(
                    f"  rule: half<{rule.half_day_hours}h absent-floor, full>={rule.full_day_hours}h, "
                    f"arrival_after {rule.arrival_ok_until}=>{rule.arrival_after_status}, "
                    f"windows={len(rule.shift_windows_json or [])}"
                )


if __name__ == "__main__":
    main()
