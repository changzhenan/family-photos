<img src="family-photos/public/icon.svg" width="72" height="72" alt="家庭相册图标">

# 家庭相册 · Apple 风格 Web 客户端

基于 **Nextcloud + Memories** 的家庭相册 Web 应用。前端采用 Apple Photos 风格（浅色为主、支持 OLED 深色模式），提供时间线、照片地图、精选回忆、人物与标签浏览，并支持长按/批量标签编辑、人物与标签封面自定义及照片安全移入回收站；内置 Node.js 轻量代理与缩略图批处理缓存，仅开放受控的只读与轻量管理接口。

> 本项目只包含相册前端与代理服务源码，不包含个人配置、个人数据或私人打标脚本。

> **完整自托管部署教程**（Nextcloud + Memories 全家桶安装配置、本地 AI 人脸/视觉模型下载与打标、PWA 部署、Tailscale 内网穿透）：见 **[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)**。

## 预览截图

### 移动端预览（浅色主题 · PWA）

以下为移动端功能示意，部分界面来自开发中的版本。照片和头像由 AI 生成，日期、数量、搜索结果和照片点位均为模拟数据。地图使用高德地图厦门底图。画面搜索与 OCR 需要分别配置索引。

**图库**　拖动年份条、按年月跳转、跨天连续多选

![图库时间线、年月选择面板和「选择到这里」批量操作](docs/mobile-preview/timeline.png)

**搜索与地图**　按画面和文字查找照片，从厦门全景放大到白城沙滩

![风筝的画面匹配和文字识别结果，以及高德地图的两档缩放](docs/mobile-preview/search_map.png)

**相簿**　按人物、合照标签和城市下的景点浏览

![人物头像、父女与全家福标签，以及厦门和大理的景点分组](docs/mobile-preview/albums.png)

**回忆与大图**　查看往年今日、旅程和热门足迹，打开幻灯片轮播

![往年今日和旅程、热门足迹与大图轮播](docs/mobile-preview/memories.png)

### 桌面端预览

桌面端使用模拟数据和公开图库素材，详见[截图说明](docs/screenshots/README.md)。

| 时间线 | 照片地图 |
| --- | --- |
| ![时间线](docs/screenshots/timeline.png) | ![照片地图](docs/screenshots/map.png) |

| 精选回忆 | 人物与标签 |
| --- | --- |
| ![精选回忆](docs/screenshots/explore.png) | ![人物与标签](docs/screenshots/people.png) |

## 功能特性

