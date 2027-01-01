# d4u-media-processor

由调度端提供短时 PDS 下载链接。Worker 验签后向16 个固定实例之一发起请求，容器只在临时目录转码。R2 绑定只交给 Worker。当前 `wrangler.jsonc` 设置 `POC_ONLY="false"`，允许写入白名单中的正式和 POC 前缀。该变量缺失或不为字符串 `false` 时，只允许写入 `c365/order-media-poc/`。清理接口永远只删 POC 单个规范键。

## 本地验证

在本目录使用 Node 24、ffmpeg（含 ffprobe、libx264）和 webp（含 cwebp）。无需 Docker。

```sh
npm ci
npx tsc --noEmit
npx --yes oxlint@1.99.0 --deny-warnings src container test poc.mjs
npm test
WRANGLER_SEND_METRICS=false npx wrangler deploy --dry-run --containers-rollout=none
```

离线 dry-run 只检查 Worker 打包及绑定，跳过镜像构建。当前 Wrangler 对指定的默认容器调度策略有弃用提示，投产前按账号支持情况评估迁移。测试注入本地 HTTP 传输，真实服务无绕过 HTTPS 的开关。单独启动可用 `INTERNAL_SECRET="$(openssl rand -hex 32)" node container/server.mjs`，监听 8080，入口 POST /transcode 只接受内部签名。迁移到其他平台可直接复用 container 下的 Node 标准库模块。

## 云端部署（二选一）

同账号需启用 Workers Paid 和 Containers，已有 R2 桶 `c-r2-3654u-top`，确认 `https://img.3654u.top` 映射到该桶。构建凭据需有 Worker、容器应用和镜像推送及 R2 绑定所需权限。仓库中不放账号 ID 或密钥。

