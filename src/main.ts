import Vditor from "vditor";
import "vditor/dist/index.css";
import { registerSW } from "virtual:pwa-register";
import { ImageRewriter } from "./rewrite";
import "./style.css";

registerSW({ immediate: true });

// ---------------------------------------------------------------- types / api
interface TreeFile { path: string; size: number; uploaded: string }
interface TreeData { files: TreeFile[]; folders: string[] }
interface FileData { path: string; content: string; etag: string; uploaded: string }

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(res.status, data.error ?? `请求失败 (${res.status})`);
  return data;
}

const TEXT_RE = /\.(md|markdown|txt)$/i;

// ---------------------------------------------------------------- dom helpers
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---------------------------------------------------------------- state
let tree: TreeData = { files: [], folders: [] };
let rewriter = new ImageRewriter([]);
let currentPath: string | null = null;
let currentEtag: string | null = null;
let dirty = false;
let saving = false;
let saveQueued = false;
let saveTimer: number | undefined;
let editorReady = false;
const collapsed = new Set<string>();

// ---------------------------------------------------------------- theme
type ThemePref = "system" | "light" | "dark";
let themePref = (localStorage.getItem("vault-theme") as ThemePref | null) ?? "system";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function effectiveTheme(): "light" | "dark" {
  return themePref === "system" ? (systemDark.matches ? "dark" : "light") : themePref;
}
function applyTheme(): void {
  const theme = effectiveTheme();
  document.documentElement.dataset.theme = theme;
  if (editorReady) {
    if (theme === "dark") vditor.setTheme("dark", "dark", "native");
    else vditor.setTheme("classic", "light", "github");
  }
  themeBtn.textContent = themePref === "system" ? "◐ 跟随系统" : themePref === "dark" ? "☾ 深色" : "☀ 浅色";
}
systemDark.addEventListener("change", applyTheme);

// ---------------------------------------------------------------- layout
const app = document.getElementById("app")!;

const sidebar = el("aside"); sidebar.id = "sidebar";
const sideHead = el("div", "side-head");
const sideTitle = el("div", "side-title");
sideTitle.append(el("span", undefined, "Vault"));
const themeBtn = el("button", "btn");
themeBtn.title = "切换主题（跟随系统 / 浅色 / 深色）";
themeBtn.addEventListener("click", () => {
  themePref = themePref === "system" ? "light" : themePref === "light" ? "dark" : "system";
  localStorage.setItem("vault-theme", themePref);
  applyTheme();
});
sideTitle.append(themeBtn);
const searchInput = el("input"); searchInput.id = "search";
searchInput.placeholder = "按文件名过滤…";
searchInput.addEventListener("input", renderTree);
const sideActions = el("div", "side-actions");
const newNoteBtn = el("button", "btn", "＋ 笔记");
const newFolderBtn = el("button", "btn", "＋ 文件夹");
const refreshBtn = el("button", "btn", "刷新");
sideActions.append(newNoteBtn, newFolderBtn, refreshBtn);
sideHead.append(sideTitle, searchInput, sideActions);
const treeEl = el("div"); treeEl.id = "tree";
sidebar.append(sideHead, treeEl);

const overlay = el("div"); overlay.id = "overlay";
overlay.addEventListener("click", closeDrawer);

const main = el("div"); main.id = "main";
const topbar = el("div"); topbar.id = "topbar";
const drawerBtn = el("button", "btn"); drawerBtn.id = "drawer-btn"; drawerBtn.textContent = "☰";
drawerBtn.addEventListener("click", () => { sidebar.classList.add("open"); overlay.classList.add("show"); });
const currentPathEl = el("div"); currentPathEl.id = "current-path"; currentPathEl.textContent = "未打开笔记";
const saveStateEl = el("div"); saveStateEl.id = "save-state";
const renameBtn = el("button", "btn hide-mobile", "重命名");
const deleteBtn = el("button", "btn hide-mobile", "删除");
renameBtn.disabled = deleteBtn.disabled = true;
topbar.append(drawerBtn, currentPathEl, saveStateEl, renameBtn, deleteBtn);

const banner = el("div"); banner.id = "banner";
const editorWrap = el("div"); editorWrap.id = "editor-wrap";
const emptyState = el("div"); emptyState.id = "empty-state";
emptyState.textContent = "从左侧选择一篇笔记，或新建一篇。";
const editorEl = el("div"); editorEl.id = "editor"; editorEl.style.display = "none";
editorWrap.append(emptyState, editorEl);
main.append(topbar, banner, editorWrap);
app.append(sidebar, overlay, main);

function closeDrawer(): void {
  sidebar.classList.remove("open");
  overlay.classList.remove("show");
}

