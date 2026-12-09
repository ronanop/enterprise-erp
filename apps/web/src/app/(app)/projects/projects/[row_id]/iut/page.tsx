import { SiteIutFormPage } from "@/components/projects/site-iut-form-page";
import { SiteStageFormGate } from "@/components/projects/site-stage-form-gate";

interface PageProps {
  params: Promise<{ row_id: string }>;
}

export default async function ProjectIutRoute({ params }: PageProps) {
  const { row_id: projectId } = await params;
  return (
    <SiteStageFormGate projectId={projectId} stage="iut">
      <SiteIutFormPage projectId={projectId} />
    </SiteStageFormGate>
  );
}
