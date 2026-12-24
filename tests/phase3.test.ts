// Phase-3 unit checks: tag parsing, word count, outline headings,
// quick-switcher fuzzy ranking, callout transform.
// Run: npm run test:phase3   (node --experimental-strip-types)
import { parseTags, expandNestedTag, isValidTag } from "../functions/_tags.ts";
import { countWords, parseHeadings, fuzzyMatch, rankQuickSwitch } from "../src/notes-utils.ts";
import { transformCallouts, calloutDef, defaultTitle, parseCalloutTitleLine } from "../src/callout.ts";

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
const sorted = (a: string[]) => [...a].sort();

// ------------------------------------------------------------- tags: body
check("正文标签", sorted(parseTags("今天写了 #日记 和 #工作/项目A 两件事")), sorted(["日记", "工作/项目A"]));
check("纯数字不是标签", parseTags("编号 #123 和 #2024"), []);
check("数字+字母是标签", parseTags("#2024plan 计划"), ["2024plan"]);
check("标题行排除", parseTags("# 一级标题\n\n正文 #真标签"), ["真标签"]);
check("代码块排除", parseTags("```\n#代码标签\n```\n正文 #真标签"), ["真标签"]);
check("行内代码排除", parseTags("语法 `#示例` 与 #真标签"), ["真标签"]);
check("URL 锚点排除", parseTags("见 https://example.com/page#section 和 #真标签"), ["真标签"]);
check("双链锚点排除", parseTags("见 [[笔记#章节]] 与 #真标签"), ["真标签"]);
check("链接目标排除", parseTags("[链接](#anchor) 与 #真标签"), ["真标签"]);
check("词中 # 不算", parseTags("C#语言 和 a#b 都不算"), []);
check("句末标点修剪", parseTags("这是 #标签，还有 #另一个。"), ["标签", "另一个"]);
check("嵌套标签保留", parseTags("#a/b/c"), ["a/b/c"]);
check("嵌套展开父级", expandNestedTag("a/b/c"), ["a", "a/b", "a/b/c"]);
check("大小写去重", parseTags("#Tag 和 #tag 和 #TAG"), ["Tag"]);
check("行首标签", parseTags("#行首标签 开头"), ["行首标签"]);
check("下划线与连字符", parseTags("#my_tag 和 #my-tag"), ["my_tag", "my-tag"]);
check("非法标签校验", [isValidTag("123"), isValidTag("a//b"), isValidTag("/a"), isValidTag("a/"), isValidTag("好")],
  [false, false, false, false, true]);

// ------------------------------------------------------------- tags: frontmatter
check("frontmatter 内联列表",
  sorted(parseTags("---\ntags: [工作, 日记]\n---\n正文")),
  sorted(["工作", "日记"]));
check("frontmatter 块列表",
  sorted(parseTags("---\ntags:\n  - 工作\n  - 项目/子项\n---\n正文")),
  sorted(["工作", "项目/子项"]));
check("frontmatter 单值 tag",
  parseTags("---\ntag: 随笔\n---\n正文"), ["随笔"]);
check("frontmatter 带 # 前缀",
  parseTags("---\ntags: [#工作, '#日记']\n---\n正文"), ["工作", "日记"]);
check("frontmatter 与正文合并去重",
  sorted(parseTags("---\ntags: [工作]\n---\n正文 #工作 #生活")),
  sorted(["工作", "生活"]));
check("无 frontmatter 的 --- 不是标签源",
  parseTags("正文\n\n---\n\n#真标签"), ["真标签"]);

// ------------------------------------------------------------- word count
check("纯中文计数", countWords("你好世界").total, 4);
check("纯英文计数", countWords("hello world again").total, 3);
check("中英混合", countWords("使用 Obsidian 记笔记 note").total, 2 + 1 + 3 + 1);
check("frontmatter 不计", countWords("---\ntags: [a]\n---\n正文").total, 2);
check("代码块不计", countWords("正文\n\n```js\nconst hello world\n```\n").total, 2);
check("空文档", countWords(""), { cjk: 0, words: 0, total: 0, minutes: 0 });
check("阅读时长下限 1 分钟", countWords("你好").minutes, 1);
check("阅读时长中文 800 字约 2 分钟", countWords("字".repeat(800)).minutes, 2);

// ------------------------------------------------------------- headings
{
  const md = "---\ntitle: x\n---\n# 一级\n\n正文\n\n## 二级 *强调*\n\n```\n# 代码里的假标题\n```\n\n### 三级 [[链接|别名]]\n";
  check("大纲解析（忽略 frontmatter/代码块）",
    parseHeadings(md).map((h) => [h.level, h.text]),
    [[1, "一级"], [2, "二级 强调"], [3, "三级 别名"]]);
  check("大纲行号", parseHeadings("# A\n\n## B").map((h) => h.line), [0, 2]);
  check("无标题", parseHeadings("只有正文\n#不是标题"), []);
}

