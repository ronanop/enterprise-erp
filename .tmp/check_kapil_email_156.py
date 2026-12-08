"""READ-ONLY: show email for Kapil VPL5352 on test DB 156."""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(r"d:\erp-main\enterprise-erp")
API = ROOT / "apps" / "api"
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")
sys.path.insert(0, str(API / "src"))

from urllib.parse import urlparse

import psycopg
from security.field_crypto import decrypt_str, is_encrypted

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
HOST = "172.16.200.156"
CODE = "VPL5352"


def plain(raw) -> str:
    if raw is None:
        return ""
    text = str(raw)
    if is_encrypted(text):
        try:
            return decrypt_str(text) or ""
        except Exception as exc:  # noqa: BLE001
            return f"<decrypt_error:{exc}>"
    return text


conn = psycopg.connect(
    host=HOST,
    port=u.port or 5432,
    user=u.username,
    password=u.password,
    dbname=u.path.lstrip("/"),
)
cur = conn.cursor()
cur.execute(
    """
    SELECT e.employee_code, e.first_name, e.last_name, e.email, e.user_id,
           u.email AS user_email, u.user_type, u.status
    FROM master.master_employee e
    LEFT JOIN foundation.sec_user u ON u.id = e.user_id
    WHERE upper(regexp_replace(e.employee_code, '[^A-Za-z0-9]', '', 'g')) = %s
      AND COALESCE(e.is_deleted, false) = false
    """,
    (CODE.upper(),),
)
row = cur.fetchone()
conn.close()
if not row:
    raise SystemExit("not found")
print("code:", row[0])
print("name:", row[1], row[2])
print("employee_email:", plain(row[3]) or "(empty)")
print("user_id:", row[4])
print("login_email:", plain(row[5]) or "(no login)")
print("user_type:", row[6])
print("user_status:", row[7])
