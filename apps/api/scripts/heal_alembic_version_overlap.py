"""Remove overlapping ancestor rows from alembic_version before upgrade.

Coolify runs ``alembic upgrade heads``. When a multi-head graph was later
linearized (e.g. 0708's down_revision changed from 0706 → 0707), production
can still have both 0707 and 0708 stamped. Alembic then fails with:

  Requested revision X overlaps with other requested revisions Y

This script deletes any stamped revision that is a strict ancestor of another
stamped revision, keeping only branch tips.
"""

from __future__ import annotations

import sys
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from core.config import settings  # noqa: E402


def main() -> None:
    engine = create_engine(str(settings.database_url))
    with engine.connect() as conn:
        exists = conn.execute(
            text(
                """
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_name = 'alembic_version'
                """
            )
        ).scalar()
        if not exists:
            print("alembic_version missing — nothing to heal")
            return
        rows = [
            r[0]
            for r in conn.execute(
                text("SELECT version_num FROM alembic_version")
            ).fetchall()
        ]

    if len(rows) <= 1:
        print(f"alembic_version OK ({len(rows)} row(s)): {rows}")
        return

    cfg = Config(str(ROOT / "alembic.ini"))
    script = ScriptDirectory.from_config(cfg)
    stamped = set(rows)
    ancestors: set[str] = set()
    for rev in stamped:
        try:
            for anc in script.walk_revisions(base="base", head=rev):
                if anc.revision == rev:
                    continue
                if anc.revision in stamped:
                    ancestors.add(anc.revision)
        except Exception as exc:  # noqa: BLE001 — unknown id → leave alone
            print(f"WARNING: could not walk {rev}: {exc}")

    if not ancestors:
        print(f"alembic_version multi-head OK (no overlap): {sorted(stamped)}")
        return

    keep = sorted(stamped - ancestors)
    drop = sorted(ancestors)
    print(f"Removing overlapping ancestors {drop}; keeping {keep}")
    with engine.begin() as conn:
        for rev in drop:
            conn.execute(
                text("DELETE FROM alembic_version WHERE version_num = :rev"),
                {"rev": rev},
            )
    print("alembic_version overlap healed")


if __name__ == "__main__":
    main()
