"""Restart follow-up: force ESS attendance pull + list manual/biometric sample employees."""

from __future__ import annotations

import os
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from urllib.parse import quote_plus, urlparse
from zoneinfo import ZoneInfo
from uuid import UUID, uuid4

ROOT = Path(r"d:\erp-main\enterprise-erp")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    os.environ.setdefault(k.strip(), v.strip())
os.environ["ALLOW_LEGACY_PII_KEY"] = "true"

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from core.config import settings  # noqa: E402
from modules.ess.integration.client import EssIntegrationClient  # noqa: E402
from modules.ess.integration.pull_service import EssIntegrationPullService  # noqa: E402
from modules.ess.integration.upsert_attendance import is_ess_app_or_wfh_row  # noqa: E402
from modules.foundation.domain.value_objects import TenantContext  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")
TODAY = datetime.now(IST).date()


def main() -> None:
    print("TODAY", TODAY.isoformat())
    print("DATABASE_URL host:", urlparse(settings.database_url).hostname)

    # 1) Remote samples (source of truth for names)
    client = EssIntegrationClient()
    remote_rows = client.fetch_all(
        "attendance", from_date=TODAY.isoformat(), to_date=TODAY.isoformat()
    )
    by_src: dict[str, list] = defaultdict(list)
    for r in remote_rows:
        src = str(r.get("source") or "").strip().lower() or "?"
        by_src[src].append(r)
    print("\nREMOTE today counts:", {k: len(v) for k, v in sorted(by_src.items())})
    print("importable (manual/app/wfh) among remote:", sum(1 for r in remote_rows if is_ess_app_or_wfh_row(r)))

    print("\n=== SAMPLE MANUAL (remote ESS API) ===")
    for r in by_src.get("manual", [])[:8]:
        print(
            f"  {r.get('employee_code')} | status={r.get('attendance_status')} | "
            f"in={r.get('check_in_at')} out={r.get('check_out_at')}"
        )
    print("\n=== SAMPLE BIOMETRIC (remote ESS API) ===")
    for r in by_src.get("biometric", [])[:8]:
        print(
            f"  {r.get('employee_code')} | status={r.get('attendance_status')} | "
            f"in={r.get('check_in_at')} out={r.get('check_out_at')}"
        )

    # 2) Force pull into configured DB (156 from .env)
    SessionLocal = sessionmaker(bind=create_engine(settings.database_url, pool_pre_ping=True))
    with SessionLocal() as db:
        summary = EssIntegrationPullService(db).pull(force_full=True)
        db.commit()
        print("\nESS PULL summary:", summary.get("status"), "attendance=", summary.get("attendance"))
        if summary.get("errors"):
            print(" errors:", summary["errors"])

    # 3) Local DB after pull + prod 159 peek
    u = urlparse(settings.database_url)
    for label, host in [
        ("LOCAL/ENV DB", u.hostname or "127.0.0.1"),
        ("PROD 159", "172.16.200.159"),
    ]:
        eng = create_engine(
            f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}@{host}:{u.port or 5432}/hrms",
            connect_args={"connect_timeout": 10},
        )
        print(f"\n==== {label} ({host}) attendance today ====")
        with eng.connect() as c:
            rows = c.execute(
                text(
                    """
                    SELECT a.source, count(*) 
                    FROM hr.hr_attendance a
                    WHERE a.is_deleted=false AND a.attendance_date=:d
                    GROUP BY 1 ORDER BY 2 DESC
                    """
                ),
                {"d": TODAY},
            ).fetchall()
            print(" by source:", rows)
            for src in ("manual", "biometric", "mobile", "web"):
                samples = c.execute(
                    text(
                        """
                        SELECT e.employee_code, e.first_name, e.last_name, a.attendance_status,
                               (a.check_in_at AT TIME ZONE 'Asia/Kolkata') AS cin,
                               (a.check_out_at AT TIME ZONE 'Asia/Kolkata') AS cout
                        FROM hr.hr_attendance a
                        JOIN master.master_employee e ON e.id=a.employee_id
                        WHERE a.is_deleted=false AND a.attendance_date=:d AND lower(a.source)=:s
                        ORDER BY e.employee_code
                        LIMIT 5
                        """
                    ),
                    {"d": TODAY, "s": src},
                ).fetchall()
                if samples:
                    print(f"  sample {src}:")
                    for s in samples:
                        print(f"    {s[0]} | {s[1]} {s[2]} | {s[3]} | in={s[4]} out={s[5]}")


if __name__ == "__main__":
    main()
