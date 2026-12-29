# Live Chat 网站通知与 CRM 单向镜像

第一期提供事务入队、直发、异步镜像和通知落地页。未接入现有运营台、订单进度链接、付款或追踪业务。发送方使用业务事务持有的 PostgreSQL 客户端，业务写入与入队一起提交或回滚。

```ts
const result = await enqueueLiveChatOutboundNotice(tx, {
  idempotency_key: 'notice:' + eventId,
  medusa_customer_id: customerId,
  automation_origin: 'medusa_system_notice',
  text: 'You have a new message.',
  notice_ttl_seconds: 86400,
})
```

- 入口位于 `apps/backend/src/modules/customer-account/live-chat-outbound.ts`。如需校验订单归属，传入 `order_id` 对应的 `d4u_order.id`。身份仅取明确的 Medusa 客户 ID。每个业务事件使用全局稳定键，快照或订单不同会冲突。
- 返回 `{deliveryId, deduplicated, notice}`。省略有效期时不创建链接。仅首次创建返回 `notice.{id,path,expires_at}`，在事务提交后使用路径。明文令牌不会进入数据库和任务。重复入队不补发链接。另行签发用 `createChatNoticeLink(tx, deliveryId, ttlSeconds)`，默认一天，最长七天。撤销用 `revokeChatNoticeLink(tx, id)`，查询用 `getLiveChatDelivery(db, deliveryId)`。
- 网站任务 `live_chat_outbound_dispatch` 仅接收 `{deliveryId}`。发送前重新核验客户及可选订单，失效标记 cancelled。签名调用 `POST /internal/medusa/outbound-messages`，成功回填消息、会话和链接。网络、5xx、408、425、429 等可重试，最多八次。确定性 4xx 直接标记 failed。响应丢失后复用原键，禁止改键重发。排查时按 deliveryId 关联，避免记录原始链接、邮箱、签名或消息内容。
- 聊天侧按稳定键和规范化载荷去重。同键同内容返回原始消息，同键异内容返回 409。冷启动绑定的 session_iat 为 0，allow_crm_history 为 false。镜像线索不授予客户权限。客户已发送状态与 CRM 结果独立。
- 通知 GET 仅解析链接。未登录和账号不匹配仅返回脱敏邮箱。用户点击发码后，BFF 通过 POST 转发令牌，后台在请求验证码和验证时均重新解析邮箱并复用登录流程。登录完成后再次 GET 复核归属。匹配后跳到 `/account/messages`，消息 ID 在同标签页保存一次，60 秒失效。若投递尚未回填或目标不可见，显示最新列表。历史定位使用 `around_message_id`、`before_seq`、`newer_than_seq`，实时追赶继续用 `after_seq`。

## 配置及迁移

| 配置 | 默认及生产要求 |
| --- | --- |
| 新增 MEDUSA_INTERNAL_WEBHOOK_SECRET | 未设置。网站 Worker 与 chat-service 单独共享至少 32 字符的随机密钥，独立于 CRM 和 JWT。未配时直发接口返回 401，网站 Worker 不注册此任务。 |
| 新增 CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED | false。CRM 确认支持下述事件后再开启。关闭期间新消息标记 skipped，开启后不会自动追补。 |
| 新增 CRM_LIVE_CHAT_WEBHOOK_URL | 未设置则沿用 CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL。启用镜像需要可用 HTTPS 地址及 CRM_LIVE_CHAT_DRY_RUN=false。 |
| LIVE_CHAT_API_BASE_URL | 网站 Worker 使用内网 HTTPS 服务基址，同机可用 http://127.0.0.1:3410。保留 Store API 原有公网基址。 |
| CRM_MEDIA_ORIGINS | 默认空。需要播放订单附件时在既有列表加入 https://img.3654u.top。 |
| 其他既有配置 | 保留匹配的 CRM_LIVE_CHAT_ACCOUNT_ID、CRM_WORKSPACE_ID、CRM_LIVE_CHAT_WEBHOOK_SECRET 以及独立 LIVE_CHAT_JWT_SECRET。镜像重试上限 LIVE_CHAT_MAX_ATTEMPTS 默认 8。Web 构建需要 NEXT_PUBLIC_LIVE_CHAT_ENABLED=true。 |

公网 `/chat-api` 代理未开放内部直发端点。若网站 API 和 d4u-medusa-worker 共用环境文件，在 Worker 的 systemd 单元中额外加载独立的环境文件，覆盖基址并提供直发密钥。保持内部端点不对公网开放。代理和日志系统应脱敏通知路径。

