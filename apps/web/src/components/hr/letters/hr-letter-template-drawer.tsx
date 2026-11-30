"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, Loader2, Type, Upload, X } from "lucide-react";

import { HrLetterPdfPlacePreview } from "@/components/hr/letters/hr-letter-pdf-place-preview";
import { HrLetterRichTextEditor } from "@/components/hr/letters/hr-letter-rich-text-editor";
import {
  SetupDrawer,
  SetupField,
  SetupInput,
  SetupSelect,
} from "@/components/hr/setup/setup-drawer";
import { Button } from "@/components/ui/button";
import {
  applyHrLetterMergeFields,
  HR_LETTER_KIND_LABELS,
  HR_LETTER_MERGE_FIELDS,
  pathHrLetterMergeValues,
  sampleHrLetterMergeValues,
} from "@/lib/hr/hr-letter-merge";
import { composeHrLetterPdf } from "@/lib/hr/compose-hr-letter-pdf";
import { stripHrLetterHtml } from "@/lib/hr/compose-hr-letter-rich-pdf";
import { newUuid } from "@/lib/uuid";
import { cn } from "@/lib/utils";
import {
  HR_LETTER_CUSTOM_FIELD_ID,
  type HrLetterKind,
  type HrLetterPdfField,
  type HrLetterSourceMode,
  type HrLetterTemplate,
} from "@/types/hr-letters";

const MAX_PDF_BYTES = 8 * 1024 * 1024;

type Props = {
  open: boolean;
  initial?: HrLetterTemplate | null;
  onClose: () => void;
  onSave: (input: {
    id?: string;
    kind: HrLetterKind;
    name: string;
    description?: string;
    sourceMode: HrLetterSourceMode;
    pdfFileName: string;
    pdfDataUrl: string;
    pdfFields: HrLetterPdfField[];
    bodyContent: string;
  }) => void | Promise<void>;
};

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

