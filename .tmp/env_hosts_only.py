from pathlib import Path
import re
ROOT = Path(__file__).resolve().parents[1]
for raw in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    k = k.strip().upper()
    if any(x in k for x in ("DATABASE", "POSTGRES", "DB_", "REDIS", "API_URL", "BASE_URL")):
        v = v.strip().strip('"').strip("'")
        # redact credentials
        host = v
        if "@" in v:
            host = v.split("@", 1)[1]
        elif "://" in v:
            host = v.split("://", 1)[1]
        print(f"{k} => {host[:120]}")
