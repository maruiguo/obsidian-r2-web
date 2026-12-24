// Pure helpers for outline / word count / quick-switcher fuzzy matching.
// No DOM access here so they can be unit-tested under plain node.

export interface Heading {
  level: number;
  text: string;
  /** 0-based line index in the markdown source. */
  line: number;
}

/** Strip inline markdown for display (links, wikilinks, emphasis, code). */
function stripInline(text: string): string {
  return text
    .replace(/!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_m, t: string, a?: string) => a ?? t)
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, t: string, a?: string) => a ?? t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__|\*|_|~~|==)/g, "")
    .trim();
}

/**
 * Parse ATX headings (# … ######) from markdown, ignoring fenced code blocks
 * and YAML frontmatter. Setext headings (===/--- underlines) are intentionally
 * not parsed: Obsidian notes overwhelmingly use ATX, and --- is ambiguous
 * with frontmatter/thematic breaks.
 */
export function parseHeadings(markdown: string): Heading[] {
  const lines = markdown.split("\n");
  const headings: Heading[] = [];
  let inFence = false;
  let fenceMarker = "";
  let i = 0;
  // Skip YAML frontmatter.
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, idx) => idx > 0 && (l.trim() === "---" || l.trim() === "..."));
    if (end > 0) i = end + 1;
  }
  for (; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s{0,3}(```+|~~~+)/.exec(line);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1][0];
      } else if (fence[1][0] === fenceMarker) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      const text = stripInline(m[2]);
      if (text) headings.push({ level: m[1].length, text, line: i });
    }
  }
  return headings;
}

export interface WordCount {
  /** CJK characters (each counts as one 字). */
  cjk: number;
  /** Latin/digit words. */
  words: number;
  total: number;
  /** Estimated reading minutes (CJK 400/min + words 200/min, ceil, min 1). */
  minutes: number;
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

/**
 * Word count with mixed CJK/word口径: every CJK character counts as one,
 * runs of Latin letters/digits count as one word each. YAML frontmatter and
 * fenced code blocks are excluded (not prose); inline code and link text are
 * counted as written.
 */
export function countWords(markdown: string): WordCount {
  let text = markdown;
  if (text.startsWith("---\n") || text.startsWith("---\r\n")) {
    const end = text.indexOf("\n---", 3);
    if (end > 0) {
      const nl = text.indexOf("\n", end + 1);
      text = nl >= 0 ? text.slice(nl + 1) : "";
    }
  }
  text = text.replace(/(^|\n)(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)/g, "\n");
  const cjk = (text.match(CJK_RE) ?? []).length;
  const words = (text.replace(CJK_RE, " ").match(WORD_RE) ?? []).length;
  const total = cjk + words;
  const minutes = total === 0 ? 0 : Math.max(1, Math.ceil(cjk / 400 + words / 200));
  return { cjk, words, total, minutes };
}

export interface FuzzyMatch {
  score: number;
  /** Indices into the matched string (for highlighting). */
  indices: number[];
}

/**
 * Subsequence fuzzy match (case-insensitive). Scoring favours contiguous
 * runs, matches at word/segment starts, and earlier matches. A plain
 * substring match (the common case for Chinese queries) scores highest.
 * Returns null when the query is not a subsequence of the target.
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const t = target.toLowerCase();

  const subAt = t.indexOf(q);
  if (subAt >= 0) {
    const indices = Array.from({ length: q.length }, (_v, i) => subAt + i);
    let score = 1000 - subAt * 4 - (target.length - q.length);
    if (subAt === 0) score += 200;
    else if (/[\s/_\-.]/.test(t[subAt - 1])) score += 100;
    return { score, indices };
  }

  const indices: number[] = [];
  let ti = 0;
  let score = 0;
  let prevMatched = -2;
  for (let qi = 0; qi < q.length; qi++) {
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === q[qi]) {
        found = ti;
        ti++;
        break;
      }
      ti++;
    }
    if (found < 0) return null;
    indices.push(found);
    score += 10;
    if (found === prevMatched + 1) score += 15; // contiguous run
    if (found === 0 || /[\s/_\-.]/.test(t[found - 1])) score += 12; // segment start
    score -= Math.min(found, 40) * 0.2; // prefer earlier
    prevMatched = found;
  }
  score -= (target.length - q.length) * 0.5;
  return { score, indices };
}

export interface QuickCandidate {
  path: string;
  /** Display name (basename without extension). */
  name: string;
  dir: string;
  score: number;
  /** Highlight indices into `name`. */
  nameIndices: number[];
}

/** Rank note paths for the quick switcher against a query. */
export function rankQuickSwitch(query: string, paths: string[], limit = 50): QuickCandidate[] {
  const out: QuickCandidate[] = [];
  for (const path of paths) {
    const slash = path.lastIndexOf("/");
    const base = slash >= 0 ? path.slice(slash + 1) : path;
    const dir = slash >= 0 ? path.slice(0, slash) : "";
    const name = base.replace(/\.(md|markdown|txt)$/i, "");
    if (!query.trim()) {
      out.push({ path, name, dir, score: 0, nameIndices: [] });
      continue;
    }
    const byName = fuzzyMatch(query, name);
    const byPath = fuzzyMatch(query, path);
    if (!byName && !byPath) continue;
    // Name matches weigh far more than directory matches.
    const score = Math.max(byName ? byName.score + 500 : -Infinity, byPath?.score ?? -Infinity);
    out.push({ path, name, dir, score, nameIndices: byName?.indices ?? [] });
  }
  if (query.trim()) {
    out.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path, "zh-Hans-CN"));
  }
  return out.slice(0, limit);
}
