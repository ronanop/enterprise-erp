"""READ-ONLY: validate attendance CSV seed feasibility against prod 159."""

from __future__ import annotations

import csv
import os
import re
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import quote_plus, urlparse

from sqlalchemy import create_engine, text

ROOT = Path(r"d:\erp-main\enterprise-erp")
CSV_DIR = Path(
    r"c:\Users\anil2\.cursor\projects\d-erp-main-enterprise-erp\attachments"
    r"\14cbcc63-d5b9-4edd-9bc2-52140c7cb136"
)
OUT = ROOT / "attendance_csv_seed_feasibility_report.csv"

sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")
from core.config import settings  # noqa: E402

# hr.hr_attendance ck_hr_att_day_status values only
STATUS_MAP = {
    "P": "present",
    "A": "absent",
    "HD": "half_day",
    "WO": "week_off",
    "H": "holiday",
    "MP": "miss_punch",
    "CL": "absent",
    "SL": "absent",
    "LWP": "absent",
    "T": "on_duty",
    "M": "absent",
    "C/OFF": "present",
    "Paternity": "absent",
    "P/OD": "on_duty",
    "OD nt": "on_duty",
}


def parse_date(s: str) -> date | None:
    try:
        return datetime.strptime(s.strip(), "%d/%m/%Y").date()
    except Exception:
        return None


def parse_hhmm(s: str | None) -> int | None:
    s = (s or "").strip()
    if not s:
        return None
    m = re.fullmatch(r"(\d{1,3}):(\d{2})", s)
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def parse_intervals(s: str | None) -> list[tuple[str, str]]:
    s = (s or "").strip()
    if not s or s == "00:00 - 00:00":
        return []
    out: list[tuple[str, str]] = []
    for seg in s.split("|"):
        seg = seg.strip()
        if " - " not in seg:
            continue
        a, b = seg.split(" - ", 1)
        out.append((a.strip(), b.strip()))
    return out


def expand_punches(
    d: date, intervals: list[tuple[str, str]], first: str, last: str
) -> list[datetime]:
    punches: list[datetime] = []
    segs = intervals[:]
    if not segs and first and first != "00:00":
        segs.append((first, last if last and last != "00:00" else "00:00"))
    prev: datetime | None = None
    for a, b in segs:
        for t in (a, b):
            if not t or t == "00:00":
                continue
            hh, mm = map(int, t.split(":"))
            dt = datetime(d.year, d.month, d.day, hh, mm)
            if prev and dt < prev:
                dt = dt + timedelta(days=1)
            punches.append(dt)
            prev = dt
    seen: set[datetime] = set()
    uniq: list[datetime] = []
    for p in punches:
        if p in seen:
            continue
        seen.add(p)
        uniq.append(p)
    return uniq


def map_status(status: str) -> tuple[str | None, bool]:
    """Return (mapped_status, is_leave_like)."""
    mapped = STATUS_MAP.get(status) or STATUS_MAP.get(status.split("/")[0].strip())
    leave_like = False
    if mapped is None:
        if "CL" in status or "SL" in status or "LWP" in status or "Paternity" in status:
            mapped = "absent"
            leave_like = True
        elif "OD" in status:
            mapped = "on_duty"
        elif "C/OFF" in status:
            mapped = "present"
        elif status.startswith("P"):
            mapped = "present"
        elif status.startswith("HD"):
            mapped = "half_day"
        elif status.startswith("WO"):
            mapped = "week_off"
        elif status.startswith("MP"):
            mapped = "miss_punch"
        elif status.startswith("A"):
            mapped = "absent"
    elif status in {"CL", "SL", "LWP", "Paternity"} or "CL" in status or "SL" in status:
        leave_like = True
    return mapped, leave_like