// ---------------------------------------------------------------- banner
interface BannerAction { label: string; run: () => void | Promise<void> }
function showBanner(message: string, actions: BannerAction[]): void {
  banner.replaceChildren(el("span", "msg", message));
  for (const action of actions) {
    const btn = el("button", "btn", action.label);
    btn.addEventListener("click", () => { void action.run(); });
    banner.append(btn);
  }
  const dismiss = el("button", "btn", "关闭");
  dismiss.addEventListener("click", hideBanner);
  banner.append(dismiss);
  banner.classList.add("show");
}
function hideBanner(): void { banner.classList.remove("show"); banner.replaceChildren(); }

// ---------------------------------------------------------------- save state
function setSaveState(text: string, conflict = false): void {
  saveStateEl.textContent = text;
  saveStateEl.classList.toggle("conflict", conflict);
}

// ---------------------------------------------------------------- editor
const vditor = new Vditor(editorEl, {
  mode: "ir",
  lang: "zh_CN",
  cdn: "/vditor", // self-hosted; Vditor appends /dist/... (verified in source)
  theme: effectiveTheme() === "dark" ? "dark" : "classic",
  cache: { enable: false }, // drafts are managed by us, per note
  upload: { handler: () => null }, // upload disabled in v1; toolbar omits it too
  toolbar: [
    "edit-mode", "|",
    "headings", "bold", "italic", "strike", "|",
    "list", "ordered-list", "check", "quote", "code", "inline-code", "|",
    "link", "table", "line", "|",
    "undo", "redo", "|",
    "fullscreen",
  ],
  preview: {
    theme: { current: effectiveTheme() === "dark" ? "dark" : "light" },
    hljs: { style: effectiveTheme() === "dark" ? "native" : "github" },
  },
  input: () => onEditorInput(),
  after: () => { editorReady = true; applyTheme(); },
});

function editorMarkdown(): string {
  return rewriter.toVault(vditor.getValue());
}

// ---------------------------------------------------------------- drafts
interface Draft { content: string; ts: number }
const draftKey = (path: string) => `vault-draft:${path}`;
function saveDraft(): void {
  if (!currentPath) return;
  const draft: Draft = { content: editorMarkdown(), ts: Date.now() };
  try { localStorage.setItem(draftKey(currentPath), JSON.stringify(draft)); } catch { /* quota */ }
}
function loadDraft(path: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(path));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch { return null; }
}
function clearDraft(path: string): void { localStorage.removeItem(draftKey(path)); }

// ---------------------------------------------------------------- saving
function onEditorInput(): void {
  if (!currentPath) return;
  dirty = true;
  setSaveState("未保存");
  saveDraft();
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { void save(); }, 2000);
}

async function save(opts: { force?: boolean } = {}): Promise<void> {
  if (!currentPath || !dirty && !opts.force) return;
  if (saving) { saveQueued = true; return; }
  saving = true;
  const path = currentPath;
  const content = editorMarkdown();
  setSaveState("保存中…");
  try {
    const result = await api<{ etag: string }>("/api/file", {
      method: "PUT",
      body: JSON.stringify({
        path,
        content,
        etag: opts.force ? undefined : currentEtag ?? undefined,
        force: opts.force || undefined,
      }),
    });
    if (currentPath === path) {
      currentEtag = result.etag;
      // Only clear dirty/draft if nothing newer was typed during the save.
      if (editorMarkdown() === content) {
        dirty = false;
        clearDraft(path);
        setSaveState(`已保存 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`);
      } else {
        setSaveState("未保存");
      }
      hideBanner();
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      setSaveState("冲突：远端已被修改", true);
      showConflictBanner(path);
    } else {
      setSaveState("保存失败", true);
      showBanner(`保存失败：${e instanceof Error ? e.message : String(e)}（草稿已保存在本机）`, [
        { label: "重试保存", run: () => save(opts) },
      ]);
    }
  } finally {
    saving = false;
    if (saveQueued) { saveQueued = false; void save(); }
  }
}

function showConflictBanner(path: string): void {
  showBanner("远端文件已被修改（可能是桌面 Obsidian 同步了新版本）。本地内容未被覆盖，请选择：", [
    {
      label: "重新加载远端",
      run: async () => { clearDraft(path); hideBanner(); await openNote(path, { skipDraftCheck: true }); },
    },
    {
      label: "另存为副本",
      run: async () => {
        const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const dot = path.lastIndexOf(".");
        const copyPath = dot > path.lastIndexOf("/") ? `${path.slice(0, dot)}-副本-${ts}${path.slice(dot)}` : `${path}-副本-${ts}`;
        await api("/api/file", {
          method: "PUT",
          body: JSON.stringify({ path: copyPath, content: editorMarkdown() }),
        });
        hideBanner();
        await refreshTree();
        await openNote(copyPath);
      },
    },
    {
      label: "强制覆盖远端",
      run: async () => { hideBanner(); dirty = true; await save({ force: true }); },
    },
  ]);
}

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    window.clearTimeout(saveTimer);
    void save();
  }
});
window.addEventListener("beforeunload", (e) => {
  if (dirty) { saveDraft(); e.preventDefault(); }
});

