import Vditor from "vditor";
import "vditor/dist/index.css";
import { registerSW } from "virtual:pwa-register";
import { VaultRewriter, isImageName } from "./rewrite";
import { icon, type IconName } from "./icons";
import { countWords, parseHeadings, rankQuickSwitch, type Heading } from "./notes-utils";
import { calloutDef, parseCalloutTitleLine, transformCallouts } from "./callout";
import "./style.css";

registerSW({ immediate: true });

// ---------------------------------------------------------------- types / api
interface TreeFile { path: string; size: number; uploaded: string }
interface TreeData { files: TreeFile[]; folders: string[] }
interface FileData { path: string; content: string; etag: string; uploaded: string }
interface SearchMatch { line: number; text: string }
interface SearchData {
  query: string;
  results: { path: string; matches: SearchMatch[] }[];
  scanned: number;
  skippedLarge: number;
  totalFiles: number;
  truncated: boolean;
}
interface TagsData {
  tags: { tag: string; count: number; files: string[] }[];
  scanned: number;
  skippedLarge: number;
  totalFiles: number;
}
interface TrashItem { path: string; trashPath: string; size: number; uploaded: string }
interface TrashData { items: TrashItem[] }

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
const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirname = (path: string) => {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
};

// ---------------------------------------------------------------- dom helpers
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconBtn(name: IconName, title: string, className = "icon-btn"): HTMLButtonElement {
  const btn = el("button", className);
  btn.innerHTML = icon(name, 17);
  btn.title = title;
  btn.setAttribute("aria-label", title);
  return btn;
}

function textBtn(name: IconName | null, label: string, className = "btn"): HTMLButtonElement {
  const btn = el("button", className);
  btn.innerHTML = (name ? icon(name, 15) : "") + `<span></span>`;
  btn.querySelector("span")!.textContent = label;
  return btn;
}

// ---------------------------------------------------------------- state
type Mode = "ir" | "sv";

interface Tab {
  path: string;
  etag: string | null;
  /** Editor-form markdown (image/wikilink rewrites applied). */
  content: string;
  /** Vault-form markdown as last saved/loaded, for dirty comparison. */
  savedVault: string;
  dirty: boolean;
  mode: Mode;
  scrollTop: number;
  conflict: boolean;
  saveError: string | null;
  saving: boolean;
  saveQueued: boolean;
  draftChecked: boolean;
  uploadedAt: string;
}

let tree: TreeData = { files: [], folders: [] };
const rewriter = new VaultRewriter([]);
const tabs: Tab[] = [];
let activePath: string | null = null;
let editorReady = false;
let tagsLoaded = false;
let outlineOpen = false; // outline panel: hidden by default
let readingMode = false;
const saveTimers = new Map<string, number>();

const activeTab = (): Tab | undefined => tabs.find((t) => t.path === activePath);
const tabOf = (path: string): Tab | undefined => tabs.find((t) => t.path === path);

