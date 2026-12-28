import { SiteIutFormPage } from "@/components/projects/site-iut-form-page";
import { SiteStageFormGate } from "@/components/projects/site-stage-form-gate";

interface PageProps {
  params: Promise<{ row_id: string }>;
  searchParams: Promise<{ mode?: string }>;
}

export default async function ProjectIutRoute({ params, searchParams }: PageProps) {
  const { row_id: projectId } = await params;
  const { mode } = await searchParams;
  const cancelMode = mode === "cancel";
  return (
    <SiteStageFormGate projectId={projectId} stage="iut" cancelMode={cancelMode}>
      <SiteIutFormPage projectId={projectId} cancelMode={cancelMode} />
    </SiteStageFormGate>
  );
}
