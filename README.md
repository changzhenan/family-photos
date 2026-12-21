<img src="assets/icon.svg" width="72" height="72" alt="家庭相册图标">

# 家庭相册 · Apple 风格 Web 客户端

基于 **Nextcloud + Memories** 的家庭相册 Web 应用。前端采用 Apple Photos 风格（浅色为主、支持 OLED 深色模式），提供时间线、照片地图、精选回忆、人物与标签浏览，并支持长按/批量标签编辑、人物与标签封面自定义及照片安全移入回收站；内置 Node.js 轻量代理与缩略图批处理缓存，仅开放受控的只读与轻量管理接口。

> 本项目只包含相册前端与代理服务源码，不包含个人配置、个人数据或私人打标脚本。

> **完整自托管部署教程**（Nextcloud + Memories 全家桶安装配置、本地 AI 人脸/视觉模型下载与打标、PWA 部署、Tailscale 内网穿透）：见 **[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)**。

## 预览截图

> 以下为使用模拟示例数据生成的界面预览截图，不含任何真实照片（具体说明见 [docs/screenshots/README.md](docs/screenshots/README.md)）。

### 桌面端预览

| 时间线 | 照片地图 |
| --- | --- |
| ![时间线](docs/screenshots/timeline.png) | ![照片地图](docs/screenshots/map.png) |

| 精选回忆 | 人物与标签 |
| --- | --- |
| ![精选回忆](docs/screenshots/explore.png) | ![人物与标签](docs/screenshots/people.png) |

### 移动端预览（浅色主题 · PWA）

| 移动端时间线 | 移动端照片地图 | 移动端精选回忆 |
| :---: | :---: | :---: |
| <img src="docs/screenshots/mobile-timeline.png" width="240" alt="移动端时间线"> | <img src="docs/screenshots/mobile-map.png" width="240" alt="移动端照片地图"> | <img src="docs/screenshots/mobile-explore.png" width="240" alt="移动端精选回忆"> |

## 功能特性

- **时间线**：按日分桶、可视区域懒加载、年份快跳与拖动条、那年今日、日期/地点筛选。
- **照片地图**：Leaflet + 高德中文路网/卫星瓦片，内置 WGS-84 ↔ GCJ-02 坐标纠偏，图片聚合气泡与侧边抽屉浏览。
- **精选回忆 / 地点 / 人物 / 标签**：对接 Memories 的 albums / places / recognize / tags 聚类数据。
- **照片文字搜索（本地 OCR）**：图库顶部提供文字搜索入口，检索本地索引中的画面文字（票据、证件号、车牌、招牌、截图等），结果高亮命中的 OCR 片段并可直接打开原图；OCR 完全离线运行（macOS Apple Vision），不修改原图，并自动跳过含人脸的照片。
- **受控代理与轻量整理**：浏览接口仅放行 `GET` / `HEAD` 白名单；管理能力限定在独立的 `/api/manage/*` 接口，支持单张/批量增删照片标签、标签重命名/删除、手动设置人物与标签封面，以及将照片安全移入 Nextcloud 回收站（上传、共享等完整管理操作仍可前往原 Nextcloud 处理）。
- **移动端长按交互**：遵循 iOS Photos 交互习惯，长按照片（桌面端右键）可直接编辑标签、设为封面、多选或删除；长按人物头像或标签卡片可更换封面、重命名或删除标签。
- **首屏与缩略图加速**：合并 `/api/bootstrap` 启动请求、复用 `/api/days` 首屏预加载数据、路由级代码分包，并在服务端透明合并 Memories `multipreview` 缩略图批请求与内存 LRU 缓存。
- **登录与会话**：支持浏览器登录框（会话 30 天，HttpOnly Cookie），也支持通过环境变量配置账号实现免登录内网浏览。
- **PWA**：支持添加到主屏幕、Service Worker 缓存与图标。
- **静态资源优化**：生产服务内置 Brotli / Gzip 压缩、SPA 回退路由与缓存策略。

## 技术栈

- **前端**：React 19、TypeScript、Vite 6、Leaflet、lucide-react
- **服务端**：Node.js 原生 `http` / `https` 模块（零额外依赖）
- **数据来源**：Nextcloud + Memories API / WebDAV SystemTags

## 项目结构

```text
.
├── README.md
├── LICENSE
├── assets/
│   └── icon.svg
├── docs/
│   ├── SELF_HOSTING.md         # 完整自托管部署、AI 打标与远程访问指南
│   └── screenshots/            # README 预览截图（模拟示例数据）
└── family-photos/
    ├── index.html
    ├── package.json
    ├── vite.config.ts
    ├── tsconfig.json
    ├── .env.example
    ├── .gitignore
    ├── public/                 # PWA manifest、Service Worker、图标
    ├── src/                    # 前端源码（组件、样式、API 封装）
    └── server/
        ├── index.mjs           # 静态托管 + Brotli/Gzip + HTTPS/HTTP 入口
        └── proxy.mjs           # 认证 + 白名单代理 + 缩略图批合并缓存 + 轻量管理接口
```

## 工作方式

