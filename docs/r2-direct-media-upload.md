# R2 媒体直传与缓存

## 统一订单阶段素材

浏览器先压缩图片或处理视频，再为最终 Blob 请求签名。共享类型和 Zod 校验见 `packages/contracts/src/order-master.ts`，客户侧类型见 `store-unified-orders.ts`。标品与定制订单均开放五个素材阶段，按 `sketch`、`cad`、`wax`、`casting`、`finished` 排列。Admin BFF 的 `apps/admin/src/lib/bff/proxy-guard.ts` 需要同时放行路径和方法两处检查，只新增以下规则。写请求均为 JSON，员工身份取自 IAM，成功均返回 HTTP 200。

| 方法和路径 | 请求字段 | 返回 |
| --- | --- | --- |
| POST `/admin/unified-orders/:id/stage-media/versions` | `stage_bucket`、可选 `revision_note`（最多 2000 字符） | `{version}` |
| POST `/admin/unified-orders/:id/stage-media/presign` | `stage_bucket, version_no, media_type, content_type, byte_size, filename, content_sha256` | `{upload_url, method, headers, expires_in_seconds, media_url, r2_key}` |
| POST `/admin/unified-orders/:id/stage-media` | `stage_bucket, version_no, media_type, media_url, r2_key, is_visible` | `{media}` |
| PATCH `/admin/unified-orders/:id/stage-media/:mediaId` | `is_visible` | `{media}` |

- `GET /admin/unified-orders/:id` 的 `order.stage_media_groups[]` 含 `bucket, unlocked, lock_reason_code, lock_reason_message, latest_version_no, can_create_version, media_count, max_items_per_version, versions`。版本降序，含未发布版本、修改备注、操作人和隐藏文件。每个版本的 `media[]` 使用 `is_visible` 标识可见性。历史 v1 的版本 ID 可为空。旧 `stage_media` 仍只列可见文件。
- `GET /store/account/orders/unified/:id` 的 `stage_media_groups[]` 支持全部五个阶段。所有订单固定返回五个阶段组，空组为 `versions: []`，同时保留四组兼容字段 `stage_media`。客户详情、员工只读预览和进度链接均保留素材栏，无公开文件时显示空状态。每个阶段组为 `{bucket, max_items_per_version, versions: [{version_no, media: [{type, url, version_no}]}]}`。仅返回有可见素材的版本，不公开修改备注或员工信息。
- 首次用 v1。按钮状态取自服务端，写成功或收到 HTTP 409 后刷新详情。各阶段可独立上传。订单类型、履约阶段和订单状态均不影响素材管理。包括 `cancelled` 和 `canceled` 在内，所有阶段均返回 `unlocked: true`，两个锁定原因字段均为 `null`。员工可上传、切换可见性、删除和创建版本。取消订单不因此恢复推进通知或收款。最新版本没有可见素材时新建版本返回 `CURRENT_VERSION_EMPTY`，指定版本不存在时返回 `STAGE_VERSION_NOT_FOUND`。
- 定制单和标品单的成品阶段（`finished`）每个版本最多登记 15 个素材，其余阶段每个版本最多 9 个。隐藏素材仍占用名额。Admin 使用所选版本的 `media.length` 和 `max_items_per_version` 展示 N / 15 或 N / 9，不能用跨版本可见数 `media_count`。共享契约提供 `stageMediaLimit(bucket)` 和 `remainingStageMediaSlots(registered, limit)`。可一次选择剩余名额内的多个文件，逐个签名、上传和登记。签名不预占名额，签名及登记均可能返回 `409 VERSION_MEDIA_LIMIT_REACHED`，此时刷新详情并提示新建版本。
- 图片支持 JPEG、PNG、WebP，最多 15 MiB。视频支持 MP4、QuickTime、WebM，最多 100 MiB。对最终上传的 Blob 调用 `crypto.subtle.digest('SHA-256', await blob.arrayBuffer())`，将结果转为 64 位小写十六进制 `content_sha256`。缺失或格式非法返回 HTTP 400。可用共享函数 `orderStageMediaKey(input)` 核对签名返回的 Key。
- 签名有效 300 秒。用 `fetch(upload_url, {method, headers, body: blob, credentials: 'omit'})` 原样直传，保留全部签名查询参数和 `If-None-Match: *`，浏览器自动提供长度。不用 FormData，不经 BFF 转发文件。**PUT 成功或返回 HTTP 412 都继续登记**，其他失败不登记。同一操作人使用该订单、阶段和版本签名返回的 `media_url` 和 `r2_key` 登记，登记请求字段保持不变。后端核对本次签发记录与 HEAD 的大小、类型、缓存及可用的校验和。不同订单或版本可复用同一对象，同一版本重复登记返回 `409 MEDIA_ALREADY_REGISTERED`。
- 部署时检查 R2 测试桶 CORS，需允许实际 Admin 来源的 PUT 及 `Content-Type`、`Cache-Control`、`If-None-Match` 请求头。对象直接写入 `c365/order-media/<stage_bucket>/<sha256前2位>/<sha256>.<扩展名>`，公开域名为 `https://img.3654u.top`。隐藏只影响订单展示，已分发的公开 URL 仍可访问。不要对该目录套用暂存区的过期规则。

