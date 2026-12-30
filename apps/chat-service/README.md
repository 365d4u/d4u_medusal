# 365D4U Live Chat

独立 Fastify 服务。单进程运行 HTTP、共享 Redis 订阅、两个 Graphile worker 和可选 RabbitMQ 消费者。业务表及 Graphile schema 全部位于 `d4u_live_chat`。服务没有 Medusa DB 或 CRM DB 凭据。迁移在检查连接串路径和实际数据库名后执行，使用支持 LISTEN/NOTIFY 的直连 PG。

## 本地开发

在仓库的 `apps/chat-service` 目录使用 Node 22.22+，构建时需要 `../../packages/contracts/src`。生成的 dist 包含契约和 SQL。通过进程环境加载配置，示例见 [.env.example](.env.example)。

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run migrate
npm start
```

启动也会幂等迁移。测试以普通用户在临时目录启动独立 PG 和 Redis，需要 PATH 中的 initdb、pg_ctl、createdb、redis-server，也可用 REDIS_SERVER 指定可执行文件。测试使用本地 HTTP 模拟 CRM、Open API 和 S3 HEAD，真实执行签名、Graphile 调度与 Redis 推送。MQ 用生产解析函数和事务处理器直接注入事件。测试不读取开发数据库。

## 接入配置

| 位置 | 变量 | 说明 |
| --- | --- | --- |
| Medusa | `LIVE_CHAT_API_BASE_URL`, `LIVE_CHAT_JWT_SECRET` | 两者都未设置时返回 enabled=false。API 地址使用 HTTPS，开发允许 loopback HTTP。签发只查本地数据，无需 FLOW_STUDIO_ORDERS_TOKEN。 |
| 服务 | `LIVE_CHAT_JWT_SECRET`, `CRM_LIVE_CHAT_WEBHOOK_SECRET` | 前者与 Medusa 一致，后者仅与 CRM 共享。各自独立随机生成，至少 32 字节。 |
| 服务 | `LIVE_CHAT_DATABASE_URL` 或 `DATABASE_URL`, `LIVE_CHAT_REDIS_URL` | 使用独立数据库、独立 Redis 访问权限，隔离各环境。 |
| 服务 | `LIVE_CHAT_HOST`, `LIVE_CHAT_PORT`, `LIVE_CHAT_MAX_ATTEMPTS` | 默认监听 127.0.0.1 端口 3410，投递最多尝试 8 次。 |
| CRM | `CRM_WORKSPACE_ID`, `CRM_LIVE_CHAT_ACCOUNT_ID`, `CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL` | 测试用 2、`testmedusa.365d4u.com`（365D4U Test）、https://crm-hooks.365d4u.com/webhooks/v1/live-chat/testing-inbox 。生产用 1、`365d4u.com`（365D4U）、https://crm-hooks.365d4u.com/webhooks/v1/live-chat/inbox 。 |
| CRM | `CRM_LIVE_CHAT_SEND_CLIENT_SOURCE` | 默认 false，上行省略 client_platform、client_origin 和 customer_profile.login_email。确认 CRM 支持这三个字段后，与账号切换同步设为 true。过渡期测试环境继续使用 `live_chat_testing`，生产兼容 `live_chat_official`。下行账号仍须与实例配置完全匹配。 |
| CRM | `CRM_LIVE_CHAT_SEND_ATTRIBUTION` | 默认 false。先关闭开关发布 chat-service 和 web 并验活。启用时在 `/data/d4u_medusal/shared/chat-service.env` 设为 `true` 并重启 chat-service，设回 `false` 后重启即可停止投递归因（含已排队消息）。 |
| CRM | `CRM_LIVE_CHAT_DRY_RUN` | 非生产环境设为 true 或省略投递 URL 会告警并模拟接收，状态停在 sent。NODE_ENV=production 禁止模拟，要求 HTTPS 上行与完整私有 R2 配置。 |
| CRM | `CRM_LIVE_CHAT_SEND_REPLY_TO_CRM_ID` | 默认 false。上行仅发送 `reply_to_external_message_id`，没有外部 ID 时传 null，本地仍保留引用。确认 CRM 收件接口已支持 `reply_to_crm_message_id` 后设为 true，允许引用外渠道或缺少外部 ID 的消息时附带 CRM 消息 ID。 |
| CRM | `CRM_LIVE_CHAT_SEND_REACTIONS` | 默认 `false`，仍保存本地表情、推送 SSE 并接收 CRM 更新。确认 CRM 收件接口接受 `customer.reaction.updated` 后再设为 `true`。关闭期间产生的操作不会补发。 |
| 编辑与撤回 | `LIVE_CHAT_EDIT_RECALL_ENABLED`, `LIVE_CHAT_EDIT_WINDOW_SECONDS`, `LIVE_CHAT_RECALL_WINDOW_SECONDS` | 默认 `false`、`900`、`120`。API 和 Worker 使用同一开关。关闭时客户写接口返回 403 `FEATURE_DISABLED`，Worker 暂停消费修改任务，坐席下行持续同步。 |
| CRM | `CRM_LIVE_CHAT_SEND_READ_RECEIPTS`, `CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL` | 默认 `false`。启用时必须显式指定独立回执 URL，缺失时启动输出结构化告警并停止投递。关闭、缺失 URL 或 dry-run 时仍更新本地游标，不入队，已有任务出队时跳过。 |
| CRM | `CRM_LIVE_CHAT_SEND_PRESENCE`, `CRM_LIVE_CHAT_PRESENCE_WEBHOOK_URL` | 默认 `CRM_LIVE_CHAT_SEND_PRESENCE=false`，本地三态始终可用。启用须单独指定 URL，缺失时启动输出结构化告警并禁发，不从消息 inbox 拼接地址。dry-run 不外发。 |
| MQ | `CRM_MQ_SYNC_ENABLED`, `CRM_MQ_URL`, `CRM_MQ_QUEUE`, `CRM_MQ_PASSIVE_QUEUE`, `CRM_MQ_EXCHANGE` | 默认关闭同步。开启时使用 AMQPS，默认被动消费运维预建队列。 |
| 历史 | `CRM_OPEN_API_BASE_URL`, `CRM_OPEN_API_TOKEN_URL`, `CRM_OPEN_API_RESOURCE`, `CRM_OPEN_API_CLIENT_ID`, `CRM_OPEN_API_CLIENT_SECRET`, `CRM_OPEN_API_SCOPE`, `CRM_OPEN_API_BEARER_TOKEN` | 优先使用 OAuth2 Client Credentials，兼容静态 Bearer。缺少 API 基址或未配置凭据时跳过回填。 |
| CRM 媒体 | `CRM_MEDIA_ORIGINS` | 票据签发与播放均要求显式配置 `https://img.3654u.top`，多项用逗号分隔。仅允许 HTTPS 精确来源，禁止重定向。旧图片接口保留历史路径校验。 |
| 私有媒体 | `LIVE_CHAT_R2_ENDPOINT`, `LIVE_CHAT_R2_PRIVATE_BUCKET`, `LIVE_CHAT_R2_ACCESS_KEY_ID`, `LIVE_CHAT_R2_SECRET_ACCESS_KEY` | 使用私有桶，允许读取、写入和清理无效对象，关闭公开域名。桶 CORS 允许官网 PUT、GET、HEAD 及 Content-Type、If-None-Match、Range，暴露 Content-Range、Accept-Ranges 和 Content-Length。禁止缓存鉴权响应和记录签名 URL。 |
| 视频转码 | `CHAT_VIDEO_TRANSCODE_ENABLED`, `CHAT_VIDEO_TRANSCODE_DEADLINE_SECONDS` | 默认 `false`、`120` 秒。总时限从上传首次关联消息开始，包含排队、满槽退避与轮询。 |
| 视频转码 | `CHAT_VIDEO_TRANSCODE_PROCESSOR_URL`, `CHAT_VIDEO_TRANSCODE_HMAC_SECRET` | 配置处理器的 HTTPS origin（例如 `https://d4u-media-processor.team-gpt.workers.dev`），由密钥管理系统注入聊天处理专用密钥。开启时若地址无效或缺少密钥，启动告警并按原件投递。 |

