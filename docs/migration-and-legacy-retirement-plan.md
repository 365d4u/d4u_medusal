# 365D4U 架构迁移、老业务退役与评估收口权威规划

> **文档角色**：本项目在演进过渡期的**唯一架构治理与退役规划事实源（Single Source of Truth）**。
> **关联契约**：[`docs/custom-orders-billing-contract.md`](./custom-orders-billing-contract.md)（非标定制核心领域契约与 API 规范）
> **评估基线**：`feat/custom-orders-billing` 分支 HEAD `9ececb2`（相对 `origin/main` 共 20 个提交；AGY Gemini 4 Carbon High 全栈独立评估综合得分 **`8.4 / 10`**，229 项自动化测试全绿）
> **编制日期**：2026-12-10

---

## 一、文档定位与已拍板核心原则

### 1.1 唯一事实源定位

本文档统筹记录 365D4U（`https://www.365d4u.com`）从「历史 WooCommerce + 魔改 Medusa v2.18.0」过渡态，向目标终态架构演进全过程的所有历史包袱清单、隔离红线、高价值资产保留边界、当前分支收口待办、`apps/web` Step 2 标品前置基建及最终切流拔线标准：

```mermaid
flowchart LR
    A["过渡态\nWooCommerce / 魔改 Medusa 2.18\n+ Express apps/storefront"] --> B["当前阶段（小步收口）\nMedusa 2.23.2 + 定制账本底座\n+ apps/web 定制收银台（同源分流）"]
    B --> C["Step 2（标品迁入与洗数）\napps/web 承接全站标品商城\n+ 入口仅代理存量 /payit/* 回老服"]
    C --> D["纯净终态（老服拔线归档）\n纯净无头 Medusa v2.23.2+\n+ 定制核心模块 + apps/web\n+ 未来 iOS / Android App"]
```

凡涉及老代码是否保留、能否往老模块加需求、双站并行期间如何隔离、Step 2 前置门槛以及老服务何时拔线，一律以本文档为准；若后续有架构裁决变更，必须同步更新本文档勾选状态与裁决记录。

### 1.2 已拍板的 5 条不可动摇原则

1. **App-First 彻底无头化 & iOS App Store 3.1.3(e) 实体合规**
   - 全部核心业务规则、金额运算与状态机必须沉淀在 Medusa Custom Modules / Workflows 以及**严格零框架依赖（0 `@medusajs/*`）**的 `packages/contracts/` 与 `packages/customization-core/`；严禁在任何前端页面硬编码业务规则。
   - 所有对外收款路径强制锚定真实实体珠宝 SKU（`requires_shipping = true`、`is_billable_digital_good = false`、`product_classification ∈ {physical_custom_jewelry, physical_standard_jewelry}`），由契约校验、PostgreSQL `CHECK` 约束与收款前实时复核三层纵深守门，彻底杜绝无实体锚点的纯数字设计费或裸账单。
2. **保留并升级「订单化支付链接」，彻底淘汰野生裸账单**
   - 经业务与架构联合评估，**绝不一刀切砍掉「客服发送支付链接」交互形态**——社媒私域（Instagram / WhatsApp / CRM）成交、VIP 代客配单、售后补差价、多笔定制单合单打包收款对该交互有强刚需。
   - 淘汰的对象是「脱离标准订单模型、无实体锚点、靠手工 `d4u_content_record` 拼接的 `/payit/*` 野生裸账单」。终态由 **3 条结构化、订单化收款路径**统一覆盖：

   | 终态路径 | 适用业务场景 | 底层订单与账本模型 | 客户入口 |
   |---|---|---|---|
   | **路径 1：标品自助购** | 官网标准成品自助浏览、加购、结账 | Medusa 原生 `Cart` → `Order` | `apps/web`（及未来 App）标准结账页 |
   | **路径 2：非标定制收款链接** | 私域非标定制首付、分批付款、多单混勾合单收款、尾款结清 | 已建成的 Custom Draft（`d4u_custom_*`）+ 聚合收款卡片 | `/custom-payment-cards/[token]` & `/account/custom-orders` |
   | **路径 3：标品代客 / 补差价链接** | 客服替 VIP 配单、改规格/补运费/售后补差价 | 基于 Medusa v2 原生 **Draft Orders** 扩展（锚定实体 SKU） | `apps/web` Step 2 预留的 Draft Order 支付链接入口 |

3. **不做停顿式大搬家，小步收口 + 严守「新代码不进老坑」纪律**
   - 不因“架构洁癖”停掉线上业务推倒重写；先完成当前 `feat/custom-orders-billing` 的收口包 A/B 并投入灰度，再有序推进 Step 2。
   - **即日起冻结纪律（硬红线）**：严禁往老 `/wp-json/*`、老 `apps/storefront/`、老 Vite 魔改插件（`admin-workspace-vite.ts` / `staff-admin-vite.ts`）、老 `d4u_content_record` 大杂烩表、老 `paid-notifications.ts`（`order_paid` 队列）以及已废案的半定制逻辑中新增任何业务功能代码（仅允许经明确审批的止血隔离补丁，如 `P1-01`）。
4. **新旧物理分家 + 入口层代理平滑退役**
   - 切流至纯净新站时，老项目作为独立服务原样冻结运行（零代码改造），Cloudflare / Nginx 入口仅将 `/payit/*` 及必要的历史支付回跳路由反向代理回老服务，用于自然消化已发出的存量链接。
   - 待存量 `/payit/*` 链接全部结清或自然过期，直接删除入口代理规则、关闭老服务并只读归档数据库，新代码库做到**零历史清理负担**。
