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

## SQL 版本迁移（已生效规范）

12 个自定义空壳 Medusa Module 已在 Step 1B 全量退壳，严禁再新建空壳模块、MikroORM 迁移类（`apps/backend/src/migrations/Migration*.ts`）、模块 `migrations/` 重导出桩，或对 `d4u_*` 表执行 `npx medusa db:migrate`。

1. 所有新表与改表一律直写原生幂等 SQL 文件：`apps/backend/src/db/migrations/YYYYMMDDHHMMSS_<domain>_<action>.sql`（14 位全局唯一 UTC 时间戳 + 小写下划线命名；禁止在迁移中删表）。
2. 每个 `.sql` 文件由 `packages/db-migrate`（仅 `node + pg`）在独立事务内执行，以 `public.d4u_schema_migrations` 记录版本、PostgreSQL 咨询锁防并发、SHA-256 校验防篡改；含 `CREATE INDEX CONCURRENTLY` 等不可事务化语句的文件必须在首行声明 `-- d4u:transaction=false`。
3. 发版前对目标库独立执行 `npm run sql:migrate`（状态只读检查：`npm run sql:migrate:status`）。**生产 CI 严禁自动运行迁移。**
4. `165` 后端与 `worker 69` 进程启动均执行只读门禁 `assertMigrationsCurrent`，存在待执行、被篡改或非法命名 `.sql` 迁移时直接拒绝启动，严禁在进程内自动执行迁移。