### CRM 历史鉴权

配置 `CRM_OPEN_API_BASE_URL=https://crm.365d4u.com`，由密钥管理系统注入成对的 `CRM_OPEN_API_CLIENT_ID` 与 `CRM_OPEN_API_CLIENT_SECRET`。默认向同源 `/api/auth/oauth2/token` 提交 URL 编码表单，使用 `grant_type=client_credentials` 和默认 `CRM_OPEN_API_SCOPE=message:read`。自定义签发地址时指定完整的 `CRM_OPEN_API_TOKEN_URL`。服务只在内存中缓存令牌，按 `expires_in` 在到期前 60 秒内的首次请求换签，并发请求共享换签。只有未配置客户端凭据时才使用静态 `CRM_OPEN_API_BEARER_TOKEN`。

每次换签的表单都包含 RFC 8707 的 `resource` 参数。默认去掉 API 基址末尾的所有斜杠再追加 `/open-api`，也可显式设置 `CRM_OPEN_API_RESOURCE=https://crm.365d4u.com/open-api`。

历史分页请求 `GET /open-api/v1/customers/:customerId/visible-messages` 每页携带 Bearer、`X-Workspace-Id` 和 `limit=50`，用 `next_cursor` 续取。OAuth 请求遇 401 时清除对应令牌并重试当前页一次。静态令牌、403 及其他失败不换签。失败时回滚该客户的本次回填，后续请求可重新尝试。

