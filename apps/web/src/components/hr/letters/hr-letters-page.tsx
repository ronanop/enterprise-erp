"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, FilePenLine, Loader2, Pencil, Plus, Search, X } from "lucide-react";

import { HrLetterTemplateDrawer } from "@/components/hr/letters/hr-letter-template-drawer";
import { HrEmptyState, HrUnderlineTabs } from "@/components/hr/hr-primitives";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { EmsSkeleton } from "@/components/hr/workforce/ems-primitives";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isAuthenticated } from "@/lib/auth";
import { composeHrLetterPdf } from "@/lib/hr/compose-hr-letter-pdf";
import { stripHrLetterHtml } from "@/lib/hr/compose-hr-letter-rich-pdf";
import {
  applyHrLetterMergeFields,
  HR_LETTER_KIND_LABELS,
  HR_LETTER_MERGE_FIELDS,
  pathHrLetterMergeValues,
  type HrLetterMergeValues,
} from "@/lib/hr/hr-letter-merge";
import { downloadDataUrl } from "@/lib/hr/merge-hr-letter-docx";
import { stampHrLetterPdf } from "@/lib/hr/stamp-hr-letter-pdf";
import { cn } from "@/lib/utils";
import { loadEmployeeDirectory } from "@/services/employee-management-service";
import {
  ensureHrLetterTemplatesLoaded,
  listHrLetterTemplates,
  saveHrLetterTemplate,
} from "@/services/hr-letter-templates-service";
import type { EmployeeRecord } from "@/types/employee-management";
import { HR_LETTER_CUSTOM_FIELD_ID, type HrLetterTemplate } from "@/types/hr-letters";

