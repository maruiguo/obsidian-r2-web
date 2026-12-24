import { err, isHiddenPath, isTextPath, json, toKey, validatePath, type Env } from "../_shared";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const raw = new URL(context.request.url).searchParams.get("path");
  const path = validatePath(raw);
  if (!path) return err("路径不合法", 400);
  if (isHiddenPath(path)) return err("不允许访问隐藏路径", 400);
  if (!isTextPath(path)) return err("只允许读取 .md/.markdown/.txt 文件", 400);

  const obj = await context.env.VAULT_BUCKET.get(toKey(context.env, path));
  if (!obj) return err("文件不存在", 404);
  const content = await obj.text();
  return json({ path, content, etag: obj.etag, uploaded: obj.uploaded.toISOString() });
};

interface PutBody {
  path?: unknown;
  content?: unknown;
  etag?: unknown;
  force?: unknown;
}

export const onRequestPut: PagesFunction<Env> = async (context) => {
  let body: PutBody;
  try {
    body = (await context.request.json()) as PutBody;
  } catch {
    return err("请求体不是合法 JSON", 400);
  }
  const path = validatePath(body.path);
  if (!path) return err("路径不合法", 400);
  if (isHiddenPath(path)) return err("不允许写入隐藏路径", 400);
  if (!isTextPath(path)) return err("只允许写入 .md/.markdown/.txt 文件", 400);
  if (typeof body.content !== "string") return err("content 必须是字符串", 400);

  // Normalize: strip BOM, CRLF/CR -> LF.
  const content = body.content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const key = toKey(context.env, path);
  const bucket = context.env.VAULT_BUCKET;
  const putOptions: R2PutOptions = {
    httpMetadata: { contentType: "text/markdown; charset=utf-8" },
  };

  const etag = typeof body.etag === "string" && body.etag ? body.etag : undefined;
  const force = body.force === true;

  let result: R2Object | null;
  if (etag && !force) {
    // Optimistic lock: only write if the remote object is still the version we read.
    result = await bucket.put(key, content, { ...putOptions, onlyIf: { etagMatches: etag } });
    if (!result) return err("远端文件已被修改（ETag 冲突）", 409);
  } else if (!force) {
    const existing = await bucket.head(key);
    if (existing) return err("文件已存在", 409);
    result = await bucket.put(key, content, putOptions);
  } else {
    result = await bucket.put(key, content, putOptions);
  }
  if (!result) return err("写入失败（条件不满足）", 409);
  return json({ path, etag: result.etag, uploaded: result.uploaded.toISOString() });
};
