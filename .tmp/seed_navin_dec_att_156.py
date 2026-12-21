"""Fill Navin Dec cycle gaps (18–20 Dec) so PAY-2026-12 can run."""
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4
import sys

sys.path.insert(0, str(Path("apps/api/src").resolve()))
from database.session import SessionLocal  # noqa: E402
from sqlalchemy import text  # noqa: E402

EMP = UUID("48f8e86f-ae04-403f-8efc-bb9d1c9708d5")
TENANT = UUID("860b11e8-e664-44ad-8996-52b399cf7d47")
CO = UUID("4a594594-fdce-4050-9d4b-11e3e5e147ac")
BRANCH = UUID("f0b36beb-260f-49e3-9e98-20710742571c")
USER = UUID("044627e6-c2ae-4d6f-975e-5a009144e129")
APPLY = "--apply" in sys.argv

plan = [
    (date(2026, 12, 17), "present"),  # was miss_punch
    (date(2026, 12, 18), "present"),
    (date(2026, 12, 19), "week_off"),
    (date(2026, 12, 20), "week_off"),
]

db = SessionLocal()
now = datetime.now(timezone.utc)
try:
    for d, status in plan:
        row = db.execute(
            text(
                "select id from hr.hr_attendance where employee_id=:e and company_id=:c "
                "and attendance_date=:d"
            ),
            {"e": EMP, "c": CO, "d": d},
        ).first()
        print(d, status, "existing" if row else "insert")
        if not APPLY:
            continue
        if status == "present":
            cin = datetime(d.year, d.month, d.day, 4, 0, tzinfo=timezone.utc)
            cout = datetime(d.year, d.month, d.day, 13, 0, tzinfo=timezone.utc)
            hours = Decimal("9.00")
        else:
            cin = cout = hours = None
        if row:
            db.execute(
                text(
                    """
                    update hr.hr_attendance set attendance_status=:s, check_in_at=:cin, check_out_at=:cout,
                           total_hours=:h, is_deleted=false, deleted_at=null, deleted_by=null,
                           notes='Dec cycle fill', updated_at=:n, updated_by=:u, version=version+1
                     where id=:i
                    """
                ),
                {"s": status, "cin": cin, "cout": cout, "h": hours, "n": now, "u": USER, "i": row[0]},
            )
        else:
            db.execute(
                text(
                    """
                    insert into hr.hr_attendance (
                        id, employee_id, attendance_date, check_in_at, check_out_at, total_hours,
                        attendance_status, source, late_minutes, status, notes,
                        created_at, created_by, updated_at, updated_by,
                        tenant_id, company_id, branch_id, is_deleted, version
                    ) values (
                        :id, :e, :d, :cin, :cout, :h, :s, 'manual', 0, 'locked', 'Dec cycle fill',
                        :n, :u, :n, :u, :t, :c, :b, false, 1
                    )
                    """
                ),
                {
                    "id": uuid4(),
                    "e": EMP,
                    "d": d,
                    "cin": cin,
                    "cout": cout,
                    "h": hours,
                    "s": status,
                    "n": now,
                    "u": USER,
                    "t": TENANT,
                    "c": CO,
                    "b": BRANCH,
                },
            )
    if APPLY:
        db.commit()
        print("COMMITTED")
    else:
        print("DRY RUN — add --apply")
finally:
    db.close()