5. **抓住原生 App 未上线的黄金窗口期**
   - 当前尚未发布 iOS / Android 正式版，没有移动端旧版协议兼容包袱。必须在 App 正式立项发版前完成纯净无头底座收口、商品与客户数据重洗以及 Web 独立站全量切流，让未来原生 App 零改造成本直接复用 `/store/*` 与 `/store/custom-orders/*` 无头契约。

---

## 二、7 大历史老业务包袱与影响点清单（附处置策略与退役方式）

> 除历史 `/payit/*` 野生裸账单（通过入口层代理自然消化退役）外，仓库内现存 **7 大老业务历史包袱**全部登记如下，作为过渡期防御与最终拆除的唯一索引。

### 2.1 总览表

| # | 老业务包袱 | 核心仓库路径 | 当前风险与历史债 | 过渡期隔离 / 冻结红线 | 终态处置与退役方式 |
|---|---|---|---|---|---|
| 1 | **老 WooCommerce 伪装兼容层** | `apps/backend/src/api/wp-json/wc/v3/orders/**`<br>`apps/backend/src/api/wp-json/cus365d/v1/**`<br>`apps/backend/src/lib/woocommerce-{repository,http,contract,snapshot,logging}.ts`<br>`apps/backend/src/api/admin/legacy-orders/route.ts` | ① **P1-01**：`woocommerce-repository.ts:19` 漏过滤定制转正原生单，向下游暴露永久 `pending` 且改价后金额失真的伪订单；<br>② **历史安全/精度债**：`woocommerce-http.ts:22` 仅校验 `list`/`detail`，导致 `/wp-json/cus365d/v1/get_order_status` 与 `auto_create_order` 无 `authenticateWoo` 鉴权；`woocommerce-contract.ts:53` 用 `Math.trunc` 截断小数金额。 | 仅在 `woocommerce-repository.ts:19` 追加 `d4u_ledger_authority` / `order_kind` 过滤补丁（P1-01）；**严禁**新增接口或字段映射。 | 下游全部迁至 `d4u_custom_outbox_event` 与标准 Medusa API 后，在纯净新站**彻底删除** `api/wp-json/` 与 `lib/woocommerce-*.ts`。 |
| 2 | **构建期魔改 Admin Vite 插件 + 11 表 PG 触发器** | `apps/backend/src/lib/admin-workspace-vite.ts`<br>`apps/backend/src/lib/staff-admin-vite.ts`<br>`scripts/sql/invoice-audit.sql`（L40, L91, L160-165） | ① 两个 Vite 插件通过拦截/改写 `@medusajs/dashboard` 构建产物注入界面，属于 Medusa 升级定时炸弹（`staff-admin-vite.ts:13` 含基线模块路径硬匹配）；<br>② `d4u_invoice_change` 触发器挂接在 `d4u_content_record` 及 10 张 Medusa 原生订单/支付核心表上，存在跨版本 DDL 冲突与写放大隐患。 | **严格 0 diff 冻结**：严禁向两个 Vite 插件新增任何 patch；严禁向原生表新增任何触发器；新后台一律走官方 `src/admin/routes/*`。 | 待老后台运营功能迁移至官方 Admin Route 且老 `/payit/*` 退役后，**彻底拆除**两个 Vite 插件并 `DROP TRIGGER d4u_invoice_change`（11 张表全清）。 |
| 3 | **万能 JSONB 大杂烩表 `d4u_content_record`** | `apps/backend/src/modules/legacy-content/models/content-record.ts`<br>`apps/backend/src/lib/{invoices,store-management,staff-access,payment-connections,paid-notifications,invoice-email,invoice-reporting,email-management}.ts` 等 20+ 文件 | 单张 JSONB KV 表混存 20+ 类异构业务（`invoice:`、`order:`、`legacy:`、`wishlist:`、`share:`、`staff:`、`settings:`、`paid-notification:`、`ocean-receipt:`、`product-reviews`、`newsletter:`、`woocommerce:` 等），无强 Schema 约束、难以索引与演进。 | **即日起严禁新增任何业务 key**；所有新业务必须建独立规范表（参照 10 张 `d4u_custom_*` 表）。 | 在纯净新站按业务域拆清：保留项（员工权限、网关配置、心愿单、评价等）迁移为独立领域模块表；WP 遗留与老账单垃圾 key 随老库归档清零。 |
| 4 | **老 Express 前台 `apps/storefront` 与单一 `STOREFRONT_URL` / 老部署脚本耦合** | `apps/storefront/`（`src/server.mjs:10-11`）<br>`apps/backend/src/lib/paid-notifications.ts:15-16`<br>`apps/backend/src/lib/invoices.ts:71`<br>`apps/backend/medusa-config.ts:15,24`<br>`scripts/configure-nginx.py:111-136`<br>`scripts/deploy-{test,production}.py` | ① `main` 基线中 `apps/storefront/src/server.mjs:10-11` 导入的 `./pages.mjs` 与 `./shop-view.mjs` 在仓库已缺失，老前台已不具备长期迭代基础；<br>② **P0-01**：老 `/payit/*`、老商城购物车、老 `paid-notifications.ts:15-16` 生产域名强白名单与新定制链接共用单一 `STOREFRONT_URL`，不配 Nginx 精确路径分流将阻断双站共存。 | 保持 `apps/storefront/` **0 diff 冻结**；后端增加 `CUSTOM_STOREFRONT_URL ?? STOREFRONT_URL` 兼容本地开发，Staging/生产 Nginx 按 4 条前缀路由精准分流至 `apps/web`。 | `apps/web` 完成 Step 2 标品全量承接并上线后，老 `apps/storefront` 仅在旧服服务存量 `/payit/*`，存量清零后随旧服停机下线、从新仓库移除。 |
| 5 | **老通知模块 `paid-notifications.ts` 捆绑「客户邮件 + `order_paid` 队列」** | `apps/backend/src/lib/paid-notifications.ts`（L15-16, L41）<br>`apps/backend/src/lib/invoice-email.ts` | 该模块内置“整单一次付清”硬假设，把「发给客户的收款确认邮件」与「推给下游的 RabbitMQ `order_paid` 队列」死绑在一起；定制单在 L41 被跳过防止误推 `order_paid` 时，顺带导致客户收款确认邮件丢失（**P1-06**）。 | 保持 `paid-notifications.ts:41` 对定制单的跳过保护不变；**严禁**将分批/定制支付逻辑塞回 `paid-notifications.ts`。 | 新架构将「客户交易通知邮件」与「下游系统集成 Outbox（`d4u_custom_outbox_event`）」彻底解耦；老 `order_paid` 队列随老订单链路退役后下线。 |
| 6 | **老半定制历史残余** | `apps/backend/src/lib/catalog-pricing.ts:6-28`<br>`apps/backend/src/admin/widgets/product-attributes.tsx:7-9`<br>`apps/backend/src/api/admin/store-management/[section]/route.ts:33,89-93`<br>`apps/backend/src/scripts/import-storefront-parity.ts:39-40` | 历史上“半定制”遗留了 `is_semi`、名称含 `Deposit` 的定金假变体、`full_payment_only` 与 `semi_full_payment_only` 命名分裂，以及迫使列表页过滤定金变体的定价补丁，污染商品目录与购物车模型。 | **已拍板废案**：严禁新增半定制商品、定金变体或相关 UI 开关；所有定制一律走非标定制模块。 | 上线前数据重洗时剔除所有 `is_semi` 标记与 `Deposit` 脏变体；纯净新站彻底移除半定制字段与 `isDeposit` / `isSemiFullPaymentOnly` 兼容代码。 |
| 7 | **WordPress 历史密码回退与 COS / R2 双图床并存** | `apps/backend/src/modules/wordpress-auth/service.ts`<br>`apps/backend/src/modules/cos-file/index.ts`<br>`scripts/migrate-review-media-cos.cjs:5` | ① `wordpress-auth`（`/auth/customer/wordpress`）仅为迁入的 WP 旧哈希密码做一次性登录兜底；<br>② 腾讯云 COS（`img.365d4u.com`）与 Cloudflare R2（`img.3654u.top`）双图床并存，且历史迁移脚本 `scripts/migrate-review-media-cos.cjs:5` 仍残留 `@medusajs/file-s3/dist/services/s3-file` 基线私有路径导入。 | 禁止新上传走 `cos-file`；所有商品图、买家秀图/视频与定制交付物一律直传 Cloudflare R2；不再扩大 WP 密码回退依赖。 | 完成历史媒体全量核对迁入 R2 后下线 `cos-file` 与老 COS 迁移脚本；老客迁移为现代认证（邮箱验证码 / 首次设密激活）后拆除 `wordpress-auth`。 |

