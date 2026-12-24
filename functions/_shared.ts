// Shared helpers for Pages Functions. Files starting with "_" are not routes.

export interface Env {
  VAULT_BUCKET: R2Bucket;
  VAULT_PREFIX?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ALLOW_UNAUTHENTICATED?: string;
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function err(message: string, status: number, extra?: Record<string, unknown>): Response {
  return json({ error: message, ...(extra ?? {}) }, status);
}

/** Vault root prefix inside the bucket, without leading/trailing slashes ("" = bucket root). */
export function vaultPrefix(env: Env): string {
  return (env.VAULT_PREFIX ?? "").trim().replace(/^\/+|\/+$/g, "");
}

export function toKey(env: Env, relPath: string): string {
  const prefix = vaultPrefix(env);
  return prefix ? `${prefix}/${relPath}` : relPath;
}

/** Key -> path relative to vault root, or null if outside the prefix. */
export function toRel(env: Env, key: string): string | null {
  const prefix = vaultPrefix(env);
  if (!prefix) return key;
  if (key === prefix) return "";
  if (key.startsWith(prefix + "/")) return key.slice(prefix.length + 1);
  return null;
}

export function isHiddenPath(path: string): boolean {
  return path.split("/").some((seg) => seg.startsWith(".") && seg !== "." && seg !== "..");
}

/**
 * Validate a client-supplied vault-relative path.
 * Rejects absolute paths, "..", backslashes, empty/dot segments and control chars.
 * Returns the cleaned path or null.
 */
export function validatePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const path = raw.trim();
  if (!path || path.length > 1024) return null;
  if (path.startsWith("/") || path.endsWith("/")) return null;
  if (path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) return null;
  const segments = path.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return null;
  }
  return segments.join("/");
}

export const TEXT_EXTS = [".md", ".markdown", ".txt"];

export function isTextPath(path: string): boolean {
  const lower = path.toLowerCase();
  return TEXT_EXTS.some((ext) => lower.endsWith(ext));
}

export interface ListedObject {
  key: string;
  rel: string;
  size: number;
  etag: string;
  uploaded: string;
}

/** List every object under a vault-relative prefix ("" = whole vault), following cursors. */
export async function listAll(env: Env, relPrefix: string): Promise<ListedObject[]> {
  const prefix = vaultPrefix(env);
  const listPrefix = relPrefix
    ? toKey(env, relPrefix)
    : prefix
      ? prefix + "/"
      : undefined;
  const out: ListedObject[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await env.VAULT_BUCKET.list({ prefix: listPrefix, cursor, limit: 1000 });
    for (const obj of page.objects) {
      const rel = toRel(env, obj.key);
      if (rel === null || rel === "") continue;
      out.push({
        key: obj.key,
        rel,
        size: obj.size,
        etag: obj.etag,
        uploaded: obj.uploaded.toISOString(),
      });
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return out;
}

export interface ScanStats {
  scanned: number;
  skippedLarge: number;
  totalFiles: number;
}

/**
 * Scan every text note in the vault (concurrency-limited), invoking
 * `visit(path, text)` for each. Returning false from visit stops the scan
 * early (used by search truncation). Notes over 1MB are skipped and counted.
 * Cost: roughly one R2 read per note — shared by /api/search and /api/tags.
 */
export async function scanNotes(
  env: Env,
  visit: (path: string, text: string) => boolean,
): Promise<ScanStats> {
  const MAX_FILE_BYTES = 1024 * 1024;
  const CONCURRENCY = 8;
  const objects = await listAll(env, "");
  const candidates = objects
    .filter((o) => !o.rel.endsWith("/") && !isHiddenPath(o.rel) && isTextPath(o.rel))
    .sort((a, b) => a.rel.localeCompare(b.rel, "zh-Hans-CN"));
  let scanned = 0;
  let skippedLarge = 0;
  let next = 0;
  let stopped = false;

  async function worker(): Promise<void> {
    for (;;) {
      if (stopped) return;
      const index = next++;
      if (index >= candidates.length) return;
      const candidate = candidates[index];
      if (candidate.size > MAX_FILE_BYTES) {
        skippedLarge++;
        continue;
      }
      let text: string;
      try {
        const obj = await env.VAULT_BUCKET.get(candidate.key);
        if (!obj) continue;
        text = await obj.text();
      } catch {
        continue;
      }
      scanned++;
      if (!visit(candidate.rel, text)) stopped = true;
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return { scanned, skippedLarge, totalFiles: candidates.length };
}

export interface MoveReport {
  completed: string[];
  failed: { path: string; error: string }[];
}

/**
 * Copy objects to new keys (pairs of [fromKey, toKey, displayPath]).
 * Does not delete sources; caller deletes only after all copies succeed.
 */
export async function copyObjects(
  env: Env,
  pairs: { fromKey: string; toKey: string; path: string }[],
): Promise<MoveReport> {
  const report: MoveReport = { completed: [], failed: [] };
  for (const pair of pairs) {
    try {
      const obj = await env.VAULT_BUCKET.get(pair.fromKey);
      if (!obj) throw new Error("源对象不存在");
      await env.VAULT_BUCKET.put(pair.toKey, obj.body, {
        httpMetadata: obj.httpMetadata,
        customMetadata: obj.customMetadata,
      });
      report.completed.push(pair.path);
    } catch (e) {
      report.failed.push({ path: pair.path, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}
