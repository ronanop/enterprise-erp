import { notFound } from "next/navigation";

import { CompanyListPage } from "@/components/crm/sales/company-list-page";
import { ContactsListPage } from "@/components/crm/sales/contacts-list-page";
import { DocumentRegistryListPage } from "@/components/crm/sales/document-registry-list-page";
import { FollowupsListPage } from "@/components/crm/sales/followups-list-page";
import { KycAccountMappingPage } from "@/components/crm/sales/kyc-account-mapping-page";
import { LeadDirectoryListPage } from "@/components/crm/sales/lead-directory-list-page";
import { LeadListPage } from "@/components/crm/sales/lead-list-page";
import { MeetingsListPage } from "@/components/crm/sales/meetings-list-page";
import { MyJobsPage } from "@/components/crm/sales/my-jobs-page";
import { OpportunityListPage } from "@/components/crm/sales/opportunity-list-page";
import { OvfListPage } from "@/components/crm/sales/ovf-list-page";
import { ProductsListPage } from "@/components/crm/sales/products-list-page";
import { QuoteListPage } from "@/components/crm/sales/quote-list-page";
import { ReportsListPage } from "@/components/crm/sales/reports-list-page";
import { CrmAdminOnly } from "@/components/crm/crm-admin-only";
import { SalesPerformancePage } from "@/components/crm/sales/sales-performance-page";
import { SalesTargetsPage } from "@/components/crm/sales/sales-targets-page";
import { OwnerDashboardPage } from "@/components/crm/sales/owner-dashboard-page";
import { OemSettingsPage } from "@/components/crm/sales/oem-settings-page";
import { InventoryAgingPage } from "@/components/procurement/inventory-aging-page";
import { ProcurementInventoryListPage } from "@/components/procurement/procurement-inventory-list-page";
import { RecycleBinPage } from "@/components/shared/recycle-bin-page";
import { ResourceListView } from "@/components/module/resource-list-view";
import { getModule, getResource } from "@/config/modules";

interface PageProps {
  params: Promise<{ resource: string }>;
}

export default async function CrmResourcePage({ params }: PageProps) {
  const { resource: resourceKey } = await params;

  switch (resourceKey) {
    case "my-jobs":
      // CRM-native My Jobs (SOW/BOQ attach, PO approve, etc.). Platform
      // cross-module inbox remains at /my-jobs.
      return <MyJobsPage />;
    case "job-workspace":
      // Deep CRM workflows (freight, BOQ/SOW attach, supporting items).
      return <MyJobsPage />;
    case "reports":
      return <ReportsListPage />;
    case "companies":
      return <CompanyListPage />;
    case "leads":
      return <LeadListPage />;
    case "opportunities":
      return <OpportunityListPage />;
    case "oem-quotes":
      return <DocumentRegistryListPage category="oem_quote" />;
    case "quotes":
      return <QuoteListPage />;
    case "purchase-orders":
      return <DocumentRegistryListPage category="customer_po" />;
    case "ovf":
      return <OvfListPage />;
    case "sales-performance":
      return (
        <CrmAdminOnly>
          <SalesPerformancePage />
        </CrmAdminOnly>
      );
    case "sales-targets":
      return (
        <CrmAdminOnly>
          <SalesTargetsPage />
        </CrmAdminOnly>
      );
    case "owner-dashboard":
      return (
        <CrmAdminOnly>
          <OwnerDashboardPage />
        </CrmAdminOnly>
      );
    case "oem-settings":
      return (
        <CrmAdminOnly>
          <OemSettingsPage />
        </CrmAdminOnly>
      );
    case "recycle-bin":
      return (
        <CrmAdminOnly>
          <RecycleBinPage module="crm" />
        </CrmAdminOnly>
      );
    case "inventory":
      // CRM workspace link — view stock only (no Add stock / Import / Delivery challan).
      return <ProcurementInventoryListPage readOnly />;
    case "inventory-aging":
    case "stock-aging":
      return (
        <CrmAdminOnly>
          <InventoryAgingPage />
        </CrmAdminOnly>
      );
    case "contacts":
      return <ContactsListPage />;
    case "products":
      return <ProductsListPage />;
    case "meetings":
      return <MeetingsListPage />;
    case "customer-followups":
    case "followups":
      return <FollowupsListPage />;
    case "kyc-account-mapping":
      return <KycAccountMappingPage />;
    case "oem":
      return <LeadDirectoryListPage kind="oem" />;
    case "distributors":
      return <LeadDirectoryListPage kind="distributor" />;
    case "boq":
      return <DocumentRegistryListPage category="boq" />;
    case "sow":
      return <DocumentRegistryListPage category="sow" />;
    case "entities":
      return <LeadDirectoryListPage kind="entity" />;
    case "end-customers":
      return <LeadDirectoryListPage kind="end_customer" />;
    default:
      break;
  }

  const mod = getModule("crm");
  const resource = getResource("crm", resourceKey);
  if (!mod || !resource) notFound();

  return (
    <ResourceListView
      moduleKey={mod.key}
      moduleTitle={mod.title}
      title={resource.title}
      description=""
      apiPath={resource.apiPath}
    />
  );
}
