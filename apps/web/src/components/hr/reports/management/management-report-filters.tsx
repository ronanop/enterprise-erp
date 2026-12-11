"use client";

import { RotateCcw, Search } from "lucide-react";

import {
  type ManagementFilterOptions,
  type ManagementReportFilters,
  financialYearOf,
} from "@/components/hr/reports/management/types";
import { SetupField, SetupInput, SetupSelect } from "@/components/hr/setup/setup-drawer";
import { Button } from "@/components/ui/button";

type Props = {
  value: ManagementReportFilters;
  options: ManagementFilterOptions;
  onChange: (next: ManagementReportFilters) => void;
  onApply: () => void;
  onReset: () => void;
  applying?: boolean;
  /** Hide month/FY when the report is purely date-range driven */
  showPeriodSelectors?: boolean;
};

export function ManagementReportFiltersBar({
  value,
  options,
  onChange,
  onApply,
  onReset,
  applying,
  showPeriodSelectors = true,
}: Props) {
  const set = <K extends keyof ManagementReportFilters>(
    key: K,
    next: ManagementReportFilters[K],
  ) => onChange({ ...value, [key]: next });

  return (
    <div className="space-y-3 rounded-xl border border-border/70 bg-card p-3 shadow-sm">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
        <SetupField label="From">
          <SetupInput
            type="date"
            value={value.dateFrom}
            onChange={(e) => {
              const dateFrom = e.target.value;
              onChange({
                ...value,
                dateFrom,
                financialYear: financialYearOf(dateFrom || value.dateTo),
              });
            }}
          />
        </SetupField>
        <SetupField label="To">
          <SetupInput
            type="date"
            value={value.dateTo}
            onChange={(e) => set("dateTo", e.target.value)}
          />
        </SetupField>
        {showPeriodSelectors ? (
          <>
            <SetupField label="Month">
              <SetupInput
                type="month"
                value={value.month}
                onChange={(e) => {
                  const month = e.target.value;
                  if (!month) {
                    set("month", month);
                    return;
                  }
                  const [y, m] = month.split("-");
                  const last = new Date(Number(y), Number(m), 0).getDate();
                  onChange({
                    ...value,
                    month,
                    dateFrom: `${month}-01`,
                    dateTo: `${month}-${String(last).padStart(2, "0")}`,
                    financialYear: financialYearOf(`${month}-01`),
                  });
                }}
              />
            </SetupField>
            <SetupField label="Financial year">
              <SetupInput
                value={value.financialYear}
                onChange={(e) => set("financialYear", e.target.value)}
                placeholder="2025-26"
              />
            </SetupField>
          </>
        ) : null}
        <SetupField label="Entity">
          <SetupSelect
            value={value.entityId}
            onChange={(e) => set("entityId", e.target.value)}
          >
            <option value="">All entities</option>
            {options.entities.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        <SetupField label="Branch">
          <SetupSelect
            value={value.branchId}
            onChange={(e) => set("branchId", e.target.value)}
          >
            <option value="">All branches</option>
            {options.branches.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        <SetupField label="Location">
          <SetupSelect
            value={value.locationId}
            onChange={(e) => set("locationId", e.target.value)}
          >
            <option value="">All locations</option>
            {options.locations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        <SetupField label="Department">
          <SetupSelect
            value={value.departmentId}
            onChange={(e) => set("departmentId", e.target.value)}
          >
            <option value="">All departments</option>
            {options.departments.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        <SetupField label="Employee">
          <SetupSelect
            value={value.employeeId}
            onChange={(e) => set("employeeId", e.target.value)}
          >
            <option value="">All employees</option>
            {options.employees.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        <SetupField label="Employee type">
          <SetupSelect
            value={value.employeeType}
            onChange={(e) =>
              set("employeeType", e.target.value as ManagementReportFilters["employeeType"])
            }
          >
            <option value="all">All</option>
            <option value="office">Office</option>
            <option value="client">Client</option>
          </SetupSelect>
        </SetupField>
        <SetupField label="Employment status">
          <SetupSelect
            value={value.employmentStatus}
            onChange={(e) => set("employmentStatus", e.target.value)}
          >
            {options.employmentStatuses.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <Button
          type="button"
          size="sm"
          className="cursor-pointer transition-colors duration-200"
          disabled={applying}
          onClick={onApply}
        >
          <Search className="size-3.5" />
          Apply filters
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="cursor-pointer transition-colors duration-200"
          disabled={applying}
          onClick={onReset}
        >
          <RotateCcw className="size-3.5" />
          Reset
        </Button>
      </div>
    </div>
  );
}
