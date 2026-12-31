# P0 Woo Mobile & CRM Woo 兼容插件边界 (`src/plugins/woo-compat`)

> **P0 受保护现役契约**：本插件层涵盖全站 **100% 现役人工账单创单**（CRM Woo 兼容创单）与 Woo Mobile App 现役接入。
> **严禁**当作旧 Woo 残留误删、破坏或改动其运行时 URL、请求头、单跳 `X-Forwarded-For` 校验、`/payit/` 外部契约或响应体。

## 架构单向依赖约束

```
核心业务层 (src/server/**, src/modules/**, 非 woocommerce* 的 src/lib/**)
        ▲
        │  单向允许调用核心服务（禁止反向 import）
        │
P0 Woo 兼容插件层 (src/plugins/woo-compat/**, src/compat/woo-mobile/**,
                  src/lib/woocommerce-*.ts, src/api/wp-*, src/api/xmlrpc.php)
```

- 核心业务模块（`src/server/**`、`src/modules/**`、非 `woocommerce*` 的 `src/lib/**`）**严禁**反向导入 `src/compat/woo-mobile/**` 或 `src/plugins/woo-compat/**`（已由 `tests/step2a-fastify-coprocess.test.ts` 与 `tests/step2b1-fastify-domains.test.ts` 静态扫描强门禁）。
- Fastify 共进程（`src/server/core/routes-manifest.ts`）**严禁**注册任何 `/wp-json/*`、`/wp-admin*`、`/wp-login.php`、`/xmlrpc.php` 路径；所有 Woo/CRM 请求 100% 原流透传至现有 Express 栈，确保原始请求体与单跳 `X-Forwarded-For` 零篡改。
- 注：两处核心邮件/告警模块（`src/lib/payment-success-email.ts`、`src/lib/website-order-alert.ts`）当前仅引用纯函数 `orderSource`（来自 `src/lib/woocommerce-contract.ts`），`src/api/admin/legacy-orders/route.ts` 引用 `WooRepository`；在未来彻底删除 `woocommerce-*.ts` 前，先将 `orderSource` 抽回中立账单模块即可完全解耦。

## 双特性开关（Feature Flags）

| 开关 | 作用域 | 默认 / 关闭后行为 |
| --- | --- | --- |
| `WOO_MOBILE_ENABLED` | Woo Mobile App 发现、配对、应用密码、订单写路径与统计报表（`src/compat/woo-mobile/*`） | 仅 `=== 'true'` 启用；关闭后移动端专属路由返回 `404`，共享订单 `GET /wp-json/wc/v3/orders*` 回落原 Woo 读通道 |
| `WOO_COMPAT_CREATE_ENABLED` | CRM 人工账单兼容创单（`POST /wp-json/cus365d/v1/auto_create_order`，配合 `WOO_CRM_WORKER_IPS` + 本机单跳 `X-Forwarded-For`） | 仅 `=== 'true'` 且匹配 `WOO_CRM_WORKER_IPS` 启用；关闭或非信任来源返回 `410 LEGACY_WOO_RETIRED` |

## 完整资产清单

### 1. 插件边界与元数据
- `apps/backend/src/plugins/woo-compat/README.md`
- `apps/backend/src/plugins/woo-compat/index.ts`

### 2. Woo Mobile 兼容实现（18 个文件）
- `apps/backend/src/compat/woo-mobile/README.md`
- `apps/backend/src/compat/woo-mobile/analytics.ts`
- `apps/backend/src/compat/woo-mobile/auth-http.ts`
- `apps/backend/src/compat/woo-mobile/auth.ts`
- `apps/backend/src/compat/woo-mobile/dashboard-settings.ts`
- `apps/backend/src/compat/woo-mobile/discovery.ts`
- `apps/backend/src/compat/woo-mobile/handlers.ts`
- `apps/backend/src/compat/woo-mobile/leaderboards.ts`
- `apps/backend/src/compat/woo-mobile/middlewares.ts`（在 `src/api/middlewares.ts` 中通过 `...wooMobileMiddlewares` 单行挂载）
- `apps/backend/src/compat/woo-mobile/order-contact.ts`
- `apps/backend/src/compat/woo-mobile/order-input.ts`
- `apps/backend/src/compat/woo-mobile/order-notes.ts`
- `apps/backend/src/compat/woo-mobile/order-response.ts`
- `apps/backend/src/compat/woo-mobile/order-routes.ts`
- `apps/backend/src/compat/woo-mobile/order-search.ts`
- `apps/backend/src/compat/woo-mobile/orders.ts`
- `apps/backend/src/compat/woo-mobile/products.ts`
- `apps/backend/src/compat/woo-mobile/response.ts`

