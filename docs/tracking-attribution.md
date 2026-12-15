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

`POST /store/tracking/events` 接受 `web` 和 `app`。`event_time` 可传带时区的 ISO 时间或 Unix 秒，允许过去 7 天至未来 5 分钟，省略时使用服务端当前时间。使用同一事件 ID 重试。返回 202 和 `{ event_id, queued }`，重复事件及未配置入队的交互返回 `queued=false`。默认入队 `lead`、`add_to_cart`、`begin_checkout`、`payment_card_viewed`。可以用 `ANALYTICS_STORE_OUTBOX_EVENTS` 逗号列表调整，另支持 `page_view`、`view_item`、`search`、`add_to_wishlist`。客户端不能指定成交金额、服务端事件名或保留 ID 前缀。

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

每分钟的 `d4u-tracking-outbox` 任务默认处理 25 条到期记录，优先处理服务端权威事件。并发消费使用两分钟租约，完成时校验租约并原子保存状态和 `d4u_tracking_delivery_log`。仅 `sent` 和 `skipped_dry_run` 记录 `dispatched_at`。标品和账单缺少客户电话时，投递前从订单账单地址读取电话。

按适配器及模式跳过已成功的目标。网络异常、429、5xx 和部分失败有界重试，默认最多重试 6 次。429 读取 `Retry-After`，每次退避最长 1 小时。平台明确不支持的退款记录 `not_supported_by_platform`，Outbox 记为已处理，停止自动重试。

| 模式 | 行为 |
| --- | --- |
| dry_run | 默认值。即使未启用且无密钥也记录脱敏预览，零外网投递 |
| test | 需要显式启用、API key、profile ID 和 test code。请求带 testCode |
| production | 需要显式启用、API key、profile ID、`NODE_ENV=production` 及命中主机白名单的 HTTPS 商城源。若设置了 `BUSINESS_ENVIRONMENT`，其值必须为 `production` |

配置项见 `apps/backend/.env.example`。关闭 `ANALYTICS_ZERNIO_ENABLED` 即可停止此适配器的外部投递。非 dry_run 模式下禁用全部适配器会留下待投递积压。切换模式时注意，待投递记录和手动重放均使用当时生效的配置。已完成 dry_run 的记录只会通过手动重放再次处理。

Zernio 适配器按本任务的 v2 协议发送单事件批次，退款使用原事件 ID 发 DELETE。金额在适配器内除以 100，时间换成 UTC Unix 秒。测试使用注入的模拟传输。公开的 [Zernio 文档索引](https://docs.zernio.com/llms.txt) 未找到该 v2 路径，尚未以商户凭据实测。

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
