<img src="public/icon.svg" width="72" height="72" alt="家庭相册图标">

# 家庭相册 · Apple 风格 Web 客户端

独立于 Nextcloud 前端的家庭相册 Web 应用，采用 **Apple Photos（iOS 18 / macOS Sequoia）浅色为主、支持 OLED 深色切换** 的视觉体系，并接入 **高德高清地图 + WGS-84 ↔ GCJ-02 精确坐标纠偏**，支持单张/批量标签整理、一键收藏、多选「选择到这里」引导线、地点打卡次数与自动旅程、置顶合集、统一聚合搜索（人/地/标签 + 本地 OCR）、实用工具专区（重复合并、回收站恢复、PIN 锁已隐藏相册）以及 30 天限时只读外链分享与全屏幻灯片。

完整项目说明、环境变量、部署与自托管教程见仓库根目录 [README.md](../README.md) 和 [docs/SELF_HOSTING.md](../docs/SELF_HOSTING.md)。

## 可选的本地识别

[智能相册工具](../ai-tools/README.md)提供 SigLIP 2 画面搜索、离线 OCR、重复照片索引、家庭关系与地点规则，以及文档分类。工具单独安装，默认仅读照片和生成本地结果。Web 端的永久删除和清空回收站无法撤销，谨慎配置免登录。

## 设计原则

- **零侵入、完全独立**：不修改 Nextcloud / Memories / MariaDB / Caddy 的任何文件与配置。
- **受控白名单代理 + 轻量整理**：浏览代理 `/api/nc/*` 仅放行 `GET/HEAD` 白名单；写操作收敛在鉴权后的 `/api/manage/*`（照片标签增删与批量修改、标签重命名/删除、人物/标签封面设置、照片安全移入 Nextcloud 回收站），遵循 Nextcloud 原生权限。
- **首屏与缩略图优化**：服务端合并 `/api/bootstrap` 启动接口、透明 `multipreview` 缩略图批合并与内存 LRU 缓存、Brotli/Gzip 压缩，前端路由按需分包。
- **高性能海量图库**：按日分桶 + 可视区域懒加载 + 年份快跳，流畅浏览数万张照片与视频。
- **高德高清地图 + 纠偏**：采用高德 `@2x` 高清中文路网与卫星图，内置 `WGS-84 ↔ GCJ-02` 双向高精度转换，消除国内照片 300～600 米定位偏移，支持照片缩略图聚合气泡与侧边抽屉浏览。

## 前置要求

- 已运行的 Nextcloud + Memories（照片已完成索引）
- Node.js 24 LTS

## 快速启动

```bash
# 1. 安装依赖
npm ci

# 2. 准备配置
cp -n .env.example .env.local
# 编辑 .env.local：设置 NC_URL（可选 NC_USERNAME / NC_PASSWORD）

# 3. 构建前端
npm run build

# 4. 启动常驻预览服务（默认监听 127.0.0.1:4180）
npm start
```

开发模式（带热更新，默认 `127.0.0.1:5180`）：

```bash
npm run dev      # 仅本机访问
npm run dev:lan  # 局域网访问（0.0.0.0:5180）
```

## 配置（`.env` / `.env.local`）

参考 [.env.example](.env.example)：

- `NC_URL`：本机 Nextcloud 地址，默认 `http://127.0.0.1:8080`
- `NC_ADMIN_URL`（可选）：服务端 `/api/auth/session` 返回的原 Nextcloud 地址，默认 `http://localhost:8080/apps/memories`
- `NC_USERNAME` / `NC_PASSWORD`（可选）：留空时页面展示 Apple 风格登录页（登录后浏览器记住 30 天）；若希望局域网内家人免登录直接浏览，可填写 Nextcloud 账号与专用应用密码。
- `HOST`：生产服务监听地址，默认 `127.0.0.1`
- `PORT`：生产预览服务端口，默认 `4180`
- `HTTPS=0`：禁用 HTTPS（未提供 `certs/` 证书时默认使用 HTTP）

## 安全提示

- `.env`、`.env.local`、`.sessions.json`、`certs/`、`dist/`、`node_modules/` 均不应提交到版本库。
- 生产环境建议仅监听 `127.0.0.1`，通过反向代理或 Tailscale Serve 提供 HTTPS 访问。