### 2.2 关键隔离补充说明

- **11 张挂接 `d4u_invoice_change` 触发器的数据库表**（核验自 `scripts/sql/invoice-audit.sql:161`）：`d4u_content_record`、`order`、`order_address`、`order_line_item`、`order_item`、`order_change`、`payment_session`、`payment`、`capture`、`refund`、`payment_collection`。本分支新增的 10 张 `d4u_custom_*` 表**未挂接**任何数据库触发器，审计完全由应用层事务写入实现。
- **`apps/storefront` 基线缺口核验**：`apps/storefront/src/server.mjs:10-11` 引用了 `./pages.mjs` 与 `./shop-view.mjs`，但当前仓库 `apps/storefront/src/` 下仅存 `feishu-login.mjs`、`invoice-routes.mjs`、`product-view.mjs`、`review-media.mjs`、`server.mjs`、`views.mjs` 六个文件——这从侧面印证了老 Express 前台已处于停更冻结态，不应再投入任何改造预算。

---

## 三、6 大高价值资产保留清单（带入纯净新底座的核心能力）

> 面向未来「纯净新站」拆建与重构时，以下 **6 大高价值资产**必须原样保留或剥离老耦合后整体带走，**严禁在清理老包袱时误删**。

| # | 高价值资产 | 权威仓库路径与模块 | 保留边界与带入纯净新底座的规整方式 |
|---|---|---|---|
| 1 | **本分支已封板的非标定制与无头新资产** | `packages/contracts/`、`packages/customization-core/`<br>`apps/backend/src/modules/customization/`（10 张 `d4u_custom_*` 表）<br>`apps/backend/src/adapters/{medusa-customization-acl,custom-payment-gateway}.ts`<br>`apps/backend/src/workflows/customization/**`<br>`apps/backend/src/jobs/custom-order-outbox.ts`<br>`apps/backend/src/admin/routes/custom-orders/page.tsx` & `components/custom-orders/**`<br>`apps/web/`（365D4U 品牌三层 UI 与收银台） | **100% 原样带入**：作为新底座的一等公民核心能力。包含 10 张独立表：`d4u_custom_order`、`d4u_custom_artifact`、`d4u_custom_payment_card`、`d4u_custom_payment_tranche`、`d4u_custom_quote_revision`、`d4u_custom_stage_override`、`d4u_custom_threshold_policy`、`d4u_custom_payment_intent`、`d4u_custom_refund`、`d4u_custom_outbox_event`。 |
| 2 | **Cloudflare R2 文件与视频上传底座** | `apps/backend/src/modules/r2-file/index.ts`<br>`apps/backend/src/lib/r2-video-upload.ts`<br>`apps/backend/src/lib/medusa-file-providers.ts`<br>`apps/backend/src/api/store/review-video-upload/route.ts` | **完整保留并作为全站唯一对象存储通道**：承接标品图、买家秀图片/视频与定制交付物媒体上传，替代老 COS。 |
| 3 | **飞书 OAuth2 员工 SSO 与细粒度权限底座** | `apps/backend/src/modules/feishu-auth/index.ts`<br>`apps/backend/src/lib/staff-access.ts`<br>`apps/backend/src/api/admin/staff-access/route.ts`<br>`apps/backend/src/admin/routes/staff-access/page.tsx` | **保留认证与权限内核，剥离老依赖**：彻底解除对 `staff-admin-vite.ts` / `admin-workspace-vite.ts` 的构建期魔改依赖，并将权限配置存储从 `d4u_content_record` 迁入独立表，保留 API 鉴权与官方 Admin Route 细粒度授权。 |
| 4 | **PayPal & Oceanpayment 版本化加密配置与风控能力** | `apps/backend/src/modules/{paypal,oceanpayment,payment-shared}/`<br>`apps/backend/src/lib/payment-connections.ts`<br>`apps/backend/src/api/store/payment-policy/route.ts` | **完整保留核心支付能力**：包含 PayPal / Pay Later、Oceanpayment 信用卡 + Apple Pay、`$1,000` 限额与审批豁免、AES-GCM 加密配置与 Config Revision Pinning；后续仅将底层配置存储从 `d4u_content_record` 迁至独立配置表。 |
| 5 | **有真实营收价值的标品运营能力** | `$300` 免邮：`apps/backend/src/workflows/hooks/shipping.ts` & `apps/backend/src/scripts/configure-store.ts`<br>秒杀限购配额：`apps/backend/src/subscribers/catalog-sales.ts` & `apps/backend/src/lib/catalog-pricing.ts`（剔除半定制部分）<br>买家秀评价：`apps/backend/src/api/store/feedback/route.ts` & `apps/backend/src/admin/routes/product-reviews/page.tsx`<br>心愿单：`apps/backend/src/api/store/customers/me/wishlist/route.ts` & `apps/backend/src/api/store/shared-wishlist/[token]/route.ts` | **按模块规范化带入 Step 2**：清洗剥离其中的 `is_semi` / `Deposit` 残余和 `d4u_content_record` 耦合后，由 `apps/web` Step 2 通过统一 SDK 数据层无缝承接。 |
| 6 | **广告归因与外部系统解耦预留** | `apps/backend/src/modules/customization/outbox.ts`<br>`apps/backend/src/jobs/custom-order-outbox.ts`<br>标准事件信封 `CustomOrderWebhookEnvelope`（见契约文档第六章） | **强化标准化事件总线定位**：统一通过签名 Webhook Outbox（HMAC-SHA256）与标准 Medusa API 对接自研 Ads Manager、CRM Inbox 与 OMS，彻底告别轮询 `/wp-json` 和老 RabbitMQ `order_paid` 紧耦合。 |