### RabbitMQ 预建队列

Testing 使用 `CRM_WORKSPACE_ID=2`、`CRM_MQ_SYNC_ENABLED=true`、`CRM_MQ_PASSIVE_QUEUE=true` 和 `CRM_MQ_QUEUE=live_chat.crm_events.test.v1`。升级时请替换环境中已显式设置的旧队列名。使用消费账号 `medusa_testing_sub` 连接 `zerniomq.custom365d.com:5671` 的 `crm_customer_events` vhost。运维负责 topic 交换机 `365d.customer_events.v1`、绑定 `workspace.2.customer.#` 和队列的死信交换机 `365d.customer_events.dlx.v1`。生产请显式指定工作区 1 的预建队列。

默认先用 `checkQueue` 被动检查，再消费，不声明交换机、队列或绑定。仅本地开发需要主动创建时设置 `CRM_MQ_PASSIVE_QUEUE=false`，生产模式禁用主动声明。连接或订阅中断后，服务继续响应 HTTP，MQ 从 1 秒起指数退避并加入随机抖动，最长 30 秒，恢复时重新订阅。错误格式、工作区不匹配等永久错误直接拒收，临时错误延迟 1 秒重投一次，再失败由预建死信策略处理。

## 客户端

共享 Zod 契约见 [live-chat.ts](../../packages/contracts/src/live-chat.ts)。从网关同源反代 /v1/chat，关闭 SSE 缓冲并保留 Authorization 和 Last-Event-ID。跨域部署须在网关仅放行指定官网来源及对应请求头。内部路径仅向 CRM 放行。

