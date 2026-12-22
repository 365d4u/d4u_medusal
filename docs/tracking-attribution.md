# 第一方归因与事件投递

Web 和 App 共用 `packages/contracts/src/tracking.ts`。后端通过 `npm run sync:shared` 同步契约。升级时运行 Medusa 标准迁移，新增表均归 `tracking` 模块管理。没有指向原生表的外键。

## Store 接入

沿用 Store publishable key。已登录用户提交自己的客户 ID 时须带客户凭证。请求体最大 32 KB。两个写入接口按 IP 共用每分钟 60 次的限额，超限返回 429 和 `Retry-After` 秒数。反向代理部署应通过 `CUSTOMER_AUTH_TRUSTED_PROXIES` 指定可信代理 IP。限流复用账户模块的 Redis 连接，Redis 不可用时回退到独立的进程内计数。

`POST /store/tracking/attribution` 接收扁平快照。以 `cart_id`、当前账户的 `customer_id` 或仅 `anonymous_id` 定位目标。购物车与客户目标不能同时指定。浏览器或 App 应生成不可预测的匿名 ID，并在同一会话复用。先以匿名 ID 采集，建立购物车后可带同一 ID 写入购物车。服务端校验销售渠道、购物车归属和完成状态。响应只含 `entity_type`、`entity_id` 和 `source_locked`。

```json
{
  "anonymous_id": "1564fe62-1ee1-4e81-82e9-32a390f03341",
  "first_touch": {
    "utm_source": "social",
    "ad_id": "ad_123",
    "landing_page": "/rings",
    "captured_at": "2026-12-15T08:00:00Z"
  }
}
```

`d4u_attribution_record` 每个实体一行。首次触达与 CRM 联系人锁定后保持不变。普通会话与购物车允许推进末次触达，建议每次携带带时区的 ISO 时间。新触达缺少 `fbp`、`fbc`、`fbclid`、`gclid` 或 `ttclid` 时，各标识列沿用已有值。URL 去除查询串和片段，可保留社媒 `/@handle`，拒绝带邮箱或私密支付路径的地址。

Store 不接受 CRM 联系人或订单目标。员工建草稿和支付卡可提供 `attribution` 及 `crm_contact_id`。未锁定且缺少触达记录的定制单，在建单、发卡或收款时可继承客户的首末触达，保留订单指定的 CRM 联系人。支付卡按所含定制单保留独立来源，付款时用卡片内部 ID 关联，代付人不能改写原来源。

### 首次注册

先用 `POST /store/tracking/attribution` 保存匿名会话。再向 `POST /store/account/auth/otp/verify` 或 `POST /store/account/auth/google` 的请求体传入同一 `anonymous_id`。该字段可选，按 `trackingId` 清洗，缺失或格式不合法时静默忽略。

首次建号并签发会话后，后台先检查匿名会话的归属，再投影 `cust_reg_<customer_id>`。同一条数据库语句只允许未绑定或已属于该客户的会话被认领，并只在客户没有归因记录时复制首末触、访客 ID 和保留的广告标识（含 `utm_*`、`ad_id`、`fbclid`、`gclid`、`fbp`、`fbc`）。已有客户记录无论是否 `source_locked` 均保留。后续登录不会重发注册事件。共享设备切换用户时应更换匿名 ID，其他客户已绑定的会话不能作为继承来源。继承失败仅记录脱敏告警，仍尝试按客户当前归因入队，不影响登录或注册。

### 浏览事件

`POST /store/tracking/events` 接受 `web` 和 `app`。`event_time` 可传带时区的 ISO 时间或 Unix 秒，允许过去 7 天至未来 5 分钟，省略时使用服务端当前时间。使用同一事件 ID 重试。返回 202 和 `{ event_id, queued }`，重复事件及未配置入队的交互返回 `queued=false`。默认入队 `contact`、`open_contact_widget`、`lead`、`add_to_cart`、`begin_checkout`、`add_payment_info`、`payment_card_viewed`。可以用 `ANALYTICS_STORE_OUTBOX_EVENTS` 逗号列表调整，另支持 `page_view`、`view_item`、`search`、`add_to_wishlist`。客户端不能指定成交金额、服务端事件名或保留 ID 前缀。