---

## 四、当前分支收口清单（来源：AGY Gemini 4 Carbon High 全栈评估 `8.4/10`）

> 以下清单完整归档自 2026-12-10 全栈深度独立评估（1 P0 / 7 P1 / 5 P2），按优先级拆分为**收口包 A**（点验与隔离止血，约 1–1.5 人日）与**收口包 B**（履约后半程与新客闭环，约 2–3 人日）。每项均附已核验的仓库 `file:line` 索引。

### 4.1 收口包 A：止血隔离 + 老板点验快修（最优先）

- [ ] **`[P1-01]` `WooRepository` 过滤定制转正原生单（防污染下游老系统）**
  - **定位**：`apps/backend/src/lib/woocommerce-repository.ts:19`（对比 `apps/backend/src/lib/paid-notifications.ts:41` 与 `apps/backend/src/adapters/medusa-customization-acl.ts:30-32,150-154`）
  - **验收**：在 `native` CTE 的 `WHERE` 条件中追加 `AND COALESCE(o.metadata->>'d4u_ledger_authority','') <> 'customization_module' AND COALESCE(o.metadata->>'order_kind','') <> 'custom_bespoke'`，并补齐 PGlite 回归测试，确保 `/wp-json/wc/v3/orders` 与 `/wp-json/cus365d/v1/get_order_status` 不再暴露定制原生伪单。
- [ ] **`[P1-04]` `publicCard` 补回 `label` 与 `item_kind` 投影（恢复客户收款卡商品名）**
  - **定位**：`apps/backend/src/modules/customization/queries.ts:58-61`（对应 `apps/backend/src/workflows/customization/cards.ts:34-36` 与 `apps/web/src/components/CardCheckoutClient.tsx:63-74,794,812`）
  - **验收**：在 `publicCard` 的 `items` 映射中补充 `label: i.label, item_kind: i.item_kind`（严禁透出内部备注），确认客户打开 `/custom-payment-cards/[token]` 正确显示定制珠宝标题与款项类型徽章，不再只展示 `CO_<uuid>`。
