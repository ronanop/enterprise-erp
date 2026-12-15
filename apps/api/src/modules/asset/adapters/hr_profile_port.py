"""HR employee-profile read port for Asset DC challan KYC snapshots.

Asset must not import HR routers; this adapter is the only cross-module seam
for aadhaar/PAN prefills used on Send-to-SCM.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.repository.employee_profile_repository import EmployeeProfileRepository


class AssetHrProfileAdapter:
    def __init__(self, db: Session) -> None:
        self._profiles = EmployeeProfileRepository(db)

    def get_kyc_for_employee(
        self, ctx: TenantContext, employee_id: UUID
    ) -> dict[str, str | None]:
        row = self._profiles.get_by_employee_id(ctx, employee_id)
        if row is None:
            return {"aadhaar_number": None, "pan_number": None}
        aadhaar = getattr(row, "aadhaar_number", None)
        pan = getattr(row, "pan_number", None)
        return {
            "aadhaar_number": str(aadhaar).strip() if aadhaar else None,
            "pan_number": str(pan).strip() if pan else None,
        }
