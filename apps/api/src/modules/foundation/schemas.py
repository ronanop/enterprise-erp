"""Pydantic schemas for foundation APIs."""

from datetime import date, datetime
from uuid import UUID

from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, EmailStr, Field

def _login_id_field():
    """Sign-in id: work email or HRMS employee code (e.g. CT5345).

    Accept both ``email`` and ``user_id`` keys so older/newer clients interoperate.
    """
    return Field(
        min_length=2,
        max_length=255,
        validation_alias=AliasChoices("email", "user_id"),
        serialization_alias="email",
    )


class LoginRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    email: str = _login_id_field()
    password: str = Field(min_length=8, max_length=128)


class MfaVerifyRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    email: str = _login_id_field()
    otp: str = Field(min_length=6, max_length=6)
    # erp | ess — tags auth.login audit channel after MFA.
    channel: str | None = Field(default="erp", max_length=10)


class RefreshRequest(BaseModel):
    refresh_token: str | None = None


class ForgotPasswordRequest(BaseModel):
    user_id: str = Field(min_length=2, max_length=255)


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    new_password: str = Field(min_length=8, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class TemporaryPasswordResponse(BaseModel):
    user_id: UUID
    email: str
    display_name: str
    temporary_password: str


class TokenResponse(BaseModel):
    access_token: str | None = None
    refresh_token: str | None = None
    token_type: str = "bearer"
    session_id: str | None = None
    mfa_required: bool = False
    mfa_challenge_token: str | None = None
    redirect_to: str | None = None
    must_change_password: bool = False


class EssCompanyLookupRequest(BaseModel):
    company_code: str = Field(min_length=1, max_length=50)


class EssCompanyLookupResponse(BaseModel):
    company_code: str
    company_name: str


class EssLoginRequest(BaseModel):
    """Employee Self-Service login: company scope + work email + password."""

    company_code: str = Field(min_length=1, max_length=50)
    email: EmailStr
    password: str = Field(min_length=4, max_length=128)
    captcha_id: str | None = None
    captcha_answer: str | None = None


class EssPasswordForgotRequest(BaseModel):
    """Request an email OTP to reset the ESS (mobile app) password only."""

    company_code: str = Field(min_length=1, max_length=50)
    email: EmailStr


class EssPasswordResetRequest(BaseModel):
    """Verify email OTP and set a new ESS app password."""

    company_code: str = Field(min_length=1, max_length=50)
    email: EmailStr
    otp: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")
    new_password: str = Field(min_length=8, max_length=128)


class TenantCreateRequest(BaseModel):
    tenant_code: str = Field(max_length=50)
    tenant_name: str = Field(max_length=255)


class TenantUpdateRequest(BaseModel):
    tenant_name: str | None = None
    status: str | None = None
    timezone: str | None = None
    locale: str | None = None


class TenantResponse(BaseModel):
    id: UUID
    tenant_code: str
    tenant_name: str
    status: str
    timezone: str
    locale: str


class UserCreateRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8)
    display_name: str
    user_type: str = "employee"


class UserUpdateRequest(BaseModel):
    display_name: str | None = None
    status: str | None = None
    user_type: str | None = None


class UserResponse(BaseModel):
    id: UUID
    tenant_id: UUID
    email: str
    display_name: str
    employee_id: UUID | None = None
    user_type: str
    status: str
    mfa_enabled: bool
    role_ids: list[UUID] = Field(default_factory=list)
    assigned_module_keys: list[str] = Field(default_factory=list)
    admin_module_keys: list[str] = Field(default_factory=list)
    must_change_password: bool = False
    # Linked HRMS employee (valid code + onboarded status) — only these get module access.
    employee_code: str | None = None
    hrms_valid: bool = False


class UserModulesUpdateRequest(BaseModel):
    module_keys: list[str] = Field(default_factory=list)


class UserModulesResponse(BaseModel):
    user_id: UUID
    assigned_module_keys: list[str] = Field(default_factory=list)
    admin_module_keys: list[str] = Field(default_factory=list)
    effective_module_keys: list[str] = Field(default_factory=list)


class HrmsUserSyncResultResponse(BaseModel):
    employee_count: int
    created: int
    linked: int
    updated: int
    deactivated: int
    skipped: int


class HrmsIntegrationSettingsResponse(BaseModel):
    base_url: str
    employees_path: str
    attendance_path: str = "/api/v1/hrms/integration/attendance"
    page_size: int
    has_api_key: bool
    api_key_masked: str
    # Full key for ERP-admin curl preview (this endpoint is admin-gated).
    api_key: str = ""
    webhook_enabled: bool = True
    has_webhook_secret: bool = False
    webhook_secret_masked: str = ""
    outbound_enabled: bool = True
    leave_requests_path: str = "/api/v1/hrms/integration/leave-requests"
    on_duty_requests_path: str = "/api/v1/hrms/integration/on-duty-requests"
    wfh_requests_path: str = "/api/v1/hrms/integration/wfh-requests"
    attendance_corrections_path: str = "/api/v1/hrms/integration/attendance-corrections"
    webhook_url_hint: str = "/api/v1/hrms/webhooks/events"


