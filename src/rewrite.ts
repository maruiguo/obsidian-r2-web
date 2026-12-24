// Image embed rewriting so Vditor IR mode can display vault images, with an
// exact inverse on save.
//
//   ![[img.png]]            -> ![img.png](/api/asset?path=attachments%2Fimg.png)
//   ![[img.png|300]]        -> ![300](/api/asset?path=...)
//   ![](../assets/img.png)  -> ![](/api/asset?path=...)
//
// A mapping table keyed by (resolved asset path + alt text) records the exact
// original snippet, so saving restores the original form byte-for-byte.
// Unresolvable embeds are left untouched. Plain [[wikilinks]] are not touched.

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif"];

function isImage(name: string): boolean {
  const lower = name.toLowerCase();
  return IMAGE_EXTS.some((e) => lower.endsWith(e));
}

function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

/** Join + normalize "." and ".." segments; null if it escapes the vault root. */
function normalizeJoin(baseDir: string, rel: string): string | null {
  const parts = (baseDir ? baseDir.split("/") : []).concat(rel.split("/"));
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join("/");
}

export class ImageRewriter {
  private byBasename = new Map<string, string[]>();
  private allPaths: string[] = [];
  /** key: `${assetPath}\n${alt}` -> original snippet */
  private originals = new Map<string, string>();
  /** fallback key: assetPath -> first original snippet */
  private originalsByPath = new Map<string, string>();

  constructor(filePaths: string[]) {
    this.allPaths = filePaths;
    for (const p of filePaths) {
      const base = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
      const list = this.byBasename.get(base) ?? [];
      list.push(p);
      this.byBasename.set(base, list);
    }
    for (const list of this.byBasename.values()) {
      list.sort((a, b) => a.length - b.length || a.localeCompare(b));
    }
  }

  /** Obsidian-style resolution: exact path, then shortest suffix/basename match. */
  resolve(target: string, notePath: string): string | null {
    const clean = target.trim();
    if (!clean) return null;
    const noteDir = dirname(notePath);
    const candidates: (string | null)[] = [
      normalizeJoin(noteDir, clean),
      normalizeJoin("", clean),
    ];
    for (const c of candidates) {
      if (c && this.allPaths.includes(c)) return c;
    }
    if (clean.includes("/")) {
      const suffix = "/" + clean.replace(/^\.\//, "");
      const matches = this.allPaths
        .filter((p) => p.endsWith(suffix))
        .sort((a, b) => a.length - b.length || a.localeCompare(b));
      if (matches.length) return matches[0];
      return null;
    }
    const matches = this.byBasename.get(clean.toLowerCase());
    return matches?.[0] ?? null;
  }

  private remember(assetPath: string, alt: string, original: string): string {
    this.originals.set(`${assetPath}\n${alt}`, original);
    if (!this.originalsByPath.has(assetPath)) this.originalsByPath.set(assetPath, original);
    return `![${alt}](/api/asset?path=${encodeURIComponent(assetPath)})`;
  }

  /** Markdown as stored in the vault -> markdown shown in the editor. */
  toEditor(markdown: string, notePath: string): string {
    let out = markdown.replace(
      /!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g,
      (whole, target: string, alias?: string) => {
        const name = target.trim();
        if (!isImage(name)) return whole;
        const resolved = this.resolve(name, notePath);
        if (!resolved) return whole;
        const alt = alias ?? name.slice(name.lastIndexOf("/") + 1);
        return this.remember(resolved, alt, whole);
      },
    );
    out = out.replace(
      /!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g,
      (whole, alt: string, src: string, title?: string) => {
        if (/^(https?:|data:|blob:|\/api\/|\/)/i.test(src)) return whole;
        let decoded: string;
        try {
          decoded = decodeURIComponent(src);
        } catch {
          return whole;
        }
        if (!isImage(decoded)) return whole;
        const resolved = this.resolve(decoded, notePath);
        if (!resolved) return whole;
        if (title) {
          // Keep title in the rewritten form; remember whole original.
          this.originals.set(`${resolved}\n${alt}`, whole);
          if (!this.originalsByPath.has(resolved)) this.originalsByPath.set(resolved, whole);
          return `![${alt}](/api/asset?path=${encodeURIComponent(resolved)}${title})`;
        }
        return this.remember(resolved, alt, whole);
      },
    );
    return out;
  }

  /** Markdown from the editor -> markdown as stored in the vault. */
  toVault(markdown: string): string {
    return markdown.replace(
      /!\[([^\]]*)\]\(\/api\/asset\?path=([^)\s]+?)(\s+"[^"]*")?\)/g,
      (whole, alt: string, encoded: string) => {
        let assetPath: string;
        try {
          assetPath = decodeURIComponent(encoded);
        } catch {
          return whole;
        }
        return (
          this.originals.get(`${assetPath}\n${alt}`) ??
          this.originalsByPath.get(assetPath) ??
          whole
        );
      },
    );
  }
}
