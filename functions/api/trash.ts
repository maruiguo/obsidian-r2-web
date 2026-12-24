import { json, listAll, type Env } from "../_shared";

// GET /api/trash
//
// Lists soft-deleted objects under .trash/ (web-editor deletions only:
// Obsidian doesn't show .trash and Remotely Save doesn't sync dot-folders by
// default, so this never reaches the desktop vault). `path` is the original
// vault-relative path, `uploaded` is when it was trashed.

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const objects = await listAll(context.env, ".trash");
  const items = objects
    .filter((o) => o.rel.startsWith(".trash/") && !o.rel.endsWith("/"))
    .map((o) => ({
      path: o.rel.slice(".trash/".length),
      trashPath: o.rel,
      size: o.size,
      uploaded: o.uploaded,
    }))
    .sort((a, b) => b.uploaded.localeCompare(a.uploaded));
  return json({ items });
};
