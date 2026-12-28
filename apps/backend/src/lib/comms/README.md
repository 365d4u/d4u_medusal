# 通讯中心 · Item 899 与 Item 912 对接

共享 Zod 契约和 TypeScript 类型从 `@d4u/contracts` 导入，源文件为 `packages/contracts/src/comms.ts`。管理接口前缀为 `/admin/comms`。GET 允许 `email-log` 或 `email-manage`。POST、PUT、DELETE 要求 `email-manage`，包括预览、测试和重发。响应禁止缓存。

## 接口

| 方法和路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET /overview | 无 | `CommsOverview`。含 `smtp_configured`、两个配置对象、`stats_7d` 按 channel 和 status 分组计数、`suppression_count` |
| GET /channels | 无 | `CommsChannels`，含 `sms_channel`、`internal_recipients` |
| PUT /channels/sms_channel | `SmsChannelWrite` | `SmsChannelRead` |
| PUT /channels/internal_recipients | `InternalRecipientsWrite` | `InternalRecipientsRead` |
| GET /templates | 无 | `{templates: CommsTemplate[]}` |
| GET /templates/:channel/:key | 无 | `CommsTemplate` |
| PUT /templates/:channel/:key | `CommsTemplateWrite` | `CommsTemplate` |
| POST /templates/:channel/:key/reset | `{version}` | 重置后的有效模板，保留递增版本 |
| POST /templates/:channel/:key/preview | `{draft?, variables?}` | `CommsPreviewResult`，邮件返回 subject、html、text，短信返回 text 和 analysis |
| POST /test-send | `{channel, template_key, recipient, variables?, dry_run?, provider_override?}` | `CommsSendResult`，含 id、status、error_code。默认 dry_run 为 true。短信入队后用日志查询最终状态 |
| GET /logs | `CommsLogQuery` | `{logs, count, limit, offset}`，收件人仅返回 recipient_masked |
| POST /logs/:id/retry | 路径内 UUID，无需正文 | `CommsSendResult`。仅在 can_retry 时展示 |
| GET /sms-suppressions | `{q?, limit?, offset?}` | `{suppressions, count, limit, offset}` |
| POST /sms-suppressions | `{phone_e164, note?}` | `SmsSuppression`，只能人工封禁 |
| DELETE /sms-suppressions/:phone | URL 编码的 E.164 号码 | `{phone_e164}`。仅可移除 admin_block |

- 分页默认 limit 25、offset 0，limit 最大 100。日志可筛选 channel、status、template_key、order_no、is_test（字符串 true 或 false）、from、to（UTC ISO 时间，左闭右开）。q 支持日志 UUID、订单号、收件人、掩码、通道消息 ID。
- 写入时仅提交写契约字段，初始 version 为 0。409 version_conflict 时刷新。400 invalid_input 含字段路径，401/403 为身份或权限错误，409 unsafe_retry、carrier_opt_out_protected、admin_block_required 表示操作受保护，503 encryption_key_unavailable 表示密钥不可用。
- 模板写入字段为 version、enabled、subject、body_html、body_text、use_brand_layout。短信 subject 和 body_html 传 null，use_brand_layout 传 false。预览 draft 允许部分字段，测试使用已保存模板。variables 为白名单内的字符串键值，SUBJECT、TEXT、CONTENT 由服务端原始业务模板提供。仅 CONTENT 可嵌入可信 HTML。预览页面建议使用隔离的 sandbox iframe。
- 内部通知配置含 version 与 payment_internal、invoice_copy、payment_hold、klarna_alert 四个对象，每个对象含 production 和 test。邮箱可用数组或逗号分隔，空列表继承既有环境默认。测试默认 zsc@365d4u.top，生产账单副本默认 salted_fish@foxmail.com，其余默认 salted_fish@qq.com。
- 短信配置为完整 PUT。api_key、webhook_secret 省略时保留，null 清除，禁止回填遮罩。Telnyx 凭据仅返回 has_api_key、api_key_masked、has_webhook_secret。SMTP 状态反映环境配置是否齐备。密钥使用 tracking AES-256-GCM 信封和独立 AAD，API 与 Worker 共用稳定的 TRACKING_CONFIG_ENCRYPTION_KEY 或 STAFF_IAM_SESSION_SECRET 回退。
- 旧邮件模板的读取顺序为通讯中心覆盖、settings:email-templates、原业务渲染器。重置清除通讯中心覆盖。原有四种出站模板保留入队快照，投递时重新检查启停和内部收件人。其他邮件在投递时套用模板。可选读取超时或表尚未迁移时保留原链路。日志独立写入，禁止持久化正文、验证码、验证链接或原始 SMTP 异常。

## 短信运行方式

先应用 `src/modules/legacy-content/migrations/Migration20261228141500.ts`（随 `npx medusa db:migrate` 自动发现，全表幂等）和现有 Graphile Worker 迁移，再启动 Worker。启动时检测通讯中心日志表并注册 `comms.send_sms`。运行时按任务读取模式、模板和密钥。默认通道 disabled，四个短信模板均关闭。启用测试时将通道设为 dry_run 并开启对应模板。业务接入点为 `sms/service.ts` 的 `enqueueSms`，要求稳定的 idempotency_key。此阶段不自动触发物流短信。

