import { err, isHiddenPath, toKey, validatePath, type Env } from "../_shared";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json",
  ".zip": "application/zip",
};

function contentTypeFor(path: string, fallback?: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : "";
  return MIME[ext] ?? fallback ?? "application/octet-stream";
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const raw = new URL(context.request.url).searchParams.get("path");
  const path = validatePath(raw);
  if (!path) return err("路径不合法", 400);
  if (isHiddenPath(path)) return err("不允许访问隐藏路径", 400);

  const rangeHeader = context.request.headers.get("range");
  let range: R2Range | undefined;
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (m && (m[1] !== "" || m[2] !== "")) {
      if (m[1] === "") {
        range = { suffix: Number(m[2]) };
      } else if (m[2] === "") {
        range = { offset: Number(m[1]) };
      } else {
        const offset = Number(m[1]);
        range = { offset, length: Number(m[2]) - offset + 1 };
      }
    }
  }

  const obj = await context.env.VAULT_BUCKET.get(toKey(context.env, path), range ? { range } : undefined);
  if (!obj) return err("文件不存在", 404);

  const headers = new Headers();
  headers.set("content-type", contentTypeFor(path, obj.httpMetadata?.contentType));
  headers.set("cache-control", "private, max-age=3600");
  headers.set("etag", obj.httpEtag);
  headers.set("accept-ranges", "bytes");

  let status = 200;
  if (range && obj.range) {
    const r = obj.range as { offset?: number; length?: number; suffix?: number };
    const offset = r.suffix !== undefined ? obj.size - r.suffix : (r.offset ?? 0);
    const length = r.length ?? obj.size - offset;
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set("content-length", String(length));
    status = 206;
  } else {
    headers.set("content-length", String(obj.size));
  }
  return new Response(obj.body, { status, headers });
};
