// Vault markdown <-> editor markdown rewriting, with exact inverse on save.
//
// Images (so Vditor IR mode can display vault images):
//   ![[img.png]]            -> ![img.png](/api/asset?path=attachments%2Fimg.png)
//   ![[img.png|300]]        -> ![300](/api/asset?path=...)
//   ![](../assets/img.png)  -> ![](/api/asset?path=...)
//
// Wikilinks (so they render as clickable links in IR mode):
//   [[笔记]]                -> [笔记](#vault-open/%E7%AC%94%E8%AE%B0)
//   [[folder/笔记|别名]]    -> [别名](#vault-open/folder%2F...)
//   [[笔记#标题]]           -> [笔记#标题](#vault-open/...%23...)
//   [[img.png]]             -> [img.png](#vault-asset/...) when it resolves
//                              to a non-text file
//
// A mapping table keyed by (note path + editor snippet identity) records the
// exact original snippet, so saving restores the original form byte-for-byte.
// Unresolvable embeds/links are still rewritten for wikilinks (so the UI can
// offer to create the target) but left untouched for images. Content inside
// fenced code blocks and inline code is never rewritten.

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif"];
const TEXT_EXTS = [".md", ".markdown", ".txt"];

function hasExt(name: string, exts: string[]): boolean {
  const lower = name.toLowerCase();
  return exts.some((e) => lower.endsWith(e));
}
export function isImageName(name: string): boolean {
  return hasExt(name, IMAGE_EXTS);
}
function isTextName(name: string): boolean {
  return hasExt(name, TEXT_EXTS);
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

/**
 * Relative markdown path from a note to a vault file, e.g.
 * relativeRef("a/b/note.md", "assets/x.png") === "../../assets/x.png".
 * Segments are encodeURI'd (Chinese stays readable, spaces become %20).
 */
export function relativeRef(notePath: string, targetPath: string): string {
  const fromDir = dirname(notePath);
  const fromParts = fromDir ? fromDir.split("/") : [];
  const toParts = targetPath.split("/");
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common++;
  }
  const ups = fromParts.length - common;
  const rel = [...Array(ups).fill(".."), ...toParts.slice(common)].join("/");
  // Encode only characters that break markdown link syntax; keep Chinese
  // (and other readable text) as-is for readability in the vault file.
  const encodeSegment = (seg: string): string =>
    seg.replace(/[\s#?()[\]<>"`{}|^\\%]/g, (c) =>
      "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"),
    );
  return rel.split("/").map((seg) => (seg === ".." ? seg : encodeSegment(seg))).join("/");
}

interface Original {
  snippet: string;
  /** For wikilinks: the raw inner target (with #heading), to rebuild if the
   *  display text was edited. */
  wikiInner?: string;
  wikiDisplay?: string;
}

export class VaultRewriter {
  private byBasename = new Map<string, string[]>();
  private allPaths: string[] = [];
  /** key: `${notePath}\n${kind}\n${identity}\n${display}` */
  private originals = new Map<string, Original>();
  /** fallback key: `${notePath}\n${kind}\n${identity}` (first seen) */
  private originalsByIdentity = new Map<string, Original>();

  constructor(filePaths: string[]) {
    this.updateFiles(filePaths);
  }

  /** Refresh the known file list without losing rewrite mappings. */
  updateFiles(filePaths: string[]): void {
    this.allPaths = filePaths;
    this.byBasename.clear();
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
    if (!matches?.length) return null;
    // Prefer a same-directory (or subtree) match over a shorter path elsewhere.
    if (noteDir) {
      const local = matches.find((p) => p.startsWith(noteDir + "/"));
      if (local) return local;
    }
    return matches[0];
  }

