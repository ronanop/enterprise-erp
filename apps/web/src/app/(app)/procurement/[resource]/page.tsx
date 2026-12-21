import { Suspense } from "react";
import { notFound } from "next/navigation";

import { ResourceListView } from "@/components/module/resource-list-view";
import { CorrespondenceListPage } from "@/components/procurement/correspondence-list-page";
import { DeliveryChallanListPage } from "@/components/procurement/delivery-challan-list-page";
import { DeliveryStatusPage } from "@/components/procurement/delivery-status-page";
import { GrnsListPage } from "@/components/procurement/grns-list-page";
import { InstallationPage } from "@/components/procurement/installation-page";
import { InventoryAgingPage } from "@/components/procurement/inventory-aging-page";
import { OrdersListPage } from "@/components/procurement/orders-list-page";
import { ProcurementAdminOnly } from "@/components/procurement/procurement-admin-only";
import { ProcurementApprovalsPage } from "@/components/procurement/procurement-approvals-page";
import {
  ProcurementAnalyticsPage,
  ProcurementReportsPage,
} from "@/components/procurement/procurement-insight-pages";
import { ProcurementTimelineListPage } from "@/components/procurement/ovf-timeline-page";
import { ScmQueuePage } from "@/components/procurement/scm-queue-page";
import { ProcurementTrackerPage } from "@/components/procurement/procurement-tracker-page";
import { ProcurementInventoryListPage } from "@/components/procurement/procurement-inventory-list-page";
import { ServiceContractsPage } from "@/components/procurement/service-contracts-page";
import { VendorsListPage } from "@/components/procurement/vendors-list-page";
import { RecycleBinPage } from "@/components/shared/recycle-bin-page";
import { getModule, getResource } from "@/config/modules";

interface PageProps {
  params: Promise<{ resource: string }>;
}

export default async function ProcurementResourcePage({ params }: PageProps) {
  const { resource: resourceKey } = await params;
  if (resourceKey === "tracker") {
    return (
      <ProcurementAdminOnly>
        <ProcurementTrackerPage />
      </ProcurementAdminOnly>
    );
  }
  if (resourceKey === "scm") return <ScmQueuePage />;
  // Legacy "Vendors & PO" route - same unified Purchase Orders list.
  if (resourceKey === "vendor-po" || resourceKey === "orders") return <OrdersListPage />;
  if (resourceKey === "grns") return <GrnsListPage />;
  if (resourceKey === "delivery-challan") return <DeliveryChallanListPage />;
  if (resourceKey === "delivery-status") return <DeliveryStatusPage />;
  if (resourceKey === "correspondence") {
    return (
      <ProcurementAdminOnly>
        <CorrespondenceListPage />
      </ProcurementAdminOnly>
    );
  }
  if (resourceKey === "installation") return <InstallationPage />;
  if (resourceKey === "vendors") {
    return (
      <Suspense fallback={null}>
        <VendorsListPage />
      </Suspense>
    );
  }
  if (resourceKey === "inventory") return <ProcurementInventoryListPage />;
  if (resourceKey === "recycle-bin") {
    return (
      <ProcurementAdminOnly>
        <RecycleBinPage module="procurement" />
      </ProcurementAdminOnly>
    );
  }
  if (resourceKey === "inventory-aging") return <InventoryAgingPage />;
  if (resourceKey === "service-contracts") return <ServiceContractsPage />;
  if (resourceKey === "approval" || resourceKey === "approvals") return <ProcurementApprovalsPage />;
  if (resourceKey === "reports") {
    return (
      <ProcurementAdminOnly>
        <ProcurementReportsPage />
      </ProcurementAdminOnly>
    );
  }
  if (resourceKey === "analytics") {
    return (
      <ProcurementAdminOnly>
        <ProcurementAnalyticsPage />
      </ProcurementAdminOnly>
    );
  }
  if (resourceKey === "timeline") {
    return (
      <ProcurementAdminOnly>
        <ProcurementTimelineListPage />
      </ProcurementAdminOnly>
    );
  }

  const mod = getModule("procurement");
  const resource = getResource("procurement", resourceKey);
  if (!mod || !resource) notFound();

  return (
    <ResourceListView
      moduleKey={mod.key}
      moduleTitle={mod.title}
      title={resource.title}
      description={resource.description}
      apiPath={resource.apiPath}
    />
  );
}