function formatDateIn(iso: string): string {
  if (!iso) return "";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function todayIn(): string {
  return new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function employeeDisplayName(row: EmployeeRecord): string {
  return (row.displayName || "").trim() || row.employeeCode || "Employee";
}

function mergeValuesFromEmployee(row: EmployeeRecord): HrLetterMergeValues {
  const company = row.companyName || "Cache Digitech Pvt. Ltd.";
  return {
    employee_name: employeeDisplayName(row),
    employee_code: row.employeeCode || "",
    designation: row.designationName || row.extension?.employment?.designationName || "",
    new_designation: row.designationName || row.extension?.employment?.designationName || "",
    department: row.departmentName || row.extension?.employment?.departmentName || "",
    location: row.locationName || row.extension?.employment?.location || "New Delhi",
    company_name: company,
    company_address: "CRC2 Building, Ground floor, 337 Sultanpur, New Delhi-110030",
    doc_date: todayIn(),
    today_date: todayIn(),
    joining_date: formatDateIn(row.joiningDate || row.extension?.employment?.joiningDate || ""),
    last_working_date: todayIn(),
    interview_date: todayIn(),
    ctc: "",
    salary_words: "",
    increment_amount: "",
    revised_ctc: "",
    increment_percent: "",
    appraisal_period: "2025 to 2026",
    effective_date: "",
    stipend: "",
    internship_position: row.designationName || "IT Trainee",
    internship_duration: "",
    hr_signatory: "Shweta Gaba",
    hr_title: "HR Head",
  };
}

export function HrLettersPage() {
  const [tab, setTab] = useState<"generate" | "templates">("generate");
  const [loading, setLoading] = useState(true);
  const [templates, setTemplates] = useState<HrLetterTemplate[]>([]);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [empQuery, setEmpQuery] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [overrides, setOverrides] = useState<HrLetterMergeValues>({});
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<HrLetterTemplate | null>(null);

  const refreshTemplates = useCallback(async () => {
    await ensureHrLetterTemplatesLoaded();
    const rows = listHrLetterTemplates();
    setTemplates(rows);
    setTemplateId((prev) => prev || rows[0]?.id || "");
  }, []);

  useEffect(() => {
    if (!isAuthenticated()) {
      setLoading(false);
      return;
    }
    void (async () => {
      setLoading(true);
      try {
        await refreshTemplates();
        const dir = await loadEmployeeDirectory();
        setEmployees(dir.records ?? []);
      } catch {
        toast("Couldn't load letters data. Refresh the page.", "error");
      } finally {
        setLoading(false);
      }
    })();
  }, [refreshTemplates]);

  const selectedEmployee = useMemo(
    () => employees.find((e) => e.id === employeeId) || null,
    [employees, employeeId],
  );

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === templateId) || null,
    [templates, templateId],
  );

  const filteredEmployees = useMemo(() => {
    const q = empQuery.trim().toLowerCase();
    if (!q) return employees.slice(0, 80);
    return employees
      .filter((e) => {
        const hay = `${employeeDisplayName(e)} ${e.employeeCode} ${e.designationName || ""}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 80);
  }, [employees, empQuery]);

  useEffect(() => {
    if (!selectedEmployee) {
      setOverrides({});
      return;
    }
    setOverrides(mergeValuesFromEmployee(selectedEmployee));
  }, [selectedEmployee]);

  const stampValues = useMemo(() => {
    if (selectedEmployee) return overrides;
    // No employee yet — show field paths on markers
    return pathHrLetterMergeValues();
  }, [selectedEmployee, overrides]);

  // Live PDF preview (same path as download) — PDF stamp mode or typed-text compose
  useEffect(() => {
    if (!selectedTemplate) {
      setPreviewUrl(null);
      return;
    }
    const mode = selectedTemplate.sourceMode === "text" ? "text" : "pdf";
    if (mode === "pdf" && !selectedTemplate.pdfDataUrl?.startsWith("data:")) {
      setPreviewUrl(null);
      return;
    }
    if (mode === "text" && !stripHrLetterHtml(selectedTemplate.bodyContent || "")) {
      setPreviewUrl(null);
      return;
    }
    let cancelled = false;
    setPreviewBusy(true);
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          let url: string;
          if (mode === "text") {
            const merged = applyHrLetterMergeFields(
              selectedTemplate.bodyContent,
              stampValues,
              { blankMissing: true },
            );
            url = await composeHrLetterPdf({
              body: merged,
              companyName: stampValues.company_name,
              companyAddress: stampValues.company_address,
            });
          } else {
            url = await stampHrLetterPdf({
              pdfDataUrl: selectedTemplate.pdfDataUrl,
              fields: selectedTemplate.pdfFields || [],
              values: stampValues,
            });
          }
          if (!cancelled) setPreviewUrl(url);
        } catch {
          if (!cancelled) {
            setPreviewUrl(
              mode === "pdf" && selectedTemplate.pdfDataUrl.startsWith("data:")
                ? selectedTemplate.pdfDataUrl
                : null,
            );
          }
        } finally {
          if (!cancelled) setPreviewBusy(false);
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [selectedTemplate, stampValues]);

  const usedFieldIds = useMemo(() => {
    if (!selectedTemplate) return [];
    if (selectedTemplate.sourceMode === "text") {
      const body = selectedTemplate.bodyContent || "";
      return HR_LETTER_MERGE_FIELDS.filter((f) => body.includes(f.token));
    }
    const ids = new Set(
      (selectedTemplate.pdfFields || [])
        .map((f) => f.fieldId)
        .filter((id) => id !== HR_LETTER_CUSTOM_FIELD_ID),
    );
    return HR_LETTER_MERGE_FIELDS.filter((f) => ids.has(f.id));
  }, [selectedTemplate]);

  async function onDownloadPdf() {
    if (!selectedEmployee) {
      toast("Select an employee first.", "error");
      return;
    }
    if (!selectedTemplate) {
      toast("Pick a letter template.", "error");
      return;
    }
    const mode = selectedTemplate.sourceMode === "text" ? "text" : "pdf";
    if (mode === "pdf" && !selectedTemplate.pdfDataUrl?.startsWith("data:")) {
      toast("This template has no PDF. Open Templates → Edit and upload a letter PDF.", "error");
      return;
    }
    if (mode === "text" && !stripHrLetterHtml(selectedTemplate.bodyContent || "")) {
      toast("This text template is empty. Edit it and enter letter text.", "error");
      return;
    }
    setBusy(true);
    try {
      const baseName = `${selectedTemplate.name.replace(/\s+/g, "_")}_${selectedEmployee.employeeCode || "employee"}`;
      let pdfUrl: string;
      if (mode === "text") {
        const merged = applyHrLetterMergeFields(selectedTemplate.bodyContent, overrides, {
          blankMissing: true,
        });
        pdfUrl = await composeHrLetterPdf({
          body: merged,
          companyName: overrides.company_name,
          companyAddress: overrides.company_address,
        });
      } else {
        pdfUrl = await stampHrLetterPdf({
          pdfDataUrl: selectedTemplate.pdfDataUrl,
          fields: selectedTemplate.pdfFields || [],
          values: overrides,
        });
      }
      downloadDataUrl(pdfUrl, `${baseName}.pdf`);
      toast(mode === "pdf" ? "PDF downloaded — same format as uploaded letter" : "PDF downloaded");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't download PDF.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-6">
      <SetupToastHost />
      <PageHeader
        title="HR Letters"
        description="Upload a letter PDF and place fields, or type the letter text yourself. Includes today's date token. Download is always PDF."
        actions={
          tab === "templates" ? (
            <Button
              type="button"
              size="sm"
              className="h-8 cursor-pointer gap-1.5"
              onClick={() => {
                setEditing(null);
                setDrawerOpen(true);
              }}
            >
              <Plus className="size-3.5" />
              New template
            </Button>
          ) : null
        }
      />

      <HrUnderlineTabs
        tabs={[
          { id: "generate", label: "Generate letter", icon: FilePenLine },
          { id: "templates", label: "Templates", icon: Pencil },
        ]}
        value={tab}
        onChange={(id) => setTab(id as "generate" | "templates")}
      />

      {loading ? (
        <EmsSkeleton rows={8} cards={2} />
      ) : tab === "templates" ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          {templates.length === 0 ? (
            <HrEmptyState
              title="No templates yet"
              description="Upload a letter PDF and place fields like employee.name on it."
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Letter</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Fields</th>
                  <th className="px-3 py-2 font-medium">Updated</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {templates.map((row) => (
                  <tr key={row.id} className="border-b border-border/70">
                    <td className="px-3 py-2.5">
                      <p className="font-medium">{row.name}</p>
                      {row.description ? (
                        <p className="text-[11px] text-muted-foreground">{row.description}</p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground">
                      {HR_LETTER_KIND_LABELS[row.kind]}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground">
                      {row.sourceMode === "text"
                        ? "Typed text"
                        : row.pdfDataUrl
                          ? row.pdfFileName || "Uploaded PDF"
                          : "Upload PDF"}
                    </td>
                    <td className="px-3 py-2.5 text-xs tabular-nums text-muted-foreground">
                      {row.sourceMode === "text"
                        ? HR_LETTER_MERGE_FIELDS.filter((f) =>
                            (row.bodyContent || "").includes(f.token),
                          ).length
                        : (row.pdfFields || []).length}
                    </td>
                    <td className="px-3 py-2.5 text-xs tabular-nums text-muted-foreground">
                      {row.updatedAt.slice(0, 10)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 cursor-pointer"
                        onClick={() => {
                          setEditing(row);
                          setDrawerOpen(true);
                        }}
                      >
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <div className="space-y-3 rounded-xl border border-border bg-card p-3 shadow-sm">
            <div>
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Employee
              </p>
              <div className="relative mb-2">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={empQuery}
                  onChange={(e) => setEmpQuery(e.target.value)}
                  placeholder="Search name or Emp ID…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              {selectedEmployee ? (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-2 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-medium">
                      {employeeDisplayName(selectedEmployee)}
                    </p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {selectedEmployee.employeeCode} · {selectedEmployee.designationName || "—"}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                    aria-label="Clear employee"
                    onClick={() => {
                      setEmployeeId("");
                      setEmpQuery("");
                    }}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ) : null}
              <div className="erp-scroll max-h-40 overflow-auto rounded-md border border-border">
                {filteredEmployees.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-muted-foreground">No employees match.</p>
                ) : (
                  filteredEmployees.map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      className={cn(
                        "flex w-full cursor-pointer flex-col items-start border-b border-border/60 px-2.5 py-1.5 text-left transition-colors duration-150",
                        e.id === employeeId ? "bg-primary/10" : "hover:bg-muted/50",
                      )}
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        setEmployeeId(e.id);
                        setEmpQuery("");
                      }}
                    >
                      <span className="text-[12px] font-medium">{employeeDisplayName(e)}</span>
                      <span className="text-[10px] text-muted-foreground">
                        {e.employeeCode} · {e.designationName || "—"}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div>
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Letter template
              </p>
              <select
                className="h-8 w-full cursor-pointer rounded-md border border-border bg-background px-2 text-xs"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {!t.pdfDataUrl ? " (upload PDF)" : ""}
                  </option>
                ))}
              </select>
            </div>

            {selectedTemplate?.sourceMode === "text" ? (
              usedFieldIds.length > 0 ? (
                <div className="rounded-md border border-border/70 bg-muted/20 p-2">
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Tokens in text
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {usedFieldIds.map((f) => (
                      <span
                        key={f.id}
                        className="rounded-md border border-amber-400/70 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
                      >
                        {f.dataPath}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-amber-700">
                  Text template — add tokens like [Today Date] in Templates → Edit.
                </p>
              )
            ) : selectedTemplate?.pdfFields?.length ? (
              <div className="rounded-md border border-border/70 bg-muted/20 p-2">
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Fields on this PDF
                </p>
                <div className="flex flex-wrap gap-1">
                  {selectedTemplate.pdfFields.map((f) => {
                    const meta = HR_LETTER_MERGE_FIELDS.find((m) => m.id === f.fieldId);
                    const label =
                      f.fieldId === HR_LETTER_CUSTOM_FIELD_ID
                        ? (f.customText || "custom text").slice(0, 28)
                        : meta?.dataPath || f.fieldId;
                    return (
                      <span
                        key={f.id}
                        className="rounded-md border border-amber-400/70 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
                      >
                        {label}
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : selectedTemplate?.pdfDataUrl ? (
              <p className="text-[11px] text-amber-700">
                No fields placed yet. Edit the template and click tokens onto the PDF.
              </p>
            ) : (
              <p className="text-[11px] text-amber-700">
                Upload a letter PDF or enter text in Templates → Edit.
              </p>
            )}

            {selectedEmployee && usedFieldIds.length > 0 ? (
              <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Values for download
                </p>
                {usedFieldIds.map((f) => (
                  <label key={f.id} className="block space-y-0.5">
                    <span className="text-[10px] text-muted-foreground">
                      {f.label} ({f.dataPath})
                    </span>
                    <Input
                      className="h-7 text-xs"
                      value={overrides[f.id] || ""}
                      onChange={(e) =>
                        setOverrides((prev) => ({ ...prev, [f.id]: e.target.value }))
                      }
                    />
                  </label>
                ))}
              </div>
            ) : null}

            <Button
              type="button"
              size="sm"
              className="h-8 w-full cursor-pointer gap-1.5"
              disabled={
                busy ||
                !selectedEmployee ||
                !(
                  (selectedTemplate?.sourceMode === "text" &&
                    !!stripHrLetterHtml(selectedTemplate.bodyContent || "")) ||
                  selectedTemplate?.pdfDataUrl
                )
              }
              onClick={() => void onDownloadPdf()}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
              Download PDF
            </Button>
          </div>

          <div className="flex min-h-[32rem] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <div className="flex items-center justify-between border-b border-border/70 px-3 py-2">
              <p className="text-xs font-semibold">PDF preview (exact letter format)</p>
              {previewBusy ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
            </div>
            {previewUrl ? (
              <iframe title="Letter PDF" src={previewUrl} className="min-h-0 flex-1 w-full bg-white" />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                <FilePenLine className="size-8 text-muted-foreground/40" />
                <p className="text-sm font-medium">Select a template with an uploaded PDF</p>
                <p className="max-w-sm text-xs text-muted-foreground">
                  Preview and download use the same stamped PDF — layout never changes.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      <HrLetterTemplateDrawer
        open={drawerOpen}
        initial={editing}
        onClose={() => {
          setDrawerOpen(false);
          setEditing(null);
        }}
        onSave={async (input) => {
          await saveHrLetterTemplate(input);
          await refreshTemplates();
          toast("Template saved");
        }}
      />
    </div>
  );
}
