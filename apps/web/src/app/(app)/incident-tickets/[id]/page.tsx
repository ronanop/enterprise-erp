import { IncidentTicketDetailPage } from "@/components/incident-tickets/incident-ticket-detail-page";

type PageProps = {
  params: Promise<{ id: string }>;
};

export default async function Page({ params }: PageProps) {
  const { id } = await params;
  return <IncidentTicketDetailPage ticketId={id} />;
}
