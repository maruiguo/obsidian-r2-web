# Vault — Obsidian R2 网页编辑器

个人单人使用的 Obsidian 仓库网页/PWA 编辑器。仓库由 Remotely Save 以明文同步到
Cloudflare R2，本应用部署在 Cloudflare Pages 上，通过 Pages Functions 直接读写
同一个 R2 桶，鉴权挂 Cloudflare Access。手机浏览器打开可添加到主屏幕当 PWA 用。

## 架构

```
浏览器 / PWA (Vite + TS + Vditor, 资源自托管)
        │  HTTPS（Cloudflare Access 登录后）
Cloudflare Pages
  ├─ 静态资源 dist/（应用壳，Service Worker 预缓存）
  └─ Pages Functions  functions/api/*
        │  R2 binding: VAULT_BUCKET
Cloudflare R2 桶（Remotely Save 同步的 Obsidian 仓库，VAULT_PREFIX 为仓库根前缀）
        ⇅
桌面 Obsidian + Remotely Save
```

- 前端：Vite + TypeScript 原生 DOM（无 React/Tailwind），手写 CSS 深/浅双主题；
  编辑器 Vditor（IR 即时渲染 / SV 源码模式切换），子资源自托管不走 unpkg。
- 后端：Pages Functions（TypeScript），接口见下表；鉴权中间件 fail-closed。
- 保存：输入后防抖 2 秒自动保存，Ctrl/Cmd+S 立即保存；ETag 乐观锁防冲突覆盖；
  本机草稿存 localStorage，保存成功后清除。
- 删除是软删除（移到 `.trash/`）；图片嵌入 `![[图.png]]` 加载时改写为
  `/api/asset` 显示、保存时精确还原。
- 文件夹默认折叠（展开状态记在本机）；编辑器工具栏默认隐藏，顶栏按钮可开关；
  顶栏有渲染（IR）/源码（SV）模式切换，SV 为纯源码无分屏预览。
