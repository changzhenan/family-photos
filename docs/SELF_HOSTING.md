# 家庭相册自托管部署指南

本文档介绍如何从零搭建一套完整的家庭相册系统：

1. 用 Docker 安装并配置 **Nextcloud + Memories 全家桶**
2. 下载本地 **AI 人脸 / 视觉模型**并生成人物、关系、地点与清理标签
3. 部署本仓库的 **家庭相册 PWA（前端 + 轻量代理）**
4. 使用 **Tailscale Serve** 等方式实现安全的内网穿透 / 远程访问

> 先完成第 1 和第 3 节，确认能登录并浏览照片，再按第 2 节启用需要的增强功能。仓库提供通用程序和示例配置，照片、模型、应用密码、人脸样本与私人规则均由部署者自行准备。替换文中所有占位符。

---

## 0. 总体架构

```text
手机 Nextcloud App ──HTTPS 8443─▶ Caddy ──▶ Nextcloud ──▶ MariaDB / Redis
手机 Memories App  ──HTTPS 8443─▶ Caddy（自签证书）──▶ Nextcloud
电脑 / 手机浏览器 ──HTTPS──────▶ 家庭相册 PWA（本仓库）──▶ Nextcloud Memories / SystemTags API
                                        ▲
                                        └── 仅通过 Tailscale / 内网访问

本机 ai-tools/（可选）
  WebDAV 读取授权目录 → SigLIP 2 画面向量 / Apple Vision OCR / 重复照片分组
                       → 本地 SQLite 索引 → 相册搜索和工具
  目录、日期与 GPS 规则 / InsightFace / Qwen3-VL → 本地候选
                       → 人工复核 → 显式写回系统标签
```

核心原则：

- **权限**：相册支持分享、标签管理、移动到回收站、恢复及永久删除等操作。免登录会让所有能访问相册的人使用同一个账号，请优先使用独立登录。
- **数据在自己手里**：照片在本地硬盘，Nextcloud 与 AI 模型均本地运行。
- **不暴露公网**：推荐用 Tailscale 组成私有网络访问，而不是把端口映射到公网。

---

## 1. 安装 Nextcloud + Memories 全家桶

### 1.1 前置准备

- 一台可长期开机的电脑（Mac / Linux / Windows + WSL2 均可）
- Docker Desktop 或 Docker Engine + Docker Compose
- 一块放照片的硬盘（建议单独目录或外接 SSD / HDD）
- 电脑局域网 IP（下文用 `<LAN_IP>` 表示，例如 `192.168.1.100`）

> 重要：Nextcloud 数据目录必须使用 Docker 命名卷或**整个目录挂载**，不要只挂载 `html` 里的子目录；否则升级时可能丢文件。下文示例使用 `./html:/var/www/html`。

### 1.2 目录结构

在照片硬盘上新建目录：

```text
family-album/
├── docker-compose.yml
├── Caddyfile
├── html/        # Nextcloud 程序与 config、照片数据（首次启动自动生成）
├── db/          # MariaDB 数据
├── redis/       # Redis 数据
├── caddy_data/
└── caddy_config/
```

以下 compose 与 Caddyfile 放在 `family-album/` 下。

### 1.3 docker-compose.yml

把三处 `CHANGE_ME_...` 换成自己的强密码，把 `<LAN_IP>` 换成电脑局域网 IP：

