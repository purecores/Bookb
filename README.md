# Bookb — Cloudflare Workers 在线书签库

基于 **Cloudflare Workers + Workers Static Assets** 与 **Vite** 构建的现代高性能在线书签网页，支持桌面端与手机端原生手势交互、实时全文检索、明暗主题切换与边缘图标代理缓存。

## 核心特性

- **极速性能**：书签数据由 Netscape HTML 解析为轻量静态 JSON，176 个重复 Favicon 去重拆分为延迟加载字典；首屏核心代码（HTML + CSS + JS）gzip 后约 18 KB，长列表应用 `content-visibility: auto` 延迟渲染。
- **Cloudflare Workers 边缘能力**：
  - `GET /api/icon?host=...`：边缘缓存 Favicon 代理（Cloudflare Cache API + 7 天强缓存 + 内网/私有 IP SSRF 防护）。
  - `GET /api/bookmarks?q=...&folder=...`：支持查询过滤的书签 JSON 接口。
  - `GET /api/health`：返回书签统计信息与当前 Cloudflare 节点 (`colo`)。
- **现代美观 & 移动端适配**：
  - 桌面端双栏目录树 + 网格/列表切换 + `/` 或 `Ctrl/Cmd + K` 快捷搜索。
  - 手机端顶部单手快捷分类条 + 原生可滑动关闭的抽屉式导航。
  - 遵循系统明暗偏好并支持手动切换、本地置顶（星标）与最近访问记录、浏览器内本地导入预览与 HTML/JSON 导出。

## 本地开发与更新书签

```bash
# 安装依赖
pnpm install

# 导入/更新浏览器导出的书签 HTML
pnpm run import-bookmarks -- "D:\Download\bookmarks_2026_12_14.html"

# 启动本地 Workers + Vite 开发服务器
pnpm run dev

# 类型检查与生产构建
pnpm run typecheck
pnpm run build
```

## 部署到 Cloudflare

首次部署请先登录 Cloudflare 账号，然后一键构建并发布至 Cloudflare Workers（包含 Static Assets）：

```bash
pnpm exec cf login
pnpm run deploy
```

也可直接推送至 GitHub，在 Cloudflare Dashboard 的 **Workers & Pages** 中连接仓库，使用 `pnpm run build` 与 `cf deploy` 自动构建部署。
