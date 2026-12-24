// Obsidian-style callouts: > [!type] Title  /  > [!type]- folded  /  > [!type]+
//
// Two render paths, chosen to protect the vault bytes (see DECISIONS.md):
//  - Editor (Vditor IR): Lute's native callout support is DISABLED
//    (preview.markdown.callout = false) because its IR serialization is not
//    round-trip safe — it inserts a blank "> " line, duplicates the default
//    title ([!abstract] -> [!abstract] abstract) and mangles fold markers
//    ([!warning]- -> [!warning] -). With callout off, IR round-trips
//    byte-for-byte (verified against lute in node). The IR DOM then gets a
//    cosmetic decoration: the [!type] marker text is wrapped in a span
//    (hidden by CSS unless the cursor is inside the block, Obsidian
//    Live-Preview style) plus empty icon/default-title spans rendered via
//    CSS. Verified against lute in node: plain span wrapping and empty
//    spans do not affect VditorIRDOM2Md serialization, and
//    SpinVditorIRDOM (Vditor's edit re-render) strips them cleanly.
//  - Reading mode: transformCallouts() rewrites callout blocks to raw HTML
//    (details/summary for foldable ones) before Vditor.preview renders the
//    rest of the markdown inside them. This only affects the rendered view,
//    never the stored file.

export interface CalloutDef {
  /** Canonical type name (aliases resolve to this). */
  type: string;
  /** Default title when the author writes none (Obsidian capitalises the
   *  written type; we keep the written form, see defaultTitle()). */
  color: string;
  icon: string; // inner SVG markup, 24x24 stroke icons (Lucide-style)
}

const svg = (inner: string) => inner;

export const CALLOUT_DEFS: Record<string, CalloutDef> = {
  note: {
    type: "note", color: "#086ddd",
    icon: svg('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>'),
  },
  abstract: {
    type: "abstract", color: "#00bfbc",
    icon: svg('<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>'),
  },
  info: {
    type: "info", color: "#086ddd",
    icon: svg('<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
  },
  todo: {
    type: "todo", color: "#086ddd",
    icon: svg('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'),
  },
  tip: {
    type: "tip", color: "#00bfa5",
    icon: svg('<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>'),
  },
  success: {
    type: "success", color: "#08b94e",
    icon: svg('<path d="M20 6 9 17l-5-5"/>'),
  },
  question: {
    type: "question", color: "#ec7500",
    icon: svg('<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'),
  },
  warning: {
    type: "warning", color: "#ec7500",
    icon: svg('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>'),
  },
  failure: {
    type: "failure", color: "#e93147",
    icon: svg('<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>'),
  },
  danger: {
    type: "danger", color: "#e93147",
    icon: svg('<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>'),
  },
  bug: {
    type: "bug", color: "#e93147",
    icon: svg('<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6z"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>'),
  },
  example: {
    type: "example", color: "#7852ee",
    icon: svg('<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>'),
  },
  quote: {
    type: "quote", color: "#9e9e9e",
    icon: svg('<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/>'),
  },
};

export const CALLOUT_ALIASES: Record<string, string> = {
  summary: "abstract",
  tldr: "abstract",
  hint: "tip",
  important: "tip",
  check: "success",
  done: "success",
  help: "question",
  faq: "question",
  caution: "warning",
  attention: "warning",
  fail: "failure",
  missing: "failure",
  error: "danger",
  cite: "quote",
};

/** Resolve a written callout type (any case, alias ok) to its definition.
 *  Unknown types get a neutral definition (Obsidian still renders them). */
export function calloutDef(written: string): CalloutDef {
  const lower = written.toLowerCase();
  const canonical = CALLOUT_ALIASES[lower] ?? lower;
  return (
    CALLOUT_DEFS[canonical] ?? {
      type: canonical,
      color: "#086ddd",
      icon: CALLOUT_DEFS.note.icon,
    }
  );
}

/** Obsidian default title: the written type, capitalised. */
export function defaultTitle(written: string): string {
  const lower = written.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export interface CalloutStart {
  written: string;
  fold: "-" | "+" | null;
  title: string;
}

const CALLOUT_START_RE = /^\s{0,3}> ?\[!([A-Za-z]+)\]([+-])?[ \t]*(.*)$/;

/** Match a callout first line (without requiring following quote lines). */
export function matchCalloutStart(line: string): CalloutStart | null {
  const m = CALLOUT_START_RE.exec(line);
  if (!m) return null;
  return { written: m[1], fold: (m[2] as "-" | "+" | undefined) ?? null, title: m[3].trim() };
}

export interface CalloutTitleLine extends CalloutStart {
  /** Exact prefix of the line to hide in IR when the cursor is elsewhere:
   *  leading spaces + [!type] + fold marker + spaces before the title. */
  markerText: string;
  /** Title to show when the marker is hidden (custom or default). */
  displayTitle: string;
}

const CALLOUT_TITLE_LINE_RE = /^(\s*\[!([A-Za-z]+)\]([+-])?)([ \t]*)(.*)$/;

/**
 * Parse the first line of a callout as it appears in the IR DOM (no leading
 * "> "). Returns null for non-callout lines.
 */
export function parseCalloutTitleLine(line: string): CalloutTitleLine | null {
  const m = CALLOUT_TITLE_LINE_RE.exec(line);
  if (!m) return null;
  const title = m[5].trim();
  return {
    written: m[2],
    fold: (m[3] as "-" | "+" | undefined) ?? null,
    title,
    markerText: m[1] + m[4],
    displayTitle: title || defaultTitle(m[2]),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function calloutIconSvg(def: CalloutDef): string {
  return (
    `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${def.icon}</svg>`
  );
}

/**
 * Rewrite Obsidian callout blocks in markdown to raw HTML for reading-mode
 * rendering. Inner content stays markdown (blank-line separated inside the
 * div so Lute parses it). Foldable callouts become <details>. Content inside
 * fenced code blocks is untouched. Nested callouts (>> [!..]) are handled by
 * recursing into the stripped inner markdown.
 */
export function transformCallouts(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s{0,3}(```+|~~~+)/.exec(line);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceChar = fence[1][0];
      } else if (fence[1][0] === fenceChar) {
        inFence = false;
      }
      out.push(line);
      i++;
      continue;
    }
    if (inFence) {
      out.push(line);
      i++;
      continue;
    }
    const start = matchCalloutStart(line);
    if (!start) {
      out.push(line);
      i++;
      continue;
    }
    // Collect the blockquote body: following lines starting with ">".
    const bodyLines: string[] = [];
    i++;
    while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
      bodyLines.push(lines[i].replace(/^\s{0,3}> ?/, ""));
      i++;
    }
    const def = calloutDef(start.written);
    const title = start.title || defaultTitle(start.written);
    const inner = transformCallouts(bodyLines.join("\n")).trim();
    const titleHtml =
      `<span class="vault-callout-icon">${calloutIconSvg(def)}</span>` +
      `<span class="vault-callout-title-text">${escapeHtml(title)}</span>`;
    if (start.fold) {
      out.push(
        `<details class="vault-callout" data-callout="${def.type}"${start.fold === "+" ? " open" : ""}>`,
        `<summary class="vault-callout-title">${titleHtml}</summary>`,
        "",
        inner,
        "",
        "</details>",
        "",
      );
    } else {
      out.push(
        `<div class="vault-callout" data-callout="${def.type}">`,
        `<div class="vault-callout-title">${titleHtml}</div>`,
        "",
        inner,
        "",
        "</div>",
        "",
      );
    }
  }
  return out.join("\n");
}
