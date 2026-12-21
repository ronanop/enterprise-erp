"""CRM ORM models."""

from modules.crm.models.approval_step_owner import CrmApprovalStepOwner
from modules.crm.models.approval_task import CrmApprovalTask
from modules.crm.models.attachment import CrmAttachment
from modules.crm.models.call_log import CrmCallLog
from modules.crm.models.campaign import CrmCampaign
from modules.crm.models.campaign_member import CrmCampaignMember
from modules.crm.models.company import CrmCompany
from modules.crm.models.company_access import CrmCompanyAccess, CrmCompanyAccessRequest
from modules.crm.models.company_gst import CrmCompanyGst
from modules.crm.models.contact import CrmContact
from modules.crm.models.customer_expense import CrmCustomerExpense
from modules.crm.models.customer_feedback import CrmCustomerFeedback
from modules.crm.models.customer_satisfaction import CrmCustomerSatisfaction
from modules.crm.models.email_log import CrmEmailLog
from modules.crm.models.followup import CrmFollowup
from modules.crm.models.interaction import CrmInteraction
from modules.crm.models.kyc_record import CrmKycRecord
from modules.crm.models.lead import CrmLead
from modules.crm.models.lead_activity import CrmLeadActivity
from modules.crm.models.lead_assignment import CrmLeadAssignment
from modules.crm.models.lead_source import CrmLeadSource
from modules.crm.models.meeting import CrmMeeting
from modules.crm.models.oem import CrmOem
from modules.crm.models.selling_entity import CrmSellingEntity
from modules.crm.models.opportunity import CrmOpportunity
from modules.crm.models.opportunity_stage import CrmOpportunityStage
from modules.crm.models.ovf import (
    CrmOvf,
    CrmOvfCustomerPo,
    CrmOvfExpense,
    CrmOvfLine,
    CrmOvfPayment,
)
from modules.crm.models.pipeline import CrmPipeline
from modules.crm.models.product import CrmProduct
from modules.crm.models.quote import CrmQuote, CrmQuoteLine, CrmQuoteRevisionSnapshot
from modules.crm.models.saved_report import CrmSavedReport
from modules.crm.models.sales_target import CrmSalesTarget
from modules.crm.models.state_history import CrmStateHistory
from modules.crm.models.task import CrmTask
from modules.crm.models.team_group import CrmTeamGroup, CrmTeamGroupMember
from modules.crm.models.tenant_settings import CrmTenantSettings
from modules.crm.models.visit_log import CrmVisitLog

__all__ = [
    "CrmApprovalStepOwner",
    "CrmApprovalTask",
    "CrmAttachment",
    "CrmCallLog",
    "CrmCampaign",
    "CrmCampaignMember",
    "CrmCompany",
    "CrmCompanyAccess",
    "CrmCompanyAccessRequest",
    "CrmCompanyGst",
    "CrmContact",
    "CrmCustomerExpense",
    "CrmCustomerFeedback",
    "CrmCustomerSatisfaction",
    "CrmEmailLog",
    "CrmFollowup",
    "CrmInteraction",
    "CrmKycRecord",
    "CrmLead",
    "CrmLeadActivity",
    "CrmLeadAssignment",
    "CrmLeadSource",
    "CrmMeeting",
    "CrmOem",
    "CrmSellingEntity",
    "CrmOpportunity",
    "CrmOpportunityStage",
    "CrmOvf",
    "CrmOvfCustomerPo",
    "CrmOvfExpense",
    "CrmOvfLine",
    "CrmOvfPayment",
    "CrmPipeline",
    "CrmProduct",
    "CrmQuote",
    "CrmQuoteLine",
    "CrmQuoteRevisionSnapshot",
    "CrmSavedReport",
    "CrmSalesTarget",
    "CrmStateHistory",
    "CrmTask",
    "CrmTeamGroup",
    "CrmTeamGroupMember",
    "CrmTenantSettings",
    "CrmVisitLog",
]