// ---------------------------------------------------------------- tree
interface TreeNode {
  name: string;
  path: string;
  isFolder: boolean;
  children: Map<string, TreeNode>;
}

function buildTree(): TreeNode {
  const root: TreeNode = { name: "", path: "", isFolder: true, children: new Map() };
  const ensureFolder = (path: string): TreeNode => {
    let node = root;
    let acc = "";
    for (const part of path.split("/")) {
      acc = acc ? `${acc}/${part}` : part;
      let child = node.children.get(part);
      if (!child) {
        child = { name: part, path: acc, isFolder: true, children: new Map() };
        node.children.set(part, child);
      }
      node = child;
    }
    return node;
  };
  for (const folder of tree.folders) ensureFolder(folder);
  for (const file of tree.files) {
    const slash = file.path.lastIndexOf("/");
    const parent = slash >= 0 ? ensureFolder(file.path.slice(0, slash)) : root;
    const name = file.path.slice(slash + 1);
    parent.children.set(name, { name, path: file.path, isFolder: false, children: new Map() });
  }
  return root;
}

function sortedChildren(node: TreeNode): TreeNode[] {
  return [...node.children.values()].sort((a, b) =>
    a.isFolder === b.isFolder
      ? a.name.localeCompare(b.name, "zh-Hans-CN")
      : a.isFolder ? -1 : 1,
  );
}

function renderTree(): void {
  const filter = searchInput.value.trim().toLowerCase();
  treeEl.replaceChildren();
  const root = buildTree();
  const matches = (node: TreeNode): boolean => {
    if (!filter) return true;
    if (!node.isFolder) return node.path.toLowerCase().includes(filter);
    return [...node.children.values()].some(matches);
  };
  const renderNode = (node: TreeNode, container: HTMLElement): void => {
    for (const child of sortedChildren(node)) {
      if (!matches(child)) continue;
      const row = el("div", "tree-row");
      if (!child.isFolder && !TEXT_RE.test(child.path)) row.classList.add("non-md");
      if (child.path === currentPath) row.classList.add("active");
      const isCollapsed = !filter && collapsed.has(child.path);
      row.append(el("span", "caret", child.isFolder ? (isCollapsed ? "▶" : "▼") : ""));
      row.append(el("span", "label", child.isFolder ? `📁 ${child.name}` : child.name));
      row.title = child.path;
      const actions = el("span", "row-actions");
      const rename = el("button", "icon-btn", "✎"); rename.title = "重命名";
      rename.addEventListener("click", (e) => { e.stopPropagation(); void renamePath(child.path, child.isFolder); });
      const del = el("button", "icon-btn", "🗑"); del.title = "删除（移到 .trash）";
      del.addEventListener("click", (e) => { e.stopPropagation(); void deletePath(child.path); });
      actions.append(rename, del);
      row.append(actions);
      row.addEventListener("click", () => {
        if (child.isFolder) {
          if (collapsed.has(child.path)) collapsed.delete(child.path);
          else collapsed.add(child.path);
          renderTree();
        } else if (TEXT_RE.test(child.path)) {
          void openNote(child.path);
        } else {
          window.open(`/api/asset?path=${encodeURIComponent(child.path)}`, "_blank");
        }
      });
      container.append(row);
      if (child.isFolder && !isCollapsed) {
        const kids = el("div", "tree-children");
        renderNode(child, kids);
        container.append(kids);
      }
    }
  };
  renderNode(root, treeEl);
  if (!treeEl.children.length) {
    treeEl.append(el("div", "tree-empty", filter ? "没有匹配的文件" : "仓库为空，新建一篇笔记吧"));
  }
}

async function refreshTree(): Promise<void> {
  tree = await api<TreeData>("/api/tree");
  rewriter = new ImageRewriter(tree.files.map((f) => f.path));
  renderTree();
}

