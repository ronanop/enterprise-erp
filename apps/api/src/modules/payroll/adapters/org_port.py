"""Organization port — legal-entity facts for payroll documents."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.organization.models.company import OrgCompany


class PayrollOrgAdapter:
    def __init__(self, db: Session) -> None:
        self._db = db

    def company(self, company_id: UUID) -> OrgCompany | None:
        return self._db.scalar(
            select(OrgCompany).where(
                OrgCompany.id == company_id,
                OrgCompany.is_deleted.is_(False),
            )
        )

    def company_name(self, company_id: UUID) -> str:
        row = self.company(company_id)
        if row is None:
            return ""
        return (row.legal_name or row.company_name or "").strip()
