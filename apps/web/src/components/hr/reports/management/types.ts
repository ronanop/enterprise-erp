export type ManagementReportFilters = {
  dateFrom: string;
  dateTo: string;
  month: string;
  financialYear: string;
  entityId: string;
  branchId: string;
  locationId: string;
  departmentId: string;
  employeeId: string;
  /** all | office | client */
  employeeType: "all" | "office" | "client";
  employmentStatus: string;
};

export type FilterOption = { id: string; label: string };

export type ManagementFilterOptions = {
  entities: FilterOption[];
  branches: FilterOption[];
  locations: FilterOption[];
  departments: FilterOption[];
  employees: FilterOption[];
  employmentStatuses: FilterOption[];
};

export type NamedMetric = { label: string; value: number };

export type KpiItem = {
  key: string;
  label: string;
  value: string | number;
  hint?: string;
  /** Lucide icon component — rendered in the KPI hero tile. */
  icon?: import("lucide-react").LucideIcon;
};

function monthStartIso(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

function todayIso(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function currentMonth(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Indian FY April–March label e.g. 2025-26 */
export function financialYearOf(isoDate: string): string {
  const [y, m] = isoDate.split("-").map(Number);
  if (!y || !m) return "";
  return m >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`;
}

export function defaultManagementFilters(): ManagementReportFilters {
  const dateFrom = monthStartIso();
  const dateTo = todayIso();
  return {
    dateFrom,
    dateTo,
    month: currentMonth(),
    financialYear: financialYearOf(dateTo),
    entityId: "",
    branchId: "",
    locationId: "",
    departmentId: "",
    employeeId: "",
    employeeType: "office",
    employmentStatus: "all",
  };
}

export function emptyFilterOptions(): ManagementFilterOptions {
  return {
    entities: [],
    branches: [],
    locations: [],
    departments: [],
    employees: [],
    employmentStatuses: [
      { id: "all", label: "All statuses" },
      { id: "active", label: "Active" },
      { id: "inactive", label: "Inactive" },
      { id: "on_notice", label: "On notice" },
      { id: "exited", label: "Exited" },
    ],
  };
}
