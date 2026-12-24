import { err, json, scanNotes, type Env } from "../_shared";

// GET /api/search?q=关键词
//
// Full-text search by scanning every text note server-side. Cost: roughly one
// R2 read per note in the vault per search — fine for a personal vault, and
// the response reports how many files were scanned. Case-insensitive
// substring match only (no regex).

const MAX_RESULT_FILES = 50;
const MAX_MATCHES_PER_FILE = 5;

interface Match {
  line: number;
  text: string;
}
interface ResultFile {
  path: string;
  matches: Match[];
}

function snippet(line: string, index: number, queryLength: number): string {
  const trimmed = line.trim();
  if (trimmed.length <= 200) return trimmed;
  const start = Math.max(0, index - 80);
  const end = Math.min(trimmed.length, index + queryLength + 80);
  return `${start > 0 ? "…" : ""}${trimmed.slice(start, end)}${end < trimmed.length ? "…" : ""}`;
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const q = (new URL(context.request.url).searchParams.get("q") ?? "").trim();
  if (!q) return err("缺少搜索关键词 q", 400);
  if (q.length > 200) return err("关键词过长", 400);
  const needle = q.toLowerCase();

  const results: ResultFile[] = [];
  const stats = await scanNotes(context.env, (path, text) => {
    const matches: Match[] = [];
    const lines = text.split("\n");
    for (let i = 0; i < lines.length && matches.length < MAX_MATCHES_PER_FILE; i++) {
      const at = lines[i].toLowerCase().indexOf(needle);
      if (at >= 0) matches.push({ line: i + 1, text: snippet(lines[i], at, q.length) });
    }
    if (matches.length) results.push({ path, matches });
    return results.length < MAX_RESULT_FILES;
  });
  results.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));

  return json({
    query: q,
    results: results.slice(0, MAX_RESULT_FILES),
    scanned: stats.scanned,
    skippedLarge: stats.skippedLarge,
    totalFiles: stats.totalFiles,
    truncated:
      results.length >= MAX_RESULT_FILES &&
      stats.scanned + stats.skippedLarge < stats.totalFiles,
  });
};
