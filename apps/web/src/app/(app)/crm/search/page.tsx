import { CrmGlobalSearchPage } from "@/components/crm/sales/crm-global-search-page";

interface PageProps {
  searchParams: Promise<{ q?: string | string[] }>;
}

export default async function CrmSearchRoutePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const raw = params.q;
  const q = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
  return <CrmGlobalSearchPage initialQuery={q} />;
}