1. Web POST `/account/api/chat-session`，同源 JSON 空对象。兼容入口 `/api/account/chat-session` 以 307 跳转到 Cookie 生效的 /account 路径。App 使用 Medusa 客户 Bearer POST `/store/account/chat-session`。返回 token、expires_at、chat_api_base_url、enabled。令牌有效期 600 秒，过期后重新获取。会话验证、邮箱复核与客户归属冲突检查由 Medusa 完成。预览端没有签发入口。
2. 下列路径相对于 `/v1/chat`，均需 Authorization Bearer。GET /bootstrap 提供渠道、未读数、实时能力和限制。GET /messages 支持 channel、limit、before_seq 或 after_seq。序号均为十进制字符串。默认取最新 30 条，最多 50 条，时间线升序。向前翻页用首条序号定位时间游标，补拉用 after_seq 按序号升序。
3. POST /messages 提交 text、upload_ids、context 及 client_message_id。可在 context 中附带 `client_platform`（web、ios_app、android_app）和 `client_origin`（最多 120 字符）。官网自动取 `window.location.host`，保留 productId 和 orderId。来源仅用于展示，不参与身份或工作区判断。也可只传 Idempotency-Key，同时传入时必须相同。失败后用同一键和内容重发。相同键不同内容返回 409。每客每分钟 30 次。POST /read 提交 last_read_sequence_id。
4. POST `/media/presign` 提交 `file_name`（1–255 字符）、`mime_type`、`size_bytes`，每分钟 15 次。按返回 headers 原样 PUT 文件到 putUrl，浏览器自动填写长度。POST `/media/:uploadId/complete`（空请求体或 `{}`），服务端 HEAD 核对大小及 MIME，视频再取前 128 字节检查容器头。保留旧版 POST `/uploads/prepare`、POST `/uploads/complete`（提交 `upload_id`）及 GET `/media/:uploadId`。
5. GET /stream 用 fetch ReadableStream 和 Bearer。Last-Event-ID 优先于 since_seq。补拉超过 100 条触发 resync.required。按消息 id 合并、处理 message.deleted 和 unread.updated。断线重连应同时刷新当前页和未读数，以同步断线期间的编辑、状态及撤回。每 25 秒发送注释心跳。
6. POST `/messages/:messageId/reaction` 提交 `{"action":"add","emoji":"❤️"}` 或 `{"action":"remove","emoji":"❤️"}`，每客每分钟 30 次。仅支持本人可见的 `live_chat` 消息，其他可见渠道返回 400 `REACTION_NOT_SUPPORTED`，不可见或已撤回返回 404。去除首尾空白后，表情必须为 1 至 32 个 Unicode 码点，不含空白或控制字符，`❤` 统一为 `❤️`。添加会替换客户当前表情，取消会移除客户当前表情，客服表情始终保留。

表情接口返回 `{ message: OmniChatMessage }`。发送响应、消息列表及 SSE `message.upserted` 中的消息均带 `reactions`，默认 `[]`。每项仅含 `emoji`、`actorRole`（`customer` 或 `support`）、`reactedAt`。按消息 ID 更新所有终端的显示，消息时间及序号不变。

**私有视频异步转码**

1. 先部署支持 `/chat-video/jobs` 的处理器，确认其聊天绑定指向本环境的 `LIVE_CHAT_R2_PRIVATE_BUCKET`，关闭公开访问。升级聊天服务时只在 `d4u_live_chat` 运行幂等迁移 `migrations/video-transcode.sql`。各实例配置一致，默认直投，联调通过后再开启转码。
2. 上传完成仍需 HEAD 和首 128 字节验真。开启后对不超过 20 MiB 的 MP4 额外读取首尾各最多 64 KiB。仅当确认 `moov` 在 `mdat` 前、视频为 `avc1` 且音频为 `mp4a` 或无音轨，直接发送原件。其余视频先返回 201，附件为 `mediaState: "pending"`，同一上传只排一个 `transcode_chat_video` 任务。
3. Worker 只向处理器 POST `{"source_r2_key":"live-chat-private/{owner}/{uuid}.mov"}` 等私桶键。每次请求重新生成 Unix 秒 `X-Timestamp`，`X-Signature` 为对时间戳、方法、路径、原始正文按 LF 拼接的 HMAC-SHA256 小写 hex。202 收单后每 2 秒 GET `/chat-video/jobs/{slot}/{job_id}`，空正文保留末尾 LF。429 等待 3 至 5 秒重排。仅接受同一客户和上传的 `live-chat-private/transcoded/{owner}/{uuid}.mp4`，大小不超过 CRM 上限 50 MiB。失败、超时或输出无效时以原件继续投递。
4. 成功或回退均在事务内更新仍有效的附件并排入 CRM 首投，提交后广播 `message.upserted`。客户端按消息 ID 合并，保持 `uploadId`，从 `pending` 变为 `ready` 时释放本地预览、清除同 ID 的播放地址缓存并重新请求 `/url`。回退后 MIME 和大小可能不变。断线重连刷新当前页。已转码的播放、CRM 投递和续签始终选择 MP4，即使之后关闭开关。
5. 最后一条引用撤回时停止后续轮询，拒绝签发 URL，保留原件与转码件供 CRM 审计。在途任务收到响应后再次核对撤回状态，禁止重新投递。已被 CRM 认领的消息按原撤回协议补发撤回事件。

