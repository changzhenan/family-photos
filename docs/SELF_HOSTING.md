# 家庭相册自托管部署指南

本文档介绍如何从零搭建一套完整的家庭相册系统：

1. 用 Docker 安装并配置 **Nextcloud + Memories 全家桶**
2. 下载本地 **AI 人脸 / 视觉模型**并生成人物、关系、地点与清理标签
3. 部署本仓库的 **家庭相册 PWA（前端 + 轻量代理）**
4. 使用 **Tailscale Serve** 等方式实现安全的内网穿透 / 远程访问

> 本仓库只包含前端与代理服务代码；AI 打标脚本与个人数据（家人姓名、住址、参考人脸库等）不随仓库开源。文中的脚本流程与参数供自行实现或私有部署时参考。所有命令中的 `<...>` 均为占位符，请替换为你的实际值。

---

## 0. 总体架构

```text
手机 Nextcloud App ──HTTP 8080──▶ Nextcloud ──▶ MariaDB / Redis
手机 Memories App  ──HTTPS 8443─▶ Caddy（自签证书）──▶ Nextcloud
电脑 / 手机浏览器 ──HTTPS──────▶ 家庭相册 PWA（本仓库）──▶ Nextcloud Memories / SystemTags API
                                        ▲
                                        └── 仅通过 Tailscale / 内网访问

本地离线 AI 打标（可选）
  InsightFace buffalo_l（人脸检测/比对） + Qwen3-VL 4B（画面分类）
  Apple Vision OCR（macOS 仅，本地文字提取与搜索）
  读取照片文件与 Nextcloud 数据库 ──写入──▶ Nextcloud SystemTags 标签
  本地 OCR 索引 ──读取──▶ 相册前端「搜索照片中的文字」
```

核心原则：

- **安全可控的轻量整理**：本仓库的相册 PWA 默认以浏览为主，并仅开放受控的标签编辑、封面设置与照片移入 Nextcloud 回收站能力（沿用 Nextcloud 原生权限）；上传、共享等完整管理操作仍回到 Nextcloud。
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
      - "8080:80"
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
docker compose logs -f app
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

1. 新建文件夹 `Photos`，把需要纳入相册的照片/视频放入其中（或从旧硬盘复制到 `family-album/html/data/<用户>/files/Photos/`，建议用 `rsync -a` 保留修改时间）。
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

**信任反向代理**：让 Nextcloud 识别 Caddy 转发的 HTTPS 协议头：

```bash
docker exec -u www-data nextcloud-app php occ config:system:set trusted_proxies 0 --value "172.16.0.0/12"
```

- 不要全局设置 `overwriteprotocol=https`，否则会破坏 `http://<LAN_IP>:8080` 的普通访问。
- 验证：从 `https://<LAN_IP>:8443` 登录时，跳转地址应以 `https://<LAN_IP>:8443` 开头。
- 手机 Memories App 如果提示证书不受信任，可在 App 设置中勾选「Disable certificate verification」，或把 Caddy 根证书安装到手机信任列表。

### 1.7 手机端配置

- **Nextcloud App**（自动备份上传）：服务器地址填 `http://<LAN_IP>:8080`，自动上传目录设为 `/Photos/<手机型号>`。
- **Memories App**（看照片）：服务器地址填 `https://<LAN_IP>:8443`，按提示跳过自签证书校验。
- 手机需与电脑在同一局域网；电脑保持开机且不休眠。

### 1.8 数据备份建议

至少定期备份：

- `family-album/db/`（数据库，建议用 `mysqldump` 逻辑备份）
- `family-album/html/config/config.php`
- 照片原始文件目录

不要把 `docker-compose.yml` 中的真实密码提交到公开仓库。

---

## 2. 本地 AI 模型下载与打标（可选）

> 本节为可选增强。目标是**全程离线**：使用 InsightFace 做家庭成员人脸比对与关系标签，使用 Ollama + Qwen3-VL 4B 做画面分类、敏感文档/截图/废片清理以及地点线索提取。原始照片全程只读，不会被修改或删除。

