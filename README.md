<img src="family-photos/public/icon.svg" width="72" height="72" alt="家庭相册图标">

# 家庭相册 · Apple 风格 Web 客户端

基于 **Nextcloud + Memories** 的家庭相册 Web 应用。前端采用 Apple Photos 风格（浅色为主、支持 OLED 深色模式），提供时间线、照片地图、精选回忆、人物与标签浏览，并支持长按/批量标签编辑、人物与标签封面自定义及照片安全移入回收站；内置 Node.js 轻量代理与缩略图批处理缓存，仅开放受控的只读与轻量管理接口。

> 本项目只包含相册前端与代理服务源码，不包含个人配置、个人数据或私人打标脚本。

> **完整自托管部署教程**（Nextcloud + Memories 全家桶安装配置、本地 AI 人脸/视觉模型下载与打标、PWA 部署、Tailscale 内网穿透）：见 **[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)**。

## 选择安装范围

| 安装范围 | 功能 | 安装入口 |
| --- | --- | --- |
| 基础相册 | 时间线、地图、人物、标签、分享、PWA | [Nextcloud 与 Web 部署](docs/SELF_HOSTING.md) |
| 智能搜索 | 中文画面搜索、macOS OCR、重复及相似照片 | [准备环境并生成索引](ai-tools/README.md) |
| 家庭打标 | 人脸比对、合照关系、景点、时间段、证件与截图分类 | [生成候选并复核](ai-tools/README.md#5-家庭规则与打标) |

基础相册可单独使用。搜索「青山」「日落」「圣诞」时，SigLIP 2 根据照片内容匹配，即使没有对应标签或文字也可能找到照片。模型、索引、家庭规则和参考照片需要在本机准备。

## 预览截图

### 移动端预览（浅色主题 · PWA）

以下为移动端功能示意，照片和头像由 AI 生成，日期、数量、搜索结果和照片点位均为模拟数据。地图使用高德地图厦门底图。画面搜索与 OCR 需要分别配置索引。

**图库**　拖动年份条、按年月跳转、跨天连续多选

照片详情按 Memories 记录的拍摄地当地时间显示，与时间线的日期分组一致。缺少拍摄时间时，按设备时区显示备用时间戳。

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

- **时间线与防误触浏览**：点底部「图库」浏览全部照片与视频，顶部保留搜索框。时间线支持按日分桶、可视区域懒加载、年份快跳、**按年月网格跳转面板**、防误触拖动条、三档网格密度切换（标准/紧凑/原比例）与跨视图滚动位置记忆。
- **多选「引导线 + 选择到这里」**：主图库右上角显性「选择」入口及长按进入多选；选中起点后上下滑动即出现蓝色水平引导线与「选择到这里」按钮，一键连续选中起点至引导线之间的全部照片（自动补齐跨天未加载区域），支持批量收藏/取消收藏、批量下载原图、批量打标、隐藏与移入回收站。
- **照片地图与地点打卡统计**：Leaflet + 高德中文路网/卫星瓦片，内置 WGS-84 ↔ GCJ-02 坐标纠偏；低缩放级别点击聚合点优先平滑放大，高缩放级别打开支持下拉关闭的区域抽屉；自动统计每个地点的**打卡次数**（连续/相近日期归并为单次打卡），地点详情页提供历次打卡日期胶囊一键按次筛选。
- **回忆与相簿清晰分区**：底部导航分为「图库 / 地图 / 回忆 / 相簿」。「回忆」聚焦置顶合集（支持自定义增删）、自动旅程（Trips）与往年今日。「相簿」收拢人物（支持排序、重命名、更换封面、置顶）、标签及实用工具。
- **相簿标签**：按城市名称和景点名称归组，滑动时右侧浮现悬浮城市索引（含回忆、跨城、整理入口），不占用横向卡片空间，静止后自动淡出。点按或滑动索引可跳转到对应分组，搜索城市可查看该组全部标签。支持新建、重命名、删除标签及返回时恢复浏览位置。
- **看图器增强（Lightbox）**：支持**双指捏合缩放、放大后拖拽平移、跟手左右切图与下拉关闭**、移动端顶栏固定关闭按钮、翻页自动续加载、一键红心收藏、全屏自动幻灯片轮播（遇视频自动等待播完）、Live Photo 播放、EXIF 与迷你地图、30 天限时只读外链分享（设置页可查看并一键撤销全部公开外链）、移入/移出「已隐藏」与单张标签编辑。
- **实用工具（Utilities）专区**：集中收拢个人收藏、视频、最近添加、**离线重复项目与连拍一键合并**（支持手动指定「改留这张」，合并前二次确认，其余安全移入回收站）、**最近删除**（支持原图/视频预览、查看原位置、一键恢复、单张彻底删除与清空回收站）、**已隐藏隐私相册**（支持本机 4–6 位 PIN 码锁定，用于界面隐藏，不能替代账号权限控制）以及证件/票据/截图/废片分类入口。
- **统一聚合搜索（时间 / 人物 / 地点 / 标签 + SigLIP 2 画面搜索 + 本地 OCR）**：图库顶部搜索框支持按年份/月份（如「2024」「2024年5月」「去年」）与人物、地点、标签即时匹配（多词 AND 精确交集），同时检索本地离线 OCR 索引中的画面文字，高亮命中片段并可直达原图。
- **受控代理与轻量整理**：浏览接口仅放行 `GET` / `HEAD` 白名单；管理能力限定在独立的 `/api/manage/*` 接口，均沿用当前登录用户的 Nextcloud 原生权限校验。
- **首屏与缩略图加速**：限制首屏立即加载的缩略图数量，其余按视口懒加载。大图浏览优先加载当前照片，停留后低优先级预取相邻照片，后台、浏览器报告省流量或 2G 时暂停预取。合并 `/api/bootstrap` 启动请求、复用 `/api/days` 首屏预加载数据、路由级代码分包，并在服务端透明合并 Memories `multipreview` 缩略图批请求与内存 LRU 缓存。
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
├── ai-tools/                   # 可选的本地索引、识别和打标程序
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
        ├── semantic.mjs / ocr.mjs  # 本地画面与文字搜索
        ├── manage.mjs / shares.mjs # 标签、分享与回收站管理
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
- `/api/semantic/status` 和 `/api/semantic/search` 读取本地图片向量，按需启动文本编码进程。
- `/api/ocr/status` 与 `/api/ocr/search` 仅只读查询本地 OCR SQLite 索引（需要登录），不访问网络、不修改任何文件。
- `/api/manage/*` 提供鉴权后的受控写操作（标签增删改与批量打标、人物/标签封面设置、分享管理、移入回收站、恢复与永久删除），均通过 Nextcloud 原生 Memories / SystemTags 接口执行并沿用当前登录用户的权限校验。
- 代理层对 `<=512px` 缩略图自动启用微批 `multipreview` 合并与 80 MB 内存 LRU 缓存，并对 `/api/bootstrap` 等 JSON 响应启用 Brotli/Gzip 压缩。
- 开发模式下由 Vite 插件复用同一套 `handleApiRequest`，行为与生产一致。

## 前置要求

1. 已部署并可访问的 **Nextcloud**（含 `Photos` 目录与已索引照片）。
2. 已安装并启用 **Memories** 应用，时间线、地图、聚类数据可正常访问。
3. **Node.js 24 LTS**（推荐）与 npm。

> 还没有 Nextcloud + Memories？请先按 [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) 完成安装与配置。

## 快速开始

```bash
# 1. 安装依赖
cd family-photos
npm ci

# 2. 配置环境变量
cp -n .env.example .env.local
# 编辑 .env.local，至少设置 NC_URL（Nextcloud 地址）

# 3. 构建前端
npm run build

# 4. 启动生产预览服务（默认 127.0.0.1:4180）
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
| `SEMANTIC_DB_PATH` | `family-photos/data/semantic_index.db` | 可选，画面索引，其他设置见 [AI 工具指南](ai-tools/README.md) |
| `OCR_DB_PATH` | `family-photos/data/ocr_index.db` | 可选，本地 OCR 搜索索引路径（已加入 `.gitignore`） |
| `DUPLICATES_DB_PATH` | `family-photos/data/duplicates_index.db` | 可选，本地离线查重索引路径（已加入 `.gitignore`） |
| `NC_ADMIN_URL` | `http://localhost:8080/apps/memories` | 可选，服务端 `/api/auth/session` 返回的 Nextcloud 管理地址（供自定义扩展使用） |
| `NC_USERNAME` / `NC_PASSWORD` | 空 | 可选。填写后所有能访问服务的人共享该账号的读写权限，包括永久删除。留空则显示登录页，由用户在浏览器登录（会话保存 30 天） |
| `HOST` | `127.0.0.1` | 生产服务监听地址 |
| `PORT` | `4180` | 生产服务监听端口 |
| `HTTPS` | 开启 | 设置为 `0` 时强制使用 HTTP；存在 `certs/dev-cert.pem` 与 `certs/dev-key.pem` 时自动启用 HTTPS |

> `.env`、`.env.local`、`certs/`、`.sessions.json` 已加入 `.gitignore`，请勿提交。

离线查重使用本地 SQLite 索引。为在删除照片后同步清理索引，服务进程需要对 `DUPLICATES_DB_PATH` 指向的数据库及所在目录有写权限。从回收站恢复照片后，可重新运行 `python album.py duplicates`，将恢复的照片纳入索引。

### 自定义标签城市

可在 `family-photos/server/tag-cities.local.json` 中补充地点别名，例如 `{"杭州":["湖边散步","周末骑行"]}`。重启服务后，标签列表会为匹配的标签返回城市名。该文件由 Git 忽略，不会打包进前端。

## 部署与安全

- 生产环境可将服务仅监听回环地址，通过反向代理或 Tailscale Serve 提供 HTTPS 访问：

  ```bash
  cd family-photos
  HTTPS=0 HOST=127.0.0.1 PORT=4180 node server/index.mjs
  ```

- 完整部署步骤（Docker 安装 Nextcloud + Memories、HTTPS、AI 打标、PWA、内网穿透）见 [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)。
- `/api/nc/*` 仅允许 `GET` / `HEAD` 且受路径白名单限制；写操作仅限定在鉴权后的 `/api/manage/*`（标签管理、封面设置、分享管理、移入回收站、恢复与永久删除，均受 Nextcloud 原生权限约束，不提供任意文件写入或覆盖）。
- 浏览器登录成功后，会话保存在服务端 `.sessions.json`（权限 `0600`）；退出登录会清除当前会话。
- 请勿将 `.env`、`.env.local`、`.sessions.json`、`certs/`、`node_modules/`、`dist/` 提交或打包分发。
- 地图瓦片来自公开高德瓦片地址，使用前请自行确认相关服务条款与合规要求。

## 许可证

[MIT](LICENSE)
