# Oceanpayment BNPL Extension Slot Guide (Klarna & Cash App Afterpay)

> **Purpose / 文档目的**：本指南用于后续同事在 `main` 分支上补齐 **Oceanpayment Klarna** 与 **Oceanpayment Cash App Afterpay** 对接。前端图标资源、共享注册表与 UI 槽位（Slot）均已提前就位并默认隐藏；后端完成接入并上线后，只需按本清单启用对应配置即可平滑放量。

---

## 1. Current State & Reserved Frontend Slots / 当前状态与已预留前端槽位

目前线上默认展示 **12 个已激活支付与安全徽章**，**Klarna 与 Afterpay 默认完全隐藏**，避免用户看到未对接完成的支付方式。

| Layer | File | What Is Already Reserved / Ready |
|---|---|---|
| **R2 CDN Assets** | `apps/web/src/lib/site-assets.ts` | `SITE_UI_ASSETS.paymentBadges` 已收录 12 个活跃徽章 + 1 个预留 `klarna` 徽章（`https://img.3654u.top/c365/site-assets/payment-badges/klarna.png`，200×128，2x Retina，`Cache-Control: public, max-age=31536000, immutable`）。如需 Afterpay 徽章图片，可按同样规格（200×128，圆角半径 16px）上传至 `c365/site-assets/payment-badges/afterpay.png` 并在 `site-assets.ts` 中新增 `afterpay` 字段。 |
| **Shared Registry & Flags** | `apps/web/src/lib/payment-methods-registry.ts` | 1. `ENABLED_BNPL_METHODS = { klarna: false, afterpay: false }`：默认全 `false`。<br>2. `FOOTER_PAYMENT_BADGES`：按原 `www.365d4u.com` 顺序排列 13 个槽位，其中 **#10 Klarna** 受 `ENABLED_BNPL_METHODS.klarna` 控制。<br>3. `CARD_NETWORK_LABELS` & `CARD_NETWORK_SUMMARY` & `CARD_NETWORK_BADGES`：完整 8 大卡组织（Visa, Mastercard, Maestro, JCB, AMEX, Diners Club, Discover, UnionPay）。<br>4. `resolvePaymentMethodDisplay(providerId)`：已内置 `pp_oceanpayment-klarna_oceanpayment`（Klarna 徽章 + `Pay Later` 文案）和 `pp_oceanpayment-afterpay_oceanpayment`（Afterpay 品牌标签 + `Pay in 4` 文案），并明确标记 **`subjectToOceanCardLimit: false`**。 |
| **Global Footer** | `apps/web/src/components/layout/SiteFooter.tsx` | 已接入 `getActiveFooterPaymentBadges()`。当 Klarna 后端上线后，将 `ENABLED_BNPL_METHODS.klarna` 改为 `true`（或按接口能力传入 override），页脚自动在 Discover 与 UnionPay Debit Card 之间展示 Klarna 徽章，无需改 JSX。 |
| **Invoice Checkout (`/pay/[token]`)** | `apps/web/src/lib/invoice-api.ts`<br>`apps/web/src/components/InvoiceCheckoutClient.tsx` | 1. `ALLOWED_INVOICE_PROVIDERS` 与 `resolveInvoicePaymentMethods()` 已识别 `pp_oceanpayment-klarna_oceanpayment` 与 `pp_oceanpayment-afterpay_oceanpayment`。<br>2. **默认零暴露**：仅当后端 `invoice.payment_methods` 返回对应 provider 且 `enabled === true` 时才渲染，且不受 `ocean_allowed`（`$1000` 信用卡限额）拦截。<br>3. `InvoiceCheckoutClient.tsx` 中 `handleSubmitPayment` 已标出 `isInvoiceBnplProvider(selectedProvider)` 接入点，待后端确定 Klarna/Afterpay 是 Hosted Form Redirect 还是 `approval_url` 跳转后补上跳转逻辑（务必保持域名白名单校验）。 |
| **Custom Payment Card Selector** | `apps/web/src/components/PaymentMethodSelector.tsx` | 已接入 `resolvePaymentMethodDisplay()` 展示 8 大卡组织徽章与文案，并预留 `extraMethods` / `selectedExtraProviderId` / `onSelectExtraProvider` props，供未来自定义付款卡开启 BNPL。 |
| **Standard Cart Checkout (`/checkout`)** | `apps/web/src/components/checkout/CheckoutPageClient.tsx` *(follow-up hook on `main`)* | 为避免与并行分支冲突，本任务未修改 `CheckoutPageClient.tsx`。在 `main` 合并后只需 2 处小改动：<br>1. 引入 `resolvePaymentMethodDisplay` & `isOceanCardLimitProvider`（来自 `@/lib/payment-methods-registry`），替换硬编码的 `subtitle` 与 `method.id.startsWith('pp_oceanpayment')` 限额判断（**见第 3 节限额注意事项**）。<br>2. 同步 `apps/web/src/lib/cart-api.ts` 中的 `StorefrontProviderId` 类型并补充 BNPL 跳转动作分支。 |

