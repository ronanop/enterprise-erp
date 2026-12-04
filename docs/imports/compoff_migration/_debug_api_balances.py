"""Hit local API leave-balances like the UI does (after login)."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
env = {}
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    env[k.strip()] = v.strip()

BASE = "http://127.0.0.1:8000/api/v1"
email = env.get("NEXT_PUBLIC_DEMO_EMAIL", "admin@example.com")
password = env.get("NEXT_PUBLIC_DEMO_PASSWORD", "Secure1!")


def req(method: str, path: str, body: dict | None = None, token: str | None = None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"raw": raw[:500]}
        return e.code, payload


# Try a few login paths used by this app
login_paths = [
    ("/auth/login", {"email": email, "password": password}),
    ("/foundation/auth/login", {"email": email, "password": password}),
    ("/auth/token", {"username": email, "password": password}),
]

token = None
for path, body in login_paths:
    code, payload = req("POST", path, body)
    print("login", path, code, str(payload)[:200])
    if code == 200:
        data = payload.get("data") or payload
        token = (
            data.get("access_token")
            or data.get("token")
            or payload.get("access_token")
            or (data.get("tokens") or {}).get("access_token")
        )
        if token:
            print("got token", token[:24], "...")
            break

if not token:
    raise SystemExit("Could not login to local API")

# Paginate leave balances
all_rows = []
for page in range(1, 21):
    code, payload = req(
        "GET",
        f"/hr/leave-balances?page={page}&page_size=200",
        token=token,
    )
    if code != 200:
        print("balances page", page, code, str(payload)[:300])
        break
    rows = payload.get("data") or []
    if isinstance(rows, dict):
        rows = rows.get("items") or rows.get("rows") or []
    print(f"page {page}: {len(rows)} rows")
    if not rows:
        break
    all_rows.extend(rows)
    if len(rows) < 200:
        break

co = [
    r
    for r in all_rows
    if str(r.get("leave_type_code", "")).upper() == "CO"
    or "comp" in str(r.get("leave_type_name", "")).lower()
]
# API may not embed leave_type_code — join via leave_type_id later
print("total balances returned", len(all_rows))
print("rows with leave_type_code=CO", len(co))
print("sample balance keys", list(all_rows[0].keys()) if all_rows else None)

# Load leave types
code, types_payload = req("GET", "/hr/leave-types?page=1&page_size=200", token=token)
types = types_payload.get("data") or []
co_types = [
    t
    for t in types
    if str(t.get("leave_type_code", "")).upper() == "CO"
    or "comp" in str(t.get("leave_type_name", "")).lower()
]
print("leave types", len(types), "CO types", len(co_types))
for t in co_types:
    print(" ", t.get("company_id"), t.get("id"), t.get("leave_type_code"), t.get("leave_type_name"))

co_ids = {str(t["id"]) for t in co_types}
co_bals = [r for r in all_rows if str(r.get("leave_type_id")) in co_ids]
print("balances linked to CO leave_type_ids", len(co_bals))
if co_bals:
    rem = sum(float(r.get("closing_balance") or 0) for r in co_bals)
    used = sum(float(r.get("used") or 0) for r in co_bals)
    print(f"API CO remaining sum={rem} used={used}")
    for r in co_bals[:5]:
        print(
            " ",
            r.get("employee_id"),
            "year",
            r.get("balance_year"),
            "close",
            r.get("closing_balance"),
            "used",
            r.get("used"),
        )