```text
浏览器
  │  同源请求 /api/nc/*
  ▼
family-photos/server/index.mjs
  ├── 静态资源 → family-photos/dist
  └── /api/* → family-photos/server/proxy.mjs → Nextcloud + Memories
```

- 前端只请求同源 `/api/*`，不直接接触 Nextcloud 地址与密码。
- `/api/nc/*` 仅允许 `GET` / `HEAD` 并限定在白名单路径前缀：`/apps/memories/api/days`、`clusters/`、`map/`、`image/preview/`、`image/info/`、`stream/`、`video/livephoto/`、`folders/sub`、`config`、`/ocs/v2.php/cloud/user`、`/avatar/`；包含 `..` 的路径会被直接拒绝。
- `/api/ocr/status` 与 `/api/ocr/search` 仅只读查询本地 OCR SQLite 索引（需要登录），不访问网络、不修改任何文件。
- `/api/manage/*` 提供鉴权后的受控写操作（标签增删改与批量打标、人物/标签封面设置、照片移入 Nextcloud 回收站），均通过 Nextcloud 原生 Memories / SystemTags 接口执行并沿用当前登录用户的权限校验。
- 代理层对 `<=512px` 缩略图自动启用微批 `multipreview` 合并与 80 MB 内存 LRU 缓存，并对 `/api/bootstrap` 等 JSON 响应启用 Brotli/Gzip 压缩。
- 开发模式下由 Vite 插件复用同一套 `handleApiRequest`，行为与生产一致。

## 前置要求

1. 已部署并可访问的 **Nextcloud**（含 `Photos` 目录与已索引照片）。
2. 已安装并启用 **Memories** 应用，时间线、地图、聚类数据可正常访问。
3. **Node.js 20 LTS 或更新版本**（推荐）与 npm。

> 还没有 Nextcloud + Memories？请先按 [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) 完成安装与配置。

## 快速开始

```bash
# 1. 安装依赖
cd family-photos
npm install

# 2. 配置环境变量
cp .env.example .env.local
# 编辑 .env.local，至少设置 NC_URL（Nextcloud 地址）

# 3. 构建前端
npm run build

# 4. 启动生产预览服务（默认 0.0.0.0:4180）
npm start
```

打开 `http://localhost:4180` 即可访问。

### 开发模式

```bash
cd family-photos
npm run dev        # 带热更新，仅本机 127.0.0.1:5180
npm run dev:lan    # 带热更新，局域网可访问（0.0.0.0:5180）
```

开发模式下同样会加载 `.env` / `.env.local` 并通过 `server/proxy.mjs` 代理 Nextcloud 请求。

## 环境变量

配置文件支持 `.env` 与 `.env.local`（`family-photos/` 目录下，后者优先级更高）；环境变量优先于文件。参考 [family-photos/.env.example](family-photos/.env.example)：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `NC_URL` | `http://127.0.0.1:8080` | 服务端访问 Nextcloud 的地址，不暴露给浏览器 |
| `OCR_DB_PATH` | `family-photos/data/ocr_index.db` | 可选，本地 OCR 搜索索引路径（由 `ai-tagger/ocr_index.py` 生成，已加入 `.gitignore`） |
| `NC_ADMIN_URL` | `http://localhost:8080/apps/memories` | 可选，服务端 `/api/auth/session` 返回的 Nextcloud 管理地址（供自定义扩展使用） |
| `NC_USERNAME` / `NC_PASSWORD` | 空 | 可选。填写后局域网内免登录；留空则显示登录页，由用户在浏览器登录（会话保存 30 天） |
| `HOST` | `0.0.0.0` | 生产服务监听地址 |
| `PORT` | `4180` | 生产服务监听端口 |
| `HTTPS` | 开启 | 设置为 `0` 时强制使用 HTTP；存在 `certs/dev-cert.pem` 与 `certs/dev-key.pem` 时自动启用 HTTPS |

> `.env`、`.env.local`、`certs/`、`.sessions.json` 已加入 `.gitignore`，请勿提交。

## 部署与安全

- 生产环境可将服务仅监听回环地址，通过反向代理或 Tailscale Serve 提供 HTTPS 访问：

  ```bash
  cd family-photos
  HTTPS=0 HOST=127.0.0.1 PORT=4180 node server/index.mjs
  ```

- 完整部署步骤（Docker 安装 Nextcloud + Memories、HTTPS、AI 打标、PWA、内网穿透）见 [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)。
- `/api/nc/*` 仅允许 `GET` / `HEAD` 且受路径白名单限制；写操作仅限定在鉴权后的 `/api/manage/*`（标签管理、封面设置、照片移入 Nextcloud 回收站，均受 Nextcloud 原生权限约束，不提供任意文件写入或覆盖）。
- 浏览器登录成功后，会话保存在服务端 `.sessions.json`（权限 `0600`）；退出登录会清除当前会话。
- 请勿将 `.env`、`.env.local`、`.sessions.json`、`certs/`、`node_modules/`、`dist/` 提交或打包分发。
- 地图瓦片来自公开高德瓦片地址，使用前请自行确认相关服务条款与合规要求。

## 许可证

[MIT](LICENSE)