---

## 2. Backend Integration Checklist (`apps/backend`) / 后端对接清单

参考历史 WooCommerce 生产配置：老站分别通过 **`oceanpayment_klarana`**（注意老插件原拼写 `klarana`）和 **`oceanpayment_afterpay`** 接入 Oceanpayment 独立终端（Terminal + SecureCode），且 **两者均不受 `$1000` 信用卡单笔限额限制**。

按以下顺序在 `apps/backend` 补齐：

### Step 1: Register Payment Providers (`medusa-config.ts` & `src/modules/oceanpayment/`)
1. **`apps/backend/medusa-config.ts`**
   - 在 `oceanpayment` provider `options` 中透传 Klarna / Afterpay 独立终端环境变量（供 `runtime_config: false` 或初始回退使用）：
     - `klarna_terminal: process.env.OCEAN_KLARNA_TERMINAL`
     - `klarna_secure_code: process.env.OCEAN_KLARNA_SECURE_CODE`
     - `afterpay_terminal: process.env.OCEAN_AFTERPAY_TERMINAL`
     - `afterpay_secure_code: process.env.OCEAN_AFTERPAY_SECURE_CODE`
2. **`apps/backend/src/modules/oceanpayment/service.ts` & `index.ts`**
   - 继承 `OceanPaymentProvider` 新增两个子类（与现有 `OceanApplePayProvider` 保持同一模式）：
     - `OceanKlarnaProvider`: `static identifier = "oceanpayment-klarna"`, `protected method = "Klarna"`（请以 Oceanpayment 商户后台/技术文档确认 `methods` 字段精确值，例如 `Klarna`）。
     - `OceanAfterpayProvider`: `static identifier = "oceanpayment-afterpay"`, `protected method = "Afterpay"`（请确认 Oceanpayment 文档要求值，例如 `Afterpay` / `Clearpay`）。
   - 在 `apps/backend/src/modules/oceanpayment/index.ts` 的 `services` 数组中导出这两个 provider，Medusa 将自动注册为：
     - `pp_oceanpayment-klarna_oceanpayment`
     - `pp_oceanpayment-afterpay_oceanpayment`
   - 在 `credentials()` 与 `initiatePayment()` 中按 `this.method` 读取对应的 `klarna` / `afterpay` 连接配置与 `terminal`/`secure_code`；若 Klarna/Afterpay 使用 Hosted Redirect（非 Embedded SDK），请参考 `oceanHostedSessionFields`（`src/modules/oceanpayment/session.ts`）生成签名字段并返回受控的 `action_url` 或跳转载荷。
   - **重要**：在 `initiatePayment()` 中 **仅对 `Credit Card` 与 `ApplePay` 调用 `assertOceanSessionAllowed(...)`**，**不要** 对 Klarna / Afterpay 套用 `$1000` 信用卡限额！

### Step 2: Runtime Connections & Admin Settings (`payment-connections.ts` & `store-management.ts`)
1. **`apps/backend/src/lib/payment-connections.ts`**
   - 在 `Connections` 类型、`environmentConnections()`、`redactConnections()`、`validateConnections()`、`connectionAvailability()` 与 `configuredPaymentOptions()` 中扩展 `klarna` 与 `afterpay` 分组：
     - 每组包含 `{ enabled: boolean; terminal: string; secure_code: string }`（共用 `ocean.account` 与 `ocean.environment`）。
     - `connectionAvailability()` 补充：
       - `'pp_oceanpayment-klarna_oceanpayment': value.klarna.enabled`
       - `'pp_oceanpayment-afterpay_oceanpayment': value.afterpay.enabled`
2. **`apps/backend/src/lib/store-management.ts`**
   - 在 `PAYMENT_METHODS` 中追加 Klarna 与 Cash App Afterpay（注意同步更新 `validatePaymentSettings()` 中硬编码的 `input.methods.length !== 3` 校验，改为与 `PAYMENT_METHODS.length` 对齐，并兼容旧配置向后迁移）。

### Step 3: Policy & `$1000` Card Cap Exemption (`payment-policy.ts`, `cart.ts`, `invoices.ts`)
> **Critical Business Rule / 关键业务规则**：老站 WooCommerce 中 `oceanpayment_klarana` 与 `oceanpayment_afterpay` **不适用 `$1000` 信用卡单笔限额**。

