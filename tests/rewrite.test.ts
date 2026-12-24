// Round-trip unit checks for src/rewrite.ts.
// Run: npm run test:rewrite   (node --experimental-strip-types)
import { VaultRewriter, relativeRef } from "../src/rewrite.ts";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) {
    failures++;
    console.log(`  expected: ${JSON.stringify(expected)}`);
    console.log(`  actual:   ${JSON.stringify(actual)}`);
  }
}

const files = [
  "笔记/想法.md",
  "笔记/深层/目标.md",
  "日记/2026-12-24.md",
  "assets/图.png",
  "assets/截图 1.png",
  "笔记/assets/同名.png",
  "assets/同名.png",
  "附件/报告.pdf",
];
const rw = new VaultRewriter(files);

function roundTrip(name: string, md: string, notePath = "笔记/想法.md"): void {
  const editor = rw.toEditor(md, notePath);
  check(`${name} (往返无损)`, rw.toVault(editor, notePath), md);
}

// --- images (v1 behavior preserved) ---
roundTrip("图片嵌入", "看图 ![[图.png]] 好");
roundTrip("图片嵌入带尺寸", "![[图.png|300]]");
roundTrip("相对路径图片", "![](../assets/图.png)");
roundTrip("相对路径图片带标题", '![说明](../assets/图.png "标题")');
roundTrip("无法解析的图片嵌入保持原样", "![[不存在.png]]");
roundTrip("同名图片优先同目录", "![[同名.png]]");
check(
  "同名图片解析到同目录",
  rw.toEditor("![[同名.png]]", "笔记/想法.md").includes(encodeURIComponent("笔记/assets/同名.png")),
  true,
);
check("外链图片不动", rw.toEditor("![](https://example.com/a.png)", "笔记/想法.md"),
  "![](https://example.com/a.png)");

// --- uploaded image relative refs ---
check("relativeRef 深层笔记", relativeRef("a/b/note.md", "assets/x.png"), "../../assets/x.png");
check("relativeRef 根目录笔记", relativeRef("note.md", "assets/x.png"), "assets/x.png");
check("relativeRef 同目录", relativeRef("assets/note.md", "assets/x.png"), "x.png");
check("relativeRef 中文保留空格编码", relativeRef("笔记/n.md", "assets/截图 1.png"),
  "../assets/截图%201.png");
{
  const snippet = rw.registerUploadedImage("笔记/深层/目标.md", "assets/截图 1.png", "截图 1");
  check("上传图片编辑器片段走 /api/asset", snippet.startsWith("![截图 1](/api/asset?path="), true);
  check("上传图片保存还原相对路径", rw.toVault(snippet, "笔记/深层/目标.md"),
    "![截图 1](../../assets/截图%201.png)");
  // And that stored form re-opens to a displayable editor form, round-trips.
  const stored = "![截图 1](../../assets/截图%201.png)";
  const editor = rw.toEditor(stored, "笔记/深层/目标.md");
  check("相对引用重开可显示", editor.includes("/api/asset?path="), true);
  check("相对引用重开往返", rw.toVault(editor, "笔记/深层/目标.md"), stored);
}

// --- wikilinks ---
roundTrip("双链", "见 [[目标]] 一文");
roundTrip("双链带别名", "见 [[目标|这篇文章]]");
roundTrip("双链带标题锚点", "见 [[目标#章节一]]");
roundTrip("双链带路径", "见 [[笔记/深层/目标]]");
roundTrip("双链带路径和别名", "见 [[笔记/深层/目标|别名]]");
roundTrip("双链带 .md 后缀", "见 [[目标.md]]");
roundTrip("未解析双链", "见 [[还没写的笔记]]");
roundTrip("双链指向附件", "见 [[报告.pdf]]");
roundTrip("一行多个双链", "[[目标]] 和 [[2026-12-24]]");
check("双链编辑器形式", rw.toEditor("[[目标|别名]]", "笔记/想法.md"),
  `[别名](#vault-open/${encodeURIComponent("目标")})`);
check("双链解析（文件名最短匹配）", rw.resolveNote("目标", "日记/2026-12-24.md"),
  "笔记/深层/目标.md");
check("双链解析（完整路径优先）", rw.resolveNote("笔记/深层/目标", "日记/2026-12-24.md"),
  "笔记/深层/目标.md");
check("双链解析（带 .md）", rw.resolveNote("目标.md", "笔记/想法.md"), "笔记/深层/目标.md");
check("双链解析（不存在）", rw.resolveNote("不存在的", "笔记/想法.md"), null);
{
  // Display text edited in the editor -> alias updated, target preserved.
  const editor = rw.toEditor("[[目标|旧别名]]", "笔记/想法.md");
  const edited = editor.replace("旧别名", "新别名");
  check("双链别名编辑后保存", rw.toVault(edited, "笔记/想法.md"), "[[目标|新别名]]");
}

// --- code protection ---
roundTrip("行内代码里的双链不改写", "语法 `[[目标]]` 示例");
roundTrip("代码块里的双链不改写", "```\n[[目标]]\n```\n正文 [[目标]]");
roundTrip("代码块里的图片嵌入不改写", "```md\n![[图.png]]\n```");
roundTrip("mermaid 代码块不动", "```mermaid\ngraph TD\n  A-->B\n```");

// --- mixed document ---
roundTrip(
  "混合文档",
  "# 标题\n\n见 [[目标|别名]]，图 ![[图.png|200]]，外链 [x](https://example.com)。\n\n- [ ] 任务\n",
);

console.log(failures ? `\n${failures} 项失败` : "\n全部通过");
process.exit(failures ? 1 : 0);