// ---------------------------------------------------------------- notes
async function openNote(path: string, opts: { skipDraftCheck?: boolean } = {}): Promise<void> {
  if (dirty && currentPath && currentPath !== path) {
    saveDraft();
    window.clearTimeout(saveTimer);
    await save();
  }
  let data: FileData;
  try {
    data = await api<FileData>(`/api/file?path=${encodeURIComponent(path)}`);
  } catch (e) {
    showBanner(`打开失败：${e instanceof Error ? e.message : String(e)}`, []);
    return;
  }
  currentPath = data.path;
  currentEtag = data.etag;
  dirty = false;
  currentPathEl.textContent = data.path;
  renameBtn.disabled = deleteBtn.disabled = false;
  emptyState.style.display = "none";
  editorEl.style.display = "";
  vditor.setValue(rewriter.toEditor(data.content, data.path), true);
  setSaveState("");
  hideBanner();
  renderTree();
  closeDrawer();

  if (!opts.skipDraftCheck) {
    const draft = loadDraft(path);
    if (draft && draft.content !== data.content) {
      if (draft.ts > new Date(data.uploaded).getTime()) {
        showBanner("发现一份比远端更新的本机草稿（可能上次没保存成功）。", [
          {
            label: "恢复草稿",
            run: () => {
              vditor.setValue(rewriter.toEditor(draft.content, path), true);
              dirty = true;
              setSaveState("未保存（草稿）");
              hideBanner();
              window.clearTimeout(saveTimer);
              saveTimer = window.setTimeout(() => { void save(); }, 2000);
            },
          },
          { label: "丢弃草稿", run: () => { clearDraft(path); hideBanner(); } },
        ]);
      } else {
        clearDraft(path); // stale draft, remote is newer
      }
    }
  }
}

function closeNote(): void {
  currentPath = null;
  currentEtag = null;
  dirty = false;
  currentPathEl.textContent = "未打开笔记";
  setSaveState("");
  renameBtn.disabled = deleteBtn.disabled = true;
  editorEl.style.display = "none";
  emptyState.style.display = "";
}

// ---------------------------------------------------------------- fs actions
async function fsAction(body: Record<string, unknown>): Promise<void> {
  await api("/api/fs", { method: "POST", body: JSON.stringify(body) });
}

function currentDir(): string {
  if (!currentPath) return "";
  const i = currentPath.lastIndexOf("/");
  return i >= 0 ? currentPath.slice(0, i + 1) : "";
}

newNoteBtn.addEventListener("click", async () => {
  const input = prompt("新笔记路径（可含文件夹，如 笔记/想法）：", `${currentDir()}未命名`);
  if (!input?.trim()) return;
  let path = input.trim().replace(/^\/+/, "");
  if (!TEXT_RE.test(path)) path += ".md";
  try {
    await api("/api/file", { method: "PUT", body: JSON.stringify({ path, content: "" }) });
    await refreshTree();
    await openNote(path);
  } catch (e) {
    alert(`新建失败：${e instanceof Error ? e.message : String(e)}`);
  }
});

newFolderBtn.addEventListener("click", async () => {
  const input = prompt("新文件夹路径：", currentDir());
  if (!input?.trim()) return;
  try {
    await fsAction({ action: "mkdir", path: input.trim().replace(/^\/+|\/+$/g, "") });
    await refreshTree();
  } catch (e) {
    alert(`新建文件夹失败：${e instanceof Error ? e.message : String(e)}`);
  }
});

refreshBtn.addEventListener("click", () => { void refreshTree().catch(reportError); });

async function renamePath(path: string, _isFolder: boolean): Promise<void> {
  const to = prompt("重命名为（完整新路径）：", path);
  if (!to?.trim() || to.trim() === path) return;
  try {
    if (path === currentPath && dirty) await save();
    await fsAction({ action: "rename", path, to: to.trim().replace(/^\/+/, "") });
    const draft = loadDraft(path);
    if (draft) { localStorage.setItem(draftKey(to.trim()), JSON.stringify(draft)); clearDraft(path); }
    await refreshTree();
    if (path === currentPath) await openNote(to.trim(), { skipDraftCheck: true });
    else if (currentPath?.startsWith(path + "/")) {
      await openNote(to.trim() + currentPath.slice(path.length), { skipDraftCheck: true });
    }
  } catch (e) {
    alert(`重命名失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

async function deletePath(path: string): Promise<void> {
  if (!confirm(`把「${path}」移到 .trash？（软删除，可在 R2 里找回）`)) return;
  try {
    await fsAction({ action: "delete", path });
    clearDraft(path);
    if (currentPath === path || currentPath?.startsWith(path + "/")) closeNote();
    await refreshTree();
  } catch (e) {
    alert(`删除失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

renameBtn.addEventListener("click", () => { if (currentPath) void renamePath(currentPath, false); });
deleteBtn.addEventListener("click", () => { if (currentPath) void deletePath(currentPath); });

function reportError(e: unknown): void {
  showBanner(`加载失败：${e instanceof Error ? e.message : String(e)}`, [
    { label: "重试", run: () => refreshTree() },
  ]);
}

// ---------------------------------------------------------------- boot
applyTheme();
refreshTree().catch(reportError);
