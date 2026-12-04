"""Check whether CO balances fall outside the first UI page(s)."""

from __future__ import annotations

import sys
from pathlib import Path
from uuid import uuid4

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
db = Session()
tenant_id = db.execute(
    text("select tenant_id from master.master_employee where is_deleted=false limit 1")
).scalar()
ctx = TenantContext(
    tenant_id=tenant_id,
    user_id=uuid4(),
    user_type="super_admin",
    tenant_wide=True,
    all_companies=True,
)
bals = LeaveBalanceService(db).list(ctx, None)
types = LeaveTypeService(db).list(ctx, None)
co_ids = {t.id for t in types if str(t.leave_type_code).upper() == "CO"}

# Simulate UI listAllRows pages of 200 in service list order
page_size = 200
co_positions = []
for i, b in enumerate(bals):
    if b.leave_type_id in co_ids:
        co_positions.append(i)

print("total", len(bals), "CO", len(co_positions))
if co_positions:
    print("first CO index", co_positions[0], "page", co_positions[0] // page_size + 1)
    print("last CO index", co_positions[-1], "page", co_positions[-1] // page_size + 1)
    in_first = sum(1 for i in co_positions if i < page_size)
    print("CO in first page of 200:", in_first)
    # How many pages needed to get all CO
    pages_needed = co_positions[-1] // page_size + 1
    print("pages needed to reach last CO:", pages_needed)

# Check employee CDPL5319
emp = db.execute(
    text(
        "select id::text from master.master_employee where upper(employee_code)='CDPL5319' and is_deleted=false"
    )
).scalar()
print("CDPL5319 id", emp)
hits = [b for b in bals if str(b.employee_id) == emp and b.leave_type_id in co_ids]
print("CDPL5319 CO in list", [(float(b.closing_balance), b.balance_year, bals.index(b)) for b in hits])
db.close()
