/**
 * Extract the original HTML from Outlook HTML-encapsulated RTF (`\fromhtml1`),
 * per [MS-OXRTFEX]. Returns null when the RTF does not wrap HTML.
 */

const SKIP_DESTINATIONS = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "header",
  "footer",
  "listtable",
  "listoverridetable",
  "rsidtbl",
  "generator",
  "xmlnstbl",
  "themedata",
  "datastore",
  "latentstyles",
]);

type GroupState = {
  /** Inside \htmlrtf (RTF-only rendering, not part of the HTML). */
  suppressed: boolean;
  /** Inside an \*\htmltag group — always part of the HTML. */
  htmlTag: boolean;
  skip: boolean;
  ucSkip: number;
};

function codepageDecoder(codepage: number): TextDecoder {
  try {
    return new TextDecoder(codepage === 65001 ? "utf-8" : `windows-${codepage}`);
  } catch {
    return new TextDecoder("windows-1252");
  }
}

export function htmlFromEncapsulatedRtf(rtf: string): string | null {
  if (!/\\fromhtml1?/.test(rtf.slice(0, 2048))) return null;

  const cpMatch = /\\ansicpg(\d+)/.exec(rtf.slice(0, 2048));
  const decoder = codepageDecoder(cpMatch ? Number(cpMatch[1]) : 1252);

  const out: string[] = [];
  let pendingBytes: number[] = [];
  const flushBytes = () => {
    if (pendingBytes.length === 0) return;
    out.push(decoder.decode(new Uint8Array(pendingBytes)));
    pendingBytes = [];
  };

  let state: GroupState = { suppressed: false, htmlTag: false, skip: false, ucSkip: 1 };
  const stack: GroupState[] = [];
  /** Characters still to skip after a \uN escape. */
  let skipChars = 0;
  /** True right after "{\*" — the next control word names a destination. */
  let starDest = false;

  const emitting = () => !state.skip && (state.htmlTag || !state.suppressed);
  const emit = (text: string) => {
    if (!emitting()) return;
    flushBytes();
    out.push(text);
  };

  let i = 0;
  const n = rtf.length;
  while (i < n) {
    const ch = rtf[i];

    if (ch === "{") {
      stack.push(state);
      state = { ...state };
      starDest = false;
      i += 1;
      continue;
    }
    if (ch === "}") {
      flushBytes();
      state = stack.pop() ?? state;
      starDest = false;
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }

    if (ch !== "\\") {
      if (skipChars > 0) {
        skipChars -= 1;
      } else {
        emit(ch);
      }
      i += 1;
      continue;
    }

    // Control symbol or word.
    const next = rtf[i + 1];
    if (next === undefined) break;

    if (next === "'") {
      const hex = rtf.slice(i + 2, i + 4);
      i += 4;
      if (skipChars > 0) {
        skipChars -= 1;
        continue;
      }
      if (emitting()) pendingBytes.push(parseInt(hex, 16));
      continue;
    }
    if (next === "*") {
      starDest = true;
      i += 2;
      continue;
    }
    if (!/[a-zA-Z]/.test(next)) {
      // \\ \{ \} and other symbols.
      i += 2;
      if (next === "\\" || next === "{" || next === "}") emit(next);
      else if (next === "~") emit("\u00a0");
      else if (next === "_") emit("-");
      continue;
    }

    let j = i + 1;
    while (j < n && /[a-zA-Z]/.test(rtf[j])) j += 1;
    const word = rtf.slice(i + 1, j);
    let paramText = "";
    if (rtf[j] === "-" || /\d/.test(rtf[j] ?? "")) {
      const start = j;
      j += 1;
      while (j < n && /\d/.test(rtf[j])) j += 1;
      paramText = rtf.slice(start, j);
    }
    if (rtf[j] === " ") j += 1;
    i = j;
    const param = paramText ? Number(paramText) : null;

    if (starDest) {
      starDest = false;
      if (word === "htmltag") {
        state.htmlTag = true;
        state.suppressed = false;
      } else {
        state.skip = true;
      }
      continue;
    }

    switch (word) {
      case "htmlrtf":
        flushBytes();
        state.suppressed = param !== 0;
        break;
      case "par":
      case "line":
        emit("\r\n");
        break;
      case "tab":
        emit("\t");
        break;
      case "uc":
        state.ucSkip = param ?? 1;
        break;
      case "u": {
        if (param != null) {
          const code = param < 0 ? param + 65536 : param;
          emit(String.fromCharCode(code));
        }
        skipChars = state.ucSkip;
        break;
      }
      default:
        if (SKIP_DESTINATIONS.has(word)) state.skip = true;
        break;
    }
  }
  flushBytes();
  const html = out.join("").trim();
  return html || null;
}
