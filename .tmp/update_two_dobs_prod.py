"""Set DOBs on prod 159 for Naval Kumar and Geetanjali."""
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

TARGETS = [
    {
        "label": "Naval Kumar",
        "dob": date(1990, 12, 27),
        "first": "Naval",
        "last": "Kumar",
    },
    {
        "label": "Geetanjali",
        "dob": date(1973, 6, 1),
        "first": "Geetanjali",
        "last": None,  # match first name; last may vary
    },
]


def show_dob(raw) -> str:
    if raw is None:
        return "NULL"
    if isinstance(raw, date):
        return raw.isoformat()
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
    SELECT data_type FROM information_schema.columns
    WHERE table_schema='hr' AND table_name='hr_employee_profile'
      AND column_name='date_of_birth'
    """
)
dtype = (cur.fetchone() or ["text"])[0].lower()
print("dob_column_type:", dtype)

for t in TARGETS:
    print("---", t["label"], "→", t["dob"].isoformat())
    if t["last"]:
        cur.execute(
            """
            SELECT m.id, m.employee_code, m.first_name, m.last_name, m.status,
                   p.id AS profile_id, p.date_of_birth, p.version
            FROM master.master_employee m
            LEFT JOIN hr.hr_employee_profile p
              ON p.employee_id = m.id AND COALESCE(p.is_deleted,false)=false
            WHERE COALESCE(m.is_deleted,false)=false
              AND m.first_name ILIKE %s
              AND m.last_name ILIKE %s
            ORDER BY m.employee_code
            """,
            (t["first"], t["last"]),
        )
    else:
        cur.execute(
            """
            SELECT m.id, m.employee_code, m.first_name, m.last_name, m.status,
                   p.id AS profile_id, p.date_of_birth, p.version
            FROM master.master_employee m
            LEFT JOIN hr.hr_employee_profile p
              ON p.employee_id = m.id AND COALESCE(p.is_deleted,false)=false
            WHERE COALESCE(m.is_deleted,false)=false
              AND (
                m.first_name ILIKE %s
                OR (COALESCE(m.first_name,'') || ' ' || COALESCE(m.last_name,'')) ILIKE %s
              )
            ORDER BY m.employee_code
            """,
            (t["first"] + "%", "%" + t["first"] + "%"),
        )

    rows = cur.fetchall()
    print("  matches:", len(rows))
    for r in rows:
        print(
            f"    code={r[1]} name={r[2]} {r[3]} status={r[4]} "
            f"profile={r[5]} dob={show_dob(r[6])} ver={r[7]}"
        )

    if not rows:
        print("  SKIP: no match")
        continue

    # Prefer exact first+last when last provided; else unique Geetanjali
    if t["last"]:
        exact = [
            r
            for r in rows
            if (r[2] or "").strip().lower() == t["first"].lower()
            and (r[3] or "").strip().lower() == t["last"].lower()
        ]
        candidates = exact or rows
    else:
        # Prefer first_name starting with Geetanjali (not substring noise)
        exact = [
            r
            for r in rows
            if (r[2] or "").strip().lower().startswith(t["first"].lower())
        ]
        candidates = exact or rows

    if len(candidates) != 1:
        print(f"  SKIP: ambiguous ({len(candidates)} candidates) — not updating")
        continue

    emp_id, code, fn, ln, status, profile_id, old_dob, version = candidates[0]
    print(f"  TARGET: {code} {fn} {ln} old_dob={show_dob(old_dob)}")
    if profile_id is None:
        print("  SKIP: no profile")
        continue

    if dtype in {"date", "timestamp without time zone", "timestamp with time zone"}:
        new_val = t["dob"]
    else:
        new_val = encrypt_str(t["dob"].isoformat())

    cur.execute(
        """
        UPDATE hr.hr_employee_profile
        SET date_of_birth = %s,
            updated_at = NOW(),
            version = COALESCE(version, 0) + 1
        WHERE id = %s
        RETURNING date_of_birth, version
        """,
        (new_val, profile_id),
    )
    updated = cur.fetchone()
    print(f"  UPDATED: dob={show_dob(updated[0])} version={updated[1]}")

conn.commit()
conn.close()
print("OK")
