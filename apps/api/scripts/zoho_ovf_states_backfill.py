"""Re-apply OVF blueprint/approval/ovf_no from Zoho OVF Module CSV — no invented defaults.

Mapping rules (data-driven):
  Zoho Stages / SCM / Approval Status → blueprint_state + approval_status
  Exact Zoho Stage always kept in custom_fields.zoho_stage

Usage:
  docker exec -e ZOHO_DATA_DIR=/zoho/Data_001/Data erp-api \\
    python -m scripts.zoho_ovf_states_backfill
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from sqlalchemy import text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402
from modules.crm.models.ovf import CrmOvf  # noqa: E402
from scripts.zoho_crm_import_local import (  # noqa: E402
    DATA_DIR as _DEFAULT_DATA,
    clip,
    read_csv,
    utcnow,
)

DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_DATA)))


def _ovf_approval(raw: str) -> str:
    s = (raw or "").strip().lower()
    if s == "approved":
        return "approved"
    if s == "rejected":
        return "rejected"
    if s:
        return "pending"
    return "not_required"


def ovf_blueprint_from_zoho(stage: str, scm_flag: str, approval: str) -> str:
    """Map Zoho OVF Stages + SCM + Approval → engine blueprint_state.

    Order matches Zoho lifecycle; every branch is driven by CSV values.
    Exact Zoho stage is always stored separately in custom_fields.zoho_stage.
    """
    s = (stage or "").strip().lower()
    scm = (scm_flag or "").strip().lower()
    ap = (approval or "").strip().lower()

    # 1) Terminal / SCM from Zoho stage or SCM flag
    # Locked policy: Zoho Deal Won (after OVF) → iConnect CRM terminal shared_scm.
    if "deal won" in s:
        return "shared_scm"
    if scm == "yes" or "sent to scm" in s or s == "send to scm":
        return "shared_scm"

    # 2) Explicit approval-in-progress labels
    if "waiting" in s or "send for approval" in s:
        return "approval"

    # 3) Explicit approved stage
    if s in {"ovf approved"} or (s.endswith("approved") and "waiting" not in s):
        return "approved"

    # 4) Created / follow-up / blank — use Approval Status, else Zoho "created" = draft
    if s in {"", "-none-", "ovf created", "ovf created.", "send email for ovf", "delivery follow up"}:
        if ap == "approved":
            return "approved"
        if ap == "rejected":
            return "approval"
        return "draft"

    # 5) Any other Zoho stage text: derive from Approval, else draft
    if ap == "approved":
        return "approved"
    if ap == "rejected" or "approval" in s:
        return "approval"
    return "draft"


def main() -> None:
    path = DATA_DIR / "OVF Module_C_001.csv"
    if not path.exists():
        raise SystemExit(f"Missing {path}")

    db = SessionLocal()
    try:
        org_id = db.execute(
            text(
                "SELECT id FROM organization.org_company "
                "WHERE company_code='DEMOCO' AND is_deleted=false LIMIT 1"
            )
        ).scalar()
        by_zoho = {
            str((r.custom_fields or {}).get("zoho_id") or ""): r
            for r in db.query(CrmOvf)
            .filter(CrmOvf.company_id == org_id, CrmOvf.is_deleted.is_(False))
            .all()
            if (r.custom_fields or {}).get("zoho_id")
        }
        rows = read_csv(path)
        updated = missing = 0
        dist: dict[str, int] = {}
        for r in rows:
            zid = (r.get("Record Id") or "").strip()
            if not zid:
                continue
            obj = by_zoho.get(zid)
            if not obj:
                missing += 1
                continue
            stage = (r.get("Stages") or "").strip()
            scm = (r.get("Ovf sent to SCM team") or "").strip()
            approval_raw = (r.get("Approval Status") or "").strip()
            bp = ovf_blueprint_from_zoho(stage, scm, approval_raw)
            ap = _ovf_approval(approval_raw)
            zoho_ovf_no = clip(r.get("OVF Number"), 50)
            if zoho_ovf_no:
                obj.ovf_no = zoho_ovf_no
            obj.blueprint_state = bp
            obj.approval_status = ap
            obj.shared_to_scm = bp == "shared_scm" or scm.lower() == "yes"
            obj.deal_won = bp == "deal_won" or "deal won" in stage.lower()
            cf = dict(obj.custom_fields or {})
            cf["zoho_stage"] = stage
            cf["zoho_approval_status"] = approval_raw
            cf["zoho_scm_flag"] = scm
            cf["Stages"] = stage
            cf["Approval Status"] = approval_raw
            cf["Ovf sent to SCM team"] = scm
            if zoho_ovf_no:
                cf["zoho_ovf_number"] = zoho_ovf_no
                cf["OVF Number"] = zoho_ovf_no
            obj.custom_fields = cf
            obj.updated_at = utcnow()
            updated += 1
            dist[bp] = dist.get(bp, 0) + 1
        db.commit()
        print(f"ovf states backfill: updated={updated} missing={missing}")
        print("blueprint_state distribution:", sorted(dist.items(), key=lambda x: -x[1]))
    finally:
        db.close()


if __name__ == "__main__":
    main()