// ------------------------------------------------------------- fuzzy / quick switch
check("子串匹配", fuzzyMatch("想法", "笔记/想法.md") !== null, true);
check("子序列匹配", fuzzyMatch("nbxf", "note-box-file") !== null, true);
check("不匹配返回 null", fuzzyMatch("xyz", "笔记/想法.md"), null);
{
  const ranked = rankQuickSwitch("想法", ["日记/想法记录.md", "笔记/想法.md", "其他/无关.md"]);
  check("快速切换排序（精确名优先）", ranked.map((r) => r.path),
    ["笔记/想法.md", "日记/想法记录.md"]);
  const byDir = rankQuickSwitch("日记", ["日记/2026-12-24.md", "笔记/日记方法.md"]);
  check("快速切换文件名优先于目录名", byDir[0].path, "笔记/日记方法.md");
}

// ------------------------------------------------------------- callouts
check("callout 别名解析", calloutDef("summary").type, "abstract");
check("callout 别名 caution", calloutDef("caution").type, "warning");
check("callout 未知类型兜底", calloutDef("whatever").type, "whatever");
check("callout 默认标题", defaultTitle("NOTE"), "Note");
{
  const html = transformCallouts("> [!note] 自定义标题\n> 内容一\n> 内容二\n\n普通段落");
  check("callout 转换含类型与标题",
    html.includes('data-callout="note"') && html.includes("自定义标题"), true);
  check("callout 内容保留为 markdown", html.includes("内容一\n内容二"), true);
  check("callout 外正文保留", html.includes("普通段落"), true);
}
{
  const html = transformCallouts("> [!warning]- 折叠标题\n> 隐藏内容");
  check("折叠 callout 用 details 且默认收起",
    html.includes("<details") && !html.includes(" open>"), true);
  check("折叠标题不带 - 号", html.includes("折叠标题") && !html.includes("- 折叠"), true);
}
{
  const html = transformCallouts("> [!tip]+\n> 提示内容");
  check("展开 callout details open + 默认标题",
    html.includes("<details") && html.includes(" open>") && html.includes(">Tip<"), true);
}
{
  const html = transformCallouts("> [!abstract]\n> 摘要");
  check("无标题用默认标题", html.includes(">Abstract<"), true);
}
{
  const md = "```\n> [!note] 代码里的\n```\n\n> 普通引用\n";
  check("代码块内 callout 不转换", transformCallouts(md), md);
  check("普通引用不转换", transformCallouts("> 普通引用\n> 第二行"), "> 普通引用\n> 第二行");
}
{
  const html = transformCallouts("> [!example] 外层\n> > [!note] 内层\n> > 内层内容\n> 外层内容");
  check("嵌套 callout 两层都转换",
    (html.match(/vault-callout"/g) ?? []).length, 2);
}
{
  const html = transformCallouts("> [!danger] <script>alert(1)</script>\n> 内容");
  check("标题 HTML 转义", html.includes("&lt;script&gt;"), true);
}

// IR title-line parsing: marker hidden when cursor is outside the block
{
  const p = parseCalloutTitleLine("[!note]测试");
  check("IR 标题行自定义标题", p?.displayTitle, "测试");
  check("IR 标题行隐藏标记含 !", p?.markerText, "[!note]");
  check("IR 标题行无折叠", p?.fold, null);
}
{
  const p = parseCalloutTitleLine("[!warning]- 折叠标题");
  check("IR 折叠标记一并隐藏", p?.markerText, "[!warning]- ");
  check("IR 折叠标题显示", p?.displayTitle, "折叠标题");
  check("IR 折叠方向", p?.fold, "-");
}
{
  const p = parseCalloutTitleLine("[!tip]+");
  check("IR 无标题用默认标题", p?.displayTitle, "Tip");
  check("IR 无标题标记全隐藏", p?.markerText, "[!tip]+");
}
{
  const p = parseCalloutTitleLine("[!ABSTRACT]  ");
  check("IR 大小写默认标题", p?.displayTitle, "Abstract");
  check("IR 尾随空格随标记隐藏", p?.markerText, "[!ABSTRACT]  ");
}
check("IR 普通行不解析", parseCalloutTitleLine("普通引用第一行"), null);
check("IR 链接行不解析", parseCalloutTitleLine("[链接](https://example.com)"), null);
{
  const p = parseCalloutTitleLine("[!summary] 摘要");
  check("IR 别名类型解析", calloutDef(p?.written ?? "").type, "abstract");
  check("IR 别名自定义标题", p?.displayTitle, "摘要");
}

console.log(failures ? `\n${failures} 项失败` : "\n全部通过");
process.exit(failures ? 1 : 0);
