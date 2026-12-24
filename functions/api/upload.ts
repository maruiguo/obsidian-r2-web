import { err, json, toKey, type Env } from "../_shared";

// POST /api/upload  (multipart/form-data, field "file")
// Stores an image under assets/ at the vault root. Never overwrites:
// name collisions get a short random suffix.

const MAX_BYTES = 20 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};
const EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/x-ms-bmp": ".bmp",
};

/** Keep Chinese and other readable chars; strip path separators and hostiles. */
function sanitizeFilename(raw: string, fallbackExt: string): string {
  let name = raw.split(/[\\/]/).pop() ?? "";
  name = name
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/^\.+/, "")
    .trim();
  const dot = name.lastIndexOf(".");
  let stem = dot > 0 ? name.slice(0, dot) : name;
  let ext = dot > 0 ? name.slice(dot).toLowerCase() : "";
  if (!MIME_BY_EXT[ext]) ext = fallbackExt;
  stem = stem.replace(/\.+$/, "").trim();
  if (!stem) stem = "image";
  if (stem.length > 80) stem = stem.slice(0, 80);
  return stem + ext;
}

function timestampName(ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `paste-${stamp}${ext}`;
}

function shortSuffix(): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const contentType = context.request.headers.get("content-type") ?? "";
  if (!contentType.includes("multipart/form-data")) {
    return err("请用 multipart/form-data 上传（字段名 file）", 400);
  }
  let form: FormData;
  try {
    form = await context.request.formData();
  } catch {
    return err("请求体不是合法的 multipart 表单", 400);
  }
  const file = form.get("file") as File | string | null;
  if (!file || typeof file === "string") return err("缺少 file 字段", 400);
  if (file.size === 0) return err("文件为空", 400);
  if (file.size > MAX_BYTES) return err("图片超过 20MB 上限", 413);

  const mimeExt = EXT_BY_MIME[(file.type || "").toLowerCase()];
  const rawExt = (() => {
    const dot = file.name.lastIndexOf(".");
    return dot > 0 ? file.name.slice(dot).toLowerCase() : "";
  })();
  if (!mimeExt && !MIME_BY_EXT[rawExt]) {
    return err("只允许上传图片（png/jpg/jpeg/gif/webp/svg/avif/bmp）", 415);
  }

  let filename = sanitizeFilename(file.name, mimeExt ?? rawExt);
  // Clipboard screenshots usually arrive as a generic "image.png"; give them
  // a timestamped name instead of piling up collisions on one stem.
  if (/^image\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(filename)) {
    filename = timestampName(filename.slice(filename.lastIndexOf(".")));
  }

  const bucket = context.env.VAULT_BUCKET;
  let relPath = `assets/${filename}`;
  if (await bucket.head(toKey(context.env, relPath))) {
    const dot = filename.lastIndexOf(".");
    const stem = filename.slice(0, dot);
    const ext = filename.slice(dot);
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = `assets/${stem}-${shortSuffix()}${ext}`;
      if (!(await bucket.head(toKey(context.env, candidate)))) {
        relPath = candidate;
        break;
      }
      if (attempt === 7) return err("文件名冲突过多，请改名后重试", 409);
    }
  }

  const ext = relPath.slice(relPath.lastIndexOf(".")).toLowerCase();
  const result = await bucket.put(toKey(context.env, relPath), await file.arrayBuffer(), {
    httpMetadata: { contentType: MIME_BY_EXT[ext] ?? file.type ?? "application/octet-stream" },
  });
  if (!result) return err("上传写入失败", 500);
  return json({ path: relPath, name: relPath.slice("assets/".length), size: file.size });
};
