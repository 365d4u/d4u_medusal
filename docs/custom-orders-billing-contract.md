# 365D4U 非标定制订单与聚合收款架构与 API 契约规范（Phase 1.5）

跨标品、定制和过渡人工账单的正式订单读取遵循[订单中心 v1](order-center.md)。下文实体 SKU 限制适用于定制流程。过渡账单仍走独立的原生 Invoice 流程。

> **包位置**：[`packages/contracts/`](../packages/contracts/) · [`packages/customization-core/`](../packages/customization-core/)
> **Medusa 升级安全红线**：`packages/contracts/` 与 `packages/customization-core/` **严格 0 依赖 `@medusajs/*`**，全部金额采用 **精确整数美分（integer cents）** 与 **整数万分比（basis points，`10000 = 100.00%`）** 运算，彻底杜绝浮点误差。

---

## 一、核心架构原则

半定制已废案。全站采用标准成品与非标定制二元架构。标准成品沿用原生购物车，本期非标定制聚焦客服发起 Draft + 聚合收款卡片。C 端定制自助下单留待后续专项设计。单笔订单的商品金额须为正，含运费总额上限为 `100,000,000` 美分（USD 1,000,000）。

1. **Medusa 框架解耦**：所有类型定义、运行时校验器、错误码、水位线计算、门控放行、改价修订、取消退款、聚合卡片拆账均沉淀在纯 TypeScript 包中，后续 Medusa 版本升级仅需维护薄适配层。
2. **iOS App Store Guideline 3.1.3(e) 实体珠宝合规防线**：
   - 严禁创建“无实体商品的纯设计费/裸账单”或虚拟商品收款项。
   - 任何可计费定制单或合并付款卡明细都必须通过 `assertPhysicalJewelryAnchor(...)` 强校验，绑定具备 `requires_shipping: true`、`is_billable_digital_good: false` 的真实实体珠宝 SKU。
   - 客服尚未确定具体参考款时，默认自动挂靠通用实体占位 SKU：`CUSTOM-JEWELRY-GENERIC`（`product_classification: 'physical_custom_jewelry'`）。
3. **废弃“支付分阶归属”，统一为“订单总收款进度池 vs 阶段放行水位线”**：
   - 客户可按任意金额、任意次数、任意渠道（全款 / 零散部分付 / BNPL 分期）向订单付款；所有已捕获实付流水累加进唯一的 `total_paid_cents` 进度池。
   - 履约固定 4 个阶段，系统只校验**跨入下一阶段**的放行门控（前置交付物确认 + 累计实付达到目标阶段水位线）。
4. **方案 B：1 件 1 独立定制单，付款可合并**：
   - 每件非标定制珠宝独立建单、独立走设计/生产/QC/发货生命周期；
   - 付款侧可通过结构化「聚合收款卡片（Combined Payment Card）」自由混勾同一客户名下的新 Draft 与老单待付项一次刷卡，后端按明细自动拆账入对应订单。

---

## 二、非标定制订单全生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> draft : 客服发起 Draft\n(预估价 + 通用实体SKU)
    draft --> paid_pending_onboarding : 首笔任意有效付款捕获\n(自动转正进跟单池)
    draft --> in_concept_design : 首付即达Stage 1水位线\n(直接进入平面概念)
    draft --> cancelled : 未付款取消

    paid_pending_onboarding --> in_concept_design : 累计实付 >= Stage 1水位线\n或 主管特批(含原因留痕)
    paid_pending_onboarding --> cancelled : 取消并按已开工阶段核算退款

    in_concept_design --> in_3d_design : Stage 1交付物确认通过\nAND (累计实付 >= Stage 2水位线 OR 主管特批)
    in_concept_design --> cancelled : 取消(参考消耗=Stage 1水位线)

    in_3d_design --> in_production : Stage 2(3D)交付物确认通过\nAND (累计实付 >= Stage 3水位线 OR 主管特批)
    in_3d_design --> cancelled : 取消(参考消耗=Stage 2水位线)

    in_production --> ready_to_ship : Stage 3成品QC确认通过\nAND (100%含运费全清 OR 超管特权发货特批)
    in_production --> cancelled : 取消(参考消耗=Stage 3水位线)

    ready_to_ship --> shipped : 物流发运出库
    ready_to_ship --> cancelled : 发货前取消(需财务审批)

    shipped --> completed : 客户签收完成
    completed --> [*]
    cancelled --> [*]