- [ ] **`[P1-05]` Admin 财务弹窗兼容 `CO_` / `co_` 查单与订单抽屉直达**
  - **定位**：`apps/backend/src/admin/components/custom-orders/FinanceOutboxTab.tsx:1203,1807,2020`、`apps/backend/src/modules/customization/store.ts:98-104`、`apps/backend/src/admin/components/custom-orders/OrderDetailDrawer.tsx:559-634`
  - **验收**：① 后端 `getOrder` 与 `listRefunds` 兼容接收内部主键 `co_...` 或业务单号 `CO_...`；② `OrderDetailDrawer` 头部透出可一键复制的 `order.id`，并为财务角色提供「在此单录款 / 发起退款」快捷直达入口。
- [ ] **`[P1-07]` `apps/web` 收银台账单国家补齐完整 ISO 国际列表**
  - **定位**：`apps/web/src/components/PaymentMethodSelector.tsx:28-35`（当前硬编码仅 `US, CA, GB, AU, SG, JP` 6 国）
  - **验收**：抽离完整 ISO-3166-1 alpha-2 国际配送国家列表（高频欧美亚国家置顶），解除欧洲/中东/港澳台等国际客户被阻断的问题，同时保留 US/CA 必填 `province` 校验。
- [ ] **`[P2-01]` 环境变量解耦（`CUSTOM_STOREFRONT_URL`）、`.env.example` 补齐与 `PUBLIC_BACKEND_URL` 显式错误码**
  - **定位**：`apps/backend/.env.example:1-68`、`apps/backend/src/modules/customization/workbench-queries.ts:6-11`、`apps/backend/src/adapters/custom-payment-gateway.ts:164-165,183`、`apps/backend/src/jobs/custom-order-outbox.ts:6`
  - **验收**：① 定制发卡 `payment_url` 与定制支付回跳支持 `CUSTOM_STOREFRONT_URL ?? STOREFRONT_URL`，解耦本地/灰度多前端端口冲突；② `.env.example` 补齐 `CUSTOM_STOREFRONT_URL`、`PUBLIC_BACKEND_URL`、`CUSTOM_ORDER_WEBHOOK_URL`、`CUSTOM_ORDER_WEBHOOK_SECRET`；③ `custom-payment-gateway.ts:183` 对缺失/非法 `PUBLIC_BACKEND_URL` 显式抛 `503 PAYMENT_CONFIG_UNAVAILABLE`。
- [ ] **`[P0-01]` Staging / 生产同源双前端挂载与部署脚本升级（按部署窗口落地）**
  - **定位**：`scripts/configure-nginx.py:111-136`、`scripts/deploy-test.py:21-34,90-94`、`scripts/deploy-production.py`、`apps/backend/src/lib/paid-notifications.ts:15-16`
  - **验收**：① Nginx 同域名下新增 4 条精确前缀反代指向 `apps/web`（`127.0.0.1:3001`）：`location ^~ /_next/`、`location ^~ /custom-payment-cards/`、`location ^~ /custom-payment/`、`location ^~ /account/custom-orders`，其余路径继续走 `:8100` 老前台，保证 `sessionStorage` 同源且不触发 `paid-notifications.ts:15-16` 域名白名单报错；② `deploy-test.py` / `deploy-production.py` 纳入 `apps/web` 构建发布与 `d4u-medusa-web.service` 守护。

### 4.2 收口包 B：定制后半程履约与新客自助闭环（生产灰度前必清）

- [ ] **`[P1-02]` Stage 4 录入运单号发货（`shipped`）与客户签收完结（`completed`）闭环**
  - **定位**：`apps/backend/src/modules/customization/schema-v1.ts:43`、`apps/backend/src/modules/customization/queries.ts:5-9`、`apps/backend/src/workflows/customization/orders.ts:109-135`、`apps/backend/src/admin/components/custom-orders/OrderDetailDrawer.tsx`、`apps/web/src/components/OrderDetailClient.tsx`
  - **验收**：新增 `POST /admin/custom-orders/:id/ship`（记录 `shipping_carrier` / `tracking_number` / `shipped_at` 并写 Outbox）与 `POST /admin/custom-orders/:id/complete`（流转 `completed`）；Admin 第 4 阶放行后展示发货/完结操作，`apps/web` 订单详情展示物流承运商与单号。
- [ ] **`[P1-03]` 已有「待确认」交付物的事后确认双通道 API 与 UI**
  - **定位**：`docs/custom-orders-billing-contract.md:140`、`apps/backend/src/workflows/customization/orders.ts:61-83`、`apps/backend/src/api/store/custom-orders/`、`apps/backend/src/admin/components/custom-orders/OrderDetailDrawer.tsx:1273-1351`、`apps/web/src/components/OrderDetailClient.tsx:728-731`
  - **验收**：新增 `POST /admin/custom-orders/:id/artifacts/:artifactId/review`（`staff_proxy` 事后代确认，强校验操作人与证据留痕）与 `POST /store/custom-orders/:id/artifacts/:artifactId/review`（Bearer 客户自助确认 / 提修改意见）；Admin 交付物列表与 `apps/web` `"Ready for Review"` 卡片补齐对应交互按钮。
- [ ] **`[P1-06]` 社交新客设密/认领路径 + 定制收款确认邮件闭环落地**
  - **定位**：`apps/backend/src/adapters/medusa-customization-acl.ts:98-99,151`、`apps/web/src/components/CustomerSignInCard.tsx:96-130`、`apps/web/src/components/PaymentMethodSelector.tsx:204`、`apps/backend/src/lib/paid-notifications.ts:41`
  - **验收**：① `apps/web` 补齐「新客首次设密 / 邮箱验证码登录」认领通道，衔接后端 `resolveOrEnsureCustomer` 预建的客户记录；② 按下方老板拍板结果落地定制收款确认邮件（或发信落地前先修正 `PaymentMethodSelector.tsx:204` 承诺文案以免客诉）。
