import { err, isHiddenPath, isTextPath, json, listAll, type Env } from "../_shared";

// GET /api/search?q=关键词
//
// Full-text search by scanning every text note server-side. Cost: roughly one
// R2 read per note in the vault per search — fine for a personal vault, and
// the response reports how many files were scanned. Case-insensitive
// substring match only (no regex).

const MAX_FILE_BYTES = 1024 * 1024; // skip (and count) notes larger than 1MB
const MAX_RESULT_FILES = 50;
const MAX_MATCHES_PER_FILE = 5;
const CONCURRENCY = 8;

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

  const objects = await listAll(context.env, "");
  const candidates = objects
    .filter((o) => !o.rel.endsWith("/") && !isHiddenPath(o.rel) && isTextPath(o.rel))
    .sort((a, b) => a.rel.localeCompare(b.rel, "zh-Hans-CN"));

  const results: ResultFile[] = [];
  let scanned = 0;
  let skippedLarge = 0;
  let truncated = false;
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      if (results.length >= MAX_RESULT_FILES) {
        truncated = true;
        return;
      }
      const index = next++;
      if (index >= candidates.length) return;
      const candidate = candidates[index];
      if (candidate.size > MAX_FILE_BYTES) {
        skippedLarge++;
        continue;
      }
      let text: string;
      try {
        const obj = await context.env.VAULT_BUCKET.get(candidate.key);
        if (!obj) continue;
        text = await obj.text();
      } catch {
        continue;
      }
      scanned++;
      const matches: Match[] = [];
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && matches.length < MAX_MATCHES_PER_FILE; i++) {
        const at = lines[i].toLowerCase().indexOf(needle);
        if (at >= 0) matches.push({ line: i + 1, text: snippet(lines[i], at, q.length) });
      }
      if (matches.length) results.push({ path: candidate.rel, matches });
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  if (results.length >= MAX_RESULT_FILES && next < candidates.length) truncated = true;
  results.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));

  return json({
    query: q,
    results: results.slice(0, MAX_RESULT_FILES),
    scanned,
    skippedLarge,
    totalFiles: candidates.length,
    truncated,
  });
};