// Expanded folders: default all collapsed; persisted once the user expands.
const expanded = new Set<string>(
  (() => {
    try {
      const raw = localStorage.getItem("vault-expanded");
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch { return []; }
  })(),
);
function persistExpanded(): void {
  try { localStorage.setItem("vault-expanded", JSON.stringify([...expanded])); } catch { /* quota */ }
}
function expandAncestors(path: string): void {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) expanded.add(parts.slice(0, i).join("/"));
  persistExpanded();
}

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
  themeBtn.innerHTML = icon(
    themePref === "system" ? "monitor" : themePref === "dark" ? "moon" : "sun", 17,
  );
  themeBtn.title =
    themePref === "system" ? "主题：跟随系统（点击切换）"
    : themePref === "dark" ? "主题：深色（点击切换）" : "主题：浅色（点击切换）";
  if (editorReady) {
    if (theme === "dark") vditor.setTheme("dark", "dark", "native");
    else vditor.setTheme("classic", "light", "github");
    // Already-rendered Mermaid diagrams keep the old theme; re-render the
    // active note if it contains one (content/scroll preserved).
    if (readingMode) void renderReading();
    const tab = activeTab();
    if (tab && tab.mode === "ir" && /```mermaid/.test(tab.content)) {
      const scroll = editorScrollEl()?.scrollTop ?? 0;
      vditor.setValue(vditor.getValue());
      requestAnimationFrame(() => {
        const scroller = editorScrollEl();
        if (scroller) scroller.scrollTop = scroll;
      });
    }
  }
}
systemDark.addEventListener("change", applyTheme);

// ---------------------------------------------------------------- layout
const app = document.getElementById("app")!;

const sidebar = el("aside"); sidebar.id = "sidebar";
const sideHead = el("div", "side-head");
const sideTitle = el("div", "side-title");
const logo = el("span", "logo");
logo.innerHTML = icon("gem", 19) + "<span>我的笔记</span>";
const themeBtn = iconBtn("monitor", "切换主题");
themeBtn.addEventListener("click", () => {
  themePref = themePref === "system" ? "light" : themePref === "light" ? "dark" : "system";
  localStorage.setItem("vault-theme", themePref);
  applyTheme();
});
sideTitle.append(logo, themeBtn);

const sideTabs = el("div", "segmented");
const filesTabBtn = textBtn("list-tree", "文件", "seg-btn active");
const searchTabBtn = textBtn("text-search", "搜索", "seg-btn");
const tagsTabBtn = textBtn("hash", "标签", "seg-btn");
const trashTabBtn = textBtn("trash", "回收站", "seg-btn");
filesTabBtn.title = "文件树";
searchTabBtn.title = "全文搜索（Ctrl+Shift+F）";
tagsTabBtn.title = "标签面板";
trashTabBtn.title = "回收站（网页端软删除的内容）";
sideTabs.append(filesTabBtn, searchTabBtn, tagsTabBtn, trashTabBtn);

// --- file panel
const filePanel = el("div", "side-panel");
const filterWrap = el("div", "input-wrap");
filterWrap.innerHTML = icon("search", 15);
const searchInput = el("input");
searchInput.placeholder = "按文件名过滤…";
searchInput.addEventListener("input", renderTree);
filterWrap.append(searchInput);
const sideActions = el("div", "side-actions");
const newNoteBtn = iconBtn("file-plus", "新建笔记");
const newFolderBtn = iconBtn("folder-plus", "新建文件夹");
const uploadBtn = iconBtn("image-up", "上传图片到 assets/（也可直接粘贴/拖拽到编辑区）");
const collapseBtn = iconBtn("collapse-all", "全部折叠 / 全部展开");
const refreshBtn = iconBtn("refresh", "刷新文件树");
sideActions.append(newNoteBtn, newFolderBtn, uploadBtn, collapseBtn, refreshBtn);
const treeEl = el("div"); treeEl.id = "tree";
filePanel.append(filterWrap, sideActions, treeEl);

// --- search panel
const searchPanel = el("div", "side-panel hidden");
const fullSearchWrap = el("div", "input-wrap");
fullSearchWrap.innerHTML = icon("text-search", 15);
const fullSearchInput = el("input");
fullSearchInput.placeholder = "全文搜索关键词…";
fullSearchWrap.append(fullSearchInput);
const searchStatus = el("div", "search-status", "输入关键词搜索全部笔记正文");
const searchResults = el("div"); searchResults.id = "search-results";
searchPanel.append(fullSearchWrap, searchStatus, searchResults);

// --- tags panel
const tagsPanel = el("div", "side-panel hidden");
const tagsHead = el("div", "panel-head");
const tagsStatus = el("div", "search-status", "打开页签时自动扫描标签");
const tagsRefreshBtn = iconBtn("refresh", "重新扫描标签");
tagsHead.append(tagsStatus, tagsRefreshBtn);
const tagsList = el("div"); tagsList.id = "tags-list";
tagsPanel.append(tagsHead, tagsList);

// --- trash panel
const trashPanel = el("div", "side-panel hidden");
const trashHead = el("div", "panel-head");
const trashStatus = el("div", "search-status", "网页端删除的笔记会先到这里");
const emptyTrashBtn = textBtn("trash", "清空", "btn btn-small danger-btn");
emptyTrashBtn.title = "彻底删除回收站里的全部内容";
trashHead.append(trashStatus, emptyTrashBtn);
const trashList = el("div"); trashList.id = "trash-list";
trashPanel.append(trashHead, trashList);

sideHead.append(sideTitle, sideTabs);
const sideFooter = el("div"); sideFooter.id = "side-footer";
sidebar.append(sideHead, filePanel, searchPanel, tagsPanel, trashPanel, sideFooter);

type SidePanelName = "files" | "search" | "tags" | "trash";
function showSidePanel(which: SidePanelName): void {
  filesTabBtn.classList.toggle("active", which === "files");
  searchTabBtn.classList.toggle("active", which === "search");
  tagsTabBtn.classList.toggle("active", which === "tags");
  trashTabBtn.classList.toggle("active", which === "trash");
  filePanel.classList.toggle("hidden", which !== "files");
  searchPanel.classList.toggle("hidden", which !== "search");
  tagsPanel.classList.toggle("hidden", which !== "tags");
  trashPanel.classList.toggle("hidden", which !== "trash");
  if (which === "search") fullSearchInput.focus();
  if (which === "tags" && !tagsLoaded) void loadTags();
  if (which === "trash") void loadTrash();
}
filesTabBtn.addEventListener("click", () => showSidePanel("files"));
searchTabBtn.addEventListener("click", () => showSidePanel("search"));
tagsTabBtn.addEventListener("click", () => showSidePanel("tags"));
trashTabBtn.addEventListener("click", () => showSidePanel("trash"));

const overlay = el("div"); overlay.id = "overlay";
overlay.addEventListener("click", closeDrawer);

const main = el("div"); main.id = "main";
const topbar = el("div"); topbar.id = "topbar";
const drawerBtn = iconBtn("panel-left", "打开文件列表");
drawerBtn.id = "drawer-btn";
drawerBtn.addEventListener("click", () => {
  sidebar.classList.add("open");
  overlay.classList.add("show");
});
const currentPathEl = el("div"); currentPathEl.id = "current-path";
currentPathEl.textContent = "未打开笔记";
const saveStateEl = el("div"); saveStateEl.id = "save-state";

const modeSwitch = el("div", "segmented mode-switch");
const irBtn = textBtn("book-open", "渲染", "seg-btn active");
irBtn.title = "即时渲染模式（IR）";
const svBtn = textBtn("code", "源码", "seg-btn");
svBtn.title = "源码模式（SV）";
modeSwitch.append(irBtn, svBtn);

let toolbarShown = localStorage.getItem("vault-toolbar") === "1";
const toolbarBtn = iconBtn("sliders", "显示/隐藏编辑器工具栏");
toolbarBtn.id = "toolbar-btn-hide";
function applyToolbarVisibility(): void {
  document.body.classList.toggle("toolbar-shown", toolbarShown);
  toolbarBtn.classList.toggle("toggled", toolbarShown);
  localStorage.setItem("vault-toolbar", toolbarShown ? "1" : "0");
}
toolbarBtn.addEventListener("click", () => {
  toolbarShown = !toolbarShown;
  applyToolbarVisibility();
});

const renameBtn = iconBtn("pencil", "重命名当前笔记", "icon-btn hide-mobile");
const deleteBtn = iconBtn("trash", "删除当前笔记（移到 .trash）", "icon-btn hide-mobile danger-hover");
renameBtn.disabled = deleteBtn.disabled = true;
const wordCountEl = el("div"); wordCountEl.id = "word-count";
const quickBtn = iconBtn("command", "快速切换笔记（Ctrl+K）", "icon-btn hide-mobile");
const outlineBtn = iconBtn("list", "大纲面板");
const readingBtn = iconBtn("book", "阅读模式");
topbar.append(
  drawerBtn, currentPathEl, saveStateEl, wordCountEl, modeSwitch,
  quickBtn, outlineBtn, readingBtn, toolbarBtn, renameBtn, deleteBtn,
);

const tabbar = el("div"); tabbar.id = "tabbar";
const banner = el("div"); banner.id = "banner";
const editorWrap = el("div"); editorWrap.id = "editor-wrap";
const emptyState = el("div"); emptyState.id = "empty-state";
emptyState.innerHTML = icon("gem", 40);
emptyState.append(el("p", undefined, "从左侧选择一篇笔记，或新建一篇。"));
emptyState.append(el("p", "empty-hint", "小贴士：复制图片后在笔记里 Ctrl+V 即可上传并插入引用。"));
const editorEl = el("div"); editorEl.id = "editor"; editorEl.style.display = "none";
const readingEl = el("div"); readingEl.id = "reading";
readingEl.style.display = "none";
const readingArticle = el("div"); readingArticle.id = "reading-article";
readingArticle.setAttribute("role", "article");
readingEl.append(readingArticle);
editorWrap.append(emptyState, editorEl, readingEl);

// Outline panel (right side, hidden by default; overlay drawer on mobile).
const outlinePanel = el("aside"); outlinePanel.id = "outline-panel";
const outlineHead = el("div", "outline-head");
outlineHead.append(el("span", "outline-title", "大纲"));
const outlineCloseBtn = iconBtn("x", "关闭大纲");
outlineHead.append(outlineCloseBtn);
const outlineList = el("div"); outlineList.id = "outline-list";
outlinePanel.append(outlineHead, outlineList);

const contentRow = el("div"); contentRow.id = "content-row";
contentRow.append(editorWrap, outlinePanel);
main.append(topbar, tabbar, banner, contentRow);
app.append(sidebar, overlay, main);

// Quick switcher modal (Ctrl+K).
const quickOverlay = el("div"); quickOverlay.id = "quick-overlay";
const quickBox = el("div"); quickBox.id = "quick-box";
const quickInputWrap = el("div", "input-wrap");
quickInputWrap.innerHTML = icon("command", 15);
const quickInput = el("input");
quickInput.placeholder = "输入文件名快速切换…";
quickInputWrap.append(quickInput);
const quickResults = el("div"); quickResults.id = "quick-results";
const quickHint = el(
  "div", "quick-hint",
  "↑↓ 选择 · 回车打开 · Ctrl+回车新标签 · Esc 关闭",
);
quickBox.append(quickInputWrap, quickResults, quickHint);
quickOverlay.append(quickBox);
document.body.append(quickOverlay);

const fileInput = el("input");
fileInput.type = "file";
fileInput.accept = "image/*";
fileInput.multiple = true;
fileInput.style.display = "none";
document.body.append(fileInput);

function closeDrawer(): void {
  sidebar.classList.remove("open");
  overlay.classList.remove("show");
}

// ---------------------------------------------------------------- banner / toast
interface BannerAction { label: string; run: () => void | Promise<void> }
function showBanner(message: string, actions: BannerAction[]): void {
  banner.replaceChildren(el("span", "msg", message));
  for (const action of actions) {
    const btn = el("button", "btn", action.label);
    btn.addEventListener("click", () => { void action.run(); });
    banner.append(btn);
  }
  const dismiss = iconBtn("x", "关闭");
  dismiss.addEventListener("click", hideBanner);
  banner.append(dismiss);
  banner.classList.add("show");
}
function hideBanner(): void { banner.classList.remove("show"); banner.replaceChildren(); }

let toastTimer: number | undefined;
function toast(message: string): void {
  setSaveState(message);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => renderSaveState(), 3000);
}

function setSaveState(text: string, conflict = false): void {
  saveStateEl.textContent = text;
  saveStateEl.classList.toggle("conflict", conflict);
}
function renderSaveState(): void {
  const tab = activeTab();
  if (!tab) { setSaveState(""); return; }
  if (tab.conflict) setSaveState("冲突：远端已被修改", true);
  else if (tab.saveError) setSaveState("保存失败", true);
  else if (tab.saving) setSaveState("保存中…");
  else if (tab.dirty) setSaveState("未保存");
  else setSaveState("");
}

// ---------------------------------------------------------------- editor
// Track modifier keys for link clicks: Vditor's link.click callback does not
// receive the mouse event.
let lastClickModified = false;
editorWrap.addEventListener("mousedown", (e) => {
  lastClickModified = e.ctrlKey || e.metaKey;
}, true);

const vditor = new Vditor(editorEl, {
  mode: "ir",
  lang: "zh_CN",
  cdn: "/vditor", // self-hosted; Vditor appends /dist/... (verified in source)
  theme: effectiveTheme() === "dark" ? "dark" : "classic",
  cache: { enable: false }, // drafts are managed by us, per note
  upload: { handler: () => null }, // uploads go through /api/upload (paste/drop/button)
  // Toolbar is hidden by CSS by default (user knows markdown); the topbar
  // sliders button toggles it. Vditor's own toolbarConfig.hide is a 5px
  // hover-to-expand strip, which is not "hidden" enough.
  toolbar: [
    "edit-mode", "|",
    "headings", "bold", "italic", "strike", "|",
    "list", "ordered-list", "check", "quote", "code", "inline-code", "|",
    "link", "table", "line", "|",
    "undo", "redo", "|",
    "fullscreen",
  ],
  preview: {
    mode: "editor", // SV = pure source, no split preview pane
    // Lute's native callout rendering is OFF on purpose: its IR
    // serialization mangles Obsidian callouts (blank "> " line inserted,
    // default title duplicated, [!warning]- fold marker broken). With it
    // off, IR round-trips byte-for-byte; we add a cosmetic DOM decoration
    // instead, and reading mode renders callouts fully. See DECISIONS.md.
    markdown: { codeBlockPreview: true, mathBlockPreview: true, callout: false },
    theme: { current: effectiveTheme() === "dark" ? "dark" : "light" },
    hljs: { style: effectiveTheme() === "dark" ? "native" : "github" },
  },
  link: {
    isOpen: false,
    click: (marker: Element) => { void handleLinkClick(marker.textContent ?? ""); },
  },
  input: () => onEditorInput(),
  after: () => { editorReady = true; applyTheme(); },
});

/**
 * Callout decoration in IR mode, Obsidian Live-Preview style: when the
 * cursor is outside a callout block, its title line shows icon + title only
 * (the [!type] marker and fold sign are hidden); when the cursor enters the
 * block, the marker reappears for editing.
 *
 * How: the marker text is wrapped in a span (CSS hides it unless the block
 * has .vault-callout-active), plus empty icon / default-title / fold spans
 * rendered purely by CSS. Verified against lute in node: plain span
 * wrapping and empty spans do not change VditorIRDOM2Md output, and
 * SpinVditorIRDOM (Vditor's re-render on edit) strips them cleanly, so
 * getValue() round-trips byte-for-byte. While the cursor is inside a block
 * we never restructure its DOM (only toggle a class), so the caret and
 * Vditor's wbr-based cursor restoration are never disturbed; decoration
 * spans are (re)applied once the cursor leaves.
 */
function selectionInside(el: Element): boolean {
  const sel = document.getSelection();
  return !!sel && ((!!sel.anchorNode && el.contains(sel.anchorNode)) ||
    (!!sel.focusNode && el.contains(sel.focusNode)));
}

function unwrapCalloutDecoration(firstP: Element): void {
  firstP.querySelectorAll(
    ":scope > .vault-callout-ir-icon, :scope > .vault-callout-default-title, :scope > .vault-callout-fold",
  ).forEach((el) => el.remove());
  const marker = firstP.querySelector(":scope > .vault-callout-marker");
  if (marker) {
    marker.replaceWith(...Array.from(marker.childNodes));
    firstP.normalize();
  }
}

function decorateCalloutQuote(quote: HTMLElement): void {
  const firstP = quote.querySelector<HTMLElement>(":scope > p");
  const firstLine = (firstP?.textContent ?? "").split("\n")[0];
  const parsed = firstP ? parseCalloutTitleLine(firstLine) : null;
  if (!firstP || !parsed) {
    if (firstP) unwrapCalloutDecoration(firstP);
    quote.classList.remove("vault-callout-ir", "vault-callout-active");
    quote.removeAttribute("data-callout");
    quote.removeAttribute("data-fold");
    return;
  }
  quote.classList.add("vault-callout-ir");
  quote.setAttribute("data-callout", calloutDef(parsed.written).type);
  if (parsed.fold) quote.setAttribute("data-fold", parsed.fold);
  else quote.removeAttribute("data-fold");

  const active = selectionInside(quote);
  quote.classList.toggle("vault-callout-active", active);
  if (active) return; // never restructure DOM under the caret

  const marker = firstP.querySelector<HTMLElement>(":scope > .vault-callout-marker");
  const icon = firstP.querySelector(":scope > .vault-callout-ir-icon");
  const defaultTitle = firstP.querySelector<HTMLElement>(":scope > .vault-callout-default-title");
  const fold = firstP.querySelector(":scope > .vault-callout-fold");
  const alreadyDecorated =
    marker?.textContent === parsed.markerText &&
    !!icon &&
    (parsed.title ? !defaultTitle : defaultTitle?.dataset.title === parsed.displayTitle) &&
    (parsed.fold ? !!fold : !fold);
  if (alreadyDecorated) return;

  unwrapCalloutDecoration(firstP);
  // The marker must be at the very start of the first text node; if Vditor
  // split it across nodes (unexpected), leave the line undecorated rather
  // than risk mangling it.
  const walker = document.createTreeWalker(firstP, NodeFilter.SHOW_TEXT);
  const firstText = walker.nextNode() as Text | null;
  if (!firstText || !firstText.data.startsWith(parsed.markerText)) return;
  if (firstText.data.length > parsed.markerText.length) {
    firstText.splitText(parsed.markerText.length);
  }
  const markerSpan = document.createElement("span");
  markerSpan.className = "vault-callout-marker";
  firstText.parentNode?.insertBefore(markerSpan, firstText);
  markerSpan.appendChild(firstText);

  const iconSpan = document.createElement("span");
  iconSpan.className = "vault-callout-ir-icon";
  iconSpan.setAttribute("contenteditable", "false");
  iconSpan.setAttribute("aria-hidden", "true");
  markerSpan.before(iconSpan);

  let anchor: Element = markerSpan;
  if (!parsed.title) {
    const titleSpan = document.createElement("span");
    titleSpan.className = "vault-callout-default-title";
    titleSpan.dataset.title = parsed.displayTitle;
    titleSpan.setAttribute("contenteditable", "false");
    titleSpan.setAttribute("aria-hidden", "true");
    anchor.after(titleSpan);
    anchor = titleSpan;
  }
  if (parsed.fold) {
    const foldSpan = document.createElement("span");
    foldSpan.className = "vault-callout-fold";
    foldSpan.setAttribute("contenteditable", "false");
    foldSpan.setAttribute("aria-hidden", "true");
    anchor.after(foldSpan);
  }
}

let decoratingCallouts = false;
function decorateCallouts(): void {
  if (decoratingCallouts) return;
  const ir = editorEl.querySelector(".vditor-ir");
  if (!ir) return;
  decoratingCallouts = true;
  calloutObserver.disconnect(); // our own DOM edits must not retrigger us
  try {
    ir.querySelectorAll<HTMLElement>("blockquote").forEach(decorateCalloutQuote);
  } finally {
    decoratingCallouts = false;
    calloutObserver.observe(editorEl, { childList: true, subtree: true, characterData: true });
  }
}
let decorateQueued = false;
function scheduleDecorateCallouts(): void {
  if (decorateQueued) return;
  decorateQueued = true;
  requestAnimationFrame(() => {
    decorateQueued = false;
    decorateCallouts();
  });
}
const calloutObserver = new MutationObserver(scheduleDecorateCallouts);
calloutObserver.observe(editorEl, { childList: true, subtree: true, characterData: true });
// Cursor entering/leaving a callout toggles marker visibility; leaving also
// (re)applies decoration spans that Vditor's edit re-render stripped.
document.addEventListener("selectionchange", () => {
  const ir = editorEl.querySelector(".vditor-ir");
  if (!ir) return;
  let needsDecorate = false;
  ir.querySelectorAll<HTMLElement>("blockquote.vault-callout-ir").forEach((quote) => {
    const active = selectionInside(quote);
    if (quote.classList.contains("vault-callout-active") !== active) {
      quote.classList.toggle("vault-callout-active", active);
      if (!active) needsDecorate = true;
    }
  });
  if (needsDecorate) scheduleDecorateCallouts();
});

function editorScrollEl(): HTMLElement | null {
  const tab = activeTab();
  const selector = tab?.mode === "sv" ? ".vditor-sv" : ".vditor-ir";
  return editorEl.querySelector<HTMLElement>(selector);
}

/** Pull the live editor state into the active tab record. */
function syncActiveTab(): void {
  const tab = activeTab();
  if (!tab || !editorReady) return;
  tab.content = vditor.getValue();
  tab.mode = vditor.getCurrentMode() === "sv" ? "sv" : "ir";
  tab.scrollTop = editorScrollEl()?.scrollTop ?? tab.scrollTop;
}

function vaultContent(tab: Tab): string {
  return rewriter.toVault(tab.content, tab.path);
}

/** Switch IR/SV via Vditor's own (hidden) edit-mode menu buttons. */
function setEditorMode(mode: Mode): void {
  if (!editorReady || vditor.getCurrentMode() === mode) { renderModeSwitch(); return; }
  const scroll = editorScrollEl()?.scrollTop ?? 0;
  const btn = editorEl.querySelector<HTMLButtonElement>(`button[data-mode="${mode}"]`);
  btn?.click();
  requestAnimationFrame(() => {
    const scroller = editorScrollEl();
    if (scroller) scroller.scrollTop = scroll;
  });
  renderModeSwitch();
}
function renderModeSwitch(): void {
  const mode = activeTab()?.mode ?? (editorReady ? vditor.getCurrentMode() : "ir");
  irBtn.classList.toggle("active", mode === "ir");
  svBtn.classList.toggle("active", mode === "sv");
}
irBtn.addEventListener("click", () => {
  const tab = activeTab();
  if (tab) tab.mode = "ir";
  setEditorMode("ir");
});
svBtn.addEventListener("click", () => {
  const tab = activeTab();
  if (tab) tab.mode = "sv";
  setEditorMode("sv");
});

// ---------------------------------------------------------------- drafts
interface Draft { content: string; ts: number }
const draftKey = (path: string) => `vault-draft:${path}`;
function saveDraft(tab: Tab): void {
  const draft: Draft = { content: vaultContent(tab), ts: Date.now() };
  try { localStorage.setItem(draftKey(tab.path), JSON.stringify(draft)); } catch { /* quota */ }
}
function loadDraft(path: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(path));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch { return null; }
}
function clearDraft(path: string): void { localStorage.removeItem(draftKey(path)); }

// ---------------------------------------------------------------- saving (per tab)
function scheduleSave(tab: Tab): void {
  window.clearTimeout(saveTimers.get(tab.path));
  saveTimers.set(tab.path, window.setTimeout(() => { void saveTab(tab); }, 2000));
}

function markDirty(tab: Tab): void {
  tab.dirty = vaultContent(tab) !== tab.savedVault;
  if (tab.dirty) {
    saveDraft(tab);
    scheduleSave(tab);
  }
  renderTabs();
  renderSaveState();
}

function onEditorInput(): void {
  const tab = activeTab();
  if (!tab) return;
  tab.content = vditor.getValue();
  markDirty(tab);
  scheduleStatsUpdate();
}

async function saveTab(tab: Tab, opts: { force?: boolean } = {}): Promise<boolean> {
  if (tab.path === activePath) syncActiveTab();
  if (!tab.dirty && !opts.force) return true;
  if (tab.saving) { tab.saveQueued = true; return false; }
  tab.saving = true;
  renderSaveState();
  const content = vaultContent(tab);
  try {
    const result = await api<{ etag: string }>("/api/file", {
      method: "PUT",
      body: JSON.stringify({
        path: tab.path,
        content,
        etag: opts.force ? undefined : tab.etag ?? undefined,
        force: opts.force || undefined,
      }),
    });
    tab.etag = result.etag;
    tab.savedVault = content;
    tab.conflict = false;
    tab.saveError = null;
    if (tab.path === activePath) syncActiveTab();
    tab.dirty = vaultContent(tab) !== tab.savedVault;
    if (!tab.dirty) clearDraft(tab.path);
    if (tab.path === activePath) {
      hideBanner();
      if (!tab.dirty) {
        setSaveState(`已保存 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`);
      }
    }
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      tab.conflict = true;
      if (tab.path === activePath) showConflictBanner(tab);
    } else {
      tab.saveError = e instanceof Error ? e.message : String(e);
      if (tab.path === activePath) {
        showBanner(`保存失败：${tab.saveError}（草稿已保存在本机）`, [
          { label: "重试保存", run: async () => { await saveTab(tab, opts); } },
        ]);
      }
    }
    return false;
  } finally {
    tab.saving = false;
    renderTabs();
    renderSaveState();
    if (tab.saveQueued) {
      tab.saveQueued = false;
      void saveTab(tab);
    }
  }
}

function showConflictBanner(tab: Tab): void {
  showBanner(
    `「${basename(tab.path)}」远端文件已被修改（可能是桌面 Obsidian 同步了新版本）。本地内容未被覆盖，请选择：`,
    [
      {
        label: "重新加载远端",
        run: async () => {
          clearDraft(tab.path);
          hideBanner();
          await reloadTab(tab);
        },
      },
      {
        label: "另存为副本",
        run: async () => {
          const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
          const dot = tab.path.lastIndexOf(".");
          const copyPath = dot > tab.path.lastIndexOf("/")
            ? `${tab.path.slice(0, dot)}-副本-${ts}${tab.path.slice(dot)}`
            : `${tab.path}-副本-${ts}`;
          await api("/api/file", {
            method: "PUT",
            body: JSON.stringify({ path: copyPath, content: vaultContent(tab) }),
          });
          tab.conflict = false;
          hideBanner();
          await refreshTree();
          await openNote(copyPath);
          renderTabs();
        },
      },
      {
        label: "强制覆盖远端",
        run: async () => { hideBanner(); await saveTab(tab, { force: true }); },
      },
    ],
  );
}

async function reloadTab(tab: Tab): Promise<void> {
  const data = await api<FileData>(`/api/file?path=${encodeURIComponent(tab.path)}`);
  tab.etag = data.etag;
  tab.savedVault = data.content;
  tab.content = rewriter.toEditor(data.content, tab.path);
  tab.dirty = false;
  tab.conflict = false;
  tab.saveError = null;
  tab.uploadedAt = data.uploaded;
  if (tab.path === activePath) showTabInEditor(tab);
  renderTabs();
  renderSaveState();
}

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (quickOverlay.classList.contains("show")) closeQuickSwitcher();
    else openQuickSwitcher();
  } else if (e.key === "Escape" && quickOverlay.classList.contains("show")) {
    closeQuickSwitcher();
  } else if (e.key === "Escape" && readingMode) {
    setReadingMode(false);
  } else if (mod && e.key.toLowerCase() === "s") {
    e.preventDefault();
    const tab = activeTab();
    if (tab) {
      window.clearTimeout(saveTimers.get(tab.path));
      void saveTab(tab);
    }
  } else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    sidebar.classList.add("open");
    overlay.classList.add("show");
    showSidePanel("search");
  } else if (e.altKey && /^[1-9]$/.test(e.key)) {
    // Alt+1..9 switches tabs (Ctrl+Tab is reserved by browsers).
    const target = tabs[Number(e.key) - 1];
    if (target) { e.preventDefault(); activateTab(target.path); }
  } else if (mod && (e.key === "PageDown" || e.key === "PageUp")) {
    if (tabs.length > 1 && activePath) {
      e.preventDefault();
      const i = tabs.findIndex((t) => t.path === activePath);
      const next = tabs[(i + (e.key === "PageDown" ? 1 : -1) + tabs.length) % tabs.length];
      activateTab(next.path);
    }
  }
});
window.addEventListener("beforeunload", (e) => {
  let anyDirty = false;
  for (const tab of tabs) {
    if (tab.path === activePath) syncActiveTab();
    if (tab.dirty) { saveDraft(tab); anyDirty = true; }
  }
  if (anyDirty) e.preventDefault();
});

// ---------------------------------------------------------------- tabs
function persistTabs(): void {
  try {
    localStorage.setItem(
      "vault-tabs",
      JSON.stringify({ paths: tabs.map((t) => t.path), active: activePath }),
    );
  } catch { /* quota */ }
}

function renderTabs(): void {
  tabbar.replaceChildren();
  // Single open note: no tab bar needed, keep the editor area clean.
  tabbar.classList.toggle("show", tabs.length > 1);
  for (const tab of tabs) {
    const node = el("div", "tab");
    if (tab.path === activePath) node.classList.add("active");
    node.title = tab.path;
    node.append(el("span", "tab-icon"));
    node.lastElementChild!.innerHTML = icon("file-text", 14);
    node.append(el("span", "tab-label", basename(tab.path).replace(/\.(md|markdown|txt)$/i, "")));
    if (tab.conflict || tab.saveError) {
      const warn = el("span", "tab-warn");
      warn.innerHTML = icon("alert-triangle", 13);
      warn.title = tab.conflict ? "保存冲突" : `保存失败：${tab.saveError}`;
      node.append(warn);
    } else if (tab.dirty) {
      node.append(el("span", "tab-dot"));
    }
    const close = iconBtn("x", "关闭标签", "tab-close");
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(tab.path);
    });
    node.append(close);
    node.addEventListener("click", () => activateTab(tab.path));
    node.addEventListener("auxclick", (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(tab.path); }
    });
    node.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
    });
    tabbar.append(node);
  }
  const active = tabbar.querySelector(".tab.active");
  active?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function showTabInEditor(tab: Tab): void {
  emptyState.style.display = "none";
  editorEl.style.display = "";
  currentPathEl.textContent = tab.path;
  currentPathEl.title = tab.path;
  renameBtn.disabled = deleteBtn.disabled = false;
  vditor.setValue(tab.content, true);
  setEditorMode(tab.mode);
  requestAnimationFrame(() => {
    const scroller = editorScrollEl();
    if (scroller) scroller.scrollTop = tab.scrollTop;
  });
  renderModeSwitch();
  renderSaveState();
  updateWordCount();
  renderOutline();
  if (readingMode) void renderReading();
}

function activateTab(path: string): void {
  const tab = tabOf(path);
  if (!tab) return;
  if (activePath && activePath !== path) syncActiveTab();
  activePath = path;
  expandAncestors(path);
  showTabInEditor(tab);
  renderTabs();
  renderTree();
  persistTabs();
  closeDrawer();
  if (tab.conflict) showConflictBanner(tab);
  else if (tab.saveError) {
    showBanner(`「${basename(tab.path)}」上次保存失败：${tab.saveError}（草稿已保存在本机）`, [
      { label: "重试保存", run: async () => { await saveTab(tab); } },
    ]);
  } else {
    hideBanner();
    maybeOfferDraft(tab);
  }
}

function closeTab(path: string, opts: { force?: boolean } = {}): void {
  const index = tabs.findIndex((t) => t.path === path);
  if (index < 0) return;
  const tab = tabs[index];
  if (path === activePath) syncActiveTab();
  if (tab.dirty && !opts.force) {
    saveDraft(tab);
    if (!confirm(`「${basename(path)}」有未保存修改，仍要关闭吗？（草稿保留在本机，重新打开时可恢复）`)) {
      return;
    }
  }
  window.clearTimeout(saveTimers.get(path));
  tabs.splice(index, 1);
  if (activePath === path) {
    const neighbor = tabs[Math.min(index, tabs.length - 1)];
    activePath = null;
    if (neighbor) {
      activateTab(neighbor.path);
    } else {
      currentPathEl.textContent = "未打开笔记";
      renameBtn.disabled = deleteBtn.disabled = true;
      editorEl.style.display = "none";
      emptyState.style.display = "";
      setSaveState("");
      updateWordCount();
      renderOutline();
      if (readingMode) setReadingMode(false);
      hideBanner();
      renderTabs();
      renderTree();
    }
  } else {
    renderTabs();
  }
  persistTabs();
}

function maybeOfferDraft(tab: Tab): void {
  if (tab.draftChecked) return;
  tab.draftChecked = true;
  const draft = loadDraft(tab.path);
  if (!draft || draft.content === tab.savedVault) return;
  if (draft.ts > new Date(tab.uploadedAt).getTime()) {
    showBanner(`「${basename(tab.path)}」有一份比远端更新的本机草稿（可能上次没保存成功）。`, [
      {
        label: "恢复草稿",
        run: () => {
          tab.content = rewriter.toEditor(draft.content, tab.path);
          hideBanner();
          if (tab.path === activePath) showTabInEditor(tab);
          markDirty(tab);
        },
      },
      { label: "丢弃草稿", run: () => { clearDraft(tab.path); hideBanner(); } },
    ]);
  } else {
    clearDraft(tab.path); // stale draft, remote is newer
  }
}

async function fetchTab(path: string): Promise<Tab> {
  const data = await api<FileData>(`/api/file?path=${encodeURIComponent(path)}`);
  return {
    path: data.path,
    etag: data.etag,
    content: rewriter.toEditor(data.content, data.path),
    savedVault: data.content,
    dirty: false,
    mode: "ir",
    scrollTop: 0,
    conflict: false,
    saveError: null,
    saving: false,
    saveQueued: false,
    draftChecked: false,
    uploadedAt: data.uploaded,
  };
}

/** Open a note in a new tab (or activate the existing one). */
async function openNote(path: string): Promise<void> {
  if (tabOf(path)) {
    activateTab(path);
    return;
  }
  let tab: Tab;
  try {
    tab = await fetchTab(path);
  } catch (e) {
    showBanner(`打开失败：${e instanceof Error ? e.message : String(e)}`, []);
    return;
  }
  tabs.push(tab);
  activateTab(path);
}

/** Wikilink plain click: navigate in the current tab when safe. */
async function openInCurrentTab(path: string): Promise<void> {
  if (tabOf(path) || !activePath) {
    await openNote(path);
    return;
  }
  const current = activeTab()!;
  syncActiveTab();
  if (current.dirty) {
    const saved = await saveTab(current);
    if (!saved || current.dirty) {
      toast("当前笔记未保存成功，已在新标签打开目标");
      await openNote(path);
      return;
    }
  }
  let tab: Tab;
  try {
    tab = await fetchTab(path);
  } catch (e) {
    showBanner(`打开失败：${e instanceof Error ? e.message : String(e)}`, []);
    return;
  }
  tab.mode = current.mode;
  const index = tabs.findIndex((t) => t.path === current.path);
  window.clearTimeout(saveTimers.get(current.path));
  tabs.splice(index, 1, tab);
  activePath = null; // force full activation path
  activateTab(path);
}

// ---------------------------------------------------------------- wikilinks
async function handleLinkClick(href: string): Promise<void> {
  const current = activeTab();
  if (href.startsWith("#vault-asset/")) {
    const assetPath = decodeURIComponent(href.slice("#vault-asset/".length));
    window.open(`/api/asset?path=${encodeURIComponent(assetPath)}`, "_blank");
    return;
  }
  if (href.startsWith("#vault-open/")) {
    const inner = decodeURIComponent(href.slice("#vault-open/".length));
    const target = inner.split("#")[0];
    const resolved = current ? rewriter.resolveNote(target, current.path) : null;
    if (resolved) {
      // Heading anchors: open the file only (no scroll-to-heading yet).
      if (lastClickModified) await openNote(resolved);
      else await openInCurrentTab(resolved);
      return;
    }
    // Unresolved: offer to create it next to the current note.
    const dir = current ? dirname(current.path) : "";
    let createPath = target.replace(/^\/+/, "");
    if (!TEXT_RE.test(createPath)) createPath += ".md";
    if (dir && !createPath.includes("/")) createPath = `${dir}/${createPath}`;
    showBanner(`笔记「${target}」不存在。`, [
      {
        label: `创建 ${createPath}`,
        run: async () => {
          try {
            await api("/api/file", {
              method: "PUT",
              body: JSON.stringify({ path: createPath, content: "" }),
            });
            hideBanner();
            await refreshTree();
            if (lastClickModified) await openNote(createPath);
            else await openInCurrentTab(createPath);
          } catch (e) {
            showBanner(`创建失败：${e instanceof Error ? e.message : String(e)}`, []);
          }
        },
      },
    ]);
    return;
  }
  if (/^https?:\/\//i.test(href)) window.open(href, "_blank", "noopener");
}

// ---------------------------------------------------------------- image upload
let uploadSeq = 0;

async function uploadImage(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file, file.name || "image.png");
  const res = await fetch("/api/upload", { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
  if (!res.ok || !data.path) {
    throw new ApiError(res.status, data.error ?? `上传失败 (${res.status})`);
  }
  return data.path;
}

/** Replace a placeholder in a tab's content (live editor if it's active). */
function replacePlaceholder(tab: Tab, placeholder: string, replacement: string): void {
  if (tab.path === activePath && editorReady) {
    const scroll = editorScrollEl()?.scrollTop ?? 0;
    const value = vditor.getValue();
    if (value.includes(placeholder)) {
      vditor.setValue(value.replace(placeholder, replacement));
      requestAnimationFrame(() => {
        const scroller = editorScrollEl();
        if (scroller) scroller.scrollTop = scroll;
      });
    }
    tab.content = vditor.getValue();
  } else {
    tab.content = tab.content.replace(placeholder, replacement);
  }
  markDirty(tab);
}

async function insertUploadedImages(files: File[]): Promise<void> {
  const tab = activeTab();
  const images = files.filter((f) => f.type.startsWith("image/") || isImageName(f.name));
  if (!images.length) return;
  if (!tab) {
    // No note open: upload only, tell the user where it landed.
    for (const file of images) {
      try {
        const path = await uploadImage(file);
        toast(`已上传到 ${path}`);
      } catch (e) {
        showBanner(`上传失败：${e instanceof Error ? e.message : String(e)}`, []);
      }
    }
    await refreshTree();
    return;
  }
  for (const file of images) {
    const id = ++uploadSeq;
    const placeholder = `【图片上传中 ${id}：${file.name || "剪贴板图片"}】`;
    vditor.insertValue(placeholder, false);
    tab.content = vditor.getValue();
    try {
      const assetPath = await uploadImage(file);
      const alt = basename(assetPath).replace(/\.[^.]+$/, "").replace(/[[\]]/g, "");
      const snippet = rewriter.registerUploadedImage(tab.path, assetPath, alt);
      replacePlaceholder(tab, placeholder, snippet);
      toast(`图片已上传到 ${assetPath}`);
    } catch (e) {
      replacePlaceholder(tab, placeholder, "");
      showBanner(
        `图片上传失败：${e instanceof Error ? e.message : String(e)}`,
        [],
      );
    }
  }
  // Refresh the tree so assets/ shows the new files; editor focus untouched.
  await refreshTree();
  vditor.focus();
}

// Paste: intercept before Vditor sees it (capture phase on the wrapper).
editorWrap.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter(
    (f) => f.type.startsWith("image/"),
  );
  if (!files.length) return;
  e.preventDefault();
  e.stopPropagation();
  void insertUploadedImages(files);
}, true);

editorWrap.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
});
editorWrap.addEventListener("drop", (e) => {
  const files = [...(e.dataTransfer?.files ?? [])].filter(
    (f) => f.type.startsWith("image/") || isImageName(f.name),
  );
  if (!files.length) return;
  e.preventDefault();
  e.stopPropagation();
  vditor.focus();
  void insertUploadedImages(files);
}, true);

uploadBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  const files = [...(fileInput.files ?? [])];
  fileInput.value = "";
  if (files.length) void insertUploadedImages(files);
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
  const mdCount = tree.files.filter((f) => /\.md$/i.test(f.path)).length;
  sideFooter.textContent = `共 ${mdCount} 个 .md 文件`;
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
      const isOpen = tabs.some((t) => t.path === child.path);
      if (!child.isFolder && !TEXT_RE.test(child.path)) row.classList.add("non-md");
      if (child.path === activePath) row.classList.add("active");
      else if (isOpen) row.classList.add("open-tab");
      // Filtering auto-expands hit paths; otherwise folders default collapsed.
      const isExpanded = filter ? true : expanded.has(child.path);
      const caret = el("span", "caret" + (isExpanded ? " expanded" : ""));
      if (child.isFolder) caret.innerHTML = icon("chevron-right", 14);
      row.append(caret);
      const nodeIcon = el("span", "node-icon");
      nodeIcon.innerHTML = icon(
        child.isFolder
          ? isExpanded ? "folder-open" : "folder"
          : isImageName(child.name) ? "image"
          : TEXT_RE.test(child.path) ? "file-text" : "file",
        16,
      );
      row.append(nodeIcon);
      row.append(el("span", "label", child.name));
      row.title = child.path;
      const actions = el("span", "row-actions");
      const rename = iconBtn("pencil", "重命名");
      rename.addEventListener("click", (e) => {
        e.stopPropagation();
        void renamePath(child.path);
      });
      const del = iconBtn("trash", "删除（移到 .trash）");
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        void deletePath(child.path);
      });
      actions.append(rename, del);
      row.append(actions);
      row.addEventListener("click", () => {
        if (child.isFolder) {
          if (expanded.has(child.path)) expanded.delete(child.path);
          else expanded.add(child.path);
          persistExpanded();
          renderTree();
        } else if (TEXT_RE.test(child.path)) {
          void openNote(child.path);
        } else {
          window.open(`/api/asset?path=${encodeURIComponent(child.path)}`, "_blank");
        }
      });
      container.append(row);
      if (child.isFolder && isExpanded) {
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

collapseBtn.addEventListener("click", () => {
  const allFolders = tree.folders;
  const anyCollapsed = allFolders.some((f) => !expanded.has(f));
  expanded.clear();
  if (anyCollapsed) for (const f of allFolders) expanded.add(f);
  persistExpanded();
  collapseBtn.title = anyCollapsed ? "全部折叠" : "全部展开";
  renderTree();
});

async function refreshTree(): Promise<void> {
  tree = await api<TreeData>("/api/tree");
  rewriter.updateFiles(tree.files.map((f) => f.path));
  renderTree();
}

// ---------------------------------------------------------------- full-text search
let searchTimer: number | undefined;
let searchSeq = 0;
fullSearchInput.addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  const q = fullSearchInput.value.trim();
  if (!q) {
    searchStatus.textContent = "输入关键词搜索全部笔记正文";
    searchResults.replaceChildren();
    return;
  }
  searchStatus.textContent = "搜索中…";
  searchTimer = window.setTimeout(() => { void runSearch(q); }, 400);
});

function highlighted(text: string, q: string): HTMLElement {
  const span = el("span");
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  let i = 0;
  for (;;) {
    const at = lower.indexOf(needle, i);
    if (at < 0) {
      span.append(document.createTextNode(text.slice(i)));
      break;
    }
    span.append(document.createTextNode(text.slice(i, at)));
    span.append(el("mark", undefined, text.slice(at, at + q.length)));
    i = at + q.length;
  }
  return span;
}

async function runSearch(q: string): Promise<void> {
  const seq = ++searchSeq;
  try {
    const data = await api<SearchData>(`/api/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return; // stale response
    searchResults.replaceChildren();
    const notes: string[] = [
      `扫描 ${data.scanned}/${data.totalFiles} 篇`,
      `${data.results.length} 篇命中`,
    ];
    if (data.skippedLarge) notes.push(`跳过 ${data.skippedLarge} 篇超大文件`);
    if (data.truncated) notes.push("结果已截断，请缩小关键词");
    searchStatus.textContent = notes.join(" · ");
    if (!data.results.length) {
      searchResults.append(el("div", "tree-empty", "没有找到包含该关键词的笔记"));
      return;
    }
    for (const result of data.results) {
      const group = el("div", "search-group");
      const head = el("div", "search-path");
      head.innerHTML = icon("file-text", 14);
      head.append(el("span", undefined, result.path));
      head.title = result.path;
      head.addEventListener("click", () => { void openNote(result.path); });
      group.append(head);
      for (const match of result.matches) {
        const line = el("div", "search-line");
        line.append(el("span", "search-lineno", String(match.line)));
        line.append(highlighted(match.text, q));
        line.addEventListener("click", () => { void openNote(result.path); });
        group.append(line);
      }
      searchResults.append(group);
    }
  } catch (e) {
    if (seq !== searchSeq) return;
    searchStatus.textContent = `搜索失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

// ---------------------------------------------------------------- fs actions
async function fsAction(body: Record<string, unknown>): Promise<void> {
  await api("/api/fs", { method: "POST", body: JSON.stringify(body) });
}

function currentDir(): string {
  const tab = activeTab();
  if (!tab) return "";
  const dir = dirname(tab.path);
  return dir ? dir + "/" : "";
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
    const path = input.trim().replace(/^\/+|\/+$/g, "");
    await fsAction({ action: "mkdir", path });
    expandAncestors(path + "/x");
    expanded.add(path);
    persistExpanded();
    await refreshTree();
  } catch (e) {
    alert(`新建文件夹失败：${e instanceof Error ? e.message : String(e)}`);
  }
});

refreshBtn.addEventListener("click", () => { void refreshTree().catch(reportError); });

async function renamePath(path: string): Promise<void> {
  const to = prompt("重命名为（完整新路径）：", path);
  if (!to?.trim() || to.trim() === path) return;
  const dest = to.trim().replace(/^\/+/, "");
  try {
    // Save any dirty tabs under the renamed path first.
    for (const tab of tabs) {
      if (tab.path === path || tab.path.startsWith(path + "/")) {
        if (tab.dirty) await saveTab(tab);
      }
    }
    await fsAction({ action: "rename", path, to: dest });
    for (const tab of tabs) {
      if (tab.path === path || tab.path.startsWith(path + "/")) {
        const newPath = dest + tab.path.slice(path.length);
        const wasActive = tab.path === activePath;
        const draft = loadDraft(tab.path);
        if (draft) {
          localStorage.setItem(draftKey(newPath), JSON.stringify(draft));
          clearDraft(tab.path);
        }
        window.clearTimeout(saveTimers.get(tab.path));
        tab.path = newPath;
        if (wasActive) activePath = newPath;
      }
    }
    // Keep expanded state pointing at the renamed folder.
    for (const folder of [...expanded]) {
      if (folder === path || folder.startsWith(path + "/")) {
        expanded.delete(folder);
        expanded.add(dest + folder.slice(path.length));
      }
    }
    persistExpanded();
    await refreshTree();
    const tab = activeTab();
    if (tab) {
      currentPathEl.textContent = tab.path;
      currentPathEl.title = tab.path;
    }
    renderTabs();
    persistTabs();
  } catch (e) {
    alert(`重命名失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

async function deletePath(path: string): Promise<void> {
  if (!confirm(`把「${path}」移到 .trash？（软删除，可在 R2 里找回）`)) return;
  try {
    await fsAction({ action: "delete", path });
    const doomed = tabs
      .filter((t) => t.path === path || t.path.startsWith(path + "/"))
      .map((t) => t.path);
    for (const doomedPath of doomed) {
      clearDraft(doomedPath);
      closeTab(doomedPath, { force: true });
    }
    tagsLoaded = false;
    await refreshTree();
    if (!trashPanel.classList.contains("hidden")) await loadTrash();
  } catch (e) {
    alert(`删除失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

renameBtn.addEventListener("click", () => {
  const tab = activeTab();
  if (tab) void renamePath(tab.path);
});
deleteBtn.addEventListener("click", () => {
  const tab = activeTab();
  if (tab) void deletePath(tab.path);
});

function reportError(e: unknown): void {
  showBanner(`加载失败：${e instanceof Error ? e.message : String(e)}`, [
    { label: "重试", run: () => refreshTree() },
  ]);
}

// ---------------------------------------------------------------- word count / outline
function updateWordCount(): void {
  const tab = activeTab();
  if (!tab) {
    wordCountEl.textContent = "";
    return;
  }
  const count = countWords(vaultContent(tab));
  wordCountEl.textContent = count.total ? `${count.total} 字 · 约 ${count.minutes} 分钟` : "0 字";
  wordCountEl.title = `中文 ${count.cjk} 字 + 英文/数字 ${count.words} 词（不含 frontmatter 与代码块）`;
}

let statsTimer: number | undefined;
function scheduleStatsUpdate(): void {
  window.clearTimeout(statsTimer);
  statsTimer = window.setTimeout(() => {
    updateWordCount();
    if (outlineOpen) renderOutline();
  }, 300);
}

function currentHeadings(): Heading[] {
  const tab = activeTab();
  return tab ? parseHeadings(vaultContent(tab)) : [];
}

function renderOutline(): void {
  outlinePanel.classList.toggle("open", outlineOpen);
  outlineBtn.classList.toggle("toggled", outlineOpen);
  if (!outlineOpen) return;
  const headings = currentHeadings();
  outlineList.replaceChildren();
  if (!activeTab()) {
    outlineList.append(el("div", "tree-empty", "未打开笔记"));
    return;
  }
  if (!headings.length) {
    outlineList.append(el("div", "tree-empty", "这篇笔记没有标题"));
    return;
  }
  const minLevel = Math.min(...headings.map((h) => h.level));
  headings.forEach((heading, index) => {
    const row = el("div", "outline-row", heading.text);
    row.style.paddingLeft = `${10 + (heading.level - minLevel) * 14}px`;
    row.title = heading.text;
    row.addEventListener("click", () => scrollToHeading(heading, index));
    outlineList.append(row);
  });
}

function flashHeading(node: HTMLElement): void {
  node.classList.add("heading-flash");
  window.setTimeout(() => node.classList.remove("heading-flash"), 1200);
}

/**
 * Outline jump. IR/reading: the Nth rendered h1-h6 corresponds to the Nth
 * parsed ATX heading (both ignore code fences/frontmatter). SV: position
 * the textarea caret/scroll at the heading's source line.
 */
function scrollToHeading(heading: Heading, index: number): void {
  const tab = activeTab();
  if (!tab) return;
  if (readingMode) {
    const nodes = readingArticle.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6");
    const node = nodes[index] ?? [...nodes].find((n) => n.textContent?.trim() === heading.text);
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "start" });
      flashHeading(node);
    }
    return;
  }
  if (tab.mode === "sv") {
    const textarea = editorEl.querySelector<HTMLTextAreaElement>("textarea.vditor-sv")
      ?? editorEl.querySelector<HTMLTextAreaElement>(".vditor-sv textarea");
    if (textarea) {
      const lines = vditor.getValue().split("\n");
      const offset = lines.slice(0, heading.line).join("\n").length + (heading.line ? 1 : 0);
      textarea.focus();
      textarea.setSelectionRange(offset, offset);
      const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 24;
      textarea.scrollTop = Math.max(0, heading.line * lineHeight - 60);
    }
    return;
  }
  const nodes = editorEl.querySelectorAll<HTMLElement>(
    ".vditor-ir h1,.vditor-ir h2,.vditor-ir h3,.vditor-ir h4,.vditor-ir h5,.vditor-ir h6",
  );
  const node = nodes[index]
    ?? [...nodes].find((n) => (n.textContent ?? "").replace(/^#+\s*/, "").trim() === heading.text);
  if (node) {
    node.scrollIntoView({ behavior: "smooth", block: "start" });
    flashHeading(node);
  }
}

outlineBtn.addEventListener("click", () => {
  outlineOpen = !outlineOpen;
  renderOutline();
});
outlineCloseBtn.addEventListener("click", () => {
  outlineOpen = false;
  renderOutline();
});

// ---------------------------------------------------------------- quick switcher (Ctrl+K)
interface QuickItem { path: string; name: string; dir: string; nameIndices: number[] }
let quickItems: QuickItem[] = [];
let quickIndex = 0;
// After arrow-key navigation, ignore hover until the mouse actually moves,
// otherwise re-rendering rows under a stationary cursor snaps selection back.
let quickKeyboardNav = false;

function quickCandidates(query: string): QuickItem[] {
  const textFiles = tree.files.filter((f) => TEXT_RE.test(f.path));
  if (!query.trim()) {
    // Empty query: open tabs first, then most recently modified notes.
    const openPaths = tabs.map((t) => t.path);
    const rest = textFiles
      .filter((f) => !openPaths.includes(f.path))
      .sort((a, b) => b.uploaded.localeCompare(a.uploaded))
      .map((f) => f.path);
    return rankQuickSwitch("", [...openPaths, ...rest], 50);
  }
  return rankQuickSwitch(query, textFiles.map((f) => f.path), 50);
}

function renderQuickResults(): void {
  quickResults.replaceChildren();
  if (!quickItems.length) {
    quickResults.append(el("div", "tree-empty", "没有匹配的笔记"));
    return;
  }
  quickItems.forEach((item, index) => {
    const row = el("div", "quick-row" + (index === quickIndex ? " selected" : ""));
    const nameEl = el("span", "quick-name");
    if (item.nameIndices.length) {
      const marked = new Set(item.nameIndices);
      [...item.name].forEach((ch, i) => {
        if (marked.has(i)) nameEl.append(el("mark", undefined, ch));
        else nameEl.append(document.createTextNode(ch));
      });
    } else {
      nameEl.textContent = item.name;
    }
    row.append(nameEl);
    if (item.dir) row.append(el("span", "quick-dir", item.dir));
    if (tabOf(item.path)) {
      const badge = el("span", "quick-open-badge", "已打开");
      row.append(badge);
    }
    row.addEventListener("mouseenter", () => {
      // Update selection in place only. A full re-render here replaces the
      // row under the stationary cursor, which fires mouseenter again on
      // the new node — an endless re-render loop that swallows clicks and
      // resets keyboard navigation.
      if (quickKeyboardNav || quickIndex === index) return;
      quickIndex = index;
      quickResults.querySelectorAll(".quick-row").forEach((r, i) => {
        r.classList.toggle("selected", i === index);
      });
    });
    // Keep focus in the search input so arrow keys keep working.
    row.addEventListener("mousedown", (e) => e.preventDefault());
    row.addEventListener("click", (e) => {
      void chooseQuickItem(item, e.ctrlKey || e.metaKey);
    });
    quickResults.append(row);
  });
  quickResults.querySelector(".quick-row.selected")?.scrollIntoView({ block: "nearest" });
}

async function chooseQuickItem(item: QuickItem, newTab: boolean): Promise<void> {
  closeQuickSwitcher();
  if (newTab || tabOf(item.path)) await openNote(item.path);
  else await openInCurrentTab(item.path);
}

function openQuickSwitcher(): void {
  quickOverlay.classList.add("show");
  quickInput.value = "";
  quickItems = quickCandidates("");
  quickIndex = 0;
  renderQuickResults();
  quickInput.focus();
  quickInput.select();
}
function closeQuickSwitcher(): void {
  quickOverlay.classList.remove("show");
  if (!readingMode) vditor.focus();
}
quickBtn.addEventListener("click", openQuickSwitcher);
quickOverlay.addEventListener("mousedown", (e) => {
  if (e.target === quickOverlay) closeQuickSwitcher();
});
quickOverlay.addEventListener("mousemove", () => { quickKeyboardNav = false; });
quickInput.addEventListener("input", () => {
  quickItems = quickCandidates(quickInput.value);
  quickIndex = 0;
  renderQuickResults();
});
quickInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    quickKeyboardNav = true;
    if (!quickItems.length) return;
    quickIndex = (quickIndex + (e.key === "ArrowDown" ? 1 : -1) + quickItems.length) % quickItems.length;
    renderQuickResults();
  } else if (e.key === "Enter") {
    e.preventDefault();
    const item = quickItems[quickIndex];
    if (item) void chooseQuickItem(item, e.ctrlKey || e.metaKey);
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeQuickSwitcher();
  }
});

// ---------------------------------------------------------------- tags panel
const expandedTags = new Set<string>();

async function loadTags(): Promise<void> {
  tagsStatus.textContent = "扫描中…";
  try {
    const data = await api<TagsData>("/api/tags");
    tagsLoaded = true;
    const notes = [`${data.tags.length} 个标签`, `扫描 ${data.scanned}/${data.totalFiles} 篇`];
    if (data.skippedLarge) notes.push(`跳过 ${data.skippedLarge} 篇超大文件`);
    tagsStatus.textContent = notes.join(" · ");
    tagsList.replaceChildren();
    if (!data.tags.length) {
      tagsList.append(el("div", "tree-empty", "仓库里还没有标签（正文 #标签 或 frontmatter tags）"));
      return;
    }
    for (const entry of data.tags) {
      const group = el("div", "tag-group");
      const row = el("div", "tag-row");
      const caret = el("span", "caret" + (expandedTags.has(entry.tag) ? " expanded" : ""));
      caret.innerHTML = icon("chevron-right", 14);
      row.append(caret);
      const hash = el("span", "tag-hash");
      hash.innerHTML = icon("hash", 14);
      row.append(hash);
      row.append(el("span", "tag-name", entry.tag));
      row.append(el("span", "tag-count", String(entry.count)));
      row.title = `#${entry.tag}（${entry.count} 篇）`;
      const filesEl = el("div", "tag-files");
      filesEl.classList.toggle("hidden", !expandedTags.has(entry.tag));
      for (const path of entry.files) {
        const fileRow = el("div", "tag-file");
        fileRow.innerHTML = icon("file-text", 14);
        fileRow.append(el("span", undefined, path));
        fileRow.title = path;
        fileRow.addEventListener("click", () => {
          void openNote(path);
          closeDrawer();
        });
        filesEl.append(fileRow);
      }
      row.addEventListener("click", () => {
        if (expandedTags.has(entry.tag)) expandedTags.delete(entry.tag);
        else expandedTags.add(entry.tag);
        caret.classList.toggle("expanded");
        filesEl.classList.toggle("hidden");
      });
      group.append(row, filesEl);
      tagsList.append(group);
    }
  } catch (e) {
    tagsStatus.textContent = `加载失败：${e instanceof Error ? e.message : String(e)}`;
  }
}
tagsRefreshBtn.addEventListener("click", () => { void loadTags(); });

// ---------------------------------------------------------------- trash panel
function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

async function loadTrash(): Promise<void> {
  trashStatus.textContent = "加载中…";
  try {
    const data = await api<TrashData>("/api/trash");
    trashStatus.textContent = data.items.length
      ? `${data.items.length} 项 · 只含网页端删除的内容`
      : "回收站是空的";
    emptyTrashBtn.disabled = !data.items.length;
    trashList.replaceChildren();
    if (!data.items.length) {
      trashList.append(el("div", "tree-empty", "没有被删除的笔记"));
      return;
    }
    for (const item of data.items) {
      const row = el("div", "trash-row");
      const info = el("div", "trash-info");
      info.append(el("div", "trash-path", item.path));
      const when = new Date(item.uploaded).toLocaleString("zh-CN", { hour12: false });
      info.append(el("div", "trash-meta", `${when} 删除 · ${formatBytes(item.size)}`));
      info.title = item.path;
      const restoreBtn = iconBtn("rotate-ccw", "恢复到原路径并打开");
      restoreBtn.addEventListener("click", () => { void restoreTrashItem(item); });
      const purgeBtn = iconBtn("trash", "彻底删除（不可恢复）", "icon-btn danger-hover");
      purgeBtn.addEventListener("click", () => { void purgeTrashItem(item); });
      row.append(info, restoreBtn, purgeBtn);
      trashList.append(row);
    }
  } catch (e) {
    trashStatus.textContent = `加载失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

async function restoreTrashItem(item: TrashItem): Promise<void> {
  try {
    const result = await api<{ path: string }>("/api/fs", {
      method: "POST",
      body: JSON.stringify({ action: "restore", path: item.trashPath }),
    });
    tagsLoaded = false;
    await refreshTree();
    await loadTrash();
    toast(`已恢复 ${result.path}`);
    if (TEXT_RE.test(result.path)) {
      await openNote(result.path);
      closeDrawer();
    }
  } catch (e) {
    alert(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

async function purgeTrashItem(item: TrashItem): Promise<void> {
  if (!confirm(`彻底删除「${item.path}」？此操作不可恢复。`)) return;
  try {
    await fsAction({ action: "purge", path: item.trashPath });
    await loadTrash();
  } catch (e) {
    alert(`彻底删除失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

emptyTrashBtn.addEventListener("click", async () => {
  if (!confirm("清空回收站？里面的全部内容将被彻底删除。")) return;
  if (!confirm("再次确认：真的清空回收站吗？此操作不可恢复。")) return;
  try {
    const result = await api<{ deleted: number; failed: { path: string }[] }>("/api/fs", {
      method: "POST",
      body: JSON.stringify({ action: "empty-trash" }),
    });
    await loadTrash();
    if (result.failed.length) {
      alert(`已删除 ${result.deleted} 项，${result.failed.length} 项失败，请刷新后重试。`);
    } else {
      toast(`回收站已清空（${result.deleted} 项）`);
    }
  } catch (e) {
    alert(`清空失败：${e instanceof Error ? e.message : String(e)}`);
  }
});

// ---------------------------------------------------------------- reading mode
let readingSeq = 0;
let lastReadingPath: string | null = null;

async function renderReading(): Promise<void> {
  const tab = activeTab();
  if (!tab) return;
  syncActiveTab();
  const seq = ++readingSeq;
  const keepScroll = lastReadingPath === tab.path ? readingEl.scrollTop : 0;
  lastReadingPath = tab.path;
  const theme = effectiveTheme();
  // Editor-form markdown (images already /api/asset, wikilinks #vault-open)
  // + Obsidian callouts transformed to HTML. Stored bytes are untouched.
  const markdown = transformCallouts(tab.content);
  await Vditor.preview(readingArticle, markdown, {
    cdn: "/vditor",
    lang: "zh_CN",
    mode: theme,
    theme: { current: theme === "dark" ? "dark" : "light" },
    hljs: { style: theme === "dark" ? "native" : "github" },
    markdown: { codeBlockPreview: true, mathBlockPreview: true, callout: false },
    anchor: 0,
  });
  if (seq !== readingSeq) return; // a newer render superseded this one
  readingEl.scrollTop = keepScroll;
}

function setReadingMode(on: boolean): void {
  if (on && !activeTab()) {
    toast("先打开一篇笔记再进入阅读模式");
    return;
  }
  readingMode = on;
  document.body.classList.toggle("reading-mode", on);
  readingBtn.classList.toggle("toggled", on);
  readingBtn.title = on ? "退出阅读模式（Esc）" : "阅读模式";
  if (on) {
    syncActiveTab();
    editorEl.style.display = "none";
    emptyState.style.display = "none";
    readingEl.style.display = "";
    void renderReading();
  } else {
    readingEl.style.display = "none";
    const tab = activeTab();
    if (tab) {
      editorEl.style.display = "";
      vditor.focus();
    } else {
      emptyState.style.display = "";
    }
  }
}
readingBtn.addEventListener("click", () => setReadingMode(!readingMode));

// Wikilink / asset / external link clicks inside the reading article behave
// exactly like in the editor (plain = current tab, Ctrl/Cmd = new tab).
readingArticle.addEventListener("click", (e) => {
  const anchor = (e.target as HTMLElement).closest("a");
  if (!anchor) return;
  const href = anchor.getAttribute("href") ?? "";
  if (href.startsWith("#vault-") || /^https?:\/\//i.test(href)) {
    e.preventDefault();
    lastClickModified = e.ctrlKey || e.metaKey;
    void handleLinkClick(href);
  }
});

// ---------------------------------------------------------------- boot
applyTheme();
applyToolbarVisibility();
renderTabs();
void (async () => {
  try {
    await refreshTree();
  } catch (e) {
    reportError(e);
    return;
  }
  // Restore previously open tabs (content re-fetched; drafts still offered).
  try {
    const raw = localStorage.getItem("vault-tabs");
    if (!raw) return;
    const saved = JSON.parse(raw) as { paths?: string[]; active?: string | null };
    for (const path of saved.paths ?? []) {
      if (tabOf(path)) continue;
      try {
        tabs.push(await fetchTab(path));
      } catch { /* file gone; skip */ }
    }
    if (tabs.length) {
      const target =
        saved.active && tabOf(saved.active) ? saved.active : tabs[tabs.length - 1].path;
      activateTab(target);
    }
  } catch { /* corrupted storage; start fresh */ }
})();