检查并收窄所有“误用前缀判断”的地方：
- **`apps/backend/src/lib/payment-policy.ts`**：保持 `oceanPolicy` / `oceanAllowed` 仅针对卡与 Apple Pay；不要让 BNPL 走 `assertOceanAllowed`。
- **`apps/backend/src/modules/storefront-checkout/cart.ts`**（第 73 行附近）：当前写作 `provider.startsWith('pp_oceanpayment') && !oceanAllowed(...)`，**必须收窄为仅检查 `pp_oceanpayment_oceanpayment` 与 `pp_oceanpayment-applepay_oceanpayment`**，否则 `>= $1000` 订单会误拦截 Klarna / Afterpay！
- **`apps/backend/src/lib/invoices.ts`**：在允许的 invoice provider 列表中加入 Klarna / Afterpay，同时区分 `OCEAN_CARD_LIMIT_PROVIDERS`（仅 Card + Apple Pay）与所有 Ocean provider。
- **`apps/web/src/components/checkout/CheckoutPageClient.tsx`**：将 `method.id.startsWith('pp_oceanpayment')` 替换为 `isOceanCardLimitProvider(method.id)`（来自 `payment-methods-registry.ts`）。

### Step 4: Webhook Routing, Receipts, Woo Compat & Emails
1. **`apps/backend/src/api/webhooks/oceanpayment/route.ts`**
   - 当前第 13 行仅区分 `data.methods === "ApplePay"` 与默认信用卡。接入 BNPL 后必须按 `data.methods` 精确路由至对应 provider：
     - `"ApplePay"` → `"oceanpayment-applepay_oceanpayment"`
     - `"Klarna"` → `"oceanpayment-klarna_oceanpayment"`
     - `"Afterpay"` → `"oceanpayment-afterpay_oceanpayment"`
     - 其他（`"Credit Card"`）→ `"oceanpayment_oceanpayment"`
   - 在 `OceanPaymentProvider.getWebhookActionAndData()` 中同步匹配对应 `provider_id` 前缀（`pp_oceanpayment-klarna_` / `pp_oceanpayment-afterpay_`）并复用 `ocean-receipt:<session_id>` 验签与 `recordOceanNotice()` 落库流程。
2. **Receipt / Paid Notifications / WooCommerce Sync**
   - `apps/backend/src/lib/invoice-payment-status.ts`（已使用 `startsWith('pp_oceanpayment')`，兼容 `ocean-receipt:<session_id>`）
   - `apps/backend/src/lib/paid-notifications.ts`（补充 Klarna / Afterpay 的 `method` 映射与凭据选择，不能落入 `apple ? ... : ocean` 的二元分支！）
   - `apps/backend/src/lib/woocommerce-contract.ts`（映射回老站 Woo 标识：`oceanpayment_klarana` / `oceanpayment_afterpay`，便于历史对账一致）
   - `apps/backend/src/lib/customer-paid-email.ts` & `apps/backend/src/lib/invoice-activity.ts`（将两个新 provider ID 加入白名单）

---

## 3. Flipping BNPL Live on Frontend / 前端一键开启步骤

当上述后端在 staging/production 验证完毕后，前端仅需：

1. **开启页脚 Klarna 徽章**：在 `apps/web/src/lib/payment-methods-registry.ts` 将 `ENABLED_BNPL_METHODS.klarna` 设为 `true`（如需要展示 Afterpay 页脚徽章，上传 `afterpay.png` 到 R2 并追加至 `FOOTER_PAYMENT_BADGES`）。
2. **接通提交跳转**：在 `apps/web/src/components/InvoiceCheckoutClient.tsx` 的 `isInvoiceBnplProvider(selectedProvider)` 分支与 `apps/web/src/components/checkout/CheckoutPageClient.tsx` 中接通 Oceanpayment Hosted Form / Redirect 跳转（仅允许白名单 Oceanpayment 官方域名）。
3. **验证回归测试**：更新并运行 `apps/web` 与 `apps/backend` 全量测试，确认：
   - 订单 `< $1000`：PayPal + Apple Pay + Credit/Debit Card + Klarna + Afterpay 均可选；
   - 订单 `>= $1000`：Credit/Debit Card 与 Apple Pay 显示 `Over Card Limit`，而 **PayPal、Klarna、Afterpay 均正常可用**；
   - Webhook 回调、收据页（`/pay/[token]`）、订单邮件与管理后台支付连接设置均可正常闭环。
