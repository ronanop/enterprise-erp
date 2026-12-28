import { CrmAdminOnly } from "@/components/crm/crm-admin-only";
import { RecycleBinViewPage } from "@/components/shared/recycle-bin-view-page";

interface PageProps {
  params: Promise<{ entity_type: string; row_id: string }>;
}

export default async function CrmRecycleBinViewRoute({ params }: PageProps) {
  const { entity_type, row_id } = await params;
  return (
    <CrmAdminOnly>
      <RecycleBinViewPage module="crm" entityType={entity_type} rowId={row_id} />
    </CrmAdminOnly>
  );
}