**视频上传与播放**

- GET `/bootstrap?video=1` 返回完整 `uploads.mimeTypes`、`maxVideoBytes` 和 `maxVideos`。无参数时保留旧版图片配置。每条消息最多 5 张 JPEG、PNG、WebP、GIF（单张 10 MiB，PUT 300 秒），或 1 个 MP4、QuickTime、WebM（50 MiB，PUT 900 秒）。完成上传后在 `/messages` 提交 `upload_ids`。本地消息保持 `kind=media`，以 `attachments[].type=video` 识别视频。发往 CRM 时使用 `kind=video` 和 1800 秒私有链接。容器头校验不保证浏览器支持内部编码。
- 对自传或 `mediaState=ready` 的 CRM 视频，带 Bearer 请求 GET `/v1/chat/media/:uploadId/url`，返回 `{url,expires_at,mime_type,type}`。300 秒内将 url 直接用于 `<video controls playsinline preload="metadata">`，无需附加 JWT。到期后如需拖动或重播，重新签发并恢复播放位置。
- 私有对象由 R2 直接处理 Range。CRM 地址形如 `/chat-api/v1/chat/media/:uploadId/play?ticket=…`，由同源网关去掉 `/chat-api` 前缀转发至 `/v1/chat/media/:uploadId/play`，保留查询串和 Range，关闭代理缓冲、共享缓存及查询串日志。此路径仅凭票据访问，每次播放重新检查消息可见性。仅支持单段 Range，成功返回 200 或 206，非法范围返回 416。

引用回复时，POST /messages 可传 `replyToMessageId`，值为本人可见且未撤回的消息 `id`。引用无效返回 404，重用同一个幂等键时必须保持引用不变。发送响应、列表和 SSE 的 `message.upserted` 都返回 `replyTo`。摘要仅含 `id`、`channel`、`senderRole`、`senderDisplayName`、`kind`、`text`（最多 240 个字符）、`deleted`、`attachmentCount`。未引用、原消息不可见或尚未同步时为 null。原消息稍后同步可刷新列表解析。收到 `message.deleted` 时同步清空本地关联摘要的正文和附件数，服务端重新读取时返回 `deleted: true`、`text: null` 和 `attachmentCount: 0`。

JWT 的 `allow_crm_history` 缺省为 true 以兼容旧令牌。邮箱未核验或归属冲突时签发 false，限本人官网聊天与回复，跳过历史回填。CRM 上行的 `crm_id`、`cus_code`、`customer_profile.verified_email` 均为 null，按 `medusa_customer_id` 关联对话。先升级支持空邮箱的 CRM 和 chat-service，再启用新签发端。

JWT 可选字段 `login_email` 来自当前客户的规范化登录邮箱，旧令牌兼容。chat-service 启动时在独立聊天库幂等增加可空列 `chat_customer_bindings.login_email`，随新会话更新。开启 `CRM_LIVE_CHAT_SEND_CLIENT_SOURCE` 后，投递时将该值写入 `customer_profile.login_email`（最多 320 字符，可为 null）。仅供坐席展示，不能作为邮箱核验、身份匹配、客户合并或历史授权的依据。

官网通过 `GET /bootstrap?attribution=1` 协商，只有响应含 `attribution: true` 才在发消息时读取有效的第一方归因快照，优先使用末次触点，缺失时使用首次触点。支付页和短信同意页禁用。首次消息和后续消息均通过 `POST /messages` 发送，签发 JWT 不传归因。开关开启时，清洗后的归因随消息保存在现有 `context_json`，不回显给客户端，也不参与重试内容比较。Graphile 仍只传 `external`，投递前再次过滤 23 个允许字段并去掉 URL 参数和片段，空归因直接省略。CRM 上行将 `productId` 映射为 `product_id`，不发送 `orderId`。无需迁移或访问 Medusa 数据库。