class HrmsIntegrationSettingsUpsertRequest(BaseModel):
    base_url: str = Field(max_length=500)
    employees_path: str = Field(default="/api/v1/hrms/integration/employees", max_length=300)
    attendance_path: str = Field(
        default="/api/v1/hrms/integration/attendance", max_length=300
    )
    page_size: int = Field(default=100, ge=1, le=500)
    api_key: str | None = Field(default=None, max_length=500)
    webhook_enabled: bool | None = None
    webhook_secret: str | None = Field(default=None, max_length=500)
    outbound_enabled: bool | None = None
    leave_requests_path: str | None = Field(default=None, max_length=300)
    on_duty_requests_path: str | None = Field(default=None, max_length=300)
    wfh_requests_path: str | None = Field(default=None, max_length=300)
    attendance_corrections_path: str | None = Field(default=None, max_length=300)


class HrmsIntegrationTestSample(BaseModel):
    employee_code: str | None = None
    name: str | None = None
    email: str | None = None
    department: str | None = None
    status: str | None = None


class HrmsIntegrationTestResponse(BaseModel):
    ok: bool
    status_code: int
    total: int
    sample_count: int
    message: str
    sample: list[HrmsIntegrationTestSample] = Field(default_factory=list)
    attendance_total: int = 0
    attendance_sample_count: int = 0


class HrmsIntegrationSyncResponse(BaseModel):
    fetched: int
    employees_created: int
    employees_updated: int
    employees_unchanged: int = 0
    employees_skipped: int
    employee_count: int
    created: int
    linked: int
    updated: int
    deactivated: int
    skipped: int
    attendance_fetched: int = 0
    attendance_upserted: int = 0
    attendance_skipped: int = 0


class HrmsLeaveBalanceItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    leave_type_code: str = ""
    leave_type_name: str = ""
    opening_balance: float = 0
    accrued: float = 0
    used: float = 0
    closing_balance: float = 0
    year: int | None = None


class HrmsUserProfileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: UUID
    employee_id: UUID | None = None
    employee_code: str
    display_name: str
    first_name: str = ""
    last_name: str = ""
    email: str = ""
    mobile: str = ""
    designation: str = ""
    department: str = ""
    manager: str = ""
    manager_code: str = ""
    branch: str = ""
    company: str = ""
    status: str = "active"
    date_of_joining: str | None = None
    date_of_leaving: str | None = None
    gender: str | None = None
    date_of_birth: str | None = None
    employment_type: str | None = None
    work_location: str | None = None
    is_manager: bool = False
    leave_balances: list[HrmsLeaveBalanceItem] = Field(default_factory=list)
    leave_balance_total: float = 0
    leave_used_total: float = 0
    profile_fetched_at: datetime | None = None
    leave_fetched_at: datetime | None = None
    leave_refreshed: bool = False


class ModuleAccessRequest(BaseModel):
    """Grant Admin/User on one or more modules.

    Prefer ``module_keys`` for multi-select (one email). ``module_key`` remains for
    single-module callers.
    """

    module_key: str | None = Field(default=None, max_length=50)
    module_keys: list[str] = Field(default_factory=list)
    role: Literal["admin", "member"]
    service_job_role: str | None = None

    def resolved_module_keys(self) -> list[str]:
        ordered: list[str] = []
        seen: set[str] = set()
        for raw in [*(self.module_keys or []), self.module_key or ""]:
            key = (raw or "").strip()
            if not key or key in seen:
                continue
            seen.add(key)
            ordered.append(key)
        if not ordered:
            raise ValueError("At least one module_key is required")
        return ordered


class ModuleUserOption(BaseModel):
    user_id: UUID
    display_name: str
    email: str
    employee_code: str | None = None
    already_assigned: bool = False


class ModuleUserRecord(BaseModel):
    user_id: UUID
    display_name: str
    email: str
    role: str
    status: str
    # Service module only: service_engineer | field_engineer
    service_job_role: str | None = None


class ModuleUserCreateRequest(BaseModel):
    user_id: UUID
    service_job_role: str | None = None
    # Marketing (and other modules with functional roles): marketing_head, marketing_associate, …
    role: str | None = None


class ModuleUserServiceRoleUpdateRequest(BaseModel):
    service_job_role: str


class ModuleUserRoleUpdateRequest(BaseModel):
    role: str = Field(min_length=1, max_length=50)


class RoleCreateRequest(BaseModel):
    role_code: str
    role_name: str
    description: str | None = None


class RoleUpdateRequest(BaseModel):
    role_name: str | None = None
    description: str | None = None
    status: str | None = None


class RoleResponse(BaseModel):
    id: UUID
    tenant_id: UUID
    role_code: str
    role_name: str
    status: str
    is_system_role: bool
    permission_ids: list[UUID] = Field(default_factory=list)


class PermissionResponse(BaseModel):
    id: UUID
    permission_code: str
    resource: str
    action: str
    module: str
    description: str | None = None