- [ ] **`[P2-02]` Admin 订单详情与退款弹窗透出每笔流水的「已退 / 在途 / 剩余可退额」**
  - **定位**：`apps/backend/src/modules/customization/queries.ts:79`、`apps/backend/src/admin/components/custom-orders/FinanceOutboxTab.tsx:513,545,585`
  - **验收**：`queries.ts:79` 聚合 `d4u_custom_refund` 返回每笔 `tranche` 的 `refunded_cents` 与 `pending_refund_cents`，财务退款弹窗默认展示并预填剩余可退上限。
- [ ] **`[P2-03]` 消除 `CsBillingTab` N+1 请求、跟单按单号/阶段筛选、交付物直传 R2**
  - **定位**：`apps/backend/src/admin/components/custom-orders/CsBillingTab.tsx:367-376`、`apps/backend/src/modules/customization/queries.ts:85`、`apps/backend/src/admin/components/custom-orders/OrderDetailDrawer.tsx:1170-1180`
  - **验收**：`GET /admin/custom-orders` 支持列表摘要字段或批量查询以消除大客户 N+1；跟单列表支持按 `order_no`（`CO_...`）与当前阶段筛选；交付物上传表单复用 R2 直传能力。
- [ ] **`[P2-04]` Outbox 监控补齐 `custom_payment_card.settled` 筛选与分页对齐**
  - **定位**：`apps/backend/src/admin/components/custom-orders/FinanceOutboxTab.tsx:81-92`、`apps/backend/src/admin/lib/custom-orders-api.ts:775-798`、`apps/backend/src/modules/customization/finance-queries.ts:25-28`
  - **验收**：前端补齐 `custom_payment_card.settled` 事件筛选与徽章；`finance-queries.ts` 对齐 `workbench-queries.ts` 在单一只读快照中返回 `{ ..., count, limit, offset }`。

### 4.3 待老板拍板的 1 项小决策

> [!IMPORTANT]
> **【待拍板决策 #1】定制收款确认邮件的发送归属（影响 `P1-06` 最终实现）**
>
> 当前 `apps/backend/src/lib/paid-notifications.ts:41` 已故意跳过定制单（防止触发老 RabbitMQ `order_paid` 队列），但 `apps/web/src/components/PaymentMethodSelector.tsx:204` 仍向客户承诺会发送收款确认邮件。请老板从以下两方案中二选一拍板：
>
> - **方案 1（Medusa 后端独立异步发信，推荐在 CRM 未就绪前采用）**：新建与 `order_paid` 彻底解耦的轻量定制收款邮件服务，复用现有 `PAID_SMTP_*` 配置，在 `custom_order.payment_recorded` / `custom_payment_card.settled` 入账后异步向客户发送英文收款回执（含订单进度与查看链接），不依赖外部系统进度即可立即上线闭环。
> - **方案 2（统一由下游 CRM / OMS 消费 Outbox 事件发信）**：Medusa 后端保持纯粹的事件源职责，由下游 CRM / OMS 订阅 `d4u_custom_outbox_event` 统一维护客户邮件模板与触达记录；但在下游完成联调上线前，须临时调整 `PaymentMethodSelector.tsx:204` 的承诺文案，避免客户未收到邮件产生客诉。
>
> **状态**：`- [ ]` 待老板确认（确认后回填裁决日期与选定方案）。

---

## 五、`apps/web` Step 2 标品商城前置基建与工程债务（TD-01 ~ TD-04）

### 5.1 Step 2 动手写标品页面前必须先落地的 6 项基建（`TD-04`）

> 评估确认 `apps/web` 的三层黑白高定 UI Token（`globals.css`、`components/layout/*`、`components/ui/*`）已具备直接承接全站标品商城的底座质量；但在编写首页、类目页、商品详情页（PDP）、购物车前，**必须先完成以下 6 项基础设施**，严禁把仅适用于定制单页的 `sessionStorage` 模式带入标品商城造成二次返工：

- [ ] **基建 1：客户会话与购物车持久化升级为 Next.js BFF Cookie**
  - 将标品客户登录态与 `cart_id` 从 `sessionStorage` 升级为 **`httpOnly; Secure; SameSite=Lax` Cookie**（经 Next.js Route Handler BFF 代理读写，支持 RSC 服务端渲染与跨标签页持久登录）；
  - 仅保留定制收银台在途支付意图引用（`d4u_pi_ref:*`）使用当前标签页 `sessionStorage`；
  - 同步补齐注册、找回密码、新客认领页。
- [ ] **基建 2：封装 `@medusajs/js-sdk` 统一数据访问层**
  - 引入 `@medusajs/js-sdk` 统一封装标品请求，而非在组件中散写裸 `fetch`；
  - 完整衔接后端已有高价值标品接口：`catalog-pricing`（秒杀配额）、`/store/carts/[id]/refresh`、`/store/payment-policy`、`/store/customers/me/wishlist`、`/store/shared-wishlist/[token]`、`/store/feedback`（R2 买家秀评价）、`/store/customers/me/legacy-orders`（过渡期只读历史查询）。
- [ ] **基建 3：SSR / ISR 标签化缓存与完整电商 SEO 体系**
  - 首页、类目页、PDP 全部采用 React Server Components + `fetch` 标签化按需重验证（`next: { tags: ['products', 'collections', ...] }`）；
  - 补齐动态 `generateMetadata`、`app/sitemap.ts`、`app/robots.ts`、Canonical URL 以及珠宝商品 `Product` / `AggregateRating` JSON-LD 结构化数据。