def main() -> None:
    files = sorted(CSV_DIR.glob("Daily_Attendance__*.csv"))
    rows: list[dict] = []
    for f in files:
        with f.open(encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                row["_file"] = f.name
                rows.append(row)

    codes = sorted(
        {(r.get("Code") or "").strip().upper() for r in rows if (r.get("Code") or "").strip()}
    )
    print(f"csv files={len(files)} rows={len(rows)} unique_codes={len(codes)}")

    u = urlparse(settings.database_url)
    eng = create_engine(
        f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}"
        f"@172.16.200.159:{u.port or 5432}/hrms",
        connect_args={"connect_timeout": 12},
    )

    with eng.connect() as c:
        emp_rows = c.execute(
            text(
                """
                SELECT employee_code, first_name, last_name, status, date_of_joining::text AS doj
                FROM master.master_employee
                WHERE is_deleted = false
                """
            )
        ).mappings().all()
        by_code = {str(r["employee_code"]).upper(): dict(r) for r in emp_rows}

        dmin = min(d for r in rows if (d := parse_date(r["Date"])))
        dmax = max(d for r in rows if (d := parse_date(r["Date"])))
        att_count = c.execute(
            text(
                """
                SELECT count(*) FROM hr.hr_attendance
                WHERE is_deleted=false AND attendance_date BETWEEN :a AND :b
                """
            ),
            {"a": dmin, "b": dmax},
        ).scalar()
        punch_count = c.execute(
            text(
                """
                SELECT count(*) FROM hr.hr_biometric_punch
                WHERE is_deleted=false AND attendance_date BETWEEN :a AND :b
                """
            ),
            {"a": dmin, "b": dmax},
        ).scalar()
        att_by_code = {
            str(r["employee_code"]).upper(): int(r["n"])
            for r in c.execute(
                text(
                    """
                    SELECT e.employee_code, count(*) AS n
                    FROM hr.hr_attendance a
                    JOIN master.master_employee e ON e.id=a.employee_id
                    WHERE a.is_deleted=false AND a.attendance_date BETWEEN :a AND :b
                    GROUP BY e.employee_code
                    """
                ),
                {"a": dmin, "b": dmax},
            ).mappings()
        }
        punch_by_code = {
            str(r["code"]).upper(): int(r["n"])
            for r in c.execute(
                text(
                    """
                    SELECT employee_code_raw AS code, count(*) AS n
                    FROM hr.hr_biometric_punch
                    WHERE is_deleted=false AND attendance_date BETWEEN :a AND :b
                    GROUP BY employee_code_raw
                    """
                ),
                {"a": dmin, "b": dmax},
            ).mappings()
        }
        print("prod employees:", len(by_code))
        print("date range:", dmin, "->", dmax)
        print("existing attendance rows in range:", att_count)
        print("existing punch rows in range:", punch_count)

    found: list[str] = []
    missing: list[str] = []
    soft_map: dict[str, str] = {}
    for code in codes:
        if code in by_code:
            found.append(code)
            continue
        digits = re.sub(r"\D", "", code)
        soft = [k for k in by_code if re.sub(r"\D", "", k) == digits]
        if len(soft) == 1:
            found.append(code)
            soft_map[code] = soft[0]
        else:
            missing.append(code)

    print(f"codes found in prod: {len(found)} / {len(codes)}")
    print(f"codes MISSING in prod: {len(missing)}")
    if soft_map:
        print(f"soft-matched codes: {soft_map}")
    if missing:
        print(" missing:", missing)

    status_unknown: Counter[str] = Counter()
    bad_hours_n = 0
    punch_estimate = 0
    attendance_estimate = 0
    open_out = 0
    overnight = 0
    duplicate_keys: Counter[tuple[str, str]] = Counter()
    file_overlap_dupes = 0
    usable_hours_n = 0
    bogus_total_but_interval_ok = 0
    leave_as_absent_n = 0
    odd_punch_days = 0

    key_to_files: dict[tuple[str, str], set[str]] = defaultdict(set)
    report_rows: list[dict] = []

    for r in rows:
        code = (r.get("Code") or "").strip().upper()
        d = parse_date(r.get("Date") or "")
        status = (r.get("Status") or "").strip()
        first = (r.get("FirstIn") or "").strip()
        last = (r.get("LastOut") or "").strip()
        total = (r.get("Total Time") or "").strip()
        intervals = parse_intervals(r.get("Intime - OutTime"))
        key = (code, d.isoformat() if d else "")
        key_to_files[key].add(r["_file"])
        duplicate_keys[key] += 1

        mapped, leave_like = map_status(status)
        if mapped is None:
            status_unknown[status] += 1
        if leave_like:
            leave_as_absent_n += 1

        tm = parse_hhmm(total)
        punches = expand_punches(d, intervals, first, last) if d else []
        if punches:
            punch_estimate += len(punches)
            attendance_estimate += 1
            if d and any(p.date() != d for p in punches):
                overnight += 1
            if len(punches) % 2 == 1:
                odd_punch_days += 1
        if any(b == "00:00" and a != "00:00" for a, b in intervals) or (
            first not in ("", "00:00") and last in ("", "00:00")
        ):
            open_out += 1

        hours = None
        if len(punches) >= 2:
            mins = 0
            paired = len(punches) - (len(punches) % 2)
            for i in range(0, paired - 1, 2):
                mins += int((punches[i + 1] - punches[i]).total_seconds() // 60)
            hours = round(mins / 60.0, 2)
            if tm is not None and tm > 16 * 60 and hours <= 16:
                bogus_total_but_interval_ok += 1
            if hours > 16:
                bad_hours_n += 1
            else:
                usable_hours_n += 1
        elif tm is not None and tm <= 16 * 60:
            hours = round(tm / 60.0, 2)
            usable_hours_n += 1
        elif tm is not None and tm > 16 * 60:
            bad_hours_n += 1

        prod = by_code.get(code)
        soft_code = soft_map.get(code)
        if prod is None and soft_code:
            prod = by_code.get(soft_code)

        seedable = bool(prod) and d is not None and mapped is not None
        report_rows.append(
            {
                "file": r["_file"],
                "code": code,
                "prod_code": (prod["employee_code"] if prod else ""),
                "name": r.get("Name"),
                "date": d.isoformat() if d else r.get("Date"),
                "status_raw": status,
                "status_mapped": mapped or "",
                "first_in": first,
                "last_out": last,
                "intervals": r.get("Intime - OutTime"),
                "total_time": total,
                "computed_hours": hours if hours is not None else "",
                "punch_count": len(punches),
                "prod_status": prod["status"] if prod else "",
                "existing_att_rows": att_by_code.get(
                    code, att_by_code.get(soft_code or "", 0)
                ),
                "existing_punch_rows": punch_by_code.get(
                    code, punch_by_code.get(soft_code or "", 0)
                ),
                "seedable": "YES" if seedable else "NO",
                "blockers": ";".join(
                    x
                    for x in [
                        "MISSING_EMPLOYEE" if not prod else "",
                        "BAD_DATE" if not d else "",
                        "UNKNOWN_STATUS" if not mapped else "",
                    ]
                    if x
                ),
            }
        )

    for _k, fs in key_to_files.items():
        if len(fs) > 1:
            file_overlap_dupes += 1

    true_dupes = sum(1 for _k, n in duplicate_keys.items() if n > 1)

    emp_summary = []
    by_emp: dict[str, list[dict]] = defaultdict(list)
    for rr in report_rows:
        by_emp[rr["code"]].append(rr)
    for code, items in sorted(by_emp.items()):
        emp_summary.append(
            {
                "code": code,
                "prod_code": items[0]["prod_code"],
                "name": items[0]["name"],
                "rows": len(items),
                "seedable_rows": sum(1 for i in items if i["seedable"] == "YES"),
                "in_prod": "YES" if items[0]["prod_code"] else "NO",
                "existing_att": items[0]["existing_att_rows"],
                "existing_punches": items[0]["existing_punch_rows"],
            }
        )

    with OUT.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(emp_summary[0].keys()))
        w.writeheader()
        w.writerows(emp_summary)

    seedable_rows = sum(1 for r in report_rows if r["seedable"] == "YES")
    blocked_rows = len(report_rows) - seedable_rows
    already_have_att = sum(1 for e in emp_summary if int(e["existing_att"] or 0) > 0)

    print("\n==== FEASIBILITY SUMMARY (NO WRITES) ====")
    print(f"total csv rows: {len(rows)}")
    print(f"seedable rows: {seedable_rows}")
    print(f"blocked rows: {blocked_rows}")
    print(f"employees in csv: {len(codes)} | in prod: {len(found)} | missing: {len(missing)}")
    print(f"employees already having attendance in range: {already_have_att}")
    print(f"estimated punches to insert: {punch_estimate}")
    print(f"estimated attendance day rows with punches: {attendance_estimate}")
    print(f"rows with open/missing logout: {open_out}")
    print(f"odd punch count days (incomplete pair): {odd_punch_days}")
    print(f"overnight punch days: {overnight}")
    print(f"bogus Total>16h but interval hours usable: {bogus_total_but_interval_ok}")
    print(f"still-bad hours after recompute: {bad_hours_n}")
    print(f"usable computed hours rows: {usable_hours_n}")
    print(f"leave-like statuses mapped to absent: {leave_as_absent_n}")
    print(f"exact duplicate code+date rows: {true_dupes}")
    print(f"code+date across multiple files: {file_overlap_dupes}")
    print(f"unknown statuses: {dict(status_unknown)}")
    print(f"employee summary csv: {OUT}")
    print("\nMISSING EMPLOYEE CODES:")
    for m in missing:
        print(" ", m)
    print("\nEmployees with existing attendance in range (overlap risk):", already_have_att)


if __name__ == "__main__":
    main()
