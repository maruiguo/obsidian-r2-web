// Obsidian tag parsing (pure functions, unit-tested in tests/phase3.test.ts).
//
// Sources:
//  - YAML frontmatter `tags:` / `tag:` (inline list, comma list, single
//    value, or block list). A leading "#" on values is tolerated.
//  - Body `#标签`: Obsidian rules — the tag must contain at least one
//    non-numeric character (#123 is not a tag, #2024plan is), may contain
//    letters/digits/underscore/hyphen and nested "/" segments (#a/b).
//    Heading lines, fenced/inline code, URLs, wikilink anchors and markdown
//    link destinations are excluded.

function cleanTagValue(raw: string): string | null {
  let value = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (value.startsWith("#")) value = value.slice(1);
  return isValidTag(value) ? value : null;
}

export function isValidTag(tag: string): boolean {
  if (!tag || tag.length > 100) return false;
  if (!/^[\p{L}\p{N}_\-/]+$/u.test(tag)) return false;
  if (tag.startsWith("/") || tag.endsWith("/") || tag.includes("//")) return false;
  // Must contain at least one letter or underscore (pure numbers aren't tags).
  if (!/[\p{L}_]/u.test(tag)) return false;
  return true;
}

/** Split markdown into frontmatter block (without fences) and body. */
export function splitFrontmatter(markdown: string): { frontmatter: string | null; body: string } {
  const lines = markdown.split("\n");
  if (lines[0]?.trim() !== "---") return { frontmatter: null, body: markdown };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---" || lines[i].trim() === "...") {
      return { frontmatter: lines.slice(1, i).join("\n"), body: lines.slice(i + 1).join("\n") };
    }
  }
  return { frontmatter: null, body: markdown };
}

function parseFrontmatterTags(frontmatter: string): string[] {
  const tags: string[] = [];
  const lines = frontmatter.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(tags?)\s*:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const value = m[2].trim();
    if (value.startsWith("[")) {
      // Inline list: [a, b, "c"]
      const inner = value.replace(/^\[/, "").replace(/\]$/, "");
      for (const part of inner.split(",")) {
        const tag = cleanTagValue(part);
        if (tag) tags.push(tag);
      }
    } else if (value) {
      // Single value or comma/space separated list.
      for (const part of value.split(/[,\s]+/)) {
        const tag = cleanTagValue(part);
        if (tag) tags.push(tag);
      }
    } else {
      // Block list:
      // tags:
      //   - a
      //   - b
      for (let j = i + 1; j < lines.length; j++) {
        const item = /^\s+-\s+(.+)$/.exec(lines[j]) ?? /^-\s+(.+)$/.exec(lines[j]);
        if (!item) break;
        const tag = cleanTagValue(item[1]);
        if (tag) tags.push(tag);
        i = j;
      }
    }
  }
  return tags;
}

function parseBodyTags(body: string): string[] {
  // Remove fenced code blocks.
  let text = body.replace(/(^|\n)(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)/g, "\n");
  // Remove inline code spans.
  text = text.replace(/`+[^`]*?`+/g, " ");
  // Remove wikilinks/embeds (anchors like [[note#heading]] aren't tags).
  text = text.replace(/!?\[\[[^\]]*\]\]/g, " ");
  // Remove markdown link/image destinations: ](url) and bare URLs/autolinks.
  text = text.replace(/\]\([^)]*\)/g, "]");
  text = text.replace(/https?:\/\/\S+/g, " ");
  text = text.replace(/<[^>\s]+>/g, " ");

  const tags: string[] = [];
  for (const line of text.split("\n")) {
    // Heading lines: the leading #s are markers, not tags. (A #tag later in
    // a heading line is also skipped — Obsidian doesn't index those either
    // in practice, and this avoids false positives from "# 标题 #1".)
    if (/^\s{0,3}#{1,6}\s/.test(line)) continue;
    // Tag must be at line start or preceded by whitespace/opening punctuation,
    // so "a#b" and "C#" don't count.
    const re = /(^|[\s(\[（【"'“‘>])#([^\s#]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      // Cut the token at the first character that can't be in a tag
      // (handles "#标签，还有" and "#tag." alike).
      const token = m[2].split(/[^\p{L}\p{N}_\-/]/u)[0];
      if (isValidTag(token)) tags.push(token);
    }
  }
  return tags;
}

/**
 * All tags in a note (without "#"), de-duplicated case-insensitively,
 * first-seen casing preserved. Nested tags are returned as written
 * (e.g. "a/b"); parent expansion is the caller's job.
 */
export function parseTags(markdown: string): string[] {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const all = [
    ...(frontmatter ? parseFrontmatterTags(frontmatter) : []),
    ...parseBodyTags(body),
  ];
  const seen = new Map<string, string>();
  for (const tag of all) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) seen.set(key, tag);
  }
  return [...seen.values()];
}

/** Expand nested tags with their parents: "a/b/c" -> ["a", "a/b", "a/b/c"]. */
export function expandNestedTag(tag: string): string[] {
  const parts = tag.split("/");
  const out: string[] = [];
  for (let i = 1; i <= parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}
