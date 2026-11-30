"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Loader2 } from "lucide-react";

import type { HrLetterMergeValues } from "@/lib/hr/hr-letter-merge";
import {
  highlightHrFieldPathsInHtml,
  previewMergedDocxBodyHtml,
  wrapDocxPreviewDocument,
} from "@/lib/hr/merge-hr-letter-docx";
import { cn } from "@/lib/utils";

export type HrLetterDocxPreviewHandle = {
  insertDataPath: (dataPath: string) => void;
  getBodyHtml: () => string;
};

type Props = {
  docxDataUrl: string | null | undefined;
  values: HrLetterMergeValues;
  className?: string;
  emptyLabel?: string;
  debounceMs?: number;
  editable?: boolean;
  activeDataPath?: string | null;
  onBodyHtmlChange?: (bodyHtml: string) => void;
};

export const HrLetterDocxPreview = forwardRef<HrLetterDocxPreviewHandle, Props>(
  function HrLetterDocxPreview(
    {
      docxDataUrl,
      values,
      className,
      emptyLabel = "Upload a Word (.docx) letter to preview it here.",
      debounceMs = 280,
      editable = false,
      activeDataPath = null,
      onBodyHtmlChange,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const [bodyHtml, setBodyHtml] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const valuesKey = useMemo(() => JSON.stringify(values), [values]);
    const suppressInput = useRef(false);

    function writeEditable(html: string) {
      const el = editorRef.current;
      if (!el) return;
      suppressInput.current = true;
      el.innerHTML = html;
      if (activeDataPath) {
        requestAnimationFrame(() => {
          const mark = el.querySelector(`mark[data-field="${CSS.escape(activeDataPath)}"]`);
          mark?.scrollIntoView({ block: "center", behavior: "smooth" });
        });
      }
    }

    useImperativeHandle(ref, () => ({
      insertDataPath(dataPath: string) {
        const root = editorRef.current;
        if (!root || !editable) return;
        root.focus();
        const sel = window.getSelection();
        const mark = document.createElement("mark");
        mark.className = "hr-field is-active";
        mark.dataset.field = dataPath;
        mark.textContent = dataPath;

        if (sel && sel.rangeCount > 0 && root.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          range.insertNode(mark);
          range.setStartAfter(mark);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          root.appendChild(document.createTextNode(" "));
          root.appendChild(mark);
        }
        onBodyHtmlChange?.(root.innerHTML);
      },
      getBodyHtml() {
        return editorRef.current?.innerHTML || bodyHtml || "";
      },
    }));

    useEffect(() => {
      if (!docxDataUrl?.startsWith("data:")) {
        setBodyHtml(null);
        setError(null);
        setLoading(false);
        if (editorRef.current) editorRef.current.innerHTML = "";
        return;
      }
      let cancelled = false;
      setLoading(true);
      setError(null);
      const parsed = JSON.parse(valuesKey) as HrLetterMergeValues;
      const t = window.setTimeout(() => {
        void (async () => {
          try {
            const next = await previewMergedDocxBodyHtml({ docxDataUrl, values: parsed });
            if (cancelled) return;
            const highlighted = highlightHrFieldPathsInHtml(next, activeDataPath);
            setBodyHtml(highlighted);
            if (editable) writeEditable(highlighted);
            setError(null);
          } catch (e) {
            if (cancelled) return;
            setBodyHtml(null);
            setError(e instanceof Error ? e.message : "Couldn't preview Word file.");
          } finally {
            if (!cancelled) setLoading(false);
          }
        })();
      }, debounceMs);
      return () => {
        cancelled = true;
        window.clearTimeout(t);
      };
    }, [docxDataUrl, valuesKey, debounceMs, activeDataPath, editable]);

    const frameSrc = bodyHtml ? wrapDocxPreviewDocument(bodyHtml) : null;

    return (
      <div className={cn("relative flex min-h-0 flex-1 flex-col bg-white", className)}>
        <style>{`
          mark.hr-field {
            background: #fef3c7;
            color: #92400e;
            padding: 0 0.15em;
            border-radius: 2px;
            font-family: ui-monospace, Consolas, monospace;
            font-size: 0.92em;
          }
          mark.hr-field.is-active {
            background: #fde68a;
            outline: 2px solid #d97706;
          }
        `}</style>
        {loading ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-white/80 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Opening Word letter…
          </div>
        ) : null}

        {editable ? (
          <div
            ref={editorRef}
            className={cn(
              "erp-scroll min-h-0 flex-1 overflow-auto px-5 py-4 text-[15px] leading-relaxed text-[#111]",
              "font-[Calibri,'Segoe_UI',Arial,sans-serif]",
              "cursor-text outline-none focus-visible:ring-1 focus-visible:ring-primary/30",
            )}
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            role="textbox"
            aria-multiline
            onInput={() => {
              if (suppressInput.current) {
                suppressInput.current = false;
                return;
              }
              onBodyHtmlChange?.(editorRef.current?.innerHTML || "");
            }}
          />
        ) : frameSrc ? (
          <iframe
            title="Word letter preview"
            srcDoc={frameSrc}
            className="min-h-0 flex-1 w-full border-0 bg-white"
          />
        ) : null}

        {!loading && !bodyHtml ? (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-muted-foreground">
            {error || emptyLabel}
          </div>
        ) : null}
      </div>
    );
  },
);