class ModuleMemberOption(BaseModel):
    """Selectable team member (master_employee id) for module-scoped pickers."""

    id: UUID
    label: str
    email: str
    user_id: UUID


class AssignRoleRequest(BaseModel):
    role_id: UUID


class GrantPermissionRequest(BaseModel):
    permission_id: UUID


class WorkflowDefinitionCreateRequest(BaseModel):
    workflow_code: str
    workflow_name: str
    module: str
    document_type: str


class WorkflowStepCreateRequest(BaseModel):
    step_order: int
    step_code: str
    step_name: str
    approver_type: str


class WorkflowInstanceCreateRequest(BaseModel):
    workflow_id: UUID
    entity_name: str
    entity_id: UUID


class WorkflowActionRequest(BaseModel):
    comments: str | None = None


class NotificationTemplateCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template_code: str = Field(min_length=1, max_length=100, pattern=r"^[^<>]{1,100}$")
    template_name: str = Field(min_length=1, max_length=255, pattern=r"^[^<>]{1,255}$")
    channel: str = Field(min_length=1, max_length=30, pattern=r"^[a-zA-Z0-9_\-]{1,30}$")
    body_template: str = Field(min_length=1, max_length=100_000)
    subject_template: str | None = Field(default=None, max_length=500, pattern=r"^[^<>]{0,500}$")


class NotificationSendRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    template_id: UUID
    event_type: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_.\-]{1,100}$")
    recipient_user_id: UUID | None = None
    recipient_address: str | None = Field(default=None, max_length=255)
    payload_json: dict | None = None


class EmailAttachmentPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=255)
    content_base64: str = Field(min_length=1, max_length=8_000_000)
    content_type: str = Field(default="application/octet-stream", max_length=120)


class EmailComposeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    to_address: str = Field(min_length=3, max_length=255)
    subject: str = Field(min_length=1, max_length=500)
    body_html: str = Field(min_length=1, max_length=500_000)
    event_type: str = Field(
        default="email.compose",
        min_length=1,
        max_length=100,
        pattern=r"^[a-zA-Z0-9_.\-]{1,100}$",
    )
    template_id: UUID | None = None
    payload_json: dict | None = None
    # BG-check packs often include resume + portal docs (Aadhaar/PAN/etc.).
    attachments: list[EmailAttachmentPayload] = Field(default_factory=list, max_length=10)


class DeviceTokenRegisterRequest(BaseModel):
    # Web Push subscription JSON can be ~1–2 KB.
    token: str = Field(min_length=8, max_length=8192)
    platform: str = "web"


class WebPushVapidPublicKeyResponse(BaseModel):
    public_key: str
    configured: bool


class NotificationInboxItemResponse(BaseModel):
    id: UUID
    title: str
    body: str
    kind: str
    unread: bool
    created_at: datetime
    href: str | None = None
    read_at: datetime | None = None


class NotificationUnreadCountResponse(BaseModel):
    unread_count: int




class SettingUpsertRequest(BaseModel):
    setting_value: str
    value_type: str = "string"
    scope: str = "tenant"


class ApprovalSlaItemUpdate(BaseModel):
    key: str = Field(min_length=1, max_length=80)
    enabled: bool = True
    due_days: int = Field(default=0, ge=0, le=365)
    due_hours: int = Field(default=0, ge=0, le=168)
    due_minutes: int = Field(default=0, ge=0, le=59)
    response_hours: int | None = Field(default=None, ge=0, le=168)
    response_minutes: int | None = Field(default=None, ge=0, le=59)
    alert_email: bool = True
    alert_in_app: bool = True


class ApprovalSlaReplaceRequest(BaseModel):
    items: list[ApprovalSlaItemUpdate]


class ApprovalSlaItemResponse(BaseModel):
    key: str
    label: str
    module: str
    module_label: str
    description: str
    has_response_sla: bool
    crm_action: str | None = None
    enabled: bool
    due_days: int
    due_hours: int
    due_minutes: int
    response_hours: int | None = None
    response_minutes: int | None = None
    alert_email: bool
    alert_in_app: bool


class UserActivityItemResponse(BaseModel):
    user_id: UUID
    email: str
    display_name: str
    status: str
    user_type: str
    last_login_at: datetime | None = None
    module_keys: list[str] = []
    module_count: int = 0
    signed_in_in_period: bool = False
    login_count: int = 0
    erp_login_count: int = 0
    ess_login_count: int = 0
    unknown_login_count: int = 0
    first_login_in_period: datetime | None = None
    last_login_in_period: datetime | None = None


class UserActivityReportResponse(BaseModel):
    items: list[UserActivityItemResponse]
    total: int
    signed_in_count: int
    not_signed_in_count: int
    from_date: date
    to_date: date


class AuditLogResponse(BaseModel):
    id: UUID
    tenant_id: UUID | None
    entity_name: str
    entity_id: UUID
    operation: str
    performed_at: datetime
    performed_by: UUID | None = None