  /**
   * Resolve a wikilink target to a note path. The .md suffix is optional;
   * full relative path wins, then shortest filename match (Obsidian rules).
   */
  resolveNote(target: string, notePath: string): string | null {
    const clean = target.trim().replace(/^\.\//, "");
    if (!clean) return null;
    const variants = isTextName(clean) ? [clean] : [clean, `${clean}.md`, `${clean}.markdown`];
    for (const variant of variants) {
      const resolved = this.resolve(variant, notePath);
      if (resolved && isTextName(resolved)) return resolved;
    }
    return null;
  }

  private remember(
    notePath: string,
    kind: "img" | "wiki",
    identity: string,
    display: string,
    original: Original,
  ): void {
    this.originals.set(`${notePath}\n${kind}\n${identity}\n${display}`, original);
    const fallbackKey = `${notePath}\n${kind}\n${identity}`;
    if (!this.originalsByIdentity.has(fallbackKey)) {
      this.originalsByIdentity.set(fallbackKey, original);
    }
  }

  private recall(
    notePath: string,
    kind: "img" | "wiki",
    identity: string,
    display: string,
  ): Original | undefined {
    return (
      this.originals.get(`${notePath}\n${kind}\n${identity}\n${display}`) ??
      this.originalsByIdentity.get(`${notePath}\n${kind}\n${identity}`)
    );
  }

  /**
   * Register an uploaded image so the editor shows it via /api/asset while
   * the vault keeps the standard relative-path reference. Returns the editor
   * snippet to insert.
   */
  registerUploadedImage(notePath: string, assetPath: string, alt: string): string {
    const ref = relativeRef(notePath, assetPath);
    const original = `![${alt}](${ref})`;
    this.remember(notePath, "img", assetPath, alt, { snippet: original });
    return `![${alt}](/api/asset?path=${encodeURIComponent(assetPath)})`;
  }

  /** Transform only the parts outside fenced code blocks and inline code. */
  private mapOutsideCode(markdown: string, fn: (segment: string) => string): string {
    const fenceRe = /(^|\n)(```+|~~~+)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)/g;
    let out = "";
    let last = 0;
    let m: RegExpExecArray | null;
    const applyInline = (segment: string): string =>
      segment
        .split(/(`+[^`]*?`+)/g)
        .map((part, i) => (i % 2 === 1 ? part : fn(part)))
        .join("");
    while ((m = fenceRe.exec(markdown)) !== null) {
      out += applyInline(markdown.slice(last, m.index));
      out += m[0];
      last = m.index + m[0].length;
    }
    out += applyInline(markdown.slice(last));
    return out;
  }

  /** Markdown as stored in the vault -> markdown shown in the editor. */
  toEditor(markdown: string, notePath: string): string {
    return this.mapOutsideCode(markdown, (segment) => {
      let out = segment.replace(
        /!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g,
        (whole, target: string, alias?: string) => {
          const name = target.trim();
          if (!isImageName(name)) return whole;
          const resolved = this.resolve(name, notePath);
          if (!resolved) return whole;
          const alt = alias ?? name.slice(name.lastIndexOf("/") + 1);
          this.remember(notePath, "img", resolved, alt, { snippet: whole });
          return `![${alt}](/api/asset?path=${encodeURIComponent(resolved)})`;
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
          if (!isImageName(decoded)) return whole;
          const resolved = this.resolve(decoded, notePath);
          if (!resolved) return whole;
          this.remember(notePath, "img", resolved, alt, { snippet: whole });
          return `![${alt}](/api/asset?path=${encodeURIComponent(resolved)}${title ?? ""})`;
        },
      );
      // Wikilinks (not preceded by "!" — those are embeds, handled above;
      // non-image embeds like ![[note]] are left as-is).
      out = out.replace(
        /(?<!!)\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g,
        (whole, targetRaw: string, heading?: string, alias?: string) => {
          const target = targetRaw.trim();
          if (!target) return whole;
          const inner = heading ? `${target}#${heading.trim()}` : target;
          const display = (alias ?? inner).trim();
          const resolved = this.resolve(target, notePath);
          const isAsset = resolved !== null && !isTextName(resolved);
          const identity = isAsset ? resolved : inner;
          const href = isAsset
            ? `#vault-asset/${encodeURIComponent(resolved)}`
            : `#vault-open/${encodeURIComponent(inner)}`;
          this.remember(notePath, "wiki", identity, display, {
            snippet: whole,
            wikiInner: inner,
            wikiDisplay: display,
          });
          return `[${display}](${href})`;
        },
      );
      return out;
    });
  }

  /** Markdown from the editor -> markdown as stored in the vault. */
  toVault(markdown: string, notePath: string): string {
    let out = markdown.replace(
      /!\[([^\]]*)\]\(\/api\/asset\?path=([^)\s]+?)(\s+"[^"]*")?\)/g,
      (whole, alt: string, encoded: string) => {
        let assetPath: string;
        try {
          assetPath = decodeURIComponent(encoded);
        } catch {
          return whole;
        }
        const original = this.recall(notePath, "img", assetPath, alt);
        if (original) {
          // Plain relative reference with edited alt text: keep the edit.
          const plain = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(original.snippet);
          if (plain && plain[1] !== alt) return `![${alt}](${plain[2]})`;
          return original.snippet;
        }
        // Unknown mapping (e.g. pasted in from elsewhere): store a standard
        // relative reference instead of leaking the /api/asset URL.
        return `![${alt}](${relativeRef(notePath, assetPath)})`;
      },
    );
    out = out.replace(
      /(?<!!)\[([^\]]*)\]\(#vault-(open|asset)\/([^)\s]+)\)/g,
      (whole, display: string, kind: string, encoded: string) => {
        let identity: string;
        try {
          identity = decodeURIComponent(encoded);
        } catch {
          return whole;
        }
        const original = this.recall(notePath, "wiki", identity, display);
        if (original) {
          if (display === original.wikiDisplay) return original.snippet;
          // Display text edited: rebuild with the new alias.
          const inner = original.wikiInner ?? identity;
          return display && display !== inner ? `[[${inner}|${display}]]` : `[[${inner}]]`;
        }
        if (kind === "asset") return `[[${identity}]]`;
        return display && display !== identity ? `[[${identity}|${display}]]` : `[[${identity}]]`;
      },
    );
    return out;
  }
}

/** Backwards-compatible alias (v1 name). */
export { VaultRewriter as ImageRewriter };