### 3. CRM Woo 兼容与共享契约库（6 个文件）
- `apps/backend/src/lib/woocommerce-contract.ts`
- `apps/backend/src/lib/woocommerce-crm-invoice.ts`
- `apps/backend/src/lib/woocommerce-http.ts`
- `apps/backend/src/lib/woocommerce-logging.ts`（`medusa-config.ts` 中挂载日志脱敏）
- `apps/backend/src/lib/woocommerce-repository.ts`
- `apps/backend/src/lib/woocommerce-snapshot.ts`

### 4. HTTP 路由入口（26 个 `route.ts`）
- **CRM 现役人工账单创单 & 状态查询（P0 核心）**：
  - `apps/backend/src/api/wp-json/cus365d/v1/auto_create_order/route.ts` (`POST`)
  - `apps/backend/src/api/wp-json/cus365d/v1/get_order_status/route.ts` (`GET`, `POST`)
- **WordPress / Woo Mobile 发现、登录与配对**：
  - `apps/backend/src/api/wp-login.php/route.ts`
  - `apps/backend/src/api/xmlrpc.php/route.ts`
  - `apps/backend/src/api/wp-admin/route.ts`
  - `apps/backend/src/api/wp-admin/admin-ajax.php/route.ts`
  - `apps/backend/src/api/wp-admin/authorize-application.php/route.ts`
  - `apps/backend/src/api/wp-json/route.ts`
  - `apps/backend/src/api/wp-json/wp/v2/users/me/route.ts`
  - `apps/backend/src/api/wp-json/wp/v2/users/me/application-passwords/route.ts`
  - `apps/backend/src/api/wp-json/wp/v2/users/me/application-passwords/[uuid]/route.ts`
- **Woo REST v3 & Analytics & Admin**：
  - `apps/backend/src/api/wp-json/wc/v3/orders/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/orders/[id]/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/orders/[id]/notes/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/products/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/reports/orders/totals/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/settings/general/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/settings/wc_admin/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/settings/wc_admin/[id]/route.ts`
  - `apps/backend/src/api/wp-json/wc/v3/system_status/route.ts`
  - `apps/backend/src/api/wp-json/wc-admin/onboarding/tasks/route.ts`
  - `apps/backend/src/api/wp-json/wc-analytics/leaderboards/route.ts`
  - `apps/backend/src/api/wp-json/wc-analytics/leaderboards/products/route.ts`
  - `apps/backend/src/api/wp-json/wc-analytics/reports/orders/stats/route.ts`
  - `apps/backend/src/api/wp-json/wc-analytics/reports/products/route.ts`
  - `apps/backend/src/api/wp-json/wc-analytics/reports/revenue/stats/route.ts`

### 5. 独立 Nginx 配置片段
- `deploy/domains/www-woo-mobile.inc`（由 www TLS server 单行 `include` 引入）

---

## 未来一键干净下线操作清单（关开关灰度 → 物理删除）

> 仅在业务确认 CRM 人工账单创单与 Woo Mobile App **100% 切换完毕**后按序执行：

1. **阶段一：关开关灰度观察（零代码改动、秒级可回滚）**
   - 将环境变量 `WOO_MOBILE_ENABLED=false`，观察 7–14 天确认无移动端有效流量及告警。
   - 确认 CRM 全面切换新创单通道后，将 `WOO_COMPAT_CREATE_ENABLED=false`，观察确认 `/wp-json/cus365d/v1/auto_create_order` 零调用。
2. **阶段二：抽离纯工具引用（若仍保留历史邮件/遗留订单页）**
   - 将 `orderSource` 从 `src/lib/woocommerce-contract.ts` 抽离至中立账单模块，更新 `src/lib/payment-success-email.ts` 与 `src/lib/website-order-alert.ts`；若不再需要 `/admin/legacy-orders`，同步下线该页。
3. **阶段三：物理删除插件目录与 1 行 Nginx include**
   - 从 `www` 站点 Nginx 配置删除 `include .../www-woo-mobile.inc;` 这一行并删除 `deploy/domains/www-woo-mobile.inc`，执行 `nginx -t && nginx -s reload`。
   - 从 `apps/backend/src/api/middlewares.ts` 移除 `wooMobileMiddlewares` 与 `/wp-json/cus365d/v1/*` 解析器两处挂载；从 `apps/backend/medusa-config.ts` 移除 `registerWooLogRedaction`。
   - 物理删除：
     - `apps/backend/src/plugins/woo-compat/`
     - `apps/backend/src/compat/woo-mobile/`
     - `apps/backend/src/lib/woocommerce-*.ts`
     - `apps/backend/src/api/wp-json/`、`apps/backend/src/api/wp-admin/`、`apps/backend/src/api/wp-login.php/`、`apps/backend/src/api/xmlrpc.php/`
   - 删除对应 Woo 兼容单测（`apps/backend/tests/woo-mobile*.test.ts`、`woocommerce-compat.test.ts`）并更新部署预检脚本。
   - 运行 `npm run typecheck && npm run build && npm run test:payments`，验证核心链路零残留。
