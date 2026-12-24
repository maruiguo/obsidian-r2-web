# 关键决策记录

## 为什么不用 React / Tailwind

单人使用、功能面小（文件树 + 编辑器 + 几个文件操作）。Vite + TypeScript 原生 DOM +
手写 CSS 足够，构建产物小、依赖少、好维护，也符合「轻量、省资源」的偏好。
Vditor 本身是框架无关的组件，不需要 React 包装层。

## 为什么鉴权 fail-closed

Cloudflare Access 通常只挂在自定义域名上；Pages 的 `*.pages.dev` 生产域名和每个
预览部署的域名如果没被 Access 应用覆盖，接口就会裸奔，而这个接口能读写整个仓库。
所以中间件在服务端再验一层：

- 配了 `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD`：校验 `Cf-Access-Jwt-Assertion` 的
  RS256 签名（JWKS 从 `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`
  取并缓存 1 小时）以及 `iss` / `aud` / `exp`，失败 401。
- 没配且 `ALLOW_UNAUTHENTICATED != "1"`：直接 503，宁可不可用也不能裸奔。
- `ALLOW_UNAUTHENTICATED=1` 只用于本地开发，生产环境绝不能设置。

代价：部署后若忘了填两个变量，接口会 503 看起来像「坏了」——这是预期行为，
README 的常见问题里有说明。

## ETag 乐观锁

打开笔记时记下 R2 对象的 ETag，保存时用 R2 `put` 的
`onlyIf: { etagMatches }` 条件写。桌面 Obsidian 经 Remotely Save 同步了新版本后，
网页端再保存会得到 409 而不是静默覆盖，界面给出三选一（重载远端 / 另存副本 /
强制覆盖）。新建文件不带 ETag 时若目标已存在同样 409，只有显式 `force: true`
才无条件覆盖。

## 软删除

删除 = 移动到 `.trash/` 下并保留原相对路径（重名加时间戳后缀），不直接真删。
原因：一是误删可找回；二是 Remotely Save 对「远端对象消失」的传播行为（桌面端会
跟着删、还是把本地文件重新上传「复活」）未经实测前，软删除至少保证数据还在桶里。
彻底删除只有 `purge`，且只允许作用于 `.trash/` 内部。

## 图片嵌入改写与往返无损

Vditor 不认识 Obsidian 的 `![[图片.png]]`。加载时把图片嵌入改写成
`![alt](/api/asset?path=...)` 以便 IR 模式显示，解析用文件树做 Obsidian 式
最短路径/文件名匹配；保存时用映射表（资产路径 + alt → 原文片段）精确逆改写，
保证文件内容往返不变。无法解析的嵌入保持原样。相对路径 `![](...)` 同理。
`[[双链]]` 二期起同样走改写往返，见下文。

## 其他

- **Vditor 资源自托管**：Vditor 默认从 unpkg 按需加载 lute/highlight/katex 等
  子资源（URL 规则为 `${cdn}/dist/...`，已查源码确认）。构建时把
  `node_modules/vditor/dist` 复制到产物 `vditor/dist`，编辑器 `cdn: "/vditor"`，
  国内网络和 PWA 离线都不依赖 unpkg。
- **PWA 只缓存应用壳**：`/api/*` 一律 NetworkOnly，笔记内容永不进 Service Worker
  缓存；mermaid 是明确支持的功能，进预缓存（约 3.5MB）；其余重型可选渲染器
  （echarts/mathjax 等）运行时缓存。
- **隐藏段一律拒绝读写**：`.obsidian/`、`.trash/` 等以 `.` 开头的路径段不出现在
  文件树、不能通过接口读写（软删除/purge 是内部例外），避免网页端改坏 Obsidian
  配置或同步状态。
- **空文件夹用 0 字节占位对象**（`path/`）：R2 没有真目录，这是惯例做法；
  注意同步插件可能会清理空文件夹，见 README 已知限制。