```

---

## 三、可配置阶段放行水位线策略（Milestone Threshold Policy）

### 3.1 四大履约阶段定义

| Stage | 代码 (`FulfillmentStageCode`) | 中文名称 | 前置交付物确认要求 | 放行水位线基数 |
|---:|---|---|---|---|
| 1 | `CONCEPT_DESIGN` | 平面概念设计 | 无 | `product_total_cents` |
| 2 | `DESIGN_3D` | 3D 设计 | 需 Stage 1 平面概念确认 | `product_total_cents`（不含运费） |
| 3 | `PRODUCTION` | 工厂生产与成品 QC | 需 Stage 2 3D 设计确认 | `product_total_cents`（不含运费） |
| 4 | `FINAL_SHIPMENT` | 成品发货交付 | 需 Stage 3 成品 QC 确认 | `product_total_cents + shipping_fee_cents`（100% 含运费全清） |

> **关键约束**：所有比例百分比（Stage 2 `20%`、Stage 3 `50%`）严格仅以**定制商品总价 `product_total_cents`**为基数（不含运费），且受 `min(product_total_cents, ...)` 低客单封顶保护，确保水位线单调非递减（`0 <= S1 <= S2 <= S3 <= S4`）且永不超过最终应付总额。

### 3.2 内置策略模板对比与算例表

- **口径 B（默认：`policy_b_default`，`mode: 'deposit_plus_ratio'`）**：
  - Stage 1：`min(product_total, fixed_deposit)`（默认 `$100`）
  - Stage 2：`min(product_total, fixed_deposit + round(product_total * 20%))`
  - Stage 3：`min(product_total, fixed_deposit + round(product_total * 50%))`
  - Stage 4：`product_total + shipping_fee`
- **口径 A（可选：`policy_a_cumulative`，`mode: 'cumulative_ratio'`）**：
  - Stage 1：`min(product_total, fixed_deposit)`（默认 `$100`）
  - Stage 2：`min(product_total, max(Stage 1, round(product_total * 20%)))`
  - Stage 3：`min(product_total, max(Stage 2, round(product_total * 50%)))`
  - Stage 4：`product_total + shipping_fee`
- 客服发起的 `crm_draft` 可在有 `created_by_staff_id` 时选择模板或提供订单级 `custom_stage_thresholds_cents`。服务端根据入口和认证身份设置渠道与员工 ID。内置策略 ID 对应固定模板内容。订单级覆盖单独存储，计算时校验单调性与总价上限。

| 场景（商品总价 + 运费） | 策略模板 | Stage 1 平面概念 | Stage 2 3D 设计 | Stage 3 工厂生产 | Stage 4 正式发货 |
|---|---|---:|---:|---:|---:|
| `$1,500 + $35` | **口径 B（默认）** | `$100.00` | `$400.00` | `$850.00` | `$1,535.00` |
| `$1,500 + $35` | 口径 A（累计占比） | `$100.00` | `$300.00` | `$750.00` | `$1,535.00` |
| `$2,000 + $35`（涨价后） | **口径 B（默认）** | `$100.00` | `$500.00` | `$1,100.00` | `$2,035.00` |
| `$180 + $0`（低客单封顶） | **口径 B（默认）** | `$100.00` | `$136.00` | `$180.00` | `$180.00` |
| `$80 + $20`（超低客单封顶） | **口径 B（默认）** | `$80.00` | `$80.00` | `$80.00` | `$100.00` |

---

## 四、改价不倒扣、主管特批放行与取消退款规则

进度按每笔净实收累计。`captured` 贡献 `amount_cents - refunded_cents`，`refunded` 贡献零，其余状态贡献零。分笔退款额须在零与该笔实收之间。兼容调用方提供订单级 `refunded_cents` 时，该金额是包含所有全退与部分退款的累计总额，从历史实收总额中仅扣一次，且必须介于已知分笔退款之和与历史实收之间。

### 4.1 改价修订铁律（`applyQuoteRevision`）
1. 仅允许对未发货/未完成/未取消订单修订报价，必须记录 `revised_by_staff_id` 与 `revision_reason`。服务端提供当前非负整数 `current_revision_no`，下一修订号加一。可传 `new_custom_stage_thresholds_cents` 更新指定阶段覆盖值，原有 Stage 4 覆盖随新总价更新。保存报价时同时保存修订结果中的有效覆盖值。
2. 修订后按新总价重算 4 阶段水位线与 `remaining_balance_cents`，**绝不倒扣、绝不回退、绝不锁死已经放行开工的当前阶段（`current_unlocked_stage`）**。
3. **典型算例**：`$1,500` 订单已实付 `$400` 正在做 Stage 2（3D），因主石升级涨价至 `$2,000`（`+$35` 运费）：
   - 3D 新水位线变为 `$500`，实付比例降至 `19.66%`（`1966 bps`），但 Stage 2 保持 `is_already_unlocked: true` 且 `blocking_reasons: []`（仅标记信息字段 `is_underfunded_after_repricing: true`）；
   - 下一阶段 Stage 3（工厂生产）新水位线变为 `$1,100`，系统精确提示还差 `$700.00`。

### 4.2 主管特批放行与 Stage 4 发货硬锁（`evaluateStageRelease`）
- **常规门控**：跨入 `next_stage` 需同时满足前置阶段交付物已通过审阅（`customer` 自助确认，或 `staff_proxy` 客服代确认并强制校验 `acted_by_staff_id` + `evidence_note` / `crm_message_ref`）以及 `total_paid_cents >= unlock_threshold_cents`。
- **Stage 1–3 主管特批**：当存在差额（如距进生产差 `$50`）时默认拦截返回 `STAGE_GATE_NOT_MET`（HTTP `409`）；主管提交 `ApproveStageOverrideRequest`（必填 `approved_by_staff_id` 与 `override_reason`）后可放行并生成不可篡改审计对象 `StageOverrideAuditDTO`。
- **Stage 4 正式发货默认锁死**：当 `total_paid_cents < product_total_cents + shipping_fee_cents`（哪怕只差 `$35` 运费），**常规主管特批一律拒绝并返回 `FINAL_SHIPMENT_OVERRIDE_LOCKED`（HTTP `403`）**；仅当服务端根据认证身份注入 `actor.is_superadmin === true`、请求有特批意向且 `superadmin_approval_ref` 非空时放行。放行使用进度快照中的订单 ID 与策略。策略明确关闭发货硬锁时，主管特批记为 `supervisor_override`。

### 4.3 中途取消与退款参考核算（`calculateCancellationRefund`）
- 消耗基准按**当前已放行开工的最高阶段（`highest_started_stage_no`）对应的放行水位线**计算：
  - `reference_consumed_cents = min(total_paid_cents, highest_started_stage_threshold_cents)`
  - `reference_refundable_cents = total_paid_cents - reference_consumed_cents`
- **算例**：`$1,500` 订单已实付 `$500`，仅开工 Stage 1 平面概念（水位线 `$100`）尚未进 3D 时取消 → 消耗参考 `$100.00`，可退参考 `$400.00`。
- 财务/主管可在 `[0, total_paid_cents]` 闭区间内覆盖最终实退金额 `approved_refund_cents`。显式覆盖需要员工发起取消、审批人 `refund_approved_by_staff_id` 及说明 `refund_decision_note`。超出区间报错 `INVALID_REFUND_AMOUNT`。

---

## 五、结构化聚合收款卡片（`CombinedPaymentCard`，方案 B）

- 允许客服将同一客户名下的 `new_draft_deposit`（新草稿首付）、`active_order_installment`（进行中老单分批款）、`active_order_balance`（老单尾款）自由组合为一张卡片。
- 客服开卡时按单确定 `suggested_amount_cents`。各项金额发卡后锁定。传入 `allow_amount_edit: true` 会返回 HTTP 400 和 `COMBINED_CARD_ITEM_INVALID`，省略或传入 `false` 均保存为 `false`。
- 客户支付前可取消勾选 `allow_customer_deselect: true` 的明细项，至少保留一项。创建支付意图与结算时只传 `selected_order_ids` 指定选择，省略时全选。非空 `amount_overrides_cents` 会返回 HTTP 400 和 `COMBINED_CARD_ITEM_INVALID`，旧客户端的空对象仍可接受。后端按选中项锁定金额拆账，每笔生成幂等键 `${batch_idempotency_key}:${custom_order_id}`。
- **并发防重付（HTTP `409` `COMBINED_PAYMENT_CONFLICT`）**：执行前实时校验所有选中订单，若任一订单已付清（`ORDER_ALREADY_PAID_IN_FULL`）、草稿已转正（`ORDER_ALREADY_PROMOTED`）、已取消（`ORDER_CANCELLED`）、请求额超剩余欠款（`AMOUNT_EXCEEDS_REMAINING_BALANCE`）或卡片过期（`CARD_EXPIRED`），整批拦截并返回精确冲突清单。
- **Oceanpayment `$1,000` 限额**：单笔实付或合并卡片总额 `>= 100,000 cents`（`$1,000.00`）自动置 `requires_ocean_limit_waiver: true` 并输出提示。

只有 `open` 卡可发起收款，一次结算后变为 `paid`。未选订单需另行收款。若提供到期日，它须为 ISO 8601 日期或含时区时间戳。无效或已到期的时间一律拦截。发卡快照与实时欠款不符时返回 `REMAINING_BALANCE_CHANGED`，须刷新卡片。

---

## 六、REST API 与下游事件契约清单

### 6.1 冻结 REST API 端点映射（Phase 2/3 实现依据）

| 领域 | 计划端点 | 请求契约 DTO | 响应 / 错误契约 |
|---|---|---|---|
| 定制单草稿 | `POST /admin/custom-orders` | `CreateCustomOrderDraftRequest` | 校验 `PhysicalJewelryAnchor`、`422` 合规拦截 |
| 跟单补录规格 | `PATCH /admin/custom-orders/:id/specs` | `RefineCustomOrderSpecsRequest` | 更新规格与可选实体参考 SKU |
| 中途报价修订 | `POST /admin/custom-orders/:id/quote-revisions` | `ReviseCustomQuoteRequest` | `QuoteRevisionDTO`（保留当前已放行阶段） |
| 交付物上传 | `POST /admin/custom-orders/:id/artifacts` | `SubmitArtifactRequest` | `ArtifactDTO` |
| 交付物双通道审阅 | `POST /store/custom-orders/:id/artifacts/:artifactId/review` / `POST /admin/custom-orders/:id/artifacts/:artifactId/review` | `ArtifactReviewBody` | 原订单详情，另含本次更新的 `artifact` |
| 发货 | `POST /admin/custom-orders/:id/ship` | `ShipCustomOrderRequest` | `{ order }`，状态为 `shipped` |
| 完结 | `POST /admin/custom-orders/:id/complete` | `CompleteCustomOrderRequest` | `{ order }`，状态为 `completed` |
| 自由付款入账 | `POST /store/custom-orders/:id/payments` / `POST /admin/custom-orders/:id/payments` | `RecordPaymentTrancheRequest` | `PaymentTrancheDTO` + 进度评估 |
| 阶段放行 / 主管特批 | `POST /admin/custom-orders/:id/stages/:stageNo/release` | `ApproveStageOverrideRequest`（可选） | `StageReleaseDecision`（`409` / `403 FINAL_SHIPMENT_OVERRIDE_LOCKED`） |
| 中途取消与退款核算 | `POST /admin/custom-orders/:id/cancel` | `CancelCustomOrderRequest` | `CancellationRefundBreakdownDTO` |
| 聚合收款卡片 | `POST /admin/combined-payment-cards` · `POST /store/combined-payment-cards/:id/execute` | `CreateCombinedPaymentCardRequest` · `ExecuteCombinedPaymentCardRequest` | `CombinedPaymentCardDTO` · `ExecuteCombinedPaymentCardResponse` · `409 COMBINED_PAYMENT_CONFLICT` |

#### 发货、完结与事后审阅

Admin 通过后台阶段推进的同一授权策略执行操作，支持真实主键和业务单号。Store 使用客户 Bearer 和真实 `co_` 主键，跨客户、跨订单交付物返回 404。

发货要求数据库状态 `active`、`stage_started=true`、`current_stage=4`。传入去除首尾空白后长 1–80 的 `shipping_carrier`、长 1–120 的 `tracking_number`。可选 `tracking_url` 接受最多 500 字符的绝对 HTTP(S) 地址，可选 `shipping_note` 上限 1000 字符。未放行返回 `409 ORDER_NOT_READY_TO_SHIP`，发货后原参数重放也返回 `409 ORDER_ALREADY_SHIPPED`。完结接收空对象或 `completion_note`（最多 1000 字符）。未发货、已完结和已取消分别返回 409 及 `ORDER_NOT_SHIPPED`、`ORDER_ALREADY_COMPLETED`、`ORDER_CANCELLED`。

Admin 和 Store 的订单列表与详情都返回 `shipping_carrier`、`tracking_number`、`tracking_url`、`shipped_at`、`completed_at`，未发生时为 null。内部履约备注与操作人员仅在后台可见。已发货、已完结的订单保留历史退款通道。

审阅请求为 `{ decision: 'approved' | 'revision_requested', review_note?: string }`。已转正且在制的订单可以审阅各阶段的待审交付物。跟单代确认和客户要求修改时必须填写说明，上限 1000 字符。服务端按登录身份记录 `staff_proxy` 或 `customer_self`。每个交付物只能审阅一次，重审返回 `409 ARTIFACT_ALREADY_REVIEWED`。修改稿需另行上传。审阅后和收款后使用相同的水位线、交付物门槛与顺序推进规则。客户可见审阅状态、渠道、时间及客户自填说明。

#### Store 支付卡与回跳（Phase 4A）

`GET /store/payment-cards/:token` 返回 `ocean_exempt` 布尔值，表示这张卡是否已经获批豁免 Ocean 限额。审批人员 ID 仅在员工接口可见。`ocean_over_limit` 描述建卡时的建议总额，实际支付金额还须通过后端的实时限额校验。

`POST /store/custom-orders/:id/payment-intents` 和 `POST /store/payment-cards/:token/payment-intents` 对 `ocean_card`、`ocean_applepay` 返回 `session = { mode: 'hosted', action_url, fields, sandbox, method }`。前端以表单 POST 将 `fields` 提交至 `action_url`。测试环境为 `https://test-secure.oceanpayment.com/gateway/service/pay`，生产环境为 `https://secure.oceanpayment.com/gateway/service/pay`。Hosted 签名在 `terminal` 和 `order_number` 之间包含完整的 `backUrl`。公钥字段 `key` 仅用于嵌入式信用卡收银台。[Hosted Auto Redirect](https://dev.oceanpayment.com/en/docs/payment/host-page/integration/) · [签名规范](https://dev.oceanpayment.com/en/docs/payment/sign/)

