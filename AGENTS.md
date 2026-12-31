# 365D 统一技术栈约束清单与 Medusa 第 0 步架构止损红线

2026-12-31 决定，全仓适用。未经老板批准，严禁引入 Golden Stack 以外的框架。

## Medusa 第 0 步：冻结扩展，逐步撤离至完全自建

- 严禁新增 Medusa Custom Module、Medusa Workflow、RemoteLink、MikroORM Entity 或 `apps/backend/src/jobs/*` 内置 Cron。
- 新增业务逻辑一律使用纯 TypeScript + `pg.Pool`，禁止导入任何 `@medusajs/*` 包。
- 新增异步和定时任务一律交给 `worker 69`（Graphile Worker）。严禁新增 BullMQ、`node-cron` 或 Medusa 内置 Cron。

## P0 受保护现役契约：Woo Mobile App & CRM Woo 兼容创单

- `/wp-json/cus365d/v1/{auto_create_order,get_order_status}`、`compat/woo-mobile/*`、`deploy/domains/www-woo-mobile.inc` 与 `/payit/` 外部契约承担全站 **100% 现役人工账单创单**，短期绝不下架，严禁当作旧 Woo 残留误删、破坏或漏测。
- 后续重构须将其收拢为**单向依赖的独立插件层**（核心业务模块严禁反向 import 插件层），配合双开关（`WOO_MOBILE_ENABLED` / `WOO_COMPAT_CREATE_ENABLED`）与独立 Nginx 片段（`deploy/domains/www-woo-mobile.inc`），确保未来业务切换完毕后可一键干净下线。

## 365D 统一技术栈（Golden Stack）

- **语言与运行时**：TypeScript + Node.js 22 LTS。运维脚本沿用现有 Python。
- **后端 HTTP**：Node.js 主后端统一用 Fastify。仅 Cloudflare Workers 边缘场景可用 Hono。禁止新引入 Express、NestJS、Koa 等其他 Node HTTP 框架或用 `node:http` 手写路由。
- **BFF**：`apps/web` 和 `apps/admin` 的 Next.js BFF 仅做薄代理和 Cookie 处理，禁止承载重业务逻辑。
- **数据库**：PostgreSQL 17 + 原生 `pg.Pool`，使用参数化 SQL。禁止新增 MikroORM、Prisma、Drizzle、TypeORM 等重型 ORM。
- **前端**：主站和运营台统一用 Next.js 15 App Router + React 19 + Tailwind v4 + shadcn/ui。禁止引入第二套 UI 组件库。
- **白名单特例**：静态营销落地页用 Astro（`apps/lp`），重媒体转码用 Cloudflare Containers（`apps/media-processor`）。
- **构建打包**：后端和 Worker 统一用 `esbuild` / `tsc`。

## SQL 版本迁移

### 过渡期（Step 1 共享迁移包上线前）

严禁为运行迁移新建空壳 Medusa Module。`apps/backend` 新增表按以下步骤处理。

1. 在 `apps/backend/src/migrations/Migration<YYYYMMDDHHMMSS>.ts` 编写同名迁移类，时间戳全局唯一。`up()` 仅用 `this.addSql(...)` 执行原生幂等 SQL，`down()` 留空，禁止删表。
2. 在 `apps/backend/src/modules/` 下的既有空壳模块中放一行重导出桩。支付和商贸放在 `unified-payment/migrations/`，客户和订单放在 `customer-account/migrations/`。
3. 发版前对目标库独立执行 `npx medusa db:migrate --skip-links --skip-scripts`。**生产 CI 严禁自动运行迁移。**

### Step 1 全仓目标

自建极简共享迁移包，仅用 `node + pg`。每个 `.sql` 文件使用全局唯一时间戳，以 `d4u_schema_migrations` 表记录版本，用 PostgreSQL 咨询锁防止并发迁移，用 SHA-256 校验防篡改。每个文件独立运行一个事务，含 `CONCURRENTLY` 的迁移文件在事务外运行。进程启动时设置只读门禁，迁移版本检查未通过则阻止启动，禁止自动执行迁移。