- [ ] **基建 4：`next.config.ts` 图片域名白名单与独立部署输出**
  - 在 `apps/web/next.config.ts` 配置 `images.remotePatterns` 放行 Cloudflare R2（`img.3654u.top`）及过渡期历史 COS（`img.365d4u.com`），逐步以 `next/image` 替换当前 `apps/web/src/components/OrderDetailClient.tsx:756` 等处的裸 `<img>`；
  - 开启 `output: 'standalone'` 以配合生产轻量化打包与 `systemd` 守护。
- [ ] **基建 5：全局错误边界、真实站内政策页与可观测性**
  - 补齐 `apps/web/src/app/error.tsx`、`not-found.tsx`、`global-error.tsx`；
  - 将 `apps/web/src/components/layout/SiteFooter.tsx:6-16` 指向 `https://www.365d4u.com` 的占位外链替换为真实站内页面（退换货政策、运费与保险、隐私条款、服务条款）；
  - 补齐 `/api/health` 健康检查探针与 Sentry / 结构化异常监控。
- [ ] **基建 6：预留标品代客下单 / 售后补差价的 Medusa 原生 Draft Order 支付链接入口**
  - 为原则 #2 中的「路径 3（标品代客 / 补差价链接）」预留路由结构与数据契约（基于 Medusa v2 原生 Draft Orders + 实体 SKU 锚点），彻底替代历史 `/payit/*` 在标品补差价场景的使用。

### 5.2 工程债务与未来原生 App 预留清单（`TD-01` ~ `TD-03` & `P2-05`）

| 编号 | 事项 | 仓库精确位置 | 当前状态与建议落地方案 | 追踪 |
|---|---|---|---|---|
| **TD-01** | 根仓库启用 npm workspaces 与跨端共享 `@d4u/contracts` | `packages/contracts/package.json:8-13`<br>`packages/customization-core/package.json:8-13`<br>`apps/web/src/lib/{store-api,format}.ts` | 当前 `packages/*` 无本地 `node_modules`，直接执行 `npx tsc --noEmit` 会误命中占位包退出码 `1`（须跑 `npm run typecheck`），且 `apps/web` 手工复制了 DTO 与金额工具。建议在仓库根启用 npm workspaces 打通 `npx tsc` 与 `@d4u/contracts` 跨端引用（同时保留 `sync-shared-packages.cjs` 兼容 `.medusa/server` 打包）。 | `- [ ]` |
| **TD-02** | 清理过期 `yarn` GitHub Actions CI 与 `.npmrc` 告警 | `apps/backend/.github/workflows/test-cli.yml:9-83`<br>`apps/backend/.npmrc:1-4` | 仓库已统一迁移至 `npm` + `package-lock.json` 并删除 `yarn.lock`，但 CI 仍在执行 `yarn install` 且未覆盖 `check:shared`、`test:payments`、`packages/*` 与 `apps/web` 测试；`.npmrc` 的 `public-hoist-pattern` 在 npm 下持续告警。需切换 CI 为全栈 npm 门禁并清理过期 `.npmrc` 项。 | `- [ ]` |
| **TD-03** | 客户可见定制单号 / 卡号短码化演进 | `apps/backend/src/workflows/customization/orders.ts:32`<br>`apps/backend/src/workflows/customization/cards.ts:41` | 当前对外单号为 `CO_<36位UUID>` / `CC_<36位UUID>`，过长不利于客服口播与私域沟通。建议后续在保持主键不变前提下演进为人类可读短单号（如 `CO-202612-8F3K9A`）。 | `- [ ]` |
| **P2-05** | 未来 iOS / Android 原生 App 支付与深链预规划 | `apps/backend/src/adapters/custom-payment-gateway.ts:164-186`<br>`apps/backend/src/workflows/customization/intents.ts:34-36` | Web 阶段保持 Oceanpayment Hosted 模式即可；立项移动端 App 时：① 在主域名挂载 `apple-app-site-association`（Universal Links）与 `assetlinks.json`（App Links）拦截 `/custom-payment/callback`，无需放开自定义 Scheme 白名单；② 为 `ocean_applepay` 扩展原生 PassKit `PKPaymentToken` Server-to-Server 通道并评估移动端长会话 Refresh Token。 | `- [ ]` |

---

## 六、数据重洗、上线切换与老服务拔线检查表（Runbook Checklist）

> 按真实上线推进时间顺序编排；每一阶段均须全部勾选验收通过后方可进入下一阶段。

### 6.1 阶段一：数据重洗清单（零脏数据进入纯净新站）

- [ ] **在售标品目录清洗**：全量扫描在售标品，剔除已废案的 `is_semi` 标记、`Deposit` 定金假变体以及 `full_payment_only` / `semi_full_payment_only` 冲突残留，确保所有标品变体价格、SKU、库存项 `requires_shipping = true` 完整一致。
- [ ] **Cloudflare R2 媒体完整性核对**：校验全部在售商品主图/细节图、买家秀图片与视频均已存在于 R2（`img.3654u.top`）且返回 HTTP `200`；彻底清理对历史 COS（`img.365d4u.com`）与失效外链的依赖。
- [ ] **客户基础档案导入与现代登录激活**：仅导入干净的客户基础档案（邮箱、姓名、地址等）至新库；引导老客通过「邮箱验证码 / 首次设置密码」完成账号激活，不再把历史 WP 密码哈希校验带入纯净新站。
- [ ] **历史订单物理隔离**：历史 WooCommerce 订单与老 `/payit/*` 账单**全部留在老库只读归档**，严禁混写入新库 Medusa `order` 表或新 `d4u_custom_*` 账本表；如需客户回查历史订单，仅通过只读快照或归档查询提供。

