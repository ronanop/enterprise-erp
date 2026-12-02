"""Pydantic schemas for organization APIs."""

from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class CompanyCreateRequest(BaseModel):
    company_code: str = Field(max_length=50)
    company_name: str = Field(max_length=255)
    legal_name: str = Field(max_length=255)
    country_code: str = Field(max_length=3)
    currency_code: str = Field(max_length=3)
    registration_number: str | None = None
    tax_number: str | None = None
    tan_number: str | None = None
    logo_url: str | None = None
    address_line1: str | None = None
    address_line2: str | None = None
    city: str | None = None
    state_name: str | None = None
    postal_code: str | None = None
    employee_code_prefix: str | None = Field(default=None, max_length=20)
    fiscal_year_start_month: int = 4
    timezone: str = "Asia/Kolkata"
    status: str = "active"


class CompanyUpdateRequest(BaseModel):
    company_code: str | None = Field(default=None, max_length=50)
    company_name: str | None = None
    legal_name: str | None = None
    status: str | None = None
    timezone: str | None = None
    country_code: str | None = None
    currency_code: str | None = None
    tax_number: str | None = None
    tan_number: str | None = None
    logo_url: str | None = None
    address_line1: str | None = None
    address_line2: str | None = None
    city: str | None = None
    state_name: str | None = None
    postal_code: str | None = None
    employee_code_prefix: str | None = Field(default=None, max_length=20)


class CompanyResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: UUID
    tenant_id: UUID
    company_code: str
    company_name: str
    legal_name: str
    country_code: str
    currency_code: str
    status: str
    fiscal_year_start_month: int
    timezone: str
    tax_number: str | None = None
    tan_number: str | None = None
    logo_url: str | None = None
    address_line1: str | None = None
    address_line2: str | None = None
    city: str | None = None
    state_name: str | None = None
    postal_code: str | None = None
    employee_code_prefix: str | None = None
    created_at: datetime | None = None
    created_by: UUID | None = None
    updated_at: datetime | None = None
    updated_by: UUID | None = None


class BranchCreateRequest(BaseModel):
    company_id: UUID
    branch_code: str
    branch_name: str
    branch_type: str = "regional"
    address_line1: str | None = None
    city: str | None = None
    state_code: str | None = None
    country_code: str | None = None
    head_employee_id: UUID | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    geofence_radius_meters: int | None = Field(default=None, gt=0, le=100_000)


class BranchUpdateRequest(BaseModel):
    branch_name: str | None = None
    branch_type: str | None = None
    status: str | None = None
    address_line1: str | None = None
    city: str | None = None
    state_code: str | None = None
    country_code: str | None = None
    head_employee_id: UUID | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    geofence_radius_meters: int | None = Field(default=None, gt=0, le=100_000)


class BranchResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    id: UUID
    tenant_id: UUID
    company_id: UUID
    branch_code: str
    branch_name: str
    branch_type: str
    status: str
    address_line1: str | None = None
    city: str | None = None
    state_code: str | None = None
    country_code: str | None = None
    head_employee_id: UUID | None = None
    latitude: float | None = None
    longitude: float | None = None
    geofence_radius_meters: int | None = None
    created_at: datetime | None = None
    created_by: UUID | None = None
    updated_at: datetime | None = None
    updated_by: UUID | None = None


class DepartmentCreateRequest(BaseModel):
    company_id: UUID
    branch_id: UUID
    department_code: str
    department_name: str
    parent_department_id: UUID | None = None
    head_employee_id: UUID | None = None
    module_keys: list[str] = Field(default_factory=list)


class DepartmentUpdateRequest(BaseModel):
    department_name: str | None = None
    status: str | None = None
    parent_department_id: UUID | None = None
    head_employee_id: UUID | None = None


class DepartmentModulesUpdateRequest(BaseModel):
    module_keys: list[str] = Field(default_factory=list)


class DepartmentResponse(BaseModel):
    id: UUID
    tenant_id: UUID
    company_id: UUID
    branch_id: UUID
    department_code: str
    department_name: str
    status: str
    parent_department_id: UUID | None = None
    head_employee_id: UUID | None = None
    version: int = 1
    created_at: datetime | None = None
    created_by: UUID | None = None
    updated_at: datetime | None = None
    updated_by: UUID | None = None
    module_keys: list[str] = Field(default_factory=list)


class BusinessUnitCreateRequest(BaseModel):
    company_id: UUID
    branch_id: UUID
    business_unit_code: str
    business_unit_name: str
    description: str | None = None


class LocationCreateRequest(BaseModel):
    company_id: UUID
    branch_id: UUID
    location_code: str
    location_name: str
    location_type: str = "office"
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    geofence_radius_meters: int | None = Field(default=None, gt=0, le=100_000)


class LocationUpdateRequest(BaseModel):
    location_name: str | None = None
    location_type: str | None = None
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    geofence_radius_meters: int | None = Field(default=None, gt=0, le=100_000)
    status: str | None = None


class CostCenterCreateRequest(BaseModel):
    company_id: UUID
    cost_center_code: str
    cost_center_name: str
    valid_from: date
    branch_id: UUID | None = None
    department_id: UUID | None = None


class ProfitCenterCreateRequest(BaseModel):
    company_id: UUID
    profit_center_code: str
    profit_center_name: str
    valid_from: date
    branch_id: UUID | None = None
    department_id: UUID | None = None


class ContextSwitchRequest(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID | None = None
    all_companies: bool = False

    @model_validator(mode="after")
    def company_required_unless_all(self) -> "ContextSwitchRequest":
        if not self.all_companies and self.company_id is None:
            raise ValueError("company_id is required unless all_companies is set")
        return self