### 2.1 硬件与空间

- 推荐 Apple Silicon Mac（CoreML 加速）或带 GPU 的 Linux；
- 模型与 Python 虚拟环境合计约 4～5 GB（不含系统 Python 自身）；
- 建议放在移动 SSD，例如 `<MODEL_DISK>/ai-models/`、`<MODEL_DISK>/ai-tagger/`。

目录约定示例：

```text
<MODEL_DISK>/
├── ai-models/
│   ├── ollama/                 # 视觉模型
│   ├── insightface/
│   │   └── models/buffalo_l/   # 人脸检测/特征模型
│   └── face-venv/              # Python 3.12 虚拟环境
└── ai-tagger/
    ├── album_v2.db             # 断点/结果 SQLite（可重建）
    ├── calibration/ref_bank.json
    └── logs/
```

### 2.2 下载视觉模型（Ollama + Qwen3-VL 4B）

1. 安装 [Ollama](https://ollama.com/)。
2. 让模型存放目录指向数据盘并启动服务：

```bash
export OLLAMA_MODELS="<MODEL_DISK>/ai-models/ollama"
ollama serve
# 另开终端拉取模型
ollama pull qwen3-vl:4b
ollama list   # 应看到 qwen3-vl:4b，本地默认 API：http://127.0.0.1:11434
```

重新下载 / 修复模型：

```bash
ollama rm qwen3-vl:4b
ollama pull qwen3-vl:4b
```

### 2.3 安装人脸模型环境（InsightFace buffalo_l）

要求 Python 3.12：

```bash
python3.12 -m venv "<MODEL_DISK>/ai-models/face-venv"
"<MODEL_DISK>/ai-models/face-venv/bin/pip" install --upgrade pip
"<MODEL_DISK>/ai-models/face-venv/bin/pip" install \
  insightface onnxruntime opencv-python-headless pillow pillow-heif numpy
```

首次初始化时 InsightFace 会自动下载 `buffalo_l` 到 `INSIGHTFACE_ROOT/models/buffalo_l/`，也可以手动预下载后放入该目录。目录内应包含：

```text
det_10g.onnx
w600k_r50.onnx
1k3d68.onnx
2d106det.onnx
genderage.onnx
```

验证模型可加载（首次会自动下载，之后完全离线）：

```bash
"<MODEL_DISK>/ai-models/face-venv/bin/python" - <<'PY'
from insightface.app import FaceAnalysis
app = FaceAnalysis(
    name="buffalo_l",
    root="<MODEL_DISK>/ai-models/insightface",
    providers=["CoreMLExecutionProvider", "CPUExecutionProvider"],  # 非 Mac 可改为 CPUExecutionProvider
)
app.prepare(ctx_id=0, det_size=(640, 640))
print("insightface ok")
PY
```

重新下载模型：删除 `<MODEL_DISK>/ai-models/insightface/models/buffalo_l/` 后再次执行上面的初始化代码即可。

### 2.4 生成打标数据的流程

下面描述该类打标系统的标准流程（本仓库不包含个人打标脚本，可按此实现或使用你自己的私有脚本）：

1. **等人脸聚类完成**：在 Nextcloud 中启用 Recognize 并等待 Memories/Recognize 完成人脸检测与聚类；数据库表 `oc_recognize_face_detections`、`oc_recognize_face_clusters` 保存检测结果与簇。
2. **构建家庭成员参考库**：
   - 从每个家庭成员的聚类中挑选 12～18 张清晰、年代分布均匀的单人/正脸照片；
   - 用 `buffalo_l` 提取人脸 embedding，自动剔除离群样本并保存为 `ref_bank.json`；
   - 设置合理的匹配阈值（示例：0.40～0.42），并设置出生日期下限避免用成年后的脸去匹配童年照。
   - 注意：如果重建过人脸聚类，`cluster_id` 可能变化，需要重新校准入库；备份 `ref_bank.json` 与 `album_v2.db` 可减少重跑。
3. **全量/增量人脸比对并写回标签**：
   - 遍历 `Photos` 下照片，检测人脸并比对参考库；
   - 生成单人标签与关系标签（如「夫妻合影」「亲子」「全家福」「祖孙」等，按你们实际关系自定义）；
   - 写入 Nextcloud 系统标签表 `oc_systemtag` 与 `oc_systemtag_object_mapping`（幂等 `INSERT IGNORE`，不修改照片文件）；
   - 使用 SQLite 记录已处理 `fileid`，支持中断续跑与 `--write-nextcloud` 批量写回。
4. **规则与地点打标**：
   - 按原文件夹归类为主题标签；
   - 按时间线阶段打标签；
   - 自定义家庭常驻地点（地理围栏）与离线景点 POI 匹配（建议个人住址围栏只保存在本地，不要公开）；
   - 未命中的出游批次可导出 CSV/HTML 人工补充后再写回。
5. **视觉模型分类/清理**：
   - 用 Qwen3-VL 4B 对照片做画面分类：正常照片、重要证件、病历/发票、截图/杂图、模糊废片；
   - 仅高置信度结果写回标签，便于后续在相册里筛选整理；
   - 使用 Ollama 的 JSON Schema 输出，单张耗时约数秒，可后台挂机、断点续跑；
   - 建议先小批量试跑（`--limit 100`），确认效果再全量。

5. **本地 OCR 文字索引（macOS 仅，离线 Apple Vision，增量）**：
   - 系统要求 macOS，使用 Apple Vision 框架完全离线提取照片文字。
   - 默认**跳过含人脸的照片**（通过 Nextcloud Recognize `oc_recognize_face_detections` 表过滤），只对无人脸照片进行 OCR。
   - 命令示例：
     ```bash
     # 增量索引（只处理新增照片，跳过已索引与含人脸照片）
     python3 /Users/changzhenan/.t3/projects/project/ai-tagger/ocr_index.py
     
     # 小批量试跑（前 N 张）
     python3 /Users/changzhenan/.t3/projects/project/ai-tagger/ocr_index.py --limit 100
     
     # 全量重扫（强制重新 OCR 全部照片）
     python3 /Users/changzhenan/.t3/projects/project/ai-tagger/ocr_index.py --force
     ```
   - 索引库默认写入 `family-photos/data/ocr_index.db`（已加入 `.gitignore`），相册前端即可通过 `/api/ocr/search` 查询。
   - 原始照片只读，从不修改或删除。
   - 文字搜索结果会在相册库头部的「搜索照片中的文字」入口使用，支持关键词 AND 匹配，片段高亮展示并可打开原图。

数据库读取说明：脚本通过 `docker exec nextcloud-app env` 读取 `MYSQL_PASSWORD`，再 `docker exec nextcloud-db mariadb ...` 执行 SQL，因此不需要在脚本中硬编码数据库密码。

> 隐私提示：标签体系、阈值与分类标准可按自己的家庭情况调整；请不要把真实姓名、住址、参考人脸数据上传到公开仓库或云端。

---

## 3. 部署相册 PWA（本仓库）

### 3.1 构建与配置

```bash
git clone <你的仓库地址> family-photos-app
cd family-photos-app/family-photos
npm install
cp .env.example .env.local
# 编辑 .env.local：
#   NC_URL=http://127.0.0.1:8080
#   可选：NC_USERNAME / NC_PASSWORD 用于家人免登录浏览
npm run build
```

### 3.2 启动服务

建议使用系统进程守护（macOS LaunchAgent / systemd / PM2），只监听本机回环地址，再交给反向代理或 Tailscale 提供 HTTPS：

```bash
cd family-photos-app/family-photos
HTTPS=0 HOST=127.0.0.1 PORT=4180 node server/index.mjs
```

确认服务正常：

```bash
curl http://127.0.0.1:4180/api/health
# {"ok":true,"mode":"read-only-preview"}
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

更新版本时：

```bash
git pull
cd family-photos
npm install && npm run build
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