```yaml
name: family-album

services:
  db:
    image: mariadb:10.11
    container_name: nextcloud-db
    restart: unless-stopped
    command: --transaction-isolation=READ-COMMITTED --log-bin=binlog --binlog-format=ROW
    environment:
      MYSQL_ROOT_PASSWORD: CHANGE_ME_ROOT_PASSWORD
      MYSQL_DATABASE: nextcloud
      MYSQL_USER: nextcloud
      MYSQL_PASSWORD: CHANGE_ME_DB_PASSWORD
    volumes:
      - ./db:/var/lib/mysql

  redis:
    image: redis:alpine
    container_name: nextcloud-redis
    restart: unless-stopped
    volumes:
      - ./redis:/data

  app:
    image: nextcloud:35
    container_name: nextcloud-app
    restart: unless-stopped
    depends_on:
      - db
      - redis
    environment:
      MYSQL_HOST: db
      MYSQL_DATABASE: nextcloud
      MYSQL_USER: nextcloud
      MYSQL_PASSWORD: CHANGE_ME_DB_PASSWORD
      REDIS_HOST: redis
      REDIS_HOST_PORT: 6379
      NEXTCLOUD_ADMIN_USER: admin
      NEXTCLOUD_ADMIN_PASSWORD: CHANGE_ME_ADMIN_PASSWORD
      NEXTCLOUD_TRUSTED_DOMAINS: "localhost 127.0.0.1 <LAN_IP>"
      PHP_MEMORY_LIMIT: 512M
      PHP_UPLOAD_LIMIT: 4G
      TZ: Asia/Shanghai
    ports:
      - "127.0.0.1:8080:80"
    volumes:
      - ./html:/var/www/html

  # 定时任务容器：把 Nextcloud 后台任务改为 cron 模式，需要配合下方 background:cron 配置
  cron:
    image: nextcloud:35
    container_name: nextcloud-cron
    restart: unless-stopped
    depends_on:
      - app
    entrypoint: /cron.sh
    volumes:
      - ./html:/var/www/html

  # 提供 HTTPS 8443，供手机 Memories App 使用（自签证书）
  caddy:
    image: caddy:alpine
    container_name: nextcloud-https
    restart: unless-stopped
    depends_on:
      - app
    ports:
      - "8443:8443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./caddy_data:/data
      - ./caddy_config:/config
```

> 说明：`nextcloud:35` 官方镜像不含 FFmpeg，如需要视频缩略图/转码可以自行构建带 FFmpeg 的镜像；普通照片与视频播放不受影响。

### 1.4 Caddyfile

```caddyfile
{
	auto_https disable_redirects
	default_sni <LAN_IP>
}

https://<LAN_IP>:8443, https://localhost:8443 {
	tls internal
	reverse_proxy app:80
}
```

- `tls internal` 使用 Caddy 自签证书，无需公网域名。
- `auto_https disable_redirects` 关闭 80 跳转，避免破坏 Nextcloud 的 HTTP 8080 访问。

### 1.5 启动与初始化

```bash
cd family-album
docker compose up -d
docker compose logs -f app  # 就绪后按 Ctrl+C 退出日志查看
```

等待服务就绪：

```bash
curl -s http://localhost:8080/status.php
# 看到 "installed":true 即安装完成
```

首次访问 `http://localhost:8080`，用 `admin` 和你在 compose 中设置的密码登录。

### 1.6 安装与配置 Memories

以下 `occ` 命令均在宿主机执行：

```bash
# 安装/启用 Memories（镜像已内置时用 app:enable）
docker exec -u www-data nextcloud-app php occ app:install memories || \
  docker exec -u www-data nextcloud-app php occ app:enable memories

# 启用 Recognize（人脸检测与聚类的基础）
docker exec -u www-data nextcloud-app php occ app:install recognize || \
  docker exec -u www-data nextcloud-app php occ app:enable recognize
```

在 Nextcloud 网页端：

1. 新建文件夹 `Photos`，把需要纳入相册的照片/视频放入其中（或从旧硬盘复制到 `family-album/html/data/<用户>/files/Photos/`，确保容器内 Web 用户有读写权限，建议保留修改时间）。
2. 扫描文件：`docker exec -u www-data nextcloud-app php occ files:scan --all`
3. 在 Memories 设置中把时间线目录设为 `/Photos`。

继续配置：