测试环境强制 dry_run，仅 COMMS_TEST_SMS_ALLOWLIST 中逗号分隔的 E.164 号码可显式实发。默认限制 +1 十位本地号码。每个号码 60 秒最多一次发送。嵌入电话、超过 10 段、未备案域名均拦截，发货模板只允许官网域名内的 TRACKING_URL。Telnyx 的 campaign_id 用于后台记录，实际发送通过号码或 messaging_profile_id 关联。webhook_secret 填写 Telnyx 的 Base64 Ed25519 验签公钥。开启 webhook_enabled 后将回调指向 `POST /webhooks/comms/telnyx`，验签窗口为五分钟。STOP 等关键词只写退订，HELP 只识别。

Graphile 对可重试错误执行退避，上限五次。合规拒绝和退订直接进入终态。仅可手动重发版本匹配、无外部变量且明确失败的静态短信或测试邮件。认证邮件、真实支付业务邮件和不确定投递均不可从日志重发，原业务保留既有账本校验和重试机制。

## Item 912 · CRM 双通道与直连 Zernio

沿用 Phase 1 数据表。管理端通过 `SmsChannelWrite` 提交当前 version 和非敏感配置，按 `SmsChannelRead` 展示结果。旧表单省略的下列新增配置会保留。

- `provider_mode: "crm_gateway"` 通过 CRM 发送。填写 HTTPS `crm_api_base_url`，不带 `/open-api/v1/sms/messages`。配置 `crm_token_url` 时使用 OAuth2 client_credentials，需要 `crm_client_id` 与 `crm_client_secret`。令牌在到期前 60 秒刷新。留空 token URL 时使用 `crm_bearer_token`。
- `routing_policy` 对应 `SmsRoutingPolicySchema`。默认 `default_provider: "telnyx"`，可选 `default_channel_account_id`。默认不回退。指定 `fallback_provider` 和可选 `fallback_channel_account_id` 可在 429、5xx、网络异常或 409 SEND_TARGET_AMBIGUOUS 后切换一次。两条路由都经 CRM，主通道键为 `medusa_comms:<log UUID>`，回退追加 `:fb1`。同一 provider 不重复尝试。退订和合规拒绝不回退。
- `template_overrides[template_key]` 必填 `provider`，可选 `channel_account_id`、`fallback_provider`、`fallback_channel_account_id`。省略回退 provider 继承全局设置，显式 null 取消回退。账号 ID 只用于对应通道。
- `provider_mode: "zernio"` 直连 Zernio，使用 `zernio_api_base_url`（默认 https://api.zernio.com）、`zernio_account_id` 与 `zernio_api_key`。直连模式不走 CRM 路由。
- 新密钥 `crm_client_secret`、`crm_bearer_token`、`crm_webhook_secret`、`zernio_api_key` 均只写。省略或空字符串保留，显式 null 清除。读取时每项仅返回 `has_<字段名>` 和 `<字段名>_masked`（无值为 null，有值为 •••• 加末四位）。
- `CommsTestSend` 仅短信允许 `provider_override` 取 `telnyx` 或 `zernio`。指定后只测该通道，CRM 模式仍走网关。沿用 disabled、dry_run、测试白名单和频控。测试同一号码的两条通道需间隔 60 秒。CRM 接受请求时日志为 sent，状态回调更新最终结果。

CRM 使用独立的 `POST /webhooks/comms/crm-status`，配置 `crm_webhook_secret` 后按 `CrmSmsStatusWebhookSchema` 接收 sms.status、sms.opt_out 和 sms.opt_in。签名为 `X-D4U-Signature: sha256=<hex>`，对 `X-D4U-Timestamp` Unix 秒、点号与原始请求字节按顺序计算 HMAC-SHA256。时间窗 ±300 秒。CRM 验签独立于 Telnyx 的 webhook_enabled。回调在日志 meta_json 记录路由和事件信息。为防止 START 后旧 STOP 重放，在现有配置表按号码摘要保留独立的私有事件时间和 ID，管理接口不返回这些记录。人工封禁始终保留。

## 本地验证

- 在 packages/contracts 运行 npm test、npm run typecheck、npm run build。
- 在 apps/backend 运行 npm run sync:shared:check、npm run typecheck、npm run check:test-types、npm run build。干净工作区先用测试环境及占位 R2 配置执行 build 生成 Medusa 类型。
- 使用 `npm run test:comms-pg` 创建和清理隔离的 PG17 集群，需 PATH 中存在 PG17 的 initdb 与 pg_ctl。测试使用真实数据库、Graphile Worker、本地签名、模拟 HTTP 和 SMTP。接口测试直接调用管理处理函数。
- 使用 `node --require ts-node/register --test tests/comms*.test.ts` 运行渲染、权限、计费和适配器相关单测。

参考 [Telnyx Messaging v2](https://developers.telnyx.com/docs/messaging/messages/send-message) 与 [Telnyx 签名请求头](https://developers.telnyx.com/api-reference/callbacks/call-conversation-messages-added)。