- **时间线与防误触浏览**：按日分桶、可视区域懒加载、年份快跳与防误触拖动条、那年今日、三档网格密度切换（标准/紧凑/原比例）、以及「全部 / 收藏 / 视频」快速筛选。
- **多选「引导线 + 选择到这里」**：长按照片进入多选并选中起点后，上下滑动即出现蓝色水平引导线与「选择到这里」按钮，一键连续选中起点至引导线之间的全部照片（自动补齐跨天未加载区域），支持批量收藏、打标、隐藏与移入回收站。
- **照片地图与地点打卡统计**：Leaflet + 高德中文路网/卫星瓦片，内置 WGS-84 ↔ GCJ-02 坐标纠偏；自动统计每个地点的**打卡次数**（连续/相近日期归并为单次打卡），地点详情页提供历次打卡日期胶囊一键按次筛选。
- **精选回忆 / 自动旅程 / 置顶合集**：对接 Memories 的 albums / places / recognize / tags 聚类数据；自动排除常驻地生成「旅程（Trips）」出游卡片；精选页顶部支持自定义「置顶合集（Pinned Collections）」。
- **标签分类与快速导航**：标签按人物关系与回忆、城市、跨城市、整理与资料分组，每组默认显示四行，可展开其余标签；搜索时展示全部匹配结果，不再限制为前 120 个标签。侧边分类索引支持点击或滑动跳转、当前分类高亮，滚动时浮现，停下后自动隐藏。从标签照片页返回时恢复搜索词、分组展开状态与原浏览位置。
- **看图器增强（Lightbox）**：支持一键红心收藏、全屏自动幻灯片轮播、Live Photo 播放、EXIF 与迷你地图、30 天限时只读外链分享（Nextcloud OCS Share + 移动端系统分享）、移入/移出「已隐藏」与单张标签编辑。
- **大图地点与轮播**：图片下方只显示自行打的城市、景点等地点标签，不展示 Nextcloud 自动识别的定位或街道名称。点击播放后默认循环播放轻快的纯音乐，轻点照片可调出工具栏关闭音乐。视频和 Live Photo 播放时配乐暂停。切到后台会暂停轮播，返回后继续。前台轮播会申请屏幕常亮，需使用支持此功能的浏览器和 HTTPS 或 localhost，省电模式可能限制常亮。
- **实用工具（Utilities）专区**：集中收拢个人收藏、视频、最近添加（WebDAV 按修改时间排序）、**离线重复项目与连拍一键合并**（保留画质最优一张，其余安全移入回收站）、**最近删除一键恢复**（直连 Nextcloud 回收站）、**已隐藏隐私相册**（支持本机 4–6 位 PIN 码锁定）以及证件/票据/截图/废片分类入口。
- **重复照片合并与索引同步**：合并前确认保留照片仍可访问，其余照片移入回收站；单张或批量删除后同步更新离线查重索引、分组数量和可释放空间。历史清理遗留的记录会在再次合并时核实文件已不存在后移除；部分成功时保留失败项目供重试，并显示具体原因。索引写入失败会提示检查权限或稍后重试。
- **统一聚合搜索（人物 / 地点 / 标签 + 本地 OCR）**：图库顶部搜索框可一站式即时匹配人物、地点、标签，同时检索本地离线 OCR 索引中的画面文字（票据、证件号、车牌、招牌、截图等），高亮命中片段并可直达原图。
- **受控代理与轻量整理**：浏览接口仅放行 `GET` / `HEAD` 白名单；管理能力限定在独立的 `/api/manage/*` 接口，均沿用当前登录用户的 Nextcloud 原生权限校验。
- **首屏与缩略图加速**：合并 `/api/bootstrap` 启动请求、复用 `/api/days` 首屏预加载数据、路由级代码分包，并在服务端透明合并 Memories `multipreview` 缩略图批请求与内存 LRU 缓存。
- **登录、PWA 与静态优化**：支持浏览器登录框（30 天 HttpOnly 会话）或内网免登录配置，支持 PWA 主屏幕安装与 Brotli / Gzip 压缩。

## 技术栈

- **前端**：React 19、TypeScript、Vite 6、Leaflet、lucide-react
- **服务端**：Node.js 原生 `http` / `https` 模块（零额外依赖）
- **数据来源**：Nextcloud + Memories API / WebDAV SystemTags

## 项目结构

```text
.
├── README.md
├── LICENSE
├── docs/
│   ├── SELF_HOSTING.md         # 完整自托管部署、AI 打标与远程访问指南
│   ├── mobile-preview/         # 移动端功能示意（AI 照片与模拟数据）
│   └── screenshots/            # 桌面端预览及早期截图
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
        ├── proxy.mjs           # 认证 + 白名单代理 + 缩略图批合并缓存 + 轻量管理接口
        └── features.mjs        # 收藏/隐藏/回收站恢复/限时外链/打卡与旅程洞察/离线查重查询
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
| `OCR_DB_PATH` | `family-photos/data/ocr_index.db` | 可选，本地 OCR 搜索索引路径（已加入 `.gitignore`） |
| `DUPLICATES_DB_PATH` | `family-photos/data/duplicates_index.db` | 可选，本地离线查重索引路径（已加入 `.gitignore`） |
| `NC_ADMIN_URL` | `http://localhost:8080/apps/memories` | 可选，服务端 `/api/auth/session` 返回的 Nextcloud 管理地址（供自定义扩展使用） |
| `NC_USERNAME` / `NC_PASSWORD` | 空 | 可选。填写后局域网内免登录；留空则显示登录页，由用户在浏览器登录（会话保存 30 天） |
| `HOST` | `0.0.0.0` | 生产服务监听地址 |
| `PORT` | `4180` | 生产服务监听端口 |
| `HTTPS` | 开启 | 设置为 `0` 时强制使用 HTTP；存在 `certs/dev-cert.pem` 与 `certs/dev-key.pem` 时自动启用 HTTPS |

> `.env`、`.env.local`、`certs/`、`.sessions.json` 已加入 `.gitignore`，请勿提交。

离线查重使用本地 SQLite 索引。为在删除照片后同步清理索引，服务进程需要对 `DUPLICATES_DB_PATH` 指向的数据库及所在目录有写权限。从回收站恢复照片后，可重新运行自己的离线查重脚本，将恢复的照片纳入索引。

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