定制收银台要求账单名、姓、电话、地址第一行、两位国家代码，以及邮箱和有效请求 IP。支付卡通过 `billing_address.email` 提供付款人的账单邮箱，登录单笔订单使用归属客户的邮箱。名、姓、邮箱、电话和邮编各限 50 字符，省或州限 100 字符，城市和合并后的两行街道地址各限 500 字符（含两行间的空格）。美国、加拿大账单必填 `province`，发送为 `billing_state`。校验失败返回 `400 INVALID_INTENT`，修正后可复用原幂等键。[Oceanpayment 账单参数](https://dev.oceanpayment.com/en/docs/payment/parameter/)

本地使用 `apps/web` 联调时，将 `http://localhost:3001` 加入后端的 `STORE_CORS`、`AUTH_CORS`，并设 `STOREFRONT_URL=http://localhost:3001`。支付意图默认回跳 `/pay/return`，也接受同源 `/pay/` 下的回跳路径。后端设置最终 `ref` 参数，前端使用已签名的完整表单 URL。

| 接口 | 鉴权与响应 |
| --- | --- |
| `GET /store/payment-cards/:token` | 店铺 publishable key 与分享路径中的随机 token。返回 `PublicPaymentCard`，含 `masked_customer_email`、`label`、`item_kind`、`target_type` 与实收摘要 `receipt`。任何设备均可重开已付卡查看收据。 |
| `POST /store/payment-cards/:token/payment-intents` | 创建返回 201。原有 `id`、`intent_no`、`session` 等字段增加 `return_ref`。稳定幂等键重试得到同一引用。登录单笔意图也返回 `return_ref`。 |
| `POST /store/payment-cards/:token/payment-intents/:intentId/capture` | 请求体 `{}`。验证卡、意图与 PSP 归属，成功时返回 `{status:"settled", receipt}`。 |
| `POST /store/payment-cards/returns/confirm` | 店铺 publishable key 即可调用。请求 `{return_ref, provider_token?, payer_id?}`，PayPal URL 的 `token` 映射为 `provider_token`，`PayerID` 映射为 `payer_id`。Ocean 仅需 `return_ref`。 |
| `POST /store/custom-orders/payment-intents/:id/capture` | 单笔订单捕获，要求归属客户的 Bearer JWT。 |

付款卡忽略客户 Cookie 和 Bearer。付款明细 `target_type` 可取 `custom_draft` 或 `custom_order`，省略时由 `item_kind` 推导。后续接入标准订单时可扩展 `standard_draft` 和 `standard_order`。金额使用最小货币单位的整数。卡状态为 `paid` 时展示 `receipt`，隐藏支付控件。

无状态回跳响应 `status` 可取 `settled`、`pending`、`cancelled`、`failed`。仅 `settled` 带收据，字段为 `amount_cents, currency_code, payment_method, masked_customer_email, paid_at, items[{order_no,title,amount_cents}]`。PayPal 的匹配订单 token 可请求捕获。缺少它时仅查询 PSP。Ocean 使用已验证的回执或签名查单。重复回跳返回同一收据。未知引用返回 404，单笔订单引用返回 `401 AUTH_REQUIRED`，错误的 PayPal token 在待付款时返回 422，未知字段返回 400，限流返回 429 与 `Retry-After`。回跳页面可在新浏览器直接从 URL 读取引用。

#### Admin 定制工作台（Phase 3A）

工作台员工读取这些接口需要员工认证与 `custom-orders` 页面权限。CRM 机器的可读接口见下方白名单。响应为 `private, no-store`。未认证返回 `401`，权限不足返回 `403`。

**`GET /admin/custom-orders/context`** 返回当前员工的工作台上下文。

| 字段 | 工作台使用方式 |
|---|---|
| `actor` | `staff_id`、`role`、`is_superadmin` 标识当前员工。角色为 `staff / supervisor / finance / admin`，超管返回 `role: "admin", is_superadmin: true`。 |
| `actor.can_override_stage_1_to_3`、`actor.can_override_stage_4` | 前者表示主管或管理员可申请阶段特批，后者表示超管可申请最终发货特批。实际放行仍校验订单门槛、交付物和审批依据。 |
| `actor.can_exempt_ocean`、`actor.can_finance`、`actor.can_admin` | 分别控制建卡限额豁免、财务操作和管理操作。豁免由员工的限额管理授权或超管身份决定。财务和管理员可读退款，管理员可人工结案。 |
| `ocean_policy` | `{ enabled, limit_cents, currency_code }`。来自建卡与结算使用的当前 Oceanpayment 设置。`limit_cents` 是达到限额的首个整数分金额。 |
| `policies`、`default_sku` | `policies` 与 `GET /admin/custom-orders/policies` 返回相同的启用模板，默认模板在前。`default_sku` 是通用实体珠宝 SKU。 |
| `storefront_origin` | 已配置的 HTTP(S) 店铺 origin，缺失或无效时为 `null`。 |

**`GET /admin/payment-cards`** 支持 `crm_contact_id`、`customer_id`、`customer_email` 和 `status=open|paid|cancelled|expired` 精确组合筛选，邮箱忽略大小写。响应为 `{ payment_cards, count, limit, offset }`。

- 每行包含 `id, card_no, customer_id, customer_email, status, effective_status, currency_code, total_amount_cents, settled_total_cents, ocean_over_limit, ocean_exempt, ocean_exempt_by_staff_id, allow_item_deselect, allow_amount_edit, items, settled_items, deselected_order_ids, expires_at, paid_at, created_at`。`allow_item_deselect` 表示至少一项允许取消勾选。卡片与各明细的 `allow_amount_edit` 均返回 `false`，包括历史卡片。尚无结算回执时，结算总额为 `null`，结算明细与取消勾选清单均为空数组。
- `status` 保留持久化值，筛选使用 `effective_status`。到期的 `open / processing` 卡以及已标记 `expired` 的卡均匹配 `status=expired`。已付款或取消的卡保留原状态。
- 仅 `effective_status=open` 返回 `share_path=/pay/{access_token}`，并在配置店铺 origin 时返回 `payment_url`。建卡 `POST /admin/payment-cards`（`201`）返回这些分享字段，并为开放卡保留既有的 `access_token`。客服可直接复制 `payment_url`。终态与实时过期卡省略分享字段和令牌。

**`GET /admin/custom-orders/refunds`** 限财务、管理员或超管访问。支持 `status=pending|succeeded|failed`、`custom_order_id`、`payment_intent_id` 精确组合筛选，响应为 `{ refunds, count, limit, offset }`。

- 每行包含 `id, refund_no, custom_order_id, tranche_id, payment_intent_id, amount_cents, currency_code, provider, provider_family, provider_refund_id, status, reason, actor_staff_id, failure_reason, completed_at, created_at, can_admin_close, closed_by, closed_at, closure_reason`。未人工结案时，三个结案审计字段均为 `null`。
- `can_admin_close` 表示该笔退款满足人工结案条件，即处于 `pending` 满六小时、无外部退款号且无有效网关租约。工作台在 `actor.can_admin && refund.can_admin_close` 时显示结案操作。管理员核对商户记录后，通过 `POST /admin/custom-orders/refunds/:id/close` 在 `reason` 中填写未执行退款的依据。服务端在锁内复核条件，再记录经办人、时间和原因，将退款改为 `failed` 并释放预留额度。

两个列表均使用 `limit=20`（允许 1–100）和 `offset=0` 作为默认分页参数，按创建时间倒序、ID 升序稳定排序。在同一个只读可重复读快照中计算筛选后的总数并取页，偏移量越界返回空列表与实际总数。非法分页或状态值返回 `400`。

#### CRM Inbox 服务端接入

服务器通过 `X-D4U-Integration-Key` 提供 `CRM_INTEGRATION_SECRET`，可传 `X-D4U-CRM-Agent-Id`。未设置密钥、密钥错误或显式关闭时返回 `401 CRM_UNAUTHORIZED`。`CRM_INTEGRATION_ENABLED` 可省略，显式启用值为 `true`。机器凭证按请求方法和路径检查权限，即使同时提交管理员凭证也受机器白名单约束。

| 方法 | 机器允许的路径 |
| --- | --- |
| GET | `/admin/custom-orders`、`/admin/custom-orders/:id`、`/admin/payment-cards` |
| POST | `/admin/custom-orders/drafts`、`/admin/payment-cards`、`/admin/payment-cards/:id/cancel` |

创建草稿及支付卡可传内网字段 `crm_contact_id`、`crm_channel`、`crm_conversation_id`、`crm_agent_id`。代理人请求头优先于请求体。首个草稿可用邮箱建立 Medusa 客户及联系人映射，后续使用相同联系人即可创建草稿。相同联系人绑定不同客户时返回 `409 CRM_CONTACT_CUSTOMER_MISMATCH`。列表按 `?crm_contact_id=...` 查映射客户的全部记录，包含员工之前创建的记录。卡明细的订单仍须归属同一客户。

`POST /admin/payment-cards/:id/payments` 由具备财务权限的员工提供付款凭证或线下收款备注及幂等键。CRM 机器访问此接口以及退款、发货、结案、重推、权限设置等操作均被拒绝。Webhook 与 AMQP 消息的 `payload` 可含三个非空路由字段 `crm_contact_id`、`crm_channel`、`crm_conversation_id`。客户邮件使用单独的收据投影。

### 6.2 定制账本与收款通知

定制订单每次分笔实收在同一事务写入独立 Outbox，由 `custom_order.payment_recorded` 通知下游。整单结清时写入 `custom_order.fully_paid`，实退入账后写入 `custom_order.refund_recorded`。金额以整数分表示。

旧 RabbitMQ `order_paid` / `order_paid_test` 继续服务原有订单和账单。旧入队器遇到 `metadata.d4u_ledger_authority = customization_module` 或 `metadata.order_kind = custom_bespoke` 即跳过该订单，即使它附有原生收款集合。

从 Migration20261210091500 起，每笔新事件按 `(delivery_channel,event_key)` 独立去重。每条投递有独立状态、尝试次数、租约、退避和死信。每分钟任务分通道领取。外部确认后的进程中断可能重投，消费者可按 `event_id` 去重。

| delivery_channel | 启用条件 | 发送内容与成功条件 |
|---|---|---|
| `webhook` | 同时配置 `CUSTOM_ORDER_WEBHOOK_URL`（HTTPS）和 `CUSTOM_ORDER_WEBHOOK_SECRET` | 沿用带签名的事件与 HTTP 2xx 确认 |
| `amqp` | 配置 `CUSTOM_ORDER_AMQP_QUEUE` 和 `CUSTOM_ORDER_AMQP_URL`（含凭据和 vhost 的 AMQPS URL） | 持久队列、持久 JSON 消息、mandatory 路由和 publisher confirms。以领域事件 ID 为 messageId，阶段放行命名为 `custom_order.stage_advanced` |
| `customer_email` | `CUSTOM_ORDER_EMAIL_ENABLED=true` 或 `1`，有效查单站点，且配置 `PAID_SMTP_HOST/USER/PASSWORD/FROM` | 单笔实收一封，组合卡结算一封，列出选中订单。仅向关联客户的有效邮箱投递，等待 SMTP 接受该收件人 |

AMQP 队列名经标准化和去除空白后，命中 `/^order_paid(?:[._:-]|$)/i` 或与 `PAID_QUEUE_NAME` 相同即报 `FORBIDDEN_LEGACY_QUEUE`。未启用或缺配置的通道保留 pending、尝试次数不增加，重新配置后自动消费。可按 `GET /admin/custom-orders/outbox?delivery_channel=customer_email` 筛选任务，省略通道则返回所有任务；财务可查看，管理员用 `POST /admin/custom-orders/outbox/:id/replay` 或现有 `/retry` 重置单条失败任务。

升级前应停止旧版定制单写入进程与定制 Outbox 调度器。v4 调度器读取所有待投递行，v5 需按通道领取。历史 v4 行仍属于 Webhook；仅新入账生成邮件和 AMQP 任务。降级时将已发货单保留为 v4 可识别的关闭状态，归档履约快照与专属通道的投递记录，再次升级恢复状态和投递进度。

### 6.3 CRM / OMS 标准领域 Webhook 事件

统一信封结构 `CustomOrderWebhookEnvelope`（含 `event_id`, `event_type`, `event_schema_version: '1.0'`, `occurred_at`, `idempotency_key`, `custom_order_id`, `custom_order_no`, `customer_email`, `payload`）：

1. `custom_order.promoted`：草稿收到首笔有效付款自动转正进入跟单池。
2. `custom_order.payment_recorded`：单笔自由付款或聚合拆账入账。
3. `custom_order.stage_unlocked`：自动达标放行或主管/超管特批放行进入下一阶段。
4. `custom_order.quote_revised`：中途需求变更报价修订（含 `overpaid_cents` 和 `requires_refund_review`，降价造成超付时通知财务复核）。
5. `custom_order.cancelled`：订单取消及参考消耗/可退/实退金额明细。
6. `custom_order.artifact_reviewed` 含交付物 ID、阶段、决定、渠道、审阅时间。
7. `custom_order.shipped` 含订单主键、业务单号、承运商、物流单号、可空查询链接和发货时间。
8. `custom_order.completed` 含订单主键、业务单号和完结时间。

---

## 七、核心错误码一览

| 错误码 (`ContractErrorCode`) | HTTP 状态码 | 触发场景 |
|---|---:|---|
| `PHYSICAL_ANCHOR_REQUIRED` | `422` | 缺失实体珠宝商品/变体/SKU 锚点 |
| `PHYSICAL_ANCHOR_SHIPPING_REQUIRED` | `422` | `requires_shipping !== true` |
| `DIGITAL_GOOD_FORBIDDEN` | `422` | `is_billable_digital_good !== false` |
| `INVALID_PRODUCT_CLASSIFICATION` | `422` | 非实体定制/标品珠宝分类 |
| `INVALID_AMOUNT_CENTS` | `400` | 非安全整数美分或负数/非正数金额 |
| `THRESHOLD_NON_MONOTONIC` | `400` | 自定义水位线违反 `S1 <= S2 <= S3 <= S4` |
| `THRESHOLD_EXCEEDS_GRAND_TOTAL` | `400` | 水位线超过订单总应付额 |
| `STAFF_PROXY_AUDIT_REQUIRED` | `422` | 客服代确认缺少操作人或沟通证据留痕 |
| `STAGE_GATE_NOT_MET` | `409` | 累计实付未达目标阶段水位线 |
| `PREVIOUS_STAGE_NOT_APPROVED` | `409` | 上一阶段交付物尚未通过确认 |
| `OVERRIDE_AUDIT_REQUIRED` | `422` | 主管特批缺少审批人或特批原因 |
| `FINAL_SHIPMENT_OVERRIDE_LOCKED` | `403` | 未收满 100% 含运费时常规特批尝试放行发货 |
| `COMBINED_PAYMENT_CONFLICT` | `409` | 聚合收款卡存在已付清/已转正/已取消/超额冲突 |
| `INVALID_REFUND_AMOUNT` | `400` | 审批实退金额超出 `[0, total_paid_cents]` |

## 八、后端共享包同步

在仓库的 `packages/contracts/src` 与 `packages/customization-core/src` 编辑共享逻辑。在 `apps/backend` 运行 `npm run sync:shared`，同一提交跟踪 `src/shared/` 中的生成文件。`npm run check:shared` 校验文件内容、缺失项及多余文件。后端构建和支付测试前自动同步。后端代码从本地 `src/shared/contracts` 与 `src/shared/customization-core` 导入，Medusa 编译到 `.medusa/server/src/shared/`，沿用现有生产打包布局。