## 客户编辑与撤回

先在独立库 `d4u_live_chat` 执行幂等迁移 `migrations/edit-recall.sql`，同步升级 API、Worker 和使用严格响应校验的客户端。确认 CRM 入站端点支持两种新事件后再开启客户操作。GET `/v1/chat/bootstrap` 返回 `editRecall`，包括 `enabled`、`editWindowSeconds`、`recallWindowSeconds`、`maxEditChars`（2000）。未收到配置时隐藏操作入口。

- 带客户 Bearer 调用 PATCH `/v1/chat/messages/:id`，提交 `{"text":"更新后的正文"}`。仅支持本人从本站或 App 发出的 Live Chat 纯文本，去掉首尾空白后长度为 1 至 2000。带附件、卡片或商品和订单上下文返回 400 `EDIT_NOT_SUPPORTED`。已撤回返回 409 `MESSAGE_RECALLED`。
- POST `/v1/chat/messages/:id/recall` 无需请求体，支持本人发送的文本、图片和视频。两个接口共用每客每分钟 30 次限额，以本地消息 `id` 定位，越权或非本地消息返回 404。数据库锁定后按 `created_at` 判定时间窗，超时返回 409 `WINDOW_EXPIRED`。成功均返回 `{message: OmniChatMessage}`。相同正文和重复撤回不会重复发事件。
- SSE `message.upserted` 更新正文、`isEdited`、`editedAt` 和引用预览。收到 `message.deleted`（`id`、`isDeleted: true`、`recalledAt`）后清除该消息及所有引用中的内容，忽略迟到的旧版本。列表仅为 Live Chat 保留撤回占位，正文 `text`、`context`、`replyTo` 为 null，附件、卡片、表情为空数组，外渠道删除仍隐藏。重连请刷新当前页。
- 首投认领前编辑合并至创建事件，撤回取消首投。认领后由 Graphile 以固定事件 ID 和单调版本串行补发 `customer.message.edited` 与 `customer.message.recalled`，复用入站 URL 和 HMAC。首投响应丢失且消息已撤回时，仅按外部消息 ID 补发撤回。最后一条引用撤回后立即禁止重新取址和复用，保留 R2 对象。此前签发的直链在到期前仍可能有效。

## 客户已读回执

带客户 Bearer 调用 `POST /v1/chat/read`。登录态、渠道与客户身份均由服务端验证。示例中的两个 ID 分别取自消息的 `sequenceId` 和 `id`。

```json
{
  "last_read_sequence_id": "18264",
  "seen_live_chat_message_id": "ad9a84fe-465f-46b8-963c-39f625be6481",
  "client_platform": "web"
}
```

