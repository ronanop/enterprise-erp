import { ProcurementAdminOnly } from "@/components/procurement/procurement-admin-only";
import { RecycleBinViewPage } from "@/components/shared/recycle-bin-view-page";

interface PageProps {
  params: Promise<{ entity_type: string; row_id: string }>;
}

export default async function ProcurementRecycleBinViewRoute({ params }: PageProps) {
  const { entity_type, row_id } = await params;
  return (
    <ProcurementAdminOnly>
      <RecycleBinViewPage module="procurement" entityType={entity_type} rowId={row_id} />
    </ProcurementAdminOnly>
  );
}
