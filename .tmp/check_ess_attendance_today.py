"""READ-ONLY: check today's ESS (mobile/web) attendance on prod 159 (+ optional remote)."""

from __future__ import annotations

import json
import os
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import quote_plus, urlparse
from zoneinfo import ZoneInfo

import urllib.request

from sqlalchemy import create_engine, text

ROOT = Path(r"d:\erp-main\enterprise-erp")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")

from core.config import settings  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")
TODAY = datetime.now(IST).date()


def connect(host: str):
    u = urlparse(settings.database_url)
    url = (
        f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}"
        f"@{host}:{u.port or 5432}/hrms"
    )
    return create_engine(url, connect_args={"connect_timeout": 10})


def check_db(label: str, host: str) -> None:
    print(f"\n==== {label} ({host}) | date={TODAY.isoformat()} IST ====")
    eng = connect(host)
    with eng.connect() as c:
        # ESS-like attendance today
        rows = c.execute(
            text(
                """
                SELECT
                  e.employee_code,
                  e.first_name,
                  e.last_name,
                  a.attendance_status,
                  a.source,
                  a.check_in_at,
                  a.check_out_at,
                  a.total_hours,
                  a.check_in_selfie_hash IS NOT NULL AS has_in_selfie,
                  a.check_out_selfie_hash IS NOT NULL AS has_out_selfie,
                  left(coalesce(a.notes,''), 60) AS notes
                FROM hr.hr_attendance a
                JOIN master.master_employee e ON e.id = a.employee_id
                WHERE a.is_deleted = false
                  AND a.attendance_date = :d
                  AND (
                    lower(a.source) IN ('mobile','web')
                    OR lower(a.attendance_status) IN ('work_from_home','wfh')
                    OR a.check_in_selfie_hash IS NOT NULL
                    OR a.check_out_selfie_hash IS NOT NULL
                    OR coalesce(a.notes,'') ILIKE '%ess%'
                  )
                ORDER BY a.check_in_at NULLS LAST, e.employee_code
                """
            ),
            {"d": TODAY},
        ).mappings().all()

        bio = c.execute(
            text(
                """
                SELECT count(*) FROM hr.hr_attendance a
                WHERE a.is_deleted=false AND a.attendance_date=:d
                  AND lower(a.source)='biometric'
                """
            ),
            {"d": TODAY},
        ).scalar()
        all_att = c.execute(
            text(
                """
                SELECT a.source, count(*) AS n
                FROM hr.hr_attendance a
                WHERE a.is_deleted=false AND a.attendance_date=:d
                GROUP BY a.source
                ORDER BY n DESC
                """
            ),
            {"d": TODAY},
        ).fetchall()
        ess_punches = c.execute(
            text(
                """
                SELECT
                  employee_code_raw,
                  (punched_at AT TIME ZONE 'Asia/Kolkata') AS ist,
                  attendance_date,
                  device_code
                FROM hr.hr_biometric_punch
                WHERE is_deleted=false
                  AND attendance_date = :d
                  AND upper(device_code) = 'ESS'
                ORDER BY punched_at
                """
            ),
            {"d": TODAY},
        ).fetchall()

        print(f"all attendance by source today: {all_att}")
        print(f"biometric attendance count today: {bio}")
        print(f"ESS-like attendance rows today: {len(rows)}")
        print(f"ESS device punches today: {len(ess_punches)}")

        if rows:
            print("-- ESS/mobile/web/WFH attendance --")
            for r in rows:
                cin = r["check_in_at"]
                cout = r["check_out_at"]
                if cin is not None and getattr(cin, "tzinfo", None):
                    cin = cin.astimezone(IST).strftime("%H:%M:%S")
                if cout is not None and getattr(cout, "tzinfo", None):
                    cout = cout.astimezone(IST).strftime("%H:%M:%S")
                print(
                    f"  {r['employee_code']} | {r['first_name']} {r['last_name']} | "
                    f"{r['attendance_status']}/{r['source']} | in={cin} out={cout} | "
                    f"hrs={r['total_hours']} selfie_in={r['has_in_selfie']} selfie_out={r['has_out_selfie']}"
                )
        else:
            print("  (none)")

        if ess_punches:
            print("-- ESS punch log --")
            for p in ess_punches:
                print(f"  {p[0]} | {p[1]} | device={p[3]}")
        else:
            print("  (no device_code=ESS punches)")


def check_remote() -> None:
    base = (settings.ess_integration_base_url or "").rstrip("/")
    key = settings.ess_integration_api_key or ""
    tenant = settings.ess_integration_tenant_id or ""
    print(f"\n==== REMOTE ESS integration | {base} | date={TODAY.isoformat()} ====")
    if not base or not key:
        print("ESS integration URL/key not configured in settings")
        return
    # try common list endpoints
    paths = [
        f"/attendance?attendance_date={TODAY.isoformat()}&page_size=200",
        f"/attendance?from_date={TODAY.isoformat()}&to_date={TODAY.isoformat()}&page_size=200",
        f"/attendance?date={TODAY.isoformat()}&page_size=200",
    ]
    for path in paths:
        url = f"{base}{path}"
        req = urllib.request.Request(
            url,
            headers={
                "X-API-Key": key,
                "X-Tenant-Id": str(tenant),
                "Accept": "application/json",
            },
            method="GET",
        )
        try:
            with urllib.request.urlopen(req, timeout=20, context=__insecure_ctx()) as resp:
                body = resp.read().decode("utf-8", errors="replace")
                data = json.loads(body)
        except Exception as exc:  # noqa: BLE001
            print(f"  GET {path} -> ERROR: {exc}")
            continue
        items = data
        if isinstance(data, dict):
            items = data.get("data") or data.get("items") or data.get("results") or data
        if isinstance(items, dict) and "items" in items:
            items = items["items"]
        n = len(items) if isinstance(items, list) else "?"
        print(f"  GET {path} -> ok, items={n}")
        if isinstance(items, list):
            # filter app/wfh only like importer
            appish = []
            for row in items:
                if not isinstance(row, dict):
                    continue
                src = str(row.get("source") or "").lower()
                st = str(row.get("attendance_status") or row.get("status") or "").lower()
                if src in {"mobile", "web", "ess", "app", "ess_app", "employee_app"} or st in {
                    "work_from_home",
                    "wfh",
                }:
                    appish.append(row)
            print(f"  ESS app/WFH subset: {len(appish)}")
            for row in appish[:50]:
                print(
                    f"    {row.get('employee_code')} | {row.get('attendance_date')} | "
                    f"{row.get('attendance_status') or row.get('status')}/{row.get('source')} | "
                    f"in={row.get('check_in_at')} out={row.get('check_out_at')}"
                )
            if len(appish) > 50:
                print(f"    ... +{len(appish)-50} more")
            return


def __insecure_ctx():
    import ssl

    if getattr(settings, "ess_integration_ssl_verify", True):
        return None
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


if __name__ == "__main__":
    print("now IST:", datetime.now(IST).isoformat())
    check_db("PROD 159", "172.16.200.159")
    # also peek test host from .env (156) in case ESS lands there
    try:
        check_db("TEST/ENV host 156", "172.16.200.156")
    except Exception as exc:  # noqa: BLE001
        print(f"\n156 check failed: {exc}")
    check_remote()