## 二期决策（2026-12-24）

### 单编辑器实例多标签

多标签不给每篇笔记各建一个 Vditor 实例（内存与初始化成本高、Vditor 全局
状态互相干扰），而是单实例切换：切标签时把内容、ETag、脏状态、滚动位置、
编辑模式存回标签记录，再把目标标签内容灌入编辑器。代价是撤销/重做栈在
切标签后清空（README 已注明）。每标签独立自动保存定时器与冲突状态，背景
标签保存失败在标签上显示警示，切过去再弹横幅处理。

### 双链改写往返

`[[目标|别名]]` 加载时改写为 `[别名](#vault-open/<编码后的目标>)`，
保存时用映射表（笔记路径 + 目标 + 显示文本 → 原文片段）精确还原；
显示文本被编辑时按新别名重建。选 `#vault-open/` 这种 fragment 形式而非
自定义协议，是因为 Vditor/Lute 对未知协议链接可能做 sanitize，而 fragment
链接稳定保留。点击走 Vditor 的 `link.click` 回调（IR 模式下链接点击的
官方入口），Ctrl/Cmd 状态在 mousedown 捕获阶段记录（回调不带事件对象）。
代码块与行内代码在改写前先切分保护，里面的 `[[ ]]` 和图片嵌入不动。
映射表按笔记路径隔离，避免同名图片在不同笔记里串话；文件树刷新只更新
文件清单、不清映射（修复一期刷新后映射丢失、可能把 `/api/asset` URL
写进仓库的隐患）。

### 全文搜索服务端扫描

不建索引（个人库规模下索引的维护与一致性成本不划算），`GET /api/search`
分页 list 后以并发 8 逐个读笔记正文做子串匹配，单文件 1MB 上限、结果
50 篇 × 5 条片段截断，响应带扫描计数让成本可见。每次搜索约等于全仓库
笔记数次 R2 读，README 已写明。

### 工具栏隐藏方式

Vditor 的 `toolbarConfig.hide` 只是把工具栏压成 5px 高、悬停展开
（查 3.11.3 源码与 CSS 确认），不算真隐藏，也容易误触。故默认用 CSS
`display: none` 完全隐藏，顶栏按钮开关并存 localStorage；模式切换不
依赖工具栏，顶栏自做渲染/源码切换，内部点击 Vditor 隐藏的 edit-mode
菜单按钮完成切换（无公开 API，这是最稳的等效路径）。

### 图片上传落点与引用格式

统一上传到仓库根 `assets/`（需求原话 `/asstes` 按笔误处理），插入标准
Markdown 相对路径引用而非 `![[ ]]`：相对引用在 Obsidian、GitHub、普通
Markdown 阅读器里都能显示，迁移性最好。路径按当前笔记目录计算 `../`
层级，中文保留原样、只编码空格等破坏链接语法的字符。编辑器内显示仍走
`/api/asset` 改写，保存还原相对引用，往返由单元测试覆盖。

## 三期决策（2026-12-24）

### Callout 实现取舍（原文无损优先）

Vditor/Lute 原生支持 callout（`preview.markdown.callout` 默认开，任意
`[!type]` 都认），但在 node 里用 lute 实测 IR 往返
（`Md2VditorIRDOM` → `VditorIRDOM2Md`）发现它不保真：

- `> [!note] 标题\n> 内容` → 多插入一行 `>` 空行；
- `> [!abstract]\n> 内容` → 变成 `> [!abstract] abstract`（默认标题被写回）；
- `> [!warning]- 折叠` → 变成 `> [!warning] - 折叠`（折叠标记被破坏，
  同步回 Obsidian 后不再可折叠）。

