"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Plus } from "lucide-react";

import { CrmErrorBanner, CrmListPanel, CrmPage } from "@/components/crm/crm-ui";
import { CrmListToolbar } from "@/components/crm/sales/crm-list-toolbar";
import { sortRows, useTableSort } from "@/components/crm/sales/crm-table-sort";
import {
  MeetingsDataTable,
  type MeetingSortKey,
} from "@/components/crm/sales/meetings-data-table";
import { MeetingFormDialog } from "@/components/crm/sales/meeting-form-dialog";
import {
  meetingOutcomeLabel,
  meetingRelatedToLabel,
  meetingTypeLabel,
} from "@/lib/crm/meetings-display";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ApiClientError } from "@/services/api-client";
import {
  getCompany,
  listCompanies,
  listCrmMemberOptions,
  listMeetings,
  listOems,
  type Company,
  type CrmMeeting,
  type Oem,
  type Option,
} from "@/services/sales-crm-service";

export function MeetingsListPage({
  companyAccountId,
  embedded,
}: {
  companyAccountId?: string;
  embedded?: boolean;
} = {}) {
  const [rows, setRows] = useState<CrmMeeting[]>([]);
  const [employees, setEmployees] = useState<Option[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [oems, setOems] = useState<Oem[]>([]);
  const [companyAccount, setCompanyAccount] = useState<Company | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const { sortBy, sortDir, onSort } = useTableSort<MeetingSortKey>("when", "desc");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [meetings, employeeOptions, companyRows, oemRows, company] = await Promise.all([
        listMeetings(companyAccountId),
        listCrmMemberOptions().catch(() => [] as Option[]),
        listCompanies().catch(() => [] as Company[]),
        listOems({ activeOnly: true }).catch(() => [] as Oem[]),
        companyAccountId
          ? getCompany(companyAccountId).catch(() => null)
          : Promise.resolve(null),
      ]);
      setRows(meetings);
      setEmployees(employeeOptions);
      setCompanies(companyRows);
      setOems(oemRows);
      setCompanyAccount(company);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load meetings");
    } finally {
      setLoading(false);
    }
  }, [companyAccountId]);

  useEffect(() => {
    void load();
  }, [load]);

  const hostName = useCallback(
    (id: string) => employees.find((employee) => employee.id === id)?.label ?? id.slice(0, 8),
    [employees],
  );

  const partyName = useCallback(
    (row: CrmMeeting) => {
      if (row.oem_id) {
        return oems.find((oem) => oem.id === row.oem_id)?.oem_name ?? "OEM";
      }
      if (row.company_account_id) {
        return (
          companies.find((c) => c.id === row.company_account_id)?.customer_name ??
          "Customer"
        );
      }
      return meetingRelatedToLabel(row.related_to);
    },
    [companies, oems],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const party = partyName(row).toLowerCase();
      return (
        row.title.toLowerCase().includes(q) ||
        row.meeting_code.toLowerCase().includes(q) ||
        (row.location ?? "").toLowerCase().includes(q) ||
        (row.notes ?? "").toLowerCase().includes(q) ||
        (row.participants_text ?? "").toLowerCase().includes(q) ||
        party.includes(q) ||
        meetingTypeLabel(row.meeting_mode).toLowerCase().includes(q) ||
        meetingRelatedToLabel(row.related_to).toLowerCase().includes(q) ||
        meetingOutcomeLabel(row.outcome).toLowerCase().includes(q)
      );
    });
  }, [rows, query, partyName]);

  const sorted = useMemo(
    () =>
      sortRows(filtered, sortBy, sortDir, {
        title: (r) => r.title,
        when: (r) => `${r.meeting_date} ${r.start_time ?? ""}`,
        party: (r) => partyName(r),
        meeting_type: (r) => meetingTypeLabel(r.meeting_mode),
        outcome: (r) => meetingOutcomeLabel(r.outcome),
        host: (r) => hostName(r.organizer_employee_id),
        status: (r) => r.status,
      }),
    [filtered, sortBy, sortDir, hostName, partyName],
  );

  const actions = (
    <Button
      type="button"
      size="sm"
      className="cursor-pointer"
      onClick={() => setDialogOpen(true)}
    >
      <Plus className="size-3.5" /> New Meeting
    </Button>
  );

  return (
    <CrmPage>
      {!embedded ? (
        <PageHeader
          title="Meetings"
          description="All your CRM meetings — create for a customer or OEM without opening a company first."
          actions={actions}
        />
      ) : null}

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <CrmListPanel>
        <CrmListToolbar
          title="Meetings"
          icon={CalendarDays}
          count={sorted.length}
          actions={embedded ? actions : null}
          search={{
            value: query,
            onChange: setQuery,
            placeholder: "Search meetings, customer, OEM, agenda…",
          }}
        />

        <MeetingsDataTable
          rows={sorted}
          hostName={hostName}
          partyName={partyName}
          loading={loading}
          sortable={{ sortBy, sortDir, onSort }}
          emptyMessage="No meetings yet. Create one here for any customer or OEM."
        />
      </CrmListPanel>

      <MeetingFormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSaved={() => void load()}
        companyAccount={companyAccount}
        defaultBranchId={companyAccount?.branch_id}
      />
    </CrmPage>
  );
}