```bash
# 下载地点/逆地理编码数据（地图、省市区、街道）
docker exec -u www-data nextcloud-app php occ memories:places-setup

# 限制缩略图尺寸，节省空间
docker exec -u www-data nextcloud-app php occ config:system:set preview_max_x --value 2048
docker exec -u www-data nextcloud-app php occ config:system:set preview_max_y --value 2048

# 后台任务使用 cron（配合上面的 cron 容器）
docker exec -u www-data nextcloud-app php occ background:cron

# 建立索引（耗时较长，可重复执行）
docker exec -u www-data nextcloud-app php occ memories:index
```

**人物页验收**：在 Nextcloud 管理设置的 Recognize 页面启用人脸识别并检查模型下载和后台任务状态。在 Memories 中选择 Recognize 作为人物来源。通过 `docker exec -u www-data nextcloud-app php occ list recognize` 查看当前版本提供的诊断和重扫命令。导入一组经授权的照片后，等待后台任务完成，先在 Memories 人物页核对聚类，再到相册「相簿 → 人物」检查。只有照片时间线正常时，才继续安装本地索引工具。

**信任反向代理**：让 Nextcloud 识别 Caddy 转发的 HTTPS 协议头：

```bash
PROXY_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' nextcloud-https)
docker exec -u www-data nextcloud-app php occ config:system:set trusted_proxies 0 --value "$PROXY_IP"
```

- 不要全局设置 `overwriteprotocol=https`，以保留本机回环 HTTP 访问。
- 验证：从 `https://<LAN_IP>:8443` 登录时，跳转地址应以 `https://<LAN_IP>:8443` 开头。
- 容器重建后如果 Caddy 地址变更，请更新受信任代理。可用 `docker cp nextcloud-https:/data/caddy/pki/authorities/local/root.crt ./caddy-root.crt` 导出根证书。仅将自己验证过的根证书安装到受信任的家庭设备上，不要分发私钥。

### 1.7 手机端配置

- 手机端 Nextcloud 和 Memories 均使用 `https://<LAN_IP>:8443`。先确认系统信任证书，再设置 Nextcloud 自动上传到 `/Photos/<设备代号>`。本机的 8080 端口仅供服务间通信。
- 手机与电脑在同一局域网，电脑保持开机且不休眠。上传一张测试图片，确认 Memories 时间线可见。

### 1.8 数据备份建议

至少定期备份：

- `family-album/db/`（数据库，建议用 `mysqldump` 逻辑备份）
- `family-album/html/config/config.php`
- 照片原始文件目录

不要把 `docker-compose.yml` 中的真实密码提交到公开仓库。

---

## 2. 智能搜索与家庭打标（可选）

[逐步安装和验收指南](../ai-tools/README.md)提供模型下载、配置、试跑、增量更新和排错。首次部署建议按以下顺序启用。

1. 准备 Python 3.12 和 Nextcloud 应用密码。用 `duplicates --limit 20` 验证读取、索引和查重。
2. 安装 SigLIP 2，运行 `semantic`，试搜「青山」「日落」「圣诞」。macOS 可再运行 `ocr` 检索照片文字。
3. 根据需要选择 `rules`（日期、文件夹、GPS）、`faces`（成员及关系）和 `classify`（Qwen3-VL 分类）。先复核本地候选，只有 `--apply` 会向 Nextcloud 新增标签。
4. 在自己的调度器中定期运行增量脚本。仅安装模型或运行 Nextcloud cron 不会生成这些索引。

---

## 3. 部署相册 PWA（本仓库）

### 3.1 构建与配置

推荐 Node.js 24 LTS 和 npm。SQLite 索引功能在 Node 22 系列需要 22.13 或更高版本。复制本仓库「Code」菜单中的克隆地址。

```bash
git clone "<仓库克隆地址>" family-photos-app
cd family-photos-app/family-photos
npm ci
cp -n .env.example .env.local
# 编辑 .env.local：
#   NC_URL=http://127.0.0.1:8080
#   可选：NC_USERNAME / NC_PASSWORD 用于家人免登录浏览
npm run build
```

### 3.2 启动服务