- A · Workers Builds 连接仓库，根目录选 `apps/media-processor`，Node 24，构建命令 `npm ci && npm run typecheck`，部署命令 `npx wrangler deploy`。仅在构建环境具备容器镜像构建能力时使用。若缺少 Docker，选 B。按需关闭自动构建，避免分支推送触发部署。
- B · GitHub Actions 设置仓库 Secrets `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。工作流进入默认分支后在 Actions → Deploy media processor → Run workflow 手动执行。Ubuntu Runner 安装编解码器并测试，随后在云端构建和发布，地址见 Wrangler 输出。

在 Worker 设置里添加加密 Secret `MEDIA_PROCESSOR_HMAC_SECRET`（建议随机 32 字节转 hex，双方使用相同文本），保存并部署。首次部署未设置时加工和清理均返回 503。轮换后让旧实例退出再验证。Worker 仅将 HMAC-SHA256(secret, "container-v1") 的小写 hex 派生值传给容器，内部签名覆盖秒时间戳、UUID nonce、原始 JSON，以换行分隔。每实例拒绝重用 nonce，同时处理一个任务，忙时 429，调度端应退避并重新签名。

## 15 分钟北京 PDS 验速

在可信终端由密钥管理器注入 `MEDIA_PROCESSOR_HMAC_SECRET`，另注入 `DOWNLOAD_URL`（新鲜的 PDS HTTPS 签名链接）和对应的 `FILENAME`。避免把链接和密钥写进历史、日志或 Git。必要时在 Wrangler vars 增加 `ALLOWED_DOWNLOAD_HOSTS`，逗号分隔精确主机或 `*.example.com`。默认允许 aliyunfile.com、aliyundrive.com、aliyuncs.com 的子域，逐跳校验，下载仅使用公网 IPv4 和 443 端口。

```sh
export PROCESSOR_URL=https://YOUR-WORKER-HOST
curl -fsS "$PROCESSOR_URL/health"
node poc.mjs process image wax
node poc.mjs process image wax
# 更换 DOWNLOAD_URL 与 FILENAME 为视频样本
node poc.mjs process video finished
# 对每个不同回执键分别执行
node poc.mjs cleanup '替换为回执中的完整r2_key'
unset MEDIA_PROCESSOR_HMAC_SECRET DOWNLOAD_URL FILENAME
```

前 2 分钟验证健康与小图，接下来 10 分钟串行采集图片和视频，最后 3 分钟逐键清理。POC 对象使用公开 CDN 和一年 immutable 缓存，仅用可公开样本。删除 R2 不会清除已有 CDN 缓存，测试时避免访问公开链接。对比 source_bytes × 1000 / timings.download_ms（字节/秒）、transcode_ms、r2_head_ms、r2_put_ms、total_ms。container_ms 包含冷启动与等待响应头，不与下载和转码相加。重复 SHA 会重新下载与加工，只跳过 R2 写入。不同实例可能各自冷启动。

## 调用约定

GET /health 只返回服务名和 ok。POST /process 及 /poc/cleanup 使用 UTF-8 JSON（至多 16 KiB）。X-Timestamp 为 Unix 秒，允许 ±60 秒。X-Signature 为 HMAC-SHA256 小写 hex，输入按顺序为时间戳、POST、路径、原始请求体，以单个 LF 分隔，末尾不追加换行。外层时间窗内同一请求可重放，生产接入前建议加边缘限速。字段示例见 poc.mjs。stage 允许 sketch、cad、wax、casting、finished。可选 max_bytes 为正整数，只能下调图片 50 MiB、视频 500 MiB 上限，输出也受各自默认上限约束。最多 5 次跳转，空闲 60 秒，总下载 10 分钟，每个工具最多 1 小时。

图片处理与离线管线一致。JPG/PNG/WebP 直接 cwebp，最长边 2400，q=85、m=4，不另做 EXIF 旋转。失败或其他图片格式经 FFmpeg 首帧 PNG 回退。容器使用 `standard-3`（2 vCPU、8 GiB 内存、16 GB 磁盘）。视频取第一路视频和可选第一路音频，使用 libx264 的 `veryfast` 预设加快编码，保留 CRF 24、yuv420p、1080×1920 内等比偶数缩放、AAC 128k、faststart。不同平台的编解码器版本可能影响字节哈希。
Workers Builds 的 POC 配置请将 Production branch 设为 `365d4u/media-processor-cf-step1`，Root directory 设为 `apps/media-processor`，并关闭 Preview builds。

## Customer Say 公开媒体（Item 1175）

先发布本目录的 Worker 和容器，确认 `POC_ONLY=false` 且 `ALLOWED_KEY_PREFIXES` 含 `c365/review-media-opt`。再一起发 backend 165 和 worker 69。无需新增 SQL 迁移，保留订单使用的 `MEDIA_PROCESSOR_KEY_PREFIX`。69 使用现有 `MEDIA_PROCESSOR_URL` 和 `MEDIA_PROCESSOR_HMAC_SECRET`。前台、运营台和 CLI 提交评价后异步入队视频，队列不可用时保留评价并记录警告，可用回填补投。

签名沿用上述规则。`POST /review-media/head` 和 `POST /review-media/jobs` 只接受 `{"source_key":"judgeme/example.mov"}`。前者只读 R2 元数据，后者固定使用回填槽位 3–15，通过 R2 绑定按 ETag 流式传入容器。用 `GET /jobs/{slot}/{job_id}` 轮询。就绪后，Worker 校验源版本，将产物流式写入独立不可变路径并复查 R2 HEAD。文件名为源键、LF 和产物 SHA-256 小写十六进制串拼接后的 SHA-256，避免两个原件编码后相同导致回滚歧义。容器清理源文件，仅保留产物到确认或 10 分钟过期。单件输入上限 120 MiB，输出上限 25 MiB。

在 69 当前版本的 `apps/backend` 目录以现有 worker 身份和环境运行。命令与服务共用入口，执行完即退出。建议先试投 5 条视频，检查映射、播放和作业错误后再批量执行。

```sh
node dist/worker/index.js review-media-opt-backfill --dry-run
node dist/worker/index.js review-media-opt-backfill --enqueue --only videos --limit 5
node dist/worker/index.js review-media-opt-backfill --enqueue --only all
node dist/worker/index.js review-media-opt-backfill --rollback --all --dry-run
node dist/worker/index.js review-media-opt-backfill --rollback --url 'https://img.3654u.top/judgeme/example.mov'
node dist/worker/index.js review-media-opt-backfill --rollback --all
```

`--only` 可选 `videos`、`images`、`all`。扫描按原 URL 去重，全部 MOV、超过 2 MiB 的 MP4、超过 500 KiB 的 JPEG/PNG/WebP 进入候选。检查输出的 `failed` 列表，含未识别的历史路径、超限或读取失败的对象，出现这类条目时命令退出码为 1。队列 `review_media_optimize` 以优先级 90 串行运行。视频先用短边 720、CRF 26，超过 10 MiB 时重试短边 540、CRF 30。图片自动纠正方向并等比缩至长边最多 1600 像素，WebP 质量 82。

映射键为 `reviews:media-opt-map`。失败可重试，未缩小的同格式视频和图片记为 `skipped_not_smaller`，MOV 成功转为 MP4 后允许变大。回滚只改仍匹配优化 URL 的评价媒体，并把已选映射标为 `rolled_back`，自动任务会跳过。回滚不取消尚未生成映射的任务，全量还原前应先确认该队列已排空。所有操作都保留 R2 原件和产物。

## Live Chat 私密视频

`POST /chat-video/jobs` 只收单字段 JSON，例如 `{"source_r2_key":"live-chat-private/user_1/12345678-1234-1234-1234-123456789abc.mov"}`。签名沿用上述规则。调用服务需先核实客户对源文件的权限。owner 仅限 1 至 128 个英文字母、数字、下划线或连字符，UUID 使用小写十六进制，扩展名仅限 mp4、mov、webm。文件需为 1 字节至 50 MiB。源对象缺失返回 404，大小超限返回 413，读取时版本已变化返回 409。

与 PDS live 共用三个槽位，满载返回 429 和 `Retry-After: 5`。空闲槽位通过 `CHAT_MEDIA_BUCKET` 读取源对象并流式送入容器，容器收完后返回 202。使用响应中的 slot 和 job_id 轮询 `GET /chat-video/jobs/{slot}/{job_id}`，签名输入的实际路径后保留一个 LF。建议每 5 秒重新签名查询。处理中返回 running、slot 和 job_id，失败返回 failed、error 和 retryable。首次就绪查询触发写入，成功后返回 ready、object_key、mime_type、size_bytes、width、height 和 duration_ms。输出固定为 `live-chat-private/transcoded/{owner}/{uuid}.mp4`，缓存策略为 `private, no-store`。请为同一客户的不同上传分配不同 UUID。

**上线前核对访问控制。** 默认 `CHAT_MEDIA_BUCKET` 与 PDS 的 `MEDIA_BUCKET` 指向同一物理桶。缓存指令无法防止匿名读取。须确认全部公开入口均已阻止访问 `live-chat-private/`，或将 `CHAT_MEDIA_BUCKET` 的 `bucket_name` 改为存放聊天源文件的独立私桶。

## 异步长视频

沿用上面的环境变量，执行 `node poc.mjs async-process video finished`。脚本每 5 秒查询一次，完成后用 `result.r2_key` 执行原清理命令。对比 `result.timings.download_ms` 与 `transcode_ms`，异步总时长另含冷启动和轮询间隔。

`POST /process` 和 `POST /jobs` 的签名正文可带 `pool`。省略或传 `"live"` 只使用 0..2，传 `"backfill"` 只使用 3..15，其他值返回 400。两池不会互相借用槽位。PDS 轮询槽号为 0..15 的规范十进制整数。

`POST /jobs` 使用与同步请求相同的正文和签名规则，按轮询顺序尝试池内槽位，全部占用时返回 429。容器确认收单后才返回 202 和匹配的 job_id、slot，冷启动会增加提交耗时。容器返回 429 时自动尝试下一槽，其他启动失败返回 502 和脱敏的 start_* 诊断码。轮询 `GET /jobs/{slot}/{job_id}` 的签名使用 GET、实际路径和空正文（路径后保留一个 LF）。每次查询重新签名，保持间隔小于 5 分钟。running 包含 phase 和 elapsed_ms，failed 包含脱敏 code，completed 包含 result。就绪后首次轮询会执行 R2 查重及写入。终态回执存入 Durable Object 后删除容器产物，重复查询复用回执；超过一天的回执在后续提交时分批清理。无人取走的产物在就绪 10 分钟后清理，容器休眠或重启也可能提前丢失临时文件，此时需重新提交。
