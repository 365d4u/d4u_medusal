# Business Modules (`apps/backend/src/modules`)

> **架构红线（Step 1B 已生效）**：原有 12 个自定义空壳 Medusa Module（`staff-iam`、`legacy-content`、`sms-consent`、`customization`、`tracking`、`landing`、`category-page`、`stories`、`high-custom-pins`、`customer-account`、`storefront-checkout`、`unified-payment`）已在 Step 1B 全量从 `medusa-config.ts` 退壳，现以纯 TypeScript + `pg.Pool` 业务模块运行。

## 禁止事项

- **严禁**新建 Medusa Custom Module（`Module(...)`、`MedusaService(...)`）或在 `medusa-config.ts` 注册新的自定义业务模块。
- **严禁**新建 MikroORM / Medusa `model.define` Entity、RemoteLink 或旧式模块 `migrations/`（`Migration*.ts`、`npx medusa db:generate`、`npx medusa db:migrate`）。
- **严禁**在新业务模块或 `worker 69` 依赖链中导入 `@medusajs/*` 运行期包或 `ioredis`。

## 现行规范

- **业务逻辑**：按领域组织纯 TypeScript 模块与原生参数化 SQL（`pg.Pool`）；`medusa-config.ts` 仅保留 Medusa 原生 Provider（`r2-file`、`paypal`、`oceanpayment`）。
- **数据库迁移**：所有新表与结构变更一律直写 `apps/backend/src/db/migrations/YYYYMMDDHHMMSS_<domain>_<action>.sql`，发版前经 `packages/db-migrate`（`npm run sql:migrate`）独立执行；历史 `src/migrations/Migration*.ts` 仅保留作既有基线与测试兼容，禁止继续追加。
- **异步与定时任务**：一律注册到 `apps/backend/src/worker/` 由 `worker 69`（Graphile Worker）执行，禁止在 `apps/backend/src/jobs/` 新增定时任务。
