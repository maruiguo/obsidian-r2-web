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
`[[双链]]` 一期不改写、不跳转。

## 其他

- **Vditor 资源自托管**：Vditor 默认从 unpkg 按需加载 lute/highlight/katex 等
  子资源（URL 规则为 `${cdn}/dist/...`，已查源码确认）。构建时把
  `node_modules/vditor/dist` 复制到产物 `vditor/dist`，编辑器 `cdn: "/vditor"`，
  国内网络和 PWA 离线都不依赖 unpkg。
- **PWA 只缓存应用壳**：`/api/*` 一律 NetworkOnly，笔记内容永不进 Service Worker
  缓存；重型可选渲染器（mermaid/echarts/mathjax 等）运行时缓存，不进预缓存。
- **隐藏段一律拒绝读写**：`.obsidian/`、`.trash/` 等以 `.` 开头的路径段不出现在
  文件树、不能通过接口读写（软删除/purge 是内部例外），避免网页端改坏 Obsidian
  配置或同步状态。
- **空文件夹用 0 字节占位对象**（`path/`）：R2 没有真目录，这是惯例做法；
  注意同步插件可能会清理空文件夹，见 README 已知限制。