用户只要在含 callout 的笔记里改任何一处并保存，原文就会被这样改写。
故编辑器里关掉 Lute callout（`callout: false`），实测此时 IR 往返
逐字一致；IR 内只做 DOM 装饰。初版只给 blockquote 加 class/data
属性做配色与首行加粗、标记保持可见，用户反馈标题行 `[!note]测试`
不好看，要求隐藏 `!`。改版为 Obsidian Live Preview 式：光标不在
块内时标题行只显示图标 + 标题（无自定义标题显示默认标题、折叠
标记显示小箭头），光标进入块内标记恢复显示。实现是把标记文本
包进 span 用 CSS 隐藏、另插入空的图标/默认标题/折叠 span 用 CSS
渲染（图标为 mask data-URI，按类型含别名与未知类型兜底）。安全性
在 node 里用 lute 实测：span 包裹与空 span 都不改变
`VditorIRDOM2Md` 输出，`SpinVditorIRDOM`（Vditor 编辑时整块重
渲染）会干净剥掉这些 span，自定义标题/折叠/无标题/别名/未知类型
7 种形态往返逐字一致。光标在块内时绝不重构该块 DOM（只切
class），避免打扰光标与 Vditor 的 wbr 光标恢复；装饰在光标移出
后由 selectionchange + MutationObserver（装饰时断开观察防自触发）
重新应用。
完整 Obsidian 渲染（13 种类型+别名配色/图标/自定义标题/折叠 details）
放在阅读模式：`src/callout.ts` 把 callout 块转换成 raw HTML 后再交给
`Vditor.preview` 渲染内部 Markdown（sanitize 开启下 class/data/内嵌
Markdown 都保留，已用 lute 实测）。转换只影响渲染视图，永不写回文件；
含 callout 笔记「打开不编辑直接保存不变」由上述往返实测 + 脏检查
（内容未变不发保存请求）双重保证。

### 图标构建时生成

推送通道只能传 UTF-8 文本，二进制 PNG 无法入仓。`scripts/generate-icons.mjs`
用纯 JS 程序化绘制 icon.svg 同款宝石（4 倍超采样多边形 + 渐变背景）并
手写 PNG 编码（node:zlib deflate + CRC32），零新依赖；Vite 插件在
generateBundle 时把 192/512/maskable-512/apple-touch-180 四个 PNG
emit 进 dist，manifest 与 apple-touch-icon 引用之。代价是每次构建多
约 6 秒绘制时间，可接受。

### 标签扫描与解析

与全文搜索共用 `scanNotes`（`functions/_shared.ts`）：分页 list +
并发 8 逐个读、1MB 跳过计数。标签解析是纯函数（`functions/_tags.ts`，
单测覆盖）：frontmatter tags/tag 三种写法、正文 #标签按 Obsidian
规则（须含非数字字符、嵌套计入父级、大小写不敏感去重），标题行/
代码块/行内代码/URL/双链锚点/链接目标全部排除。不做增量索引，
打开标签页签时扫一次、手动刷新，成本与全文搜索同级并在 README 写明。

### 大纲定位与阅读模式

大纲从 Markdown 源码解析 ATX 标题（忽略代码块/frontmatter），定位靠
「第 N 个标题 ↔ 渲染 DOM 里第 N 个 h1-h6」对应（IR 与阅读模式同理），
源码模式按行号定位 textarea 光标与滚动。不用 Vditor 自带 outline
（它绑定预览区且样式/行为不可控）。阅读模式复用 `Vditor.preview`
自托管渲染（图片/双链改写形式与编辑器一致，点击行为一致，Mermaid/
高亮/表格/任务列表原生支持），只做视图切换不碰编辑器状态，切标签
保持阅读模式并重渲染。

### 回收站的定位

`.trash/` 在 Obsidian 不显示、Remotely Save 默认不同步点文件夹，
所以回收站是纯网页端安全网：只管理网页端软删的内容，恢复/彻底删除/
清空都在 R2 内完成，不与桌面端发生关系。恢复目标被占用时 409 拒绝
（不自动加后缀，避免用户找不到恢复的文件），界面提示先处理。
删除向桌面端的传播行为仍待用户用测试笔记实测，与回收站无关。
