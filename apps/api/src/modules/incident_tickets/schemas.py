"""Incident Tickets Pydantic schemas."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class OrmModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class IncidentTicketCreate(BaseModel):
    subject: str = Field(min_length=1, max_length=255)
    description: str = Field(min_length=1)
    category: str | None = "other"
    priority: str | None = "medium"
    module_name: str | None = None
    reporter_name: str | None = None
    company_id: UUID | None = None
    source_id: str | None = None
    start_time: str | None = None
    completion_time: str | None = None
    contact_email: str | None = None
    contact_name: str | None = None
    department_module: str | None = None
    feedback: str | None = None
    name_one: str | None = None


class IncidentTicketUpdate(BaseModel):
    subject: str | None = None
    description: str | None = None
    category: str | None = None
    priority: str | None = None
    status: str | None = None
    module_name: str | None = None
    resolution_notes: str | None = None
    source_id: str | None = None
    start_time: str | None = None
    completion_time: str | None = None
    contact_email: str | None = None
    contact_name: str | None = None
    department_module: str | None = None
    feedback: str | None = None
    name_one: str | None = None
    version: int | None = None


class IncidentTicketResponse(OrmModel):
    id: UUID
    ticket_number: str
    subject: str
    description: str
    category: str
    priority: str
    status: str
    module_name: str | None
    reporter_user_id: UUID
    reporter_name: str | None
    resolution_notes: str | None
    source_id: str | None = None
    start_time: str | None = None
    completion_time: str | None = None
    contact_email: str | None = None
    contact_name: str | None = None
    department_module: str | None = None
    feedback: str | None = None
    name_one: str | None = None
    assigned_user_id: UUID | None = None
    assigned_user_name: str | None = None
    assigned_user_email: str | None = None
    assigned_at: datetime | None = None
    assigned_by: UUID | None = None
    reply_message: str | None = None
    solved_at: datetime | None = None
    solved_by: UUID | None = None
    company_id: UUID
    version: int
    created_at: datetime
    updated_at: datetime
    created_by: UUID | None


class IncidentTicketImportRequest(BaseModel):
    content_base64: str = Field(min_length=1)
    company_id: UUID | None = None
    reporter_name: str | None = None


class IncidentTicketImportError(BaseModel):
    row: int
    error: str


class IncidentTicketImportResponse(BaseModel):
    created_count: int
    error_count: int
    created: list[IncidentTicketResponse]
    errors: list[IncidentTicketImportError]


class IncidentAssigneeOption(BaseModel):
    id: UUID
    display_name: str
    email: str
    employee_code: str | None = None


class IncidentTicketAssignRequest(BaseModel):
    assignee_user_id: UUID
    note: str | None = None


class IncidentTicketSolveRequest(BaseModel):
    reply_message: str = Field(min_length=1)
    mark_solved: bool = True
