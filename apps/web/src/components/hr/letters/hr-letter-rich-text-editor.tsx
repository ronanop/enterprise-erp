"use client";

import { useEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Minus,
  Plus,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  normalizeHrLetterEditorHtml,
  plainBodyToEditorHtml,
} from "@/lib/hr/compose-hr-letter-rich-pdf";
import { cn } from "@/lib/utils";

type Props = {
  value: string;
  onChange: (html: string) => void;
  /** Insert token at caret (e.g. [Employee Name]). */
  insertRef?: MutableRefObject<((token: string) => void) | null>;
  className?: string;
  placeholder?: string;
};

const FONT_STEPS = [12, 14, 16, 18, 20, 24]; // CSS px in editor

function runCmd(command: string, value?: string) {
  try {
    document.execCommand(command, false, value);
  } catch {
    /* ignore */
  }
}

function blockElementFrom(node: Node | null, root: HTMLElement): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === "div" || tag === "p" || /^h[1-6]$/.test(tag)) return el;
    }
    cur = cur.parentNode;
  }
  return null;
}

function ensureBlock(editor: HTMLElement): HTMLElement {
  const sel = window.getSelection();
  const fromSel =
    sel && sel.rangeCount > 0
      ? blockElementFrom(sel.getRangeAt(0).startContainer, editor)
      : null;
  if (fromSel) return fromSel;
  if (editor.firstElementChild instanceof HTMLElement) return editor.firstElementChild;
  const div = document.createElement("div");
  div.innerHTML = "<br>";
  editor.appendChild(div);
  return div;
}

function applyAlign(editor: HTMLElement, align: "left" | "center" | "right") {
  const block = ensureBlock(editor);
  block.style.textAlign = align;
  // Also run native command for multi-block selections
  if (align === "left") runCmd("justifyLeft");
  if (align === "center") runCmd("justifyCenter");
  if (align === "right") runCmd("justifyRight");
}

function applyBold() {
  runCmd("bold");
}

function currentEditorPx(editor: HTMLElement): number {
  const sel = window.getSelection();
  const node =
    sel && sel.rangeCount > 0
      ? blockElementFrom(sel.getRangeAt(0).startContainer, editor) || editor
      : editor;
  const px = Number.parseFloat(window.getComputedStyle(node).fontSize || "14");
  return Number.isFinite(px) ? px : 14;
}

function nearestStep(px: number, delta: number): number {
  if (delta < 0) {
    const smaller = [...FONT_STEPS].reverse().find((s) => s < px - 0.5);
    return smaller ?? FONT_STEPS[0]!;
  }
  const larger = FONT_STEPS.find((s) => s > px + 0.5);
  return larger ?? FONT_STEPS[FONT_STEPS.length - 1]!;
}

function applyFontSize(editor: HTMLElement, nextPx: number) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  const size = `${nextPx}px`;

  if (range.collapsed || !editor.contains(range.commonAncestorContainer)) {
    const block = ensureBlock(editor);
    block.style.fontSize = size;
    // Clear nested size spans so the block size wins
    block.querySelectorAll("span[style*='font-size']").forEach((span) => {
      const s = span as HTMLElement;
      s.style.fontSize = "";
      if (!s.getAttribute("style")?.trim()) s.removeAttribute("style");
    });
    return;
  }

  const span = document.createElement("span");
  span.style.fontSize = size;
  try {
    const extracted = range.extractContents();
    span.appendChild(extracted);
    range.insertNode(span);
    sel.removeAllRanges();
    const after = document.createRange();
    after.selectNodeContents(span);
    after.collapse(false);
    sel.addRange(after);
  } catch {
    try {
      range.surroundContents(span);
    } catch {
      const block = ensureBlock(editor);
      block.style.fontSize = size;
    }
  }
}