如果使用内部 CA，启动前将 NODE_EXTRA_CA_CERTS 指向可信 CA 的 PEM 文件。建议使用系统进程守护（macOS LaunchAgent / systemd / PM2），只监听本机回环地址，再交给反向代理或 Tailscale 提供 HTTPS：

```bash
# 在上一步的 family-photos 目录执行
HTTPS=0 HOST=127.0.0.1 PORT=4180 node server/index.mjs
```

确认服务正常：

```bash
curl http://127.0.0.1:4180/api/health
# {"ok":true,"mode":"family-photos"}
curl -I http://127.0.0.1:4180/
```

> 后台托管代码全部在本仓库 `family-photos/server/` 中；进程守护配置、端口与日志路径放在你自己的托管/运维项目中即可。

### 3.3 发布为 PWA

1. 必须通过 **HTTPS** 访问（`http://localhost` 除外），PWA 的 Service Worker 才会注册成功。
2. 用 Tailscale Serve 或带 HTTPS 的反向代理把 `127.0.0.1:4180` 暴露到你的私有域名/HTTPS 地址。
3. 手机端安装：
   - **iPhone / iPad**：Safari 打开地址 → 分享 → 添加到主屏幕。
   - **Android**：Chrome / Edge 打开地址 → 菜单 → 安装应用 / 添加到主屏幕。
4. 本仓库已内置 `/manifest.webmanifest` 与 `/sw.js`，服务端对 `sw.js` 禁用缓存、对指纹静态资源长缓存。

从仓库根目录更新版本。

```bash
git pull --ff-only
cd family-photos
npm ci && npm run build
# 重启你的守护进程（如 systemctl restart / pm2 restart / launchctl kickstart）
```

---

## 4. 内网穿透 / 远程访问方案

### 4.1 推荐：Tailscale Serve（私有网络）

特点：

- 仅加入你 Tailnet 的设备可访问，**不向公网开放端口**；
- 自动为 `<机器名>.<tailnet>.ts.net` 签发可信 HTTPS 证书；
- 免费版个人使用足够，配置简单。

步骤：

1. 电脑和手机都安装 Tailscale 并登录同一账号；
2. 电脑上确认服务监听 `127.0.0.1:4180`；
3. 发布到 Tailnet：

```bash
# 将本机 4180 端口通过 Tailscale HTTPS 暴露给 tailnet 内部
tailscale serve --bg 4180
tailscale serve status
tailscale status
```

之后在加入 Tailnet 的手机/电脑上访问：

```text
https://<机器名>.<你的tailnet>.ts.net
```

Nextcloud（8080 / 8443）也可以用同样思路按需暴露；手机在外网时先开启 Tailscale 即可访问家里服务。

### 4.2 备选方案对比

| 方案 | 是否公开到公网 | 优点 | 注意事项 |
| --- | --- | --- | --- |
| **Tailscale Serve**（推荐） | 否，仅 Tailnet | 免证书、免端口映射、安全简单 | 每台访问设备需安装并登录 Tailscale |
| Cloudflare Tunnel + Access | 可公开（建议加 Access 认证） | 有域名、自动 HTTPS、可加邮箱/OTP 登录 | 流量经过 Cloudflare；务必配置 Access 策略，不建议裸奔家庭照片 |
| frp / 自建 VPS 中转 | 取决于配置 | 可控性强、可自建 DERP/WireGuard | 需要维护 VPS 与证书，安全责任自负 |
| 路由器端口映射 / 公网 IP | 是 | 无额外客户端 | **不推荐**：家庭宽带暴露 Web 风险高，至少要有 HTTPS + 强密码 + 2FA + 防火墙 |

无论用哪种方案，都建议：

- 相册服务只监听 `127.0.0.1`，由反向代理 / Tailscale 提供 TLS；
- 给 Nextcloud 使用强密码并开启两步验证；
- 不要把 `.env`、`.sessions.json`、证书私钥、数据库导出文件放进公开仓库或网盘共享目录。
