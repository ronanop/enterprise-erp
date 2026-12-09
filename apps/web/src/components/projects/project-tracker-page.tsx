"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, FileSpreadsheet, RefreshCw } from "lucide-react";

import {
  ProjectsErrorBanner,
  ProjectsListPanel,
  ProjectsPage,
  ProjectsPageHeader,
} from "@/components/projects/projects-ui";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  downloadCheckpointProgressReport,
  listCheckpointReportProgramCodes,
} from "@/services/projects-portal-service";

export function ProjectTrackerPage() {
  const [programCodes, setProgramCodes] = useState<string[]>([]);
  const [programFilter, setProgramFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const codes = await listCheckpointReportProgramCodes().catch(() => [] as string[]);
      setProgramCodes(codes);
      setProgramFilter((prev) => {
        if (prev && codes.some((c) => c.toLowerCase() === prev.toLowerCase())) {
          return prev;
        }
        return codes[0] || "";
      });
    } catch (err) {
      setError(formatApiError(err, "Unable to load project codes"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function onGenerateReport() {
    if (!programFilter.trim()) {
      setError("Select a project code to generate the report.");
      return;
    }
    setExporting(true);
    setError(null);
    try {
      await downloadCheckpointProgressReport(programFilter);
    } catch (err) {
      setError(formatApiError(err, "Unable to generate checkpoint report"));
    } finally {
      setExporting(false);
    }
  }

  return (
    <ProjectsPage>
      <ProjectsPageHeader
        title="Tracker"
        description="Generate checkpoint progress reports by Project Code."
        actions={
          <Button
            variant="outline"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            onClick={() => void load()}
            disabled={loading || exporting}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />
      {error ? <ProjectsErrorBanner>{error}</ProjectsErrorBanner> : null}

      <ProjectsListPanel>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 px-4 py-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <FileSpreadsheet className="size-4 text-muted-foreground" aria-hidden />
              Checkpoint progress report
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              One row per cloud under the selected Project Code. Checkpoint cells show the{" "}
              <span className="font-medium text-foreground/80">Yes date</span> only;{" "}
              <span className="font-medium text-foreground/80">No</span> stays blank. Remarks included.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3 px-4 py-4">
          <div className="min-w-[11rem] space-y-1.5">
            <label htmlFor="tracker-program-filter" className="text-xs font-medium text-foreground">
              Project Code
            </label>
            <select
              id="tracker-program-filter"
              value={programFilter}
              onChange={(event) => setProgramFilter(event.target.value)}
              className="flex h-9 w-full max-w-[14rem] cursor-pointer rounded-md border border-input bg-background px-3 text-sm transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              disabled={loading || exporting || programCodes.length === 0}
            >
              {programCodes.length === 0 ? (
                <option value="">No project codes yet</option>
              ) : (
                programCodes.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))
              )}
            </select>
          </div>
          <Button
            type="button"
            size="sm"
            className="h-9 cursor-pointer transition-opacity duration-200 hover:opacity-90"
            disabled={loading || exporting || !programFilter}
            onClick={() => void onGenerateReport()}
          >
            <Download className="size-3.5" />
            {exporting ? "Generating…" : "Generate Excel"}
          </Button>
        </div>
      </ProjectsListPanel>
    </ProjectsPage>
  );
}
