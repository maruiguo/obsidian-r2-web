import { json, scanNotes, type Env } from "../_shared";
import { expandNestedTag, parseTags } from "../_tags";

// GET /api/tags
//
// Tag index by scanning every text note server-side (same cost profile as
// /api/search: roughly one R2 read per note). Parses Obsidian body tags and
// YAML frontmatter tags/tag. Nested tags count towards their parents
// (#a/b also counts for #a), matching Obsidian. Tag identity is
// case-insensitive; first-seen casing is kept for display.

interface TagEntry {
  tag: string;
  count: number;
  files: string[];
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const byKey = new Map<string, TagEntry>();
  const stats = await scanNotes(context.env, (path, text) => {
    for (const tag of parseTags(text)) {
      for (const expanded of expandNestedTag(tag)) {
        const key = expanded.toLowerCase();
        let entry = byKey.get(key);
        if (!entry) {
          entry = { tag: expanded, count: 0, files: [] };
          byKey.set(key, entry);
        }
        if (!entry.files.includes(path)) {
          entry.files.push(path);
          entry.count = entry.files.length;
        }
      }
    }
    return true;
  });

  const tags = [...byKey.values()]
    .map((entry) => ({
      ...entry,
      files: entry.files.sort((a, b) => a.localeCompare(b, "zh-Hans-CN")),
    }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"));

  return json({
    tags,
    scanned: stats.scanned,
    skippedLarge: stats.skippedLarge,
    totalFiles: stats.totalFiles,
  });
};
