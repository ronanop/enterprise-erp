import { OpportunityEditPage } from "@/components/crm/sales/opportunity-edit-page";

interface PageProps {
  params: Promise<{ row_id: string }>;
}

export default async function CrmOpportunityEditRoute({ params }: PageProps) {
  const { row_id } = await params;
  return <OpportunityEditPage opportunityId={row_id} />;
}
