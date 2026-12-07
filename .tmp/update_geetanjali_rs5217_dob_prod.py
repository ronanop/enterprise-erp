"""Set DOB for RS5217 Geetanjali S Kumar on prod 159."""
from __future__ import annotations

import os
import sys
from datetime import date
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(r"d:\erp-main\enterprise-erp")
env_text = (ROOT / ".env").read_text(encoding="utf-8")
for line in env_text.splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))

import psycopg
from security.field_crypto import decrypt_str, encrypt_str, is_encrypted

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
HOST = "172.16.200.159"
CODE = "RS5217"
DOB = date(1973, 6, 1)


def show_dob(raw) -> str:
    if raw is None:
        return "NULL"
    text = str(raw)
    if is_encrypted(text):
        try:
            return f"enc→{decrypt_str(text)}"
        except Exception as exc:  # noqa: BLE001
            return f"enc?(err={exc})"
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
    SELECT m.employee_code, m.first_name, m.last_name,
           p.id, p.date_of_birth, p.version
    FROM master.master_employee m
    JOIN hr.hr_employee_profile p
      ON p.employee_id = m.id AND COALESCE(p.is_deleted,false)=false
    WHERE COALESCE(m.is_deleted,false)=false
      AND m.employee_code = %s
    """,
    (CODE,),
)
row = cur.fetchone()
if not row:
    raise SystemExit(f"No {CODE}")
print("TARGET:", row[0], row[1], row[2], "old_dob=", show_dob(row[4]), "ver=", row[5])
cur.execute(
    """
    UPDATE hr.hr_employee_profile
    SET date_of_birth = %s,
        updated_at = NOW(),
        version = COALESCE(version, 0) + 1
    WHERE id = %s
    RETURNING date_of_birth, version
    """,
    (encrypt_str(DOB.isoformat()), row[3]),
)
upd = cur.fetchone()
conn.commit()
print("UPDATED: dob=", show_dob(upd[0]), "version=", upd[1])
conn.close()
print("OK")
