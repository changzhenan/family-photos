# 本地智能相册工具

基础相册按[自托管指南](../docs/SELF_HOSTING.md)安装。第一组安装命令从仓库根目录开始，在 macOS 或 Linux 上使用 Python 3.12。OCR 仅支持 macOS。工具通过 [Nextcloud WebDAV](https://docs.nextcloud.com/server/latest/developer_manual/client_apis/WebDAV/basic.html) 逐张读取原图，只处理图片，跳过视频。首次全量读取会消耗网络和 CPU，建议在 Nextcloud 所在机器上运行。

| 想做什么 | 任务 | 额外要求 |
| --- | --- | --- |
| 搜青山、日落、圣诞树等画面 | `semantic` | SigLIP 2 图像和文本模型 |
| 搜招牌、截图上的字 | `ocr` | Apple Vision、Swift |
| 找完全相同的照片和相似连拍 | `duplicates` | 基础依赖 |
| 按目录、时间段、景点打标 | `rules` | 本地规则 |
| 识别成员和合影关系 | `faces` | InsightFace 和经授权的参考照片 |
| 分类证件、病历发票、截图及模糊照片 | `classify` | 本机 Ollama、Qwen3-VL |

## 1. 准备账号和环境

1. 在 Nextcloud 个人设置的安全页创建专用应用密码。使用有权读取目标目录的账号，写标签还需有创建和分配标签的权限。先在测试目录放少量图片。
2. 配置独立的 Python 环境。Web 端默认在这里寻找文本编码程序。

```sh
umask 077
cd ai-tools
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
cp -n config.example.json config.local.json
python -m unittest -q
```

3. 编辑 `config.local.json`，将 `url` 设为与 Web 端 `NC_URL` 相同的地址，将 `user` 设为 Nextcloud 的账号 ID（区别于显示名），`folder` 设为相对账号根目录的目录，如 `Photos`。只接受 HTTPS 或本机回环 HTTP。使用自建 CA 时需让 Python 运行环境信任证书。
4. 下文命令在 **ai-tools 目录并激活上述环境** 后执行。交互式运行会隐藏输入应用密码。也可由密码管理器向进程注入 `ALBUM_APP_PASSWORD`。不要把密码写入命令、脚本、JSON 或 Git。无需设置 Web 端的免登录账号。

每个索引绑定一个实例、账号和目录。多人独立使用时分别配置输出目录和 Web 服务，避免把私人索引共享给其他人。索引含照片路径、文字或特征向量，均为敏感数据。默认写入 `family-photos/data/`。可用 `--output` 指向专用目录，同时更新 Web 端相应的数据库路径并重启。已有其他来源的数据库时，程序拒绝覆盖。旧版无归属信息的数据库仅在显式配置 `LEGACY_INDEX_USER` 后开放给指定账号。

## 2. 先用查重验证连接

```sh
python album.py duplicates --limit 20
python album.py duplicates
```

用 SHA-256 判断完全重复，结合 dHash 和时间判断相似照片。到「相簿 → 工具 → 重复项目」核对。相似结果可能误判，手动核对保留项。脚本不会删除文件。恢复照片后重新运行查重。Web 进程需要对查重库及目录有写权限。

## 3. 中文画面搜索

从 [ONNX Community 模型仓库](https://huggingface.co/onnx-community/siglip2-base-patch16-256-ONNX/tree/main/onnx) 下载以下文件。模型下载需要联网，默认推理在本机完成。

```sh
python -m pip install -r semantic.txt
hf download onnx-community/siglip2-base-patch16-256-ONNX \
  tokenizer.json onnx/vision_model_fp16.onnx onnx/text_model_int8.onnx \
  --local-dir runtime/siglip2-base-patch16-256
python album.py semantic --limit 20
python album.py semantic
```

刷新相册，用「青山」「太阳落山」「圣诞树」等词搜索，检查「智能画面匹配」。索引保存图像向量，搜索时将文字转为向量并按相似度排序，不给 Nextcloud 写入这些场景词。结果取决于相册内容、模型和阈值。首次搜索会启动 Python 进程，空闲约五分钟后退出，无需开端口。替换模型后需要整库重建并重启 Web 服务，避免混用向量。

## 4. 文字搜索

在 Mac 上先执行 `xcode-select --install` 并等待命令行工具安装完成。确认 `swiftc --version` 可用。

```sh
python album.py ocr --limit 20
python album.py ocr
```

首次会编译 Swift 辅助程序。Apple Vision 先检测人脸，检测到人脸的照片不提取文字。用不含人脸、文字清晰的图片验收。OCR 可能漏检或误识别。识别文字存入本地 SQLite，限制目录访问权限。

## 5. 家庭规则与打标

以下三个任务都先生成本地候选。用后面的复核命令查看，再决定是否写回。生成候选无需修改 Nextcloud 数据库。

### 地点、文件夹和阶段

编辑配置中的对应字段。例子使用虚构坐标，请替换为自己的拍摄点和半径（米）。同一规则可用于城市、景点或常驻地。

```json
{
  "folders": {"旅行": "旅行回忆"},
  "periods": [{"start": "2024-01-01", "end": "2024-12-31", "tag": "年度回忆"}],
  "places": [{"lat": 0.0, "lon": 0.0, "radius_m": 300, "tag": "示例景点"}]
}
```

```sh
python album.py rules --limit 20
```

按目录名精确匹配，日期优先使用 EXIF 拍摄时间，缺失时可能使用修改时间。地点依赖 EXIF GPS。需要按城市归组时，按[自定义标签城市](../README.md#自定义标签城市)配置。请勿公开私人地名或坐标。

### 人脸与关系

先阅读 [InsightFace 预训练模型使用条件](https://github.com/deepinsight/insightface/tree/master/python-package)。仅在有权使用模型及相关照片时启用。仓库不分发模型和参考人脸。

```sh
python -m pip install -r faces.txt
mkdir -p runtime/references/A runtime/references/B
```

按配置中 `people` 的 ID（字母或数字）建目录。每人至少准备 3 张能检测到一张脸的单人参考照，建议 12–18 张，覆盖不同角度和年龄。示例 `relations` 要求 A、B 同时出现才生成「亲子」。按实际关系调整，模型只负责匹配身份。为全家福配置包含全体成员 ID 的规则即可。使用代号，避免把真实姓名写入共享标签。

```sh
python album.py faces --limit 20
```

首次使用会下载 buffalo_l，也可将模型预置到 `runtime/insightface/models/buffalo_l/`。每次运行从样本剔除离群值并计算参考向量。起始阈值为 0.45，前两名得分相差不足 0.05 时放弃匹配。用已知照片检查误报，再调整阈值。这里生成系统标签，Memories 人物页仍由 Recognize 聚类。

### 文档与清理分类

安装 [Ollama](https://ollama.com/)，确保本机服务可访问，使用本地模型。不要配置云端模型。

```sh
ollama pull qwen3-vl:4b
ollama list
python album.py classify --limit 20
```

仅向本机回环服务发送缩小后的照片，默认保留模型自报置信度至少 0.9 的分类。普通照片不打标。模型置信度不代表正确率。

### 复核与写回

以规则任务为例，另两项将 `rules` 换成 `faces` 或 `classify`。以下查询只在自己的终端查看，输出含私人路径和标签。

```sh
python album.py rules
sqlite3 ../family-photos/data/rules_index.db \
  "SELECT fileid, rel_path, labels FROM proposals WHERE applied=0 AND labels!='[]';"
# 确认所有待处理候选后才执行
python album.py rules --apply
```

`--apply` 仅处理已生成、路径与 ETag 未变且尚未写回的候选。它将新增可见的系统标签，可能被有相应权限的其他用户看到。它不移除旧标签，也不删除原图。如果结果有误，先改配置并用 `--force` 重新生成再复核。已写回的误标需要在相册里手动移除。

## 6. 增量与排错

- 默认按文件 ID、路径及 ETag 跳过已处理照片。试跑的 `--limit` 限制本次待处理数量。完整成功遍历后才移除索引中已不在目录的记录。任务中断后重跑即可。更换规则、参考照片或模型后加 `--force`。先备份，再进行大批量写回。
- 可给系统调度器配置每日执行 `sh ai-tools/update.sh semantic duplicates rules`（从仓库根目录执行，或填脚本绝对路径）。Mac 可追加 `ocr`。调度器应注入应用密码，避免并发重叠。脚本不会自动写标签。Nextcloud 自身的 cron 不运行这些任务。
- 浏览器登录后打开 `/api/semantic/status`、`/api/ocr/status`、`/api/duplicates/status` 查看 `available`。401 表示尚未登录，404 需检查是否部署了新版服务。索引不可用时核对实例 URL、账号 ID、数据路径、文件权限和 Node 版本。语义搜索失败时检查模型文件与虚拟环境，确保 Web 服务运行账号能执行 Python。
- 索引默认分别为 `semantic_index.db`、`ocr_index.db`、`duplicates_index.db`。Web 端可分别设置 `SEMANTIC_DB_PATH`、`OCR_DB_PATH`、`DUPLICATES_DB_PATH`。使用非默认环境时同时配置 `SEMANTIC_WORKER_PYTHON`、`SEMANTIC_MODEL_DIR`，服务端路径建议填写绝对路径。命令行工具使用本指南的默认模型目录。
