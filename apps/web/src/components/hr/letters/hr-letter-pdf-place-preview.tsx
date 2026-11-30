"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { HR_LETTER_MERGE_FIELDS, type HrLetterMergeValues } from "@/lib/hr/hr-letter-merge";
import { stampHrLetterPdf } from "@/lib/hr/stamp-hr-letter-pdf";
import { cn } from "@/lib/utils";
import { HR_LETTER_CUSTOM_FIELD_ID, type HrLetterPdfField } from "@/types/hr-letters";

function markerLabel(f: HrLetterPdfField): string {
  if (f.fieldId === HR_LETTER_CUSTOM_FIELD_ID) {
    const t = (f.customText || "").trim();
    return t.length > 24 ? `${t.slice(0, 24)}…` : t || "custom";
  }
  return HR_LETTER_MERGE_FIELDS.find((m) => m.id === f.fieldId)?.dataPath || f.fieldId;
}

type Props = {
  pdfDataUrl: string | null | undefined;
  fields: HrLetterPdfField[];
  values: HrLetterMergeValues;
  /** When set, next click on the PDF places this merge field. */
  placingFieldId: string | null;
  onPlaceField?: (spot: { pageIndex: number; xPct: number; yPct: number }) => void;
  onSelectMarker?: (fieldOverlayId: string) => void;
  selectedMarkerId?: string | null;
  className?: string;
  emptyLabel?: string;
};

export function HrLetterPdfPlacePreview({
  pdfDataUrl,
  fields,
  values,
  placingFieldId,
  onPlaceField,
  onSelectMarker,
  selectedMarkerId,
  className,
  emptyLabel = "Upload a letter PDF to place fields.",
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [stampedUrl, setStampedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valuesKey = useMemo(() => JSON.stringify(values), [values]);
  const fieldsKey = useMemo(() => JSON.stringify(fields), [fields]);

  useEffect(() => {
    if (!pdfDataUrl?.startsWith("data:")) {
      setStampedUrl(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const parsed = JSON.parse(valuesKey) as HrLetterMergeValues;
    const parsedFields = JSON.parse(fieldsKey) as HrLetterPdfField[];
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const url = await stampHrLetterPdf({
            pdfDataUrl,
            fields: parsedFields,
            values: parsed,
          });
          if (cancelled) return;
          setStampedUrl(url);
          setError(null);
        } catch (e) {
          if (cancelled) return;
          // Fallback: show raw PDF if stamp fails
          setStampedUrl(pdfDataUrl);
          setError(e instanceof Error ? e.message : "Could not stamp PDF preview.");
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [pdfDataUrl, valuesKey, fieldsKey]);

  function handleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!placingFieldId || !onPlaceField || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    onPlaceField({
      pageIndex: 0,
      xPct: Math.min(98, Math.max(1, xPct)),
      yPct: Math.min(98, Math.max(1, yPct)),
    });
  }

  const placingMeta = HR_LETTER_MERGE_FIELDS.find((f) => f.id === placingFieldId);

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col bg-muted/20", className)}>
      {loading ? (
        <div className="absolute right-2 top-2 z-10 rounded-md bg-background/90 p-1 shadow-sm">
          <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
        </div>
      ) : null}
      {placingFieldId ? (
        <div className="absolute left-2 top-2 z-10 rounded-md border border-amber-400 bg-amber-50 px-2 py-1 text-[10px] font-medium text-amber-900 shadow-sm">
          Click on the PDF to place{" "}
          {placingFieldId === HR_LETTER_CUSTOM_FIELD_ID
            ? "custom text"
            : placingMeta?.dataPath || placingFieldId}
        </div>
      ) : null}

      {stampedUrl ? (
        <div
          ref={wrapRef}
          className={cn(
            "relative min-h-0 flex-1 overflow-hidden bg-white",
            placingFieldId && "cursor-crosshair",
          )}
          onClick={handleClick}
        >
          <iframe
            title="Letter PDF preview"
            src={stampedUrl}
            className="pointer-events-none h-full min-h-[24rem] w-full border-0"
          />
          {/* Clickable markers (approximate positions on first page viewport) */}
          {fields.map((f) => {
            const active = selectedMarkerId === f.id;
            const label = markerLabel(f);
            return (
              <button
                key={f.id}
                type="button"
                className={cn(
                  "absolute z-20 -translate-x-1 -translate-y-1 cursor-pointer rounded border px-1 py-0.5 text-[9px] font-medium shadow-sm transition-colors duration-150",
                  active
                    ? "border-amber-600 bg-amber-200 text-amber-950"
                    : "border-amber-400/80 bg-amber-50/95 text-amber-900 hover:bg-amber-100",
                )}
                style={{ left: `${f.xPct}%`, top: `${f.yPct}%` }}
                title={label}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectMarker?.(f.id);
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-muted-foreground">
          {error || emptyLabel}
        </div>
      )}
    </div>
  );
}
