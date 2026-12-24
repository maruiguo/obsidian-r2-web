import { isHiddenPath, json, listAll, type Env } from "../_shared";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const objects = await listAll(context.env, "");
  const files: { path: string; size: number; uploaded: string }[] = [];
  const folders = new Set<string>();

  const addAncestors = (path: string) => {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  };

  for (const obj of objects) {
    const rel = obj.rel;
    if (isHiddenPath(rel)) continue;
    if (rel.endsWith("/") && obj.size === 0) {
      // Directory placeholder: represents a (possibly empty) folder.
      const folder = rel.replace(/\/$/, "");
      if (folder && !isHiddenPath(folder)) {
        folders.add(folder);
        addAncestors(folder);
      }
      continue;
    }
    if (rel.endsWith("/")) continue;
    files.push({ path: rel, size: obj.size, uploaded: obj.uploaded });
    addAncestors(rel);
  }

  files.sort((a, b) => a.path.localeCompare(b.path, "zh-Hans-CN"));
  return json({ files, folders: [...folders].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")) });
};
