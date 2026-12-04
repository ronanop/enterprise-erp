"""Seed Comp Off day history on PROD VM (172.16.200.159) — display-only, no balance change."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import quote_plus, urlparse

# Reuse the same logic as test seed by setting DATABASE_URL to prod first.
ROOT = Path(__file__).resolve().parents[3]


def prod_database_url() -> str:
    override = os.environ.get("PROD_DATABASE_URL") or os.environ.get("DATABASE_URL_PROD")
    if override:
        return override
    env_url = None
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("DATABASE_URL="):
            env_url = line.split("=", 1)[1].strip()
            break
    if not env_url:
        raise SystemExit("DATABASE_URL missing in .env")
    u = urlparse(env_url)
    user = quote_plus(u.username or "")
    pwd = quote_plus(u.password or "")
    port = u.port or 5432
    # Same creds / db name as shared HRMS; prod host is .159
    return f"postgresql+psycopg://{user}:{pwd}@172.16.200.159:{port}/hrms"


def main() -> None:
    url = prod_database_url()
    os.environ["DATABASE_URL"] = url
    print("PROD target:", url.split("@")[-1])
    # Import after env set so shared script picks it up
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    # Inline: patch load_url by running the test script module after monkeypatch
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "seed_co_history",
        Path(__file__).resolve().parent / "_seed_co_history_test_vm.py",
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    # Force URL
    mod.load_url = lambda: url  # type: ignore[method-assign]
    mod.main()


if __name__ == "__main__":
    main()