export function HrLetterRichTextEditor({
  value,
  onChange,
  insertRef,
  className,
  placeholder,
}: Props) {
  const editorRef = useRef<HTMLDivElement>(null);
  const lastHtml = useRef<string>("");

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (document.activeElement === el) return;
    const html = plainBodyToEditorHtml(value);
    if (html === lastHtml.current || el.innerHTML === html) {
      lastHtml.current = html;
      return;
    }
    el.innerHTML = html || "";
    lastHtml.current = html;
    if (html !== value) onChange(html);
  }, [value, onChange]);

  useEffect(() => {
    if (!insertRef) return;
    insertRef.current = (token: string) => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const text = document.createTextNode(token);
        range.insertNode(text);
        range.setStartAfter(text);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        const block = ensureBlock(el);
        block.appendChild(document.createTextNode(token));
      }
      emitFrom(el);
    };
    return () => {
      insertRef.current = null;
    };
  }, [insertRef, onChange]);

  function emitFrom(el: HTMLDivElement) {
    const html = normalizeHrLetterEditorHtml(el.innerHTML);
    // Keep DOM in sync with normalized HTML only when it changed structure
    if (html !== el.innerHTML) {
      // Avoid caret jump while typing: only normalize on blur via separate path;
      // here store normalized for preview without rewriting live DOM mid-keystroke.
    }
    lastHtml.current = html;
    onChange(html);
  }

  function emitChange() {
    const el = editorRef.current;
    if (!el) return;
    emitFrom(el);
  }

  function emitNormalized() {
    const el = editorRef.current;
    if (!el) return;
    const html = normalizeHrLetterEditorHtml(el.innerHTML);
    if (html !== el.innerHTML) {
      const sel = saveSelection(el);
      el.innerHTML = html;
      restoreSelection(el, sel);
    }
    lastHtml.current = html;
    onChange(html);
  }

  function toolbarAction(fn: () => void) {
    const el = editorRef.current;
    el?.focus();
    fn();
    emitNormalized();
  }

  const sizeLabel = editorRef.current
    ? `${Math.round(currentEditorPx(editorRef.current))}px`
    : "14px";

  return (
    <div className={cn("overflow-hidden rounded-lg border border-input bg-background", className)}>
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border/70 bg-muted/30 px-1.5 py-1">
        <ToolbarBtn label="Bold" onClick={() => toolbarAction(() => applyBold())}>
          <Bold className="size-3.5" />
        </ToolbarBtn>
        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />
        <ToolbarBtn
          label="Align left"
          onClick={() =>
            toolbarAction(() => {
              if (editorRef.current) applyAlign(editorRef.current, "left");
            })
          }
        >
          <AlignLeft className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Align center"
          onClick={() =>
            toolbarAction(() => {
              if (editorRef.current) applyAlign(editorRef.current, "center");
            })
          }
        >
          <AlignCenter className="size-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          label="Align right"
          onClick={() =>
            toolbarAction(() => {
              if (editorRef.current) applyAlign(editorRef.current, "right");
            })
          }
        >
          <AlignRight className="size-3.5" />
        </ToolbarBtn>
        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />
        <ToolbarBtn
          label="Decrease font size"
          onClick={() =>
            toolbarAction(() => {
              const el = editorRef.current;
              if (!el) return;
              applyFontSize(el, nearestStep(currentEditorPx(el), -1));
            })
          }
        >
          <Minus className="size-3.5" />
        </ToolbarBtn>
        <span className="min-w-[2.25rem] px-0.5 text-center text-[10px] font-medium tabular-nums text-muted-foreground">
          Size
        </span>
        <ToolbarBtn
          label="Increase font size"
          onClick={() =>
            toolbarAction(() => {
              const el = editorRef.current;
              if (!el) return;
              applyFontSize(el, nearestStep(currentEditorPx(el), 1));
            })
          }
        >
          <Plus className="size-3.5" />
        </ToolbarBtn>
        <span className="sr-only">{sizeLabel}</span>
      </div>
      <div className="relative">
        {!stripPreview(value) ? (
          <p className="pointer-events-none absolute left-2.5 top-2 text-[13px] text-muted-foreground/70">
            {placeholder || "Type the letter…"}
          </p>
        ) : null}
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline
          contentEditable
          suppressContentEditableWarning
          spellCheck
          className={cn(
            "min-h-[220px] max-h-[360px] overflow-y-auto px-2.5 py-2 text-[13px] leading-[1.45] outline-none",
            "focus-visible:ring-3 focus-visible:ring-ring/40",
            "[&_b]:font-bold [&_strong]:font-bold",
            // Tight letter-like blocks — no paragraph margins
            "[&_div]:my-0 [&_div]:min-h-[1.45em] [&_p]:my-0 [&_p]:min-h-[1.45em]",
          )}
          onInput={emitChange}
          onBlur={emitNormalized}
        />
      </div>
    </div>
  );
}

function ToolbarBtn({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={label}
      title={label}
      className="h-7 w-7 cursor-pointer p-0 text-muted-foreground transition-colors duration-150 hover:text-foreground"
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function stripPreview(html: string): string {
  if (!html) return "";
  return html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
}

type SavedSel = { start: number; end: number } | null;

function saveSelection(root: HTMLElement): SavedSel {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0);
  const pre = range.cloneRange();
  pre.selectNodeContents(root);
  pre.setEnd(range.startContainer, range.startOffset);
  const start = pre.toString().length;
  return { start, end: start + range.toString().length };
}

function restoreSelection(root: HTMLElement, saved: SavedSel) {
  if (!saved) return;
  const sel = window.getSelection();
  if (!sel) return;
  let char = 0;
  const walk = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const next = char + (node.textContent || "").length;
      if (saved.start >= char && saved.start <= next) {
        const range = document.createRange();
        const offset = saved.start - char;
        range.setStart(node, Math.min(offset, (node.textContent || "").length));
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
      char = next;
      return false;
    }
    for (const child of Array.from(node.childNodes)) {
      if (walk(child)) return true;
    }
    return false;
  };
  walk(root);
}