### 6.2 阶段二：SEO 与在投广告零损失清单（高危必检！）

- [ ] **全量导出当前线上 `www.365d4u.com` URL 资产**：从现有 WooCommerce 站、Google Search Console、Google Analytics 及自研 Ads Manager / Meta / Google Ads 导出全部在投广告落地页 URL、高频自然流量商品页（PDP）、分类页与专题页 URL。
- [ ] **新旧 Slug 逐一核对**：对照 `apps/web` Step 2 新路由与商品/分类 handle，标注完全一致的 URL 与路径变更的 URL。
- [ ] **生成并压测 301 永久重定向映射表**：在 Cloudflare / Nginx 边缘层配置所有变更路径的 `301 Moved Permanently` 规则，保留 `utm_*` / `gclid` / `fbclid` 等广告归因参数透传，并在切流前逐条脚本校验返回码与目标落地页 `200 OK`。
- [ ] **结构化数据与索引体检**：验证新站 `sitemap.xml`、`robots.txt`、Canonical 指向主域名 `https://www.365d4u.com` 且无 Staging `noindex` 误带入生产。

### 6.3 阶段三：Medusa `2.18.0 → 2.23.2` 生产数据库迁移预演清单

- [ ] **生产全量备份与独立还原库实跑**：取最新生产 PostgreSQL 物理/逻辑备份在隔离演练实例还原，执行 `npx medusa db:migrate`。
- [ ] **人工确认原生表字段变更**：显式确认 Medusa `2.18.0 → 2.23.2` 涉及的 `product_variant_inventory_item.required_quantity`（`integer → numeric`）交互确认提示（参见 `README.md:51`），记录锁表耗时与总执行时间；**严禁在无人值守 `nohup` 脚本中盲跑**。
- [ ] **核验自定义定制表迁移与数据完整性**：确认 4 个增量迁移（`Migration20261209000000.ts` ~ `Migration20261209093345.ts`）成功建立 10 张 `d4u_custom_*` 表、全部 `CHECK` 约束与局部唯一索引，且内置策略 `policy_b_default` 与 `policy_a_cumulative` 正确写入。
- [ ] **备份回滚预案就绪**：确认生产发布窗口的停写时间、数据库快照回滚命令及应用版本秒级回退方案已演练通过。

### 6.4 阶段四：真支付沙盒与外部系统联调清单

- [ ] **PayPal & Pay Later 真实沙盒闭环**：在 `testmedusa.365d4u.com` 完成单单支付、多单聚合卡支付、Webhook 回调（`PAYMENT.CAPTURE.COMPLETED`）、异常双扣转 `unallocated_needs_refund`、全额与部分原路退款实测。
- [ ] **Oceanpayment 信用卡 & Apple Pay 真实沙盒闭环**：实测 Hosted Page 跳转与签名验签、`$1,000` 限额拦截与管理员豁免放行、异步通知回调（`noticeUrl`）、部分退款与失败重试切换支付方式。
- [ ] **老业务零干扰回归验证**：同一域名下并行测试老 `/payit/*` 支付链接创建/付款/回调与老商城标品结账，确认与新定制回跳 `/custom-payment/callback` 零碰撞、老 `order_paid` 队列绝不收到定制单消息。
- [ ] **下游 CRM Inbox / OMS 接入 Outbox 验证**：下游服务接入 `d4u_custom_outbox_event` 推送端点，验证 **HMAC-SHA256 签名校验**、幂等键去重以及 `custom_order.promoted` / `payment_recorded` / `fully_paid` / `stage_unlocked` / `quote_revised` / `cancelled` / `refund_recorded` / `custom_payment_card.settled` 全事件消费。

### 6.5 阶段五：入口代理切流与老服务最终拔线条件

#### 上线切流期（新旧物理分家并行）
- [ ] **边缘代理精确分流上线**：Cloudflare / Nginx 将主站全部流量切换至纯净新站（`apps/web` + 新 Medusa 后端），**仅保留** `/payit/*` 及老账单必需的回跳/Webhook 路径反向代理回冻结运行的老服务。
- [ ] **业务侧停发老 `/payit/*` 链接**：全员客服切换至新 Admin `/app/custom-orders` 发放非标定制组合支付卡片（及 Step 2 标品原生 Draft Order 支付链接），老 `/invoices/new/` 置为只读查询态。

#### 最终拔线验收条件（4 项全部满足后执行拆迁）
- [ ] **条件 1（新站稳定）**：纯净新站标品商城与定制组合支付卡片在生产稳定运行至少 **2–4 周**，无资金对账差异、无 P0/P1 阻断故障。
- [ ] **条件 2（存量 `/payit/*` 清零）**：所有已发出的老 `/payit/*` 链接均已结清、退款完结或自然过期（经财务与运营联合签字确认）。
- [ ] **条件 3（下游彻底断奶）**：CRM / OMS / 报表 / 外部脚本全部完成迁移，连续观测 ≥ 14 天老 `/wp-json/*` 接口与老 RabbitMQ `order_paid` 队列有效消费流量归零。
- [ ] **条件 4（正式拔线与归档）**：删除 Cloudflare / Nginx 指向老服务的 `/payit/*` 代理规则 → 停机老服务并保留只读冷备归档数据库 → 确认纯净新代码库彻底不含第二章所列 7 大老业务包袱代码。