`open_contact_widget` 仅限 Web，`metadata` 只允许 `placement=floating_contact_widget` 和 `action`。浮窗从关闭到打开时发送 `widget_open`，浮窗内点击 More contact options 时发送 `more_options`。每次操作单独生成 ID，Pixel 的 `trackCustom` 和 Zernio 使用同名 `OpenContactWidget` 和同一 ID。GA4 只由浏览器上报 `open_contact_widget`。各渠道点击沿用 `Contact`。预览订单页不采集事件。

发布前检查 `ANALYTICS_STORE_OUTBOX_EVENTS`。显式列表会覆盖默认值，需保留原有条目并加入 `open_contact_widget`。确认 Zernio 向对应 Pixel 原样转发 `OpenContactWidget`、事件 ID 和两项 `platformData`，避免另行转发到 GA4。生产环境不带测试码。

上报 `payment_card_viewed` 时，定制卡只传公开 `card_no`，优先使用 `metadata.payment_card_no`，也兼容旧客户端的 `metadata.payment_card_id`。服务端按公开卡号只读查询。命中后，浏览事件和同卡每笔 `custom_payment_received` 均以 `metadata.payment_card_id` 保存内部 ID，以 `metadata.payment_card_no` 保存公开卡号。未命中或查询异常时保留原始已校验字段。合法请求的 202 响应不包含查询结果或内部 ID，`queued` 只表示本次是否新入队。不得传入 `card_token`、`access_token` 或私密支付链接。人工账单浏览与 `purchase` 统一使用原生 `order.id` 作为 `metadata.payment_card_id`，实收事件同时保留 `metadata.order_id`。

```json
{
  "event_id": "app_6e448506-9c48-40c6-9553-304098c10c40",
  "event_name": "add_to_cart",
  "source": "app",
  "items": [{"item_id": "variant_123", "quantity": 1}],
  "attribution": {"anonymous_id": "1564fe62-1ee1-4e81-82e9-32a390f03341"}
}
```

## 后端权威事件

| 信号 | 事件 | 唯一键 |
| --- | --- | --- |
| 标品付款完成 | purchase | std_pay_ + payment.id |
| 单笔账单付款完成 | purchase | inv_pay_ + payment.id |
| 定制实收分摊 | custom_payment_received | cst_pay_ + tranche.id |
| OTP 或 Google 首次建立账户并签发会话 | complete_registration | cust_reg_ + customer.id |
| 成功退款 | order_refunded | ref_ + refund.id |

标品与账单使用原生支付完成时间和实际 capture 合计。定制首付、补款、尾款均按该笔到账的分值上报。合并支付卡按各定制单的入账分摊生成事件。退款在 `metadata.original_event_id` 关联原入账。未分配且未转化的异常款不构造购买事件。

`d4u_tracking_outbox_event.event_id` 全局唯一。主交易提交后独立写入，投影写入失败仅告警。进程在提交后、入队前退出可能漏记，自动投递重试仅覆盖已入队事件。任何平台调用都在分发阶段进行。邮箱和电话投递前通过公开查询服务读取，日志预览中的用户字段均做 SHA-256 哈希。

## 分发与验收

每分钟的 `d4u-tracking-outbox` 任务默认处理 25 条到期记录，优先处理服务端权威事件。并发消费使用两分钟租约，完成时校验租约并原子保存状态和 `d4u_tracking_delivery_log`。仅 `sent` 和 `skipped_dry_run` 记录 `dispatched_at`。标品缺少客户电话时，从订单账单地址读取。手机号按国际前缀或已知地区与号码长度规范化。标品购物车无广告来源时仍保存可用的请求 IP 和浏览器信息，首次注册优先采用 OTP 或 Google 请求的上下文。入口代理须覆盖转发头。仅在可信代理覆盖 Cloudflare 请求头时启用 `TRUST_CF_CONNECTING_IP=true`。

付款卡与发票首次提交时，仅在冻结联系人 `contact_json.payer_client` 内保存可用的付款人 IP 和浏览器信息。重试不覆盖或补写旧记录。Meta 投递时先核验入账与付款会话，再读取该会话的付款信息。缺失时不使用订单所属客户的设备或回调请求补齐。

按适配器及模式跳过已成功的目标。网络异常、部分失败以及 HTTP 408、409（`idempotency_conflict`）、429 和 5xx 默认最多重试 6 次。可重试的 HTTP 错误遵循 `Retry-After`，每次退避最长 1 小时。422（`idempotency_key_reused`）停止自动重试。

