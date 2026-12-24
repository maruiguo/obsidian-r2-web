import {
  copyObjects,
  err,
  isHiddenPath,
  json,
  listAll,
  toKey,
  validatePath,
  type Env,
} from "../_shared";

// POST /api/fs { action: "mkdir" | "rename" | "delete" | "purge", path, to? }
// delete = soft delete into .trash/ (keeps original relative path).
// purge  = permanent delete, only inside .trash/.

interface FsBody {
  action?: unknown;
  path?: unknown;
  to?: unknown;
}

function timestampSuffix(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/** Insert "-<timestamp>" before the extension (or append for folders). */
function withTimestamp(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  const ts = timestampSuffix();
  if (dot > slash + 1) return `${path.slice(0, dot)}-${ts}${path.slice(dot)}`;
  return `${path}-${ts}`;
}

async function exists(env: Env, rel: string): Promise<boolean> {
  if (await env.VAULT_BUCKET.head(toKey(env, rel))) return true;
  const children = await listAll(env, rel + "/");
  return children.length > 0;
}

/**
 * Move a file or folder (all objects under path, incl. placeholder) to dest.
 * Copies everything first; only deletes sources when every copy succeeded.
 * On failure returns a report instead of pretending success.
 */
async function move(env: Env, from: string, dest: string): Promise<Response | null> {
  const fileObj = await env.VAULT_BUCKET.head(toKey(env, from));
  const children = await listAll(env, from + "/");
  if (!fileObj && children.length === 0) return err("源路径不存在", 404);

  const pairs: { fromKey: string; toKey: string; path: string }[] = [];
  if (fileObj) {
    pairs.push({ fromKey: toKey(env, from), toKey: toKey(env, dest), path: from });
  }
  for (const child of children) {
    const suffix = child.rel.slice(from.length); // starts with "/"
    pairs.push({ fromKey: child.key, toKey: toKey(env, dest + suffix), path: child.rel });
  }

  const report = await copyObjects(env, pairs);
  if (report.failed.length > 0) {
    return err("复制阶段部分失败，源文件未删除", 500, {
      completed: report.completed,
      failed: report.failed,
    });
  }
  try {
    await env.VAULT_BUCKET.delete(pairs.map((p) => p.fromKey));
  } catch (e) {
    return err("已复制到目标，但删除源失败（两边都存在，请手动核对）", 500, {
      completed: report.completed,
      failed: [{ path: from, error: e instanceof Error ? e.message : String(e) }],
    });
  }
  return null;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const env = context.env;
  let body: FsBody;
  try {
    body = (await context.request.json()) as FsBody;
  } catch {
    return err("请求体不是合法 JSON", 400);
  }
  const action = body.action;
  const path = validatePath(body.path);
  if (!path) return err("路径不合法", 400);

  if (action === "mkdir") {
    if (isHiddenPath(path)) return err("不允许创建隐藏路径", 400);
    if (await exists(env, path)) return err("路径已存在", 409);
    await env.VAULT_BUCKET.put(toKey(env, path + "/"), new Uint8Array(0));
    return json({ ok: true, path });
  }

  if (action === "rename") {
    const to = validatePath(body.to);
    if (!to) return err("目标路径不合法", 400);
    if (isHiddenPath(path) || isHiddenPath(to)) return err("不允许涉及隐藏路径", 400);
    if (to === path) return err("目标与源相同", 400);
    if (to.startsWith(path + "/")) return err("不能把文件夹移动到自身内部", 400);
    if (!(await exists(env, path))) return err("源路径不存在", 404);
    if (await exists(env, to)) return err("目标路径已存在", 409);
    const failure = await move(env, path, to);
    if (failure) return failure;
    return json({ ok: true, path: to });
  }

  if (action === "delete") {
    if (isHiddenPath(path)) return err("不允许删除隐藏路径（彻底删除请用 purge 清理 .trash）", 400);
    if (!(await exists(env, path))) return err("源路径不存在", 404);
    let dest = `.trash/${path}`;
    if (await exists(env, dest)) dest = withTimestamp(dest);
    const failure = await move(env, path, dest);
    if (failure) return failure;
    return json({ ok: true, trashedTo: dest });
  }

  if (action === "purge") {
    if (!path.startsWith(".trash/")) return err("purge 只允许删除 .trash/ 内的对象", 400);
    const fileObj = await env.VAULT_BUCKET.head(toKey(env, path));
    const children = await listAll(env, path + "/");
    if (!fileObj && children.length === 0) return err("源路径不存在", 404);
    const keys = children.map((c) => c.key);
    if (fileObj) keys.push(toKey(env, path));
    await env.VAULT_BUCKET.delete(keys);
    return json({ ok: true, deleted: keys.length });
  }

  return err("未知 action", 400);
};