- ```` ```mermaid ```` 代码块在 IR 模式渲染成图（资源自托管并预缓存，主题跟随
  深/浅色）；SV 模式显示源码。
- 图片上传：资源管理器复制图片后在笔记里 Ctrl+V 粘贴（或拖拽图片文件到编辑区、
  点侧栏上传按钮），自动上传到仓库根 `assets/` 目录并在光标处插入标准相对路径
  引用（如 `![](../../assets/截图%201.png)`，中文保留、空格编码）。同名不覆盖
  （加随机后缀），剪贴板截图的通用名 `image.png` 会改成时间戳名。单张上限 20MB，
  只接受 png/jpg/jpeg/gif/webp/svg/avif/bmp。
  （注：需求原话里的 `/asstes` 按笔误处理，实际目录为 `assets/`。）
- 多标签：同时打开多篇笔记，标签栏切换/关闭（中键也可关），脏标记、冲突警示
  都在标签上；每标签独立自动保存与冲突处理；打开的标签刷新后恢复。
- 双链：`[[笔记]]`、`[[笔记|别名]]`、`[[笔记#标题]]` 在 IR 模式可点击跳转
  （普通点击在当前标签打开，Ctrl/Cmd+点击在新标签打开）；目标不存在时可一键
  在当前笔记同目录创建。标题锚点只打开文件、不定位到标题。代码块/行内代码里的
  `[[ ]]` 不会被改写。SV 模式保持原文。
- 全文搜索：侧栏「搜索」页签或 Ctrl+Shift+F，服务端扫描全部笔记正文，
  大小写不敏感子串匹配（不支持正则），结果带行号与高亮片段，点击打开。
  成本说明：每次搜索约等于全仓库笔记数次 R2 读操作（单文件超 1MB 跳过，
  结果上限 50 篇、每篇 5 条片段），个人库可接受；搜得越频繁 R2 读次数越多。
- 大纲面板：顶栏列表图标开关（默认隐藏），右侧列出当前笔记标题层级，
  点击滚动定位（渲染/源码/阅读模式都可）；移动端为右侧抽屉。只认 ATX
  标题（`#`~`######`），代码块与 frontmatter 内的 `#` 不算。
- 快速切换：Ctrl+K（Mac Cmd+K）弹窗模糊搜文件名，上下键选择、回车在
  当前标签打开、Ctrl+回车新标签打开、Esc 关闭；空输入时先列已打开标签、
  再按最近修改排序。
- 标签面板：侧栏「标签」页签，服务端扫描解析正文 `#标签`（嵌套 `#a/b`
  计入父级，纯数字 `#123` 不算，代码块/标题/URL 里的 `#` 排除）与
  frontmatter 的 `tags`/`tag`（内联列表、块列表、单值都支持）。点标签
  展开笔记列表，点笔记打开。扫描成本与全文搜索同级（每次刷新读一遍
  全部笔记），打开页签时自动扫一次，之后手动点刷新。
- Callout：Obsidian 的 `> [!note]` 等 13 种类型及别名（summary/tldr、
  hint/important、check/done、help/faq、caution/attention、fail/missing、
  error、cite）、自定义标题、折叠标记 `[!type]-`/`+`。阅读模式完整渲染
  （Obsidian 配色 + 图标，折叠的用 details 收起）；编辑（IR）模式接近
  Obsidian Live Preview：光标不在块内时标题行只显示图标 + 标题
  （无自定义标题显示默认标题如 Note，折叠标记显示为小箭头），光标点进
  块内（标题或正文）时 `[!type]` 标记恢复显示以便编辑，移出后重新
  隐藏；源码（SV）模式保持原文。原因是 Vditor/Lute 原生 callout
  序列化会改坏原文（见 DECISIONS），关掉后用经 lute 实测不影响
  序列化的 DOM 装饰实现，打开不编辑直接保存内容逐字不变。标题里的
  Markdown 语法在阅读模式按纯文本显示。
- 字数统计 + 阅读模式：顶栏显示当前笔记字数与预计阅读时长（中文按字、
  英文按词，不含 frontmatter 与代码块；中文 400 字/分钟、英文 200 词/
  分钟估算）。顶栏书本图标进入阅读模式：隐藏侧栏与编辑控件，居中限宽
  渲染正文（图片、双链可点、Mermaid、Callout、代码高亮、表格、任务
  列表都支持），Esc 或再点按钮退出；阅读中切标签保持阅读模式。
- 回收站：侧栏「回收站」页签，管理网页端软删除到 `.trash/` 的内容：
  恢复到原路径（原路径已有文件时拒绝并提示，恢复成功自动打开）、彻底
  删除单项、清空回收站（二次确认）。注意 `.trash/` 在 Obsidian 里不
  显示、Remotely Save 默认不同步点文件夹，所以回收站只是网页端安全网，
  只装网页端删除的内容，不会同步到桌面；桌面端删除的文件也不会出现
  在这里。删除向桌面端的传播仍待实测（见验证清单）。
- PWA 图标：192/512 PNG + maskable + Apple touch icon，构建时由
  `scripts/generate-icons.mjs` 程序化生成（推送通道只能传文本文件，
  二进制 PNG 无法入仓），与 `public/icon.svg` 同款宝石图形。
- 快捷键：Ctrl/Cmd+S 保存；Ctrl+K 快速切换；Ctrl+Shift+F 全文搜索；
  Alt+1~9 切标签；Ctrl+PageUp/PageDown 前后切标签（Ctrl+Tab 被浏览器
  占用，故不用）；阅读模式 Esc 退出。

| 接口 | 说明 |
|---|---|
| `GET /api/tree` | 文件树（过滤隐藏段，含空文件夹） |
| `GET /api/file?path=` | 读笔记（.md/.markdown/.txt），返回内容与 ETag |
| `PUT /api/file` | 保存/新建，带 ETag 条件写，冲突 409 |
| `POST /api/fs` | mkdir / rename / delete（软删）/ purge（只清 .trash） |
| `GET /api/asset?path=` | 附件流式代理，支持 Range |
| `POST /api/upload` | 图片上传到 `assets/`（multipart，20MB 上限，同名不覆盖） |
| `GET /api/search?q=` | 全文搜索（服务端扫描，子串匹配，返回行号与片段） |
| `GET /api/tags` | 标签索引（服务端扫描，正文 + frontmatter，嵌套计入父级） |
| `GET /api/trash` | 回收站列表（`.trash/` 下对象，原路径/大小/删除时间） |
| `POST /api/fs` 追加动作 | `restore` 恢复回收站文件（目标占用 409）；`empty-trash` 清空回收站（报告失败清单） |

关键决策与理由见 [docs/DECISIONS.md](docs/DECISIONS.md)。

## 本地开发

```bash
npm install
npm run build        # 类型检查（前端 + Functions）+ 构建到 dist/
npm run typecheck    # 只做类型检查
npm run test         # 全部单元验证（改写往返 + 标签/字数/大纲/模糊/Callout）
```

只调前端界面（不连后端）：`npm run dev`。

本地联调 Functions + R2 模拟：

```bash
cp .dev.vars.example .dev.vars   # 里面 ALLOW_UNAUTHENTICATED=1 仅供本地
npm run build
npx wrangler pages dev dist --r2 VAULT_BUCKET
```

- `--r2 VAULT_BUCKET` 让本地模拟一个名为 VAULT_BUCKET 的 R2 桶（数据存在
  `.wrangler/state/`，不连真实桶），这个参数不能省：`wrangler.toml` 里故意
  不写绑定（原因见文件内注释），本地绑定全靠这个参数注入。
- 本地桶一开始是空的，可在界面里新建笔记验证读写；或用
  `npx wrangler r2 object put <桶名>/<key> --file=<本地文件> --local` 预置文件
  （桶名需与本地模拟的绑定对应）。
- 改了 `functions/` 后需重启 `wrangler pages dev`；改了前端先重新 `npm run build`。

## 部署（手动操作清单）

部署由仓库所有者本人在 Cloudflare 控制台手动完成。按顺序点，不要跳步——
尤其第 4、5 步的鉴权没配齐之前接口会故意返回 503（fail-closed），这是预期行为。

配置方式说明：R2 绑定和环境变量全部在 Pages 控制台里管理，仓库里的
`wrangler.toml` 只供本地开发。不要往 `wrangler.toml` 里添加
`pages_build_output_dir`、`[vars]` 或 `[[r2_buckets]]`——Pages 一旦发现这些，
就会把该文件当作生产配置的唯一事实来源，控制台里的绑定和文本变量会被锁定
无法修改，部署也会按文件里的值执行（例如桶名写错就直接部署失败）。

### 1. 前置确认：账号、桶名、VAULT_PREFIX

1. 登录 Cloudflare 控制台，确认左上角账号切换器选的是**存有 Obsidian 仓库 R2 桶
   的那个账号**（注意：另一个已连接的账号 R2 未开通，不要在那个账号里建 Pages）。
2. 左侧菜单 **R2 对象存储** → 找到 Remotely Save 同步用的桶，记下**桶名**。
3. 点进桶看对象列表，确定仓库在桶内的根前缀 `VAULT_PREFIX`：
   - 如果桶根目录直接就是笔记文件和 `.obsidian/` 文件夹 → `VAULT_PREFIX` 填空。
   - 如果桶根只有一个一级目录（例如仓库名），点进去才是笔记和 `.obsidian/` →
     `VAULT_PREFIX` 填这个目录名（不带斜杠，如 `my-vault`）。
   - 拿不准就找 `.obsidian` 文件夹在哪一层：它所在的目录就是仓库根。

### 2. GitHub 仓库与 Pages 项目

1. GitHub 上建私有空仓 `obsidian-r2-web`（不要勾选初始化 README/.gitignore），
   把本地代码推送上去（`git remote add origin <仓库地址>` 后 `git push -u origin main`）。
2. Cloudflare 控制台左侧 **Workers 和 Pages** → **创建** → **Pages** 标签 →
   **连接到 Git** → 授权并选择 `obsidian-r2-web` 仓库 → **开始设置**。
3. 构建设置填写：
   - 项目名称：`obsidian-r2-web`（决定 `*.pages.dev` 域名）
   - 生产分支：`main`
   - 框架预设：**无**（None）
   - 构建命令：`npm run build`
   - 构建输出目录：`dist`
   - 根目录：留空
4. 如构建日志报 Node 版本问题：在项目 **设置 → 构建** 里，或环境变量中添加
   `NODE_VERSION=20`（或更高）后重新部署。正常情况下 Pages 默认 Node 即可构建。
5. 点 **保存并部署**，等第一次构建完成。此时先不要打开站点验证功能——
   R2 绑定和鉴权还没配，接口返回 503 是正常的。

### 3. 绑定 R2 桶

1. 进入 Pages 项目 → **设置** → **绑定**（Bindings）→ **添加** → **R2 桶**。
2. 变量名填 `VAULT_BUCKET`（必须一字不差），R2 桶选第 1 步确认的仓库桶 → 保存。
3. **Production 和 Preview 两个环境都要绑**：绑定界面有环境切换，分别切到
   Production、Preview 各添加一次同样的绑定。

### 4. 环境变量

Pages 项目 → **设置** → **变量和机密**（Variables and Secrets），
Production 和 Preview 两个环境**分别**添加：

| 变量 | 填什么 | 从哪获取 |
|---|---|---|
| `VAULT_PREFIX` | 仓库在桶内的根前缀，桶根即仓库根时填空字符串 | 第 1 步确认的结果 |
| `ACCESS_TEAM_DOMAIN` | 形如 `你的团队名.cloudflareaccess.com` | Zero Trust 控制台 → **设置** → **自定义页面/团队域** 处可看；或第 5 步建 Access 应用时域名里显示的团队域 |
| `ACCESS_AUD` | Access 应用的 Audience (AUD) Tag，一串十六进制 | 第 5 步建好应用后：Zero Trust → **Access** → **应用程序** → 该应用 → **Overview** 页的 Application Audience (AUD) Tag |

注意：

- **不要**在生产/预览环境设置 `ALLOW_UNAUTHENTICATED`（那是本地开发专用，
  设了等于关掉接口鉴权）。
- 绑定和环境变量改完**必须重新部署才生效**：项目 → **部署** → 最新部署右侧
  「…」→ **重试部署**（或推送一个新提交触发部署）。

### 5. Cloudflare Access 应用（只放行本人）

1. Cloudflare 控制台左侧 **Zero Trust**（首次进入需选免费计划并设置团队名，
   团队名即 `ACCESS_TEAM_DOMAIN` 的前半段）。
2. **Access** → **应用程序** → **添加应用程序** → **自托管**（Self-hosted）。
3. 应用程序名称随意（如 `Vault`）；**应用程序域**填 Pages 域名
   `obsidian-r2-web.pages.dev`。如果之后绑了自定义域名，把自定义域名也加为
   第二个应用程序域（**添加域**）。预览部署域名形如
   `<hash>.obsidian-r2-web.pages.dev` 不会被这个应用覆盖——这正是接口层
   fail-closed 校验存在的原因，不必为预览域名单独建应用。
4. 会话持续时间建议 24 小时或 1 周（单人自用，太短手机上频繁登录很烦；
   勾选「需要重新验证」类选项保持默认即可）。
5. **下一步** → 添加策略：策略名称随意，操作选 **允许**（Allow），
   包含规则选 **电子邮件**（Emails），填**本人邮箱**一个。
6. 登录方式：用 **One-time PIN**（邮箱验证码，Zero Trust 默认可用）或已有的
   IdP（如 Google）。在 **设置** → **身份验证** 里确认该登录方式已启用。
7. 保存应用后，回到应用 **Overview** 页复制 **Application Audience (AUD) Tag**，
   填回第 4 步的 `ACCESS_AUD`（Production + Preview 都填），然后重新部署。

### 6. 首次上线验证清单

逐项确认，任何一项不对先看第 7 节常见问题，不要急着改代码：

- [ ] 无痕窗口打开 `https://obsidian-r2-web.pages.dev`，应被 Access 登录页拦下，
      不是直接看到编辑器。
- [ ] 用本人邮箱登录后，左侧文件树能列出仓库里的笔记（列不出查 `VAULT_PREFIX`）。
- [ ] 新建一篇一次性测试笔记（如 `网页测试-可删.md`），写几行字，等自动保存
      显示「已保存」，然后到桌面 Obsidian 手动触发 Remotely Save 同步，
      确认测试笔记能同步下来、内容一致。
- [ ] 在网页端改这篇测试笔记，再同步桌面端确认更新；反过来在桌面改、同步后
      网页端刷新确认能看到（注意网页端打开着的笔记不会自动刷新，需重新打开）。
- [ ] 网页端重命名测试笔记 → 同步桌面端，观察桌面是跟着改名、还是旧名文件
      「复活」/出现重复。**结果确认前不要在网页端重命名正式笔记。**
- [ ] 网页端删除测试笔记（软删到 `.trash/`）→ 同步桌面端，观察桌面文件是否
      被删、是否复活。**结果确认前不要在网页端删除正式笔记。**
- [ ] 打开一篇带图片嵌入的笔记，确认图片能显示；改一个字保存后，到桌面端
      检查该文件 diff，确认 `![[图片]]` 原文没被改写成别的格式。
- [ ] 手机浏览器打开站点登录后：iPhone Safari 点分享 → **添加到主屏幕**；
      Android Chrome 菜单 → **安装应用/添加到主屏幕**。从主屏幕打开应是
      独立窗口（standalone），侧边栏为抽屉式。

### 7. 常见问题

| 现象 | 原因与处理 |
|---|---|
| 部署报错 `R2 bucket '...' not found`，且设置里绑定/文本变量改不了 | `wrangler.toml` 里写了 `pages_build_output_dir`、`[vars]` 或 `[[r2_buckets]]`，Pages 把它当生产配置来源并锁定了控制台。删掉这三类内容（只保留 `name`、`compatibility_date` 供本地开发），推送后重新部署，再按第 3、4 步在控制台配置。 |
| 接口 503「鉴权未配置」 | `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` 没配齐，或配了没重新部署。这是 fail-closed 的预期行为，不是故障。按第 4 步补齐两个环境并重新部署。 |
| 接口 401「JWT 校验失败」 | 已登录 Access 但校验不过：核对 `ACCESS_AUD` 是否为当前应用 Overview 里的 AUD Tag、`ACCESS_TEAM_DOMAIN` 是否与团队域一致（不要带 `https://`，也不要填 Pages 域名）。改完重新部署。 |
| 登录后文件树为空 | 多半是 `VAULT_PREFIX` 不对（填了不存在的前缀，或该填空却填了目录名）。回 R2 桶里按第 1 步重新确认，改完重新部署。 |
| 改了绑定/变量没效果 | Pages 的绑定与变量只对**新部署**生效。项目 → 部署 → 最新部署「…」→ 重试部署。 |
| Preview 部署打不开/503 | Preview 环境没绑 R2 或没设变量。回第 3、4 步把 Preview 环境补齐。 |
| 保存时报冲突 409 | 远端已被桌面端同步改动。界面横幅三选一：重载远端 / 另存副本 / 强制覆盖，不要无脑强覆。 |

## 已知限制与风险

- **删除/重命名的传播未经实测**：网页端删除是软删除到 `.trash/`、重命名是
  「复制 + 删旧」。Remotely Save 面对远端对象消失时，桌面端是跟着删还是把本地
  文件重新上传，需要先用一次性测试笔记实测（见验证清单）再信任这两个操作。
- **空文件夹可能被同步插件清理**：网页端建的空文件夹是 0 字节占位对象，
  Remotely Save 可能不保留空目录，桌面端也可能看不到。
- **双链标题锚点不定位**：`[[笔记#标题]]` 只打开文件，不滚动到标题；
  `![[笔记]]` 形式的笔记嵌入不渲染，保持原文。
- **多标签撤销历史不保留**：单编辑器实例切换标签会重设内容，撤销/重做栈
  在切标签后清空；内容、ETag、脏状态、滚动位置、编辑模式都会保留。
- **全文搜索是全量扫描**：无索引，每次搜索读一遍全部笔记（见上文成本说明）；
  只做子串匹配，不支持正则/分词。
- **Vditor 可能微调 Markdown 格式**：IR 模式保存时可能规范化列表标记、空格等
  细节。建议先备份整个仓库，用测试笔记验证 diff 可接受后再编辑正式笔记；
  源码（SV）模式改动最少。
- **附件除图片外只读**：非 md 文件在树中灰色显示，点击新标签打开；
  上传只支持图片且统一进 `assets/`，不支持选目录或上传其他文件类型。
- **Callout 编辑模式是装饰而非完整渲染**：IR 里光标不在块内时只显示
  图标 + 标题、点进块内标记恢复显示，但折叠不真正收起正文（只显示
  小箭头指示），完整效果在阅读模式。换来的是原文往返逐字无损（Lute
  原生 callout 会插入空行、重复默认标题、破坏折叠标记，实测后弃用）。
- **大纲只认 ATX 标题**：Setext 标题（下划线式）不进大纲；双链标题锚点
  仍只打开文件不定位（大纲面板可手动定位）。
- **仓库明文**：前提是 Remotely Save 未开加密同步。若将来开启加密，本应用
  读到的是密文，需要另行改造。
- **并发**：单人使用假设。网页端与桌面端同时编辑同一笔记靠 ETag 冲突提示
  兜底，不做实时协同。