function todayIn(): string {
  return new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function HrLetterTemplateDrawer({ open, initial, onClose, onSave }: Props) {
  const insertTokenRef = useRef<((token: string) => void) | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<HrLetterKind>("custom");
  const [description, setDescription] = useState("");
  const [sourceMode, setSourceMode] = useState<HrLetterSourceMode>("pdf");
  const [pdfName, setPdfName] = useState("");
  const [pdfDataUrl, setPdfDataUrl] = useState("");
  const [pdfFields, setPdfFields] = useState<HrLetterPdfField[]>([]);
  const [body, setBody] = useState("");
  const [placingFieldId, setPlacingFieldId] = useState<string | null>(null);
  const [placingCustom, setPlacingCustom] = useState(false);
  const [customDraft, setCustomDraft] = useState("");
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);
  const [showPaths, setShowPaths] = useState(true);
  const [textPreviewUrl, setTextPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const previewValues = useMemo(() => {
    const base = showPaths ? pathHrLetterMergeValues() : sampleHrLetterMergeValues();
    return { ...base, today_date: showPaths ? "letter.todayDate" : todayIn(), doc_date: showPaths ? "letter.docDate" : todayIn() };
  }, [showPaths]);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name || "");
    setKind(initial?.kind || "custom");
    setDescription(initial?.description || "");
    setSourceMode(initial?.sourceMode === "text" ? "text" : "pdf");
    setPdfName(initial?.pdfFileName || "");
    setPdfDataUrl(initial?.pdfDataUrl || "");
    setPdfFields(initial?.pdfFields ? [...initial.pdfFields] : []);
    setBody(initial?.bodyContent || "");
    setPlacingFieldId(null);
    setPlacingCustom(false);
    setCustomDraft("");
    setSelectedMarkerId(null);
    setShowPaths(true);
    setTextPreviewUrl(null);
    setError(null);
    setSaving(false);
  }, [open, initial]);

  useEffect(() => {
    if (!open || sourceMode !== "text" || !stripHrLetterHtml(body)) {
      setTextPreviewUrl((prev) => {
        if (prev?.startsWith("blob:")) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const merged = applyHrLetterMergeFields(body, previewValues, { blankMissing: true });
          const dataUrl = await composeHrLetterPdf({
            body: merged,
            companyName: "Cache Digitech Pvt. Ltd.",
          });
          if (cancelled) return;
          // Blob URL is more reliable in iframes than a huge data: URL.
          const res = await fetch(dataUrl);
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          if (cancelled) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          setError(null);
          setTextPreviewUrl((prev) => {
            if (prev?.startsWith("blob:")) URL.revokeObjectURL(prev);
            return blobUrl;
          });
        } catch (e) {
          if (!cancelled) {
            setTextPreviewUrl(null);
            setError(e instanceof Error ? e.message : "Couldn't build PDF preview.");
          }
        }
      })();
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, sourceMode, body, previewValues]);

  function onPickPdf(file: File | undefined) {
    if (!file) {
      setPdfName("");
      setPdfDataUrl("");
      setPdfFields([]);
      return;
    }
    if (!isPdfFile(file)) {
      setError("Upload a PDF letter template.");
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setError("PDF must be 8 MB or smaller.");
      return;
    }
    setError(null);
    setPdfName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      setPdfDataUrl(result.startsWith("data:") ? result : "");
    };
    reader.onerror = () => setError("Couldn't read the PDF.");
    reader.readAsDataURL(file);
  }

  function onTokenClick(fieldId: string) {
    if (sourceMode === "text") {
      const f = HR_LETTER_MERGE_FIELDS.find((x) => x.id === fieldId);
      if (f) {
        if (insertTokenRef.current) insertTokenRef.current(f.token);
        else setBody((b) => `${b}${f.token}`);
      }
      return;
    }
    if (!pdfDataUrl.startsWith("data:")) {
      setError("Upload a letter PDF first.");
      return;
    }
    setPlacingCustom(false);
    setPlacingFieldId((prev) => (prev === fieldId ? null : fieldId));
    setSelectedMarkerId(null);
  }

  function startPlaceCustomText() {
    if (!pdfDataUrl.startsWith("data:")) {
      setError("Upload a letter PDF first.");
      return;
    }
    if (!customDraft.trim()) {
      setError("Type the custom text first, then click on the PDF to place it.");
      return;
    }
    setPlacingFieldId(null);
    setPlacingCustom(true);
    setError(null);
  }

  function onPlaceField(spot: { pageIndex: number; xPct: number; yPct: number }) {
    if (placingCustom && customDraft.trim()) {
      const next: HrLetterPdfField = {
        id: newUuid(),
        fieldId: HR_LETTER_CUSTOM_FIELD_ID,
        customText: customDraft.trim(),
        pageIndex: spot.pageIndex,
        xPct: spot.xPct,
        yPct: spot.yPct,
        fontSize: 11,
      };
      setPdfFields((prev) => [...prev, next]);
      setSelectedMarkerId(next.id);
      setPlacingCustom(false);
      setCustomDraft("");
      return;
    }
    if (!placingFieldId) return;
    const next: HrLetterPdfField = {
      id: newUuid(),
      fieldId: placingFieldId,
      pageIndex: spot.pageIndex,
      xPct: spot.xPct,
      yPct: spot.yPct,
      fontSize: 11,
    };
    setPdfFields((prev) => [...prev, next]);
    setSelectedMarkerId(next.id);
    setPlacingFieldId(null);
  }

  function removeMarker(id: string) {
    setPdfFields((prev) => prev.filter((f) => f.id !== id));
    if (selectedMarkerId === id) setSelectedMarkerId(null);
  }

  function updateSelectedFontSize(size: number) {
    if (!selectedMarkerId) return;
    setPdfFields((prev) =>
      prev.map((f) => (f.id === selectedMarkerId ? { ...f, fontSize: size } : f)),
    );
  }

  function markerLabel(f: HrLetterPdfField): string {
    if (f.fieldId === HR_LETTER_CUSTOM_FIELD_ID) {
      const t = (f.customText || "").trim();
      return t.length > 28 ? `${t.slice(0, 28)}…` : t || "custom text";
    }
    return HR_LETTER_MERGE_FIELDS.find((m) => m.id === f.fieldId)?.dataPath || f.fieldId;
  }

  async function handleSave() {
    if (sourceMode === "pdf" && !pdfDataUrl.startsWith("data:")) {
      setError("Upload a letter PDF, or switch to Text mode.");
      return;
    }
    if (sourceMode === "text" && !stripHrLetterHtml(body)) {
      setError("Enter letter text, or switch to PDF upload mode.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        id: initial?.id,
        kind,
        name: name.trim() || HR_LETTER_KIND_LABELS[kind],
        description: description.trim() || undefined,
        sourceMode,
        pdfFileName: pdfName || "letter.pdf",
        pdfDataUrl,
        pdfFields,
        bodyContent: body,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save template.");
    } finally {
      setSaving(false);
    }
  }

  const selectedMarker = pdfFields.find((f) => f.id === selectedMarkerId) || null;
  const canSave =
    sourceMode === "pdf" ? pdfDataUrl.startsWith("data:") : !!stripHrLetterHtml(body);
  const placingIdForPreview = placingCustom ? HR_LETTER_CUSTOM_FIELD_ID : placingFieldId;

  return (
    <SetupDrawer
      open={open}
      onClose={onClose}
      title={initial ? "Edit letter template" : "New letter template"}
      description="Choose PDF upload (place fields on your letter) or type the letter text yourself. Both download as PDF."
      wide
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" className="cursor-pointer" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="cursor-pointer"
            disabled={!canSave || saving}
            onClick={() => void handleSave()}
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            Save template
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <SetupField label="Letter type">
            <SetupSelect value={kind} onChange={(e) => setKind(e.target.value as HrLetterKind)}>
              {(Object.keys(HR_LETTER_KIND_LABELS) as HrLetterKind[]).map((k) => (
                <option key={k} value={k}>
                  {HR_LETTER_KIND_LABELS[k]}
                </option>
              ))}
            </SetupSelect>
          </SetupField>
          <SetupField label="Template name">
            <SetupInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Appointment Letter" />
          </SetupField>
        </div>
        <SetupField label="Description">
          <SetupInput
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional note for HR"
          />
        </SetupField>

        <div>
          <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">Content source</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={cn(
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150",
                sourceMode === "pdf"
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border bg-background hover:bg-muted/50",
              )}
              onClick={() => setSourceMode("pdf")}
            >
              <Upload className="size-3.5" />
              Upload PDF
            </button>
            <button
              type="button"
              className={cn(
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150",
                sourceMode === "text"
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border bg-background hover:bg-muted/50",
              )}
              onClick={() => setSourceMode("text")}
            >
              <Type className="size-3.5" />
              Enter text
            </button>
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-muted-foreground">
              {sourceMode === "pdf"
                ? "Click a token, then click on the PDF to place it"
                : "Click a token to insert into the text"}
            </p>
            {sourceMode === "pdf" ? (
              <button
                type="button"
                className="cursor-pointer text-[11px] text-primary transition-colors duration-150 hover:underline"
                onClick={() => setShowPaths((v) => !v)}
              >
                {showPaths ? "Show sample names" : "Show field paths"}
              </button>
            ) : null}
          </div>
          <div className="flex max-h-28 flex-wrap gap-1 overflow-auto">
            {HR_LETTER_MERGE_FIELDS.map((f) => {
              const placed = pdfFields.some((p) => p.fieldId === f.id);
              const placing = placingFieldId === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  title={`${f.label} → ${f.dataPath}`}
                  className={cn(
                    "cursor-pointer rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors duration-150",
                    placing
                      ? "border-amber-500 bg-amber-100 text-amber-900"
                      : placed && sourceMode === "pdf"
                        ? "border-primary/40 bg-primary/10 text-foreground hover:border-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:border-primary/40 hover:bg-primary/10 hover:text-foreground",
                  )}
                  onClick={() => onTokenClick(f.id)}
                >
                  {f.dataPath}
                </button>
              );
            })}
          </div>
        </div>

        {sourceMode === "pdf" ? (
          <>
            <SetupField
              label="Letter PDF"
              hint="Designed letter PDF — layout stays exact. Place tokens (and optional custom text) on blanks."
            >
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium transition-colors duration-150 hover:bg-muted/50">
                  <Upload className="size-3.5" />
                  Upload PDF
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => onPickPdf(e.target.files?.[0])}
                  />
                </label>
                {pdfName ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <FileText className="size-3.5" />
                    {pdfName}
                    <button
                      type="button"
                      className="cursor-pointer rounded-sm p-0.5 hover:text-foreground"
                      aria-label="Remove PDF"
                      onClick={() => onPickPdf(undefined)}
                    >
                      <X className="size-3.5" />
                    </button>
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">No PDF yet</span>
                )}
              </div>
            </SetupField>

            <SetupField
              label="Custom text on PDF"
              hint="Type any text, click Place on PDF, then click where it should appear."
            >
              <div className="flex flex-wrap gap-2">
                <SetupInput
                  value={customDraft}
                  onChange={(e) => setCustomDraft(e.target.value)}
                  placeholder="e.g. Confidential — Cache Digitech"
                  className="min-w-[12rem] flex-1"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={cn("h-8 cursor-pointer", placingCustom && "border-amber-500 bg-amber-50")}
                  onClick={startPlaceCustomText}
                >
                  Place on PDF
                </Button>
              </div>
            </SetupField>

            {pdfFields.length > 0 ? (
              <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Placed fields ({pdfFields.length})
                </p>
                <div className="flex flex-wrap gap-1">
                  {pdfFields.map((f) => (
                    <span
                      key={f.id}
                      className={cn(
                        "inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                        selectedMarkerId === f.id
                          ? "border-amber-500 bg-amber-100 text-amber-900"
                          : "border-border bg-background",
                      )}
                    >
                      <button
                        type="button"
                        className="cursor-pointer"
                        onClick={() => setSelectedMarkerId(f.id)}
                      >
                        {markerLabel(f)}
                      </button>
                      <button
                        type="button"
                        className="cursor-pointer rounded-sm p-0.5 hover:bg-muted"
                        aria-label="Remove field"
                        onClick={() => removeMarker(f.id)}
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
                {selectedMarker ? (
                  <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    Font size
                    <input
                      type="number"
                      min={8}
                      max={36}
                      className="h-7 w-16 rounded-md border border-border bg-background px-1.5 text-xs"
                      value={selectedMarker.fontSize}
                      onChange={(e) => updateSelectedFontSize(Number(e.target.value) || 11)}
                    />
                  </label>
                ) : null}
              </div>
            ) : null}

            {error ? <p className="text-xs text-destructive">{error}</p> : null}

            <div className="flex h-[28rem] flex-col overflow-hidden rounded-lg border border-border bg-muted/20">
              <div className="border-b border-border/70 px-3 py-2 text-xs font-semibold">
                PDF preview — place fields / custom text
              </div>
              <HrLetterPdfPlacePreview
                pdfDataUrl={pdfDataUrl}
                fields={pdfFields}
                values={previewValues}
                placingFieldId={placingIdForPreview}
                onPlaceField={onPlaceField}
                selectedMarkerId={selectedMarkerId}
                onSelectMarker={setSelectedMarkerId}
                emptyLabel="Upload a letter PDF — then place tokens or custom text on it."
              />
            </div>
          </>
        ) : (
          <>
            <SetupField
              label="Letter text"
              hint="Select text → Bold / Left·Center·Right / Size ±. Click tokens to insert. PDF keeps this formatting."
            >
              <HrLetterRichTextEditor
                value={body}
                onChange={setBody}
                insertRef={insertTokenRef}
                placeholder="Date: [Today Date] — Dear [Employee Name], …"
              />
            </SetupField>
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
            <div className="flex h-[22rem] flex-col overflow-hidden rounded-lg border border-border bg-muted/20">
              <div className="border-b border-border/70 px-3 py-2 text-xs font-semibold">
                PDF preview (from your text)
              </div>
              {textPreviewUrl ? (
                <iframe title="Text letter preview" src={textPreviewUrl} className="min-h-0 flex-1 w-full bg-white" />
              ) : (
                <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-muted-foreground">
                  Type letter text to see a PDF preview.
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </SetupDrawer>
  );
}
