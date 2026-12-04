"""Reproduce leave-balance list the same way LeaveBalanceService does for a super-admin ctx."""

from __future__ import annotations

import sys
from pathlib import Path
from uuid import UUID, uuid4

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.service.leave_service import LeaveBalanceService, LeaveTypeService

url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        url = line.split("=", 1)[1].strip()
        break

engine = create_engine(url, connect_args={"connect_timeout": 10})
Session = sessionmaker(bind=engine)

with engine.connect() as c:
    tenant_id = c.execute(
        text("select tenant_id from master.master_employee where is_deleted=false limit 1")
    ).scalar()
    print("tenant", tenant_id)

db = Session()
try:
    ctx = TenantContext(
        tenant_id=tenant_id,
        user_id=uuid4(),
        user_type="super_admin",
        company_id=None,
        branch_id=None,
        tenant_wide=True,
        all_companies=True,
    )
    bals = LeaveBalanceService(db).list(ctx, None)
    types = LeaveTypeService(db).list(ctx, None)
    co_types = [t for t in types if str(getattr(t, "leave_type_code", "")).upper() == "CO"]
    co_ids = {t.id for t in co_types}
    co_bals = [b for b in bals if b.leave_type_id in co_ids]
    print("leave types", len(types), "CO", len(co_types))
    print("balances list()", len(bals), "CO balances", len(co_bals))
    rem = sum(float(b.closing_balance or 0) for b in co_bals)
    used = sum(float(b.used or 0) for b in co_bals)
    print(f"CO rem={rem} used={used}")

    # company-scoped like UI company picker
    for company_code in ("DEMOCO", "CACHETECH"):
        cid = db.execute(
            text(
                "select id from organization.org_company where company_code=:c and is_deleted=false"
            ),
            {"c": company_code},
        ).scalar()
        ctx2 = TenantContext(
            tenant_id=tenant_id,
            user_id=uuid4(),
            user_type="super_admin",
            company_id=cid,
            branch_id=None,
            tenant_wide=True,
            all_companies=False,
        )
        bals2 = LeaveBalanceService(db).list(ctx2, cid)
        co2 = [b for b in bals2 if b.leave_type_id in co_ids]
        print(
            company_code,
            "balances",
            len(bals2),
            "CO",
            len(co2),
            "rem",
            sum(float(b.closing_balance or 0) for b in co2),
        )
finally:
    db.close()
