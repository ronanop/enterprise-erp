from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlparse

import psycopg

ROOT = Path(r"d:\erp-main\enterprise-erp")
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, _, v = line.partition("=")
    os.environ.setdefault(k.strip(), v.strip())

u = urlparse(os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://"))
c = psycopg.connect(
    host="172.16.200.156",
    port=u.port or 5432,
    user=u.username,
    password=u.password,
    dbname=u.path.lstrip("/"),
)
cur = c.cursor()
uid = "63648678-1306-47a5-b09c-b4f347ba56c6"
cur.execute(
    "SELECT module_key, role FROM foundation.sec_user_module WHERE user_id=%s ORDER BY 1",
    (uid,),
)
print("kapil modules:", cur.fetchall())
c.close()