推进链接优先展示指定阶段或最新公开素材。没有素材时不按订单类型预设成品。队列按实际通知阶段计算建议值，历史队列补建按最近的可见素材选择阶段，不受当前制作步骤限制。原有付款开关、收款水位线、物流及通知资格保持不变。

## 其他使用暂存区的媒体上传

浏览器只向业务 API 发送 JSON，使用短期 PUT URL 将成品直接上传至 R2。图片签名有效 300 秒，MP4 为 900 秒。浏览器只显式设置 `Content-Type`，由浏览器按 Blob 自动生成已签名的 `Content-Length`。桶 CORS 保持现有三个来源 `https://madmin.365d4u.com`、`https://www.365d4u.com`、`https://medusa.365d4u.com`，允许 PUT 和 GET，请求头只放行 `Content-Type`。

后端校验票据和长度，通过 Range 读取图片前 32 字节或视频前 12 字节验魔数，用 ETag 条件复制到正式键并替换 MIME 和缓存元数据，随即删除暂存。每张票据只对应一个正式键。复制后删除失败可在票据有效期内重试 complete。客户端只保存 complete 返回的正式 URL。

## R2 生命周期

在公开桶分别添加四条按前缀匹配的对象过期规则，保留期设为 **1 天（24 小时）**。这些规则兜底处理浏览器中断、重复 PUT 或删除失败的孤儿对象。

- `c365/medusa/pending-media/`
- `c365/medusa/pending-video/`
- `test_c365/medusa/pending-media/`
- `test_c365/medusa/pending-video/`

切勿给上级 `medusa/` 或整个桶设置同样的过期时间。对公开域名阻断上述暂存路径并绕过缓存，浏览器使用账号的 R2 S3 端点上传。

## 边缘缓存

建议对 `img.3654u.top/c365/*` 的正式图片、视频 GET/HEAD 启用边缘缓存，排除暂存前缀、错误响应及私有资源。尊重源站的 `Cache-Control: public, max-age=31536000, immutable`，保留视频 Range 支持。替换文件时使用新键，避免覆盖已有 URL。测试前缀独立配置。预签名 URL、票据和 API 响应禁止缓存或写入日志。

## 评价与问答配额

图片与视频 prepare 共用每客户 25 次/10 分钟的限制，另有每客户 100 次和每 IP 200 次的 24 小时固定窗口，分别由 `REVIEW_MEDIA_CUSTOMER_DAILY_LIMIT`、`REVIEW_MEDIA_IP_DAILY_LIMIT` 正整数调整。complete 单独限每客户 25 次/10 分钟。按现有 `REDIS_URL` 共享计数，故障时使用进程内计数。由可信代理覆盖转发头，并将实际代理地址列入 `CUSTOMER_AUTH_TRUSTED_PROXIES`，避免所有用户共用代理 IP 配额。

R2（包括默认配置）及生产环境的 `POST /store/review-media` 在读取二进制前返回 `410 DIRECT_UPLOAD_REQUIRED`。仅非生产本地测试或非生产 COS 显式设置 `ALLOW_REVIEW_MEDIA_RELAY=true` 时保留旧处理逻辑。前台和后台 BFF 应一并停用旧媒体中转入口。