1. `apps/chat-service/src/db/migrations/medusa-outbound.sql` 已注册到聊天迁移。PG17 常量默认值无需重写旧行，ALTER TABLE 仍需短暂表锁。
2. `apps/backend/src/modules/customer-account/migrations/Migration20261229220000.ts` 仅新增两个业务表和索引，应用回退时保留幂等记录和撤销信息。
3. 先确保两侧迁移完成、聊天端点可达且网站任务已注册，再接入业务发送方。镜像可独立灰度。检查网站的 status、attempt_count、last_error 和聊天表的 crm_mirror_status、crm_mirror_error、crm_mirrored_at。镜像失败由 Graphile 退避重试，禁用后已排队任务等待重新启用。

## CRM 字段对照（81bd27c3c）

目标为 `POST /webhooks/v1/live-chat/:endpointKey`，Content-Type 为 application/json。所有消息字段直接放在顶层，禁止 `message` 包装和任何未声明字段。请求不带 Cookie 或 Authorization，禁用重定向。两个 HTTP 跳点均以 `X-Chat-Timestamp` 发送 10 位 Unix 秒，以 `X-Chat-Signature` 发送 `sha256=` 加 `HMAC-SHA256(secret, timestamp + "." + rawBody)` 的小写十六进制结果。直发校验时间差最多 300 秒。两跳分别使用 Medusa 和 CRM 密钥。

| CRM 顶层字段 | 来源或规则 |
| --- | --- |
| schema_version / event_type | 1 / operator.message.mirrored |
| external_event_id / HTTP Idempotency-Key | 均为 `mirror:` 加 external_message_id，长度 1 到 200 |
| account_id | CRM_LIVE_CHAT_ACCOUNT_ID，长度 1 到 100 |
| external_conversation_id | 当前绑定会话，冷启动使用 wlc_conv_ 加客户 ID 的 SHA-256，长度 1 到 200 |
| medusa_customer_id / external_message_id | 客户 ID / wlc_sys_ 加幂等键的 SHA-256，各长 1 到 200 |
| crm_id | 当前合并身份、live_chat_crm_id、flow_crm_id、消息线索依次取值，仅接受正整数 bigint 字符串，异常或缺失发 null |
| cus_code | 绑定值、消息线索或 null，最长 64 字符 |
| customer_profile | display_name 为绑定名或 Customer，最多 200 字符。verified_email 为已验证邮箱、消息线索或 null，最多 254 字符。可选 login_email 本期省略 |
| occurred_at | 原消息时间，带时区的 ISO 8601 |
| automation_origin | 必填，1 到 64 字符，匹配 `^[a-z0-9._-]+$`，大小写均可 |
| kind / text | 首个附件的 type，无附件时为 text。正文最多 16000 字符，无正文传 null。正文与附件至少一项 |
| attachments | 必填数组，0 到 20 项，详见下文 |
| cards | 最多 10 项，无卡片时省略 |
| metadata | 可选，网站仅传 order_no、stage、version。镜像契约允许最多 32 个键，键名匹配 `^[a-zA-Z0-9._-]{1,64}$`，值限 512 字符以内的字符串、有限数值、布尔值或 null，整个对象按 UTF-8 序列化不超过 4096 字节 |
| reply_to_external_message_id / reply_to_crm_message_id | 可选字符串或 null，网站通知省略 |

### 附件与卡片

- 每项附件仅包含 type、url、mime_type、file_name、size_bytes、expires_at 及可选 width、height、sha256。文件名长 1 到 255 字符。稳定链接传 `expires_at: null`。宽高为正整数或 null，摘要为 64 位小写十六进制或 null。
- 网站入队时必须提供整数 size_bytes，范围 0 到 104857600 字节。网站图片另受 32 MiB 限制。旧记录如缺少大小，Worker 会在发起 HTTP 前拒绝并记录镜像失败。零值完整传给 CRM，客户侧省略可选的大小字段。
- 网址限定在 `https://img.3654u.top/c365/order-media/` 下，每段仅允许英文字母、数字、点、下划线和短横线。拒绝空段、单点段、连续两个点、转义、查询或片段。网站仅发送 image 和 video，逐项检查 MIME 与扩展名。支持 JPEG（jpg、jpeg）、PNG、WebP、GIF、AVIF、MP4、QuickTime（mov）和 WebM。
- 卡片仅传 title（1 到 200 字符）、可选 subtitle（最多 500 字符）和可选 actions（最多 5 项）。网站 description 映射到 subtitle，两者同时提供时须一致。每项操作只保留 label（1 到 80 字符）和可选 url（HTTP 或 HTTPS，最长 2048 字符，允许 null）。type、image_url、price 等展示字段不会进入 CRM 请求。

CRM 返回任意 2xx 即确认。CRM 应保留 external_message_id，按事件键去重，避免再次向客户推送。可见消息回流仅静默补齐 crm_message_id，不覆盖卡片、发送状态、未读或客户绑定。
