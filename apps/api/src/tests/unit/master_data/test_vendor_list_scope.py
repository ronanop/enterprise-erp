"""Vendor master list is shared across the tenant, not the uploader's company."""

from unittest.mock import MagicMock
from uuid import uuid4

from sqlalchemy.dialects import postgresql

from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.repository.vendor_repository import VendorRepository


def _member_ctx() -> TenantContext:
    return TenantContext(
        tenant_id=uuid4(),
        user_id=uuid4(),
        user_type="employee",
        company_id=uuid4(),
        scoped_company_ids=(uuid4(),),
    )


def _where_sql(repo_db: MagicMock) -> str:
    stmt = repo_db.scalars.call_args[0][0]
    assert stmt.whereclause is not None
    return str(stmt.whereclause.compile(dialect=postgresql.dialect()))


def test_member_vendor_list_ignores_company_scope() -> None:
    db = MagicMock()
    db.scalars.return_value.all.return_value = []
    VendorRepository(db).list_vendors(_member_ctx())
    sql = _where_sql(db)
    assert "tenant_id" in sql
    assert "is_deleted" in sql
    assert "company_id" not in sql
    assert "branch_id" not in sql


def test_explicit_company_filter_still_applies() -> None:
    db = MagicMock()
    db.scalars.return_value.all.return_value = []
    company_id = uuid4()
    VendorRepository(db).list_vendors(_member_ctx(), company_id=company_id)
    sql = _where_sql(db)
    assert "company_id" in sql