- 游标用十进制字符串，兼容 `read_seq` 或 `up_to_sequence_id`，多字段值冲突返回 400。旧客户端仅提交游标时仍返回 `{lastReadSequenceId,unreadCount}`，不会向 CRM 发送回执。
- 只有客户在前台聊天窗口实际看见 Live Chat 坐席气泡时，才提交该气泡的本地 UUID。不要从全渠道最大序号、后台 SSE、通知或 Presence 推断已读。平台可选 `web`（默认）、`ios_app`、`android_app`。无效目标不影响合法本地游标。即使游标没有变化，也可单独补交已见目标和当前游标。
- 传入有效 UUID 或平台时，响应额外返回 `version`。为兼容旧版严格解析器，新客户端在 `/bootstrap?video=1&read_version=1` 和所有 `/stream` 请求（含站点流和聊天流）附加 `read_version=1`，分别在 bootstrap 和 `unread.updated` 中接收相同的客户级版本。按十进制大整数比较，丢弃旧快照，换账号时重置。重连后重取 bootstrap，版本号与 SSE Last-Event-ID 各自独立。
- 仅接受当前客户可见、未删除、非历史、带 CRM 或外部消息标识的 `live_chat / outbound / support` 消息，序号不得超过两条本地游标的较大值。入队和投递时均复核与 Presence 相同的身份资格。受限客户必须有本人发送且获 CRM 确认的消息，回执固定使用 `crm_id: null`。
- 仅在独立库 `d4u_live_chat` 执行幂等迁移 `migrations/read-receipts.sql`，添加 `chat_customer_bindings.unread_version` 与 `chat_read_receipts`。按客户和会话记录待发、已确认两条水位，只按本地序号严格推进，保存消息创建时间供投递复核。与本地游标在同一事务中按会话折叠 `deliver_read_receipt_to_crm`，独立队列串行发送最新水位。
- 测试环境显式设置 `https://crm.365d4u.com/api/integrations/live-chat/testing-inbox/read-receipt`，正式环境为 `https://crm.365d4u.com/api/integrations/live-chat/inbox/read-receipt`。投递 `customer.messages.read`，复用下文 HMAC 规则和稳定的 `lc_rr_` 事件 ID 作为 Idempotency-Key。200（含 ignored）仅确认本次发送的序号。除 429 外的 4xx 记录 `rejected_at`、告警并停止重试，更高水位可重新推进。超时、网络错误、429 和 5xx 由 Graphile 退避重试，达到尝试上限后仍未被更新取代的水位延迟 15 分钟再入队。

## 客户在线状态

1. 带客户 Bearer 请求 `GET /v1/chat/stream?surface=site&visibility=visible&client_platform=web`。可选值分别为 `site | chat`、`visible | hidden`、`web | ios_app | android_app`，示例即默认值。兼容 `view`，若同时提供则以 `surface` 为准。首帧 `event: ready` 的数据为 `{"type":"ready","connection_id":"<UUID>"}`，不带消息序号，先于回放。重连使用新 ID。
2. 打开或关闭抽屉、切换标签、App 进入前后台时保留 SSE，带同一客户的 Bearer 向 `POST /v1/chat/presence` 提交 `{"connection_id":"<UUID>","visibility":"hidden","surface":"chat","client_platform":"web"}`。平台可省略，沿用该连接原值。返回 `{"ok":true}`，非本人或已失效的 ID 返回 404，单客每分钟 120 次。页面销毁时可用 keepalive 请求附加 `"leaving":true`，随后关闭流。迟到的心跳不会恢复已移除的连接。
3. 每客最多 12 条连接，按前台聊天、前台浏览、后台聊天、后台浏览的顺序选取最高优先级，平级优先最近变更的连接。前台为 `online`，仅余后台为 `away`，后台心跳不推进 `last_active_at`。25 秒 SSE 心跳续租 70 秒，最后一个连接关闭或租约过期后保留原状态 20 秒，期间连接数为零。宽限结束转为 `offline`，场景为 null，保留最近平台和前台活跃时间。断网未被 TCP 立即感知时依靠租约兜底。
4. 内部服务请求 `GET /internal/presence/:medusaCustomerId`，仅允许可信服务访问。复用下文 HMAC 头，此接口签名正文为完整路径的 UTF-8 字节（例如 `/internal/presence/cus_123`，不含域名及查询串），防止跨客户复用签名。响应为 `{status,surface,client_platform,last_active_at,updated_at,active_connections}`，时间为 ISO 8601。Redis 离线快照保留 7 天，查无记录返回 offline、0 条连接，其余字段 null。Redis 故障返回 503，不应据此推断客户离线。

Redis 按工作区、账号与客户分片隔离，Lua 原子聚合及领取投递版本。每 2 秒检查 8 个分片的到期 ZSET，每片每轮最多 64 客。无需 Keyspace Notifications 或新增数据库迁移。各实例使用相同配置。

测试与生产分别显式配置 `https://crm.365d4u.com/api/integrations/live-chat/testing-inbox/presence`、`https://crm.365d4u.com/api/integrations/live-chat/inbox/presence`。只对可用 CRM 映射的授权客户，或已有本人发送、CRM 确认且未删除的非历史 Live Chat 消息的受限客户外发。后者固定传 `crm_id: null`。首次确认后补发当前在线或后台状态。没有资格的客户仅维护本地状态。

