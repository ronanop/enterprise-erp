"""Recruitment Pydantic schemas."""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class OrmModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class JobRequisitionCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    requisition_title: str
    department_id: UUID
    designation_id: UUID | None = None
    employment_type: str = "permanent"
    openings_count: int = 1
    filled_count: int = 0
    hiring_manager_employee_id: UUID
    recruiter_id: UUID | None = None
    priority: str = "medium"
    target_hire_date: date | None = None
    min_experience_years: Decimal | None = None
    max_experience_years: Decimal | None = None
    salary_band_min: Decimal | None = None
    salary_band_max: Decimal | None = None
    currency_code: str | None = "INR"
    job_description: str | None = None
    justification: str | None = None
    posting_audience: str = "external"
    evidence_email_file_name: str | None = None
    status: str | None = "draft"


class JobRequisitionUpdate(BaseModel):
    requisition_title: str | None = None
    openings_count: int | None = None
    priority: str | None = None
    target_hire_date: date | None = None
    min_experience_years: Decimal | None = None
    max_experience_years: Decimal | None = None
    salary_band_min: Decimal | None = None
    salary_band_max: Decimal | None = None
    job_description: str | None = None
    justification: str | None = None
    employment_type: str | None = None
    posting_audience: str | None = None
    evidence_email_file_name: str | None = None
    status: str | None = None
    version: int | None = None


class JobRequisitionResponse(OrmModel):
    id: UUID
    document_number: str
    requisition_title: str
    department_id: UUID
    designation_id: UUID | None
    employment_type: str
    openings_count: int
    filled_count: int
    hiring_manager_employee_id: UUID
    recruiter_id: UUID | None
    priority: str
    target_hire_date: date | None
    min_experience_years: Decimal | None
    max_experience_years: Decimal | None
    salary_band_min: Decimal | None
    salary_band_max: Decimal | None
    currency_code: str | None
    job_description: str | None
    justification: str | None
    posting_audience: str = "external"
    evidence_email_file_name: str | None = None
    evidence_email_path: str | None = None
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int


class JobPostingCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID | None = None
    job_requisition_id: UUID
    posting_title: str
    channel: str = "career_site"
    recruitment_source_id: UUID | None = None
    publish_from: date | None = None
    publish_to: datetime | None = None
    external_url: str | None = None
    status: str | None = "draft"


class JobPostingUpdate(BaseModel):
    posting_title: str | None = None
    channel: str | None = None
    publish_from: date | None = None
    publish_to: datetime | None = None
    status: str | None = None
    version: int | None = None


class JobPostingResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    document_number: str
    job_requisition_id: UUID
    posting_title: str
    channel: str
    recruitment_source_id: UUID | None
    publish_from: date | None
    publish_to: datetime | None
    external_url: str | None
    crm_campaign_id: UUID | None
    status: str
    company_id: UUID
    version: int


class RecruitmentSourceCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class RecruitmentSourceUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class RecruitmentSourceResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    source_code: str
    source_name: str
    source_type: str
    is_active: bool
    status: str
    company_id: UUID
    version: int


class RecruiterCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class RecruiterUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class RecruiterResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    recruiter_code: str
    employee_id: UUID
    display_name: str
    max_open_requisitions: int | None
    status: str
    company_id: UUID
    version: int


class CandidateCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID | None = None
    first_name: str
    last_name: str
    full_name: str | None = None
    email: str
    mobile: str | None = None
    current_title: str | None = None
    current_employer: str | None = None
    total_experience_years: Decimal | None = None
    highest_education: str | None = None
    recruitment_source_id: UUID | None = None
    primary_recruiter_id: UUID | None = None
    status: str | None = "prospect"


class CandidateUpdate(BaseModel):
    first_name: str | None = None
    last_name: str | None = None
    full_name: str | None = None
    email: str | None = None
    mobile: str | None = None
    current_title: str | None = None
    current_employer: str | None = None
    total_experience_years: Decimal | None = None
    highest_education: str | None = None
    status: str | None = None
    version: int | None = None


class CandidateResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    candidate_code: str
    first_name: str
    last_name: str
    full_name: str
    email: str
    mobile: str | None
    current_title: str | None
    current_employer: str | None
    total_experience_years: Decimal | None
    highest_education: str | None
    recruitment_source_id: UUID | None
    primary_recruiter_id: UUID | None
    employee_id: UUID | None
    status: str
    company_id: UUID
    version: int
    # Populated by list/get enrichment — ATS Source column (e.g. company_website)
    source_code: str | None = None
    source_name: str | None = None
    # Careers / resume profile enrichment (from RecResume.parsed_skills_json)
    gender: str | None = None
    date_of_birth: str | None = None
    address: str | None = None
    state: str | None = None
    pincode: str | None = None
    location: str | None = None
    alternate_phone: str | None = None
    expected_ctc: float | None = None
    notice_period_days: int | None = None
    linkedin_url: str | None = None
    portfolio_url: str | None = None
    resume_name: str | None = None
    skills: list[str] | None = None
    profile_json: dict | None = None


class CandidateDocumentCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class CandidateDocumentUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class CandidateDocumentResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    candidate_id: UUID
    document_type: str
    document_name: str
    storage_uri: str
    content_hash: str | None
    mime_type: str | None
    file_size_bytes: int | None
    verified_flag: bool
    status: str
    company_id: UUID
    version: int


class ResumeCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class ResumeUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class ResumeResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    candidate_id: UUID
    version_no: int
    storage_uri: str
    content_hash: str | None
    parsed_skills_json: dict | None
    is_primary: bool
    status: str
    company_id: UUID
    version: int


class ApplicationCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    candidate_id: UUID
    job_requisition_id: UUID
    job_posting_id: UUID | None = None
    recruitment_source_id: UUID | None = None
    recruiter_id: UUID | None = None
    applied_at: datetime | None = None
    current_stage_code: str | None = None
    status: str | None = None


class ApplicationUpdate(BaseModel):
    status: str | None = None
    current_stage_code: str | None = None
    rejection_reason: str | None = None
    exit_reason: str | None = None
    exited_at_stage: str | None = None
    version: int | None = None


class ApplicationAdvanceRequest(BaseModel):
    stage: str


class ApplicationRejectRequest(BaseModel):
    reason: str


class ApplicationBackOutRequest(BaseModel):
    reason: str


class ApplicationResponse(OrmModel):
    id: UUID
    document_number: str
    candidate_id: UUID
    job_requisition_id: UUID
    job_posting_id: UUID | None
    recruitment_source_id: UUID | None
    recruiter_id: UUID | None
    applied_at: datetime
    current_stage_code: str | None
    rejection_reason: str | None
    exited_at_stage: str | None = None
    exited_at: datetime | None = None
    exit_reason: str | None = None
    status: str
    company_id: UUID
    branch_id: UUID
    version: int


class PipelineStatsResponse(BaseModel):
    by_stage: dict[str, int]
    background_checks_pending: int
    backed_out: int
    hired: int
    backout_rate: float


class ApplicationStageCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class ApplicationStageUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class ApplicationStageResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    application_id: UUID
    stage_code: str
    stage_name: str
    sequence_no: int
    entered_at: datetime
    exited_at: datetime | None
    changed_by_user_id: UUID
    notes: str | None
    status: str
    company_id: UUID
    version: int


class InterviewCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    application_id: UUID
    candidate_id: UUID
    interview_type: str = "hr_round"
    scheduled_at: datetime
    duration_minutes: int = 60
    interviewer_employee_id: UUID
    location: str | None = None
    meeting_url: str | None = None
    panel_json: dict | None = None
    result: str | None = "pending"
    status: str | None = "scheduled"


class InterviewUpdate(BaseModel):
    interview_type: str | None = None
    scheduled_at: datetime | None = None
    duration_minutes: int | None = None
    location: str | None = None
    meeting_url: str | None = None
    result: str | None = None
    status: str | None = None
    version: int | None = None


class InterviewResponse(OrmModel):
    id: UUID
    document_number: str
    application_id: UUID
    candidate_id: UUID
    interview_type: str
    scheduled_at: datetime
    duration_minutes: int
    location: str | None
    meeting_url: str | None
    interviewer_employee_id: UUID
    panel_json: dict | None
    result: str
    status: str
    company_id: UUID
    branch_id: UUID
    version: int


class InterviewFeedbackCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class InterviewFeedbackUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class InterviewFeedbackResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    interview_id: UUID
    interviewer_employee_id: UUID
    overall_score: Decimal | None
    recommendation: str | None
    competency_scores_json: dict | None
    comments: str | None
    submitted_at: datetime | None
    status: str
    company_id: UUID
    version: int


class OfferCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    application_id: UUID
    candidate_id: UUID
    job_requisition_id: UUID
    department_id: UUID
    designation_id: UUID | None = None
    offered_ctc: Decimal | None = None
    offered_gross: Decimal | None = None
    currency_code: str = "INR"
    joining_date: date
    offer_valid_until: date | None = None
    employment_type: str = "permanent"
    salary_structure_id: UUID | None = None
    offer_letter_uri: str | None = None
    status: str | None = "draft"


class OfferUpdate(BaseModel):
    offered_ctc: Decimal | None = None
    offered_gross: Decimal | None = None
    joining_date: date | None = None
    offer_valid_until: date | None = None
    offer_letter_uri: str | None = None
    status: str | None = None
    version: int | None = None


class OfferResponse(OrmModel):
    id: UUID
    document_number: str
    application_id: UUID
    candidate_id: UUID
    job_requisition_id: UUID
    department_id: UUID
    designation_id: UUID | None
    offered_ctc: Decimal | None
    offered_gross: Decimal | None
    currency_code: str
    joining_date: date
    offer_valid_until: date | None
    employment_type: str
    salary_structure_id: UUID | None
    offer_letter_uri: str | None
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int


class OfferApprovalCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class OfferApprovalUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class OfferApprovalResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    offer_id: UUID
    approver_employee_id: UUID
    approval_level: int
    decision: str
    decided_at: datetime | None
    comments: str | None
    status: str
    company_id: UUID
    version: int


class BackgroundVerificationCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    status: str | None = None


class BackgroundVerificationUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class BackgroundVerificationResponse(OrmModel):
    id: UUID
    document_number: str
    candidate_id: UUID
    offer_id: UUID | None
    application_id: UUID | None
    vendor_name: str | None
    verification_scope_json: dict | None
    initiated_at: datetime | None
    completed_at: datetime | None
    result: str
    report_uri: str | None
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int


class ReferenceCheckCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class ReferenceCheckUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class ReferenceCheckResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    candidate_id: UUID
    application_id: UUID | None
    reference_name: str
    reference_org: str | None
    reference_email: str | None
    reference_phone: str | None
    relationship: str
    feedback_summary: str | None
    rating: Decimal | None
    checked_at: datetime | None
    checked_by_employee_id: UUID | None
    status: str
    company_id: UUID
    version: int


class TalentPoolCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class TalentPoolUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class TalentPoolResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    pool_code: str
    pool_name: str
    candidate_id: UUID
    skill_tags_json: dict | None
    availability: str
    added_at: datetime
    status: str
    company_id: UUID
    version: int


class CandidateNoteCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class CandidateNoteUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class CandidateNoteResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    candidate_id: UUID
    application_id: UUID | None
    author_user_id: UUID
    note_type: str
    note_text: str
    is_private: bool
    status: str
    company_id: UUID
    version: int


class OnboardingCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    status: str | None = None


class OnboardingUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class OnboardingResponse(OrmModel):
    id: UUID
    document_number: str
    offer_id: UUID
    candidate_id: UUID
    application_id: UUID
    job_requisition_id: UUID
    department_id: UUID
    designation_id: UUID | None
    planned_joining_date: date | None
    actual_joining_date: date | None
    employee_id: UUID | None
    hr_employment_request_id: UUID | None
    payroll_handoff_status: str
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int


class OnboardingTaskCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class OnboardingTaskUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class OnboardingTaskResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    onboarding_id: UUID
    task_code: str
    task_name: str
    sequence_no: int
    is_mandatory: bool
    due_date: date | None
    completed_at: datetime | None
    assignee_employee_id: UUID | None
    completion_notes: str | None
    status: str
    company_id: UUID
    version: int


class RecruitmentReportCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None


class RecruitmentReportUpdate(BaseModel):
    status: str | None = None
    version: int | None = None


class RecruitmentReportResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    report_code: str
    report_type: str
    period_start: date
    period_end: date
    department_id: UUID | None
    job_requisition_id: UUID | None
    metrics_json: dict | None
    generated_at: datetime
    status: str
    company_id: UUID
    version: int


class OnboardingCompleteRequest(BaseModel):
    designation: str
    management_group_id: UUID | None = None


class JobFormLookupOption(BaseModel):
    id: UUID
    name: str
    company_id: UUID | None = None
    branch_id: UUID | None = None


class JobFormLookupsResponse(BaseModel):
    departments: list[JobFormLookupOption]
    designations: list[JobFormLookupOption]