| 模式 | 行为 |
| --- | --- |
| dry_run | 默认值。即使未启用且无密钥也记录脱敏预览，零外网投递 |
| test | 需要显式启用、API key、profile ID 和 test code。请求带 testCode |
| production | 需要显式启用、API key、profile ID、`NODE_ENV=production` 及命中主机白名单的 HTTPS 商城源。若设置了 `BUSINESS_ENVIRONMENT`，其值必须为 `production` |

配置项见 `apps/backend/.env.example`。关闭 `ANALYTICS_ZERNIO_ENABLED` 即可停止此适配器的外部投递。非 dry_run 模式下禁用全部适配器会留下待投递积压。切换模式时注意，待投递记录和手动重放均使用当时生效的配置。已完成 dry_run 的记录只会通过手动重放再次处理。

### Zernio API v2

默认基址为 `https://api.zernio.com`。若已显式配置旧基址，请更新或清空 `ANALYTICS_ZERNIO_API_BASE_URL`。覆盖值必须使用 HTTPS。投递使用事件 ID 作为 `Idempotency-Key`。本地测试使用模拟传输。

[创建事件](https://docs.zernio.com/v2/tracking/create-tracking-events.md)使用 `POST /v2/tracking/events`。每批发送 `profileId` 和单条 `events`，仅测试模式发送 `testCode`。留空 `ANALYTICS_ZERNIO_DESTINATION_IDS` 时省略 `destinations`，由 Profile 的 Forwarding Rules 路由。指定目标时可用逗号分隔的 `acct:101,other:202` 或 JSON 数组 `[{"accountId":"acct","destinationId":"101"}]`。旧版单独的目标 ID 会触发配置错误并阻止投递。

事件使用 Unix 秒。金额 `value` 和商品单价 `items[].price` 从分除以 100 换算。币种、商品和活动名分别放在事件的 `currency`、`items` 和 `campaign.name`。App 的 `actionSource` 为 `app`，其余为 `web`。公开 HTTPS 落地页可作为 `sourceUrl`，站内路径需配置 HTTPS 的 `ANALYTICS_STOREFRONT_ORIGIN`。点击标识放在 `user.clickIds`，缺少 `fbc` 时使用原始点击的毫秒时间戳与保留大小写的 `fbclid` 合成。旧版购物车归因也支持最长 512 字符的 `fbclid`。预览逐项哈希用户及点击标识，隐藏测试码。

202 且 `queuedDestinations` 大于零时，`sent` 表示 Zernio 已接受排队，最终送达情况需到平台查看。若排队数和目标数均为零且返回 `no_destination`，日志在 `response_summary_json.warnings` 记录告警，事件标记为 `failed` 并停止自动重试。请检查 Profile 的转发规则或指定目标。

[退款撤回](https://docs.zernio.com/v2/tracking/delete-tracking-event.md)使用 `DELETE /v2/tracking/events/{原事件 ID}?profileId={Profile ID}`，不带请求体。任一目标返回 `failed` 时按 `partial_failed` 重试。目标全部返回 `not_supported`、原事件不存在（404）或平台返回 422 `not_supported` 时，投递日志记录 `not_supported_by_platform`，Outbox 记为已处理，停止重试。

## Admin API

沿用 `/admin/*` 的 IAM 和员工权限校验。分配 `tracking` 页面权限可读，手动投递与重放只开放给超级管理员。以下路径均相对于 `/admin/tracking`。

| 方法 | 路径 | 结果与参数 |
| --- | --- | --- |
| GET | /overview | 模式、启用适配器、状态计数、测试码配置布尔值及提示。24 小时成功率按真实投递尝试计算，无有效尝试返回 null |
| GET | /events | status、event_name、order_type、q。q 匹配 event_id 或 entity_id 子串 |
| GET | /events/:id | 以 Outbox 主键查询事件与脱敏投递日志 |
| GET | /attributions | entity_type、entity_id、ad_id、utm_source。广告和来源匹配首触或末触 |
| POST | /events/:id/replay | 重放 failed、partial_failed、skipped_dry_run，沿用原 event_id。不符合条件或处于 429 退避期返回 409 |
| POST | /dispatch | 可传 limit，返回 processed 计数 |

列表默认 limit 25、offset 0，单次最多 100 条。预检时先查看 overview，再提交一个允许入队的 Store 事件，手动 dispatch 后查看详情中的脱敏请求与 skipped_dry_run 状态。