状态或场景变化时投递 `customer.presence.updated`，在线及后台每 120 秒续期，`ttl_seconds` 为 180，离线为 0。使用下文 HMAC 与事件 ID 幂等头，HTTP 200 含 ignored 均视为成功。每实例最多 4 个并发请求、256 名等待客户，排队期间同一客户只保留最新状态。3 秒超时，失败不立即重试，后续状态变化或续期会刷新，CRM 应按事件时间忽略乱序并按 TTL 过期。在线状态不写入 Graphile。

## CRM v1

官网和移动端共用渠道 `live_chat`，显示名为 Live Chat。升级时同步切换对应工作区的账号和上行 URL。启动或执行 `npm run migrate` 时，服务会在独立聊天库中更新旧消息渠道和 CHECK 约束，保留消息、会话和幂等标识。

[线协议](../../packages/contracts/src/live-chat-crm.ts) 使用 X-Chat-Timestamp 十位 Unix 秒和 X-Chat-Signature，值为 sha256= 加 HMAC-SHA256 小写十六进制。签名输入为时间戳、一个点及原始请求字节。CRM outbound 对账 GET 使用空正文，内部在线查询签名路径见上文。允许时差 300 秒。

- 同一事务写入 queued 消息和 Graphile 作业。投递 Idempotency-Key 等于 external_event_id 和 external_message_id。HTTP 202 校验 accepted、duplicate、disposition、eventId、traceId，兼容 200。HTTP 仅确认 sent，MQ 回流关联 CRM 消息并置 delivered。Flow 来源从不由 CRM 回调覆盖。
- 上线时先使用 `CRM_LIVE_CHAT_SEND_REACTIONS=false`。幂等迁移只在 `d4u_live_chat.chat_messages` 增加 `reactions_json` 和 `customer_reaction_at`。开启后，客户操作与 `deliver_reaction_to_crm` 作业同事务提交。每次操作生成独立的 `evt_react_` 事件 ID，重试沿用同一 Idempotency-Key 及签名规则。同一消息的操作时间至少递增 1 毫秒。目标至少带一个外部或 CRM 消息 ID，原消息排队时延迟重试。受限会话的 `crm_id`、`cus_code` 均为 null。
- MQ 和历史回补中的 `reactions` 只保留 `emoji`、`actor_role`、`reacted_at`。新消息缺省为空数组。已有消息仅在 MQ 版本更高且显式携带数组时替换，空数组清除，省略保留。下行更新不会触发上行作业。
- POST /internal/webhooks/crm/outbound 还需 Idempotency-Key 与正文一致。相同命令重复提交返回原 external_message_id，内容冲突返回 409。GET /internal/webhooks/crm/outbound/:idempotencyKey 用于超时对账。
- CRM 引用可带 `reply_to_external_message_id` 或 `reply_to_crm_message_id`。两者同时存在时须指向同一条消息。旧版未保存引用的回调，可用原幂等键、相同 JSON 内容和新时间戳重新签名投递。服务只补齐缺失的引用，返回原回执且不重复推送，客户端刷新列表后可见。仅靠历史哈希无法恢复引用。
- POST /internal/webhooks/crm/media-refresh 使用 upload_id 或 external_message_id 与可选零基 attachment_index，仅允许重签已关联有效消息的上传。成功返回 `{ok:true,url,expires_at}`，链接有效 1800 秒。客户上行图片与视频附件的 `r2_key` 与签名 URL 指向同一私桶对象（就绪时用转码件）。最后一条引用撤回后续签返回 404，CRM 审计使用已保存的键在同桶直签。
- 事件按路由名及 data / payload 解析，支持消息更新、删除、合并和身份重分配。低版本忽略，删除保留墓碑。Flow 合并使用独立映射直到新会话刷新。身份变更不转移其他 Medusa 客户的消息或图片。
