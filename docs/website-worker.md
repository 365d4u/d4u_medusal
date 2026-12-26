# 网站后台任务与 Tracking 切换

网站共用一个 `d4u-medusa-worker` 进程和同库 `d4u_medusa.graphile_worker`。业务状态、操作台统计和脱敏投递记录仍来自 `d4u_tracking_outbox_event` 和 `d4u_tracking_delivery_log`。不对 Medusa 表做 DDL 或增加触发器。独立进程只读查询客户、订单和账单所需字段，复用原有付款人核验和 Adapter，不加载 Medusa 的应用启动流程。

| 后端和 Worker 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `TRACKING_DELIVERY_ENGINE` | `legacy` | 仅精确值 `graphile_worker` 启用新链路。默认后端不访问任务 Schema。没有启用的任务时独立进程正常退出。 |
| `WEBSITE_WORKER_CONCURRENCY` | `5` | 单进程并发数，1 到 100。共享 PG 池上限为并发数加 3。 |
| `WEBSITE_WORKER_POLL_INTERVAL_MS` | `2000` | 通知之外的兜底轮询间隔，正整数毫秒。 |
| `WEBSITE_WORKER_AUTO_MIGRATE` | `false` | 仅 `true` 允许启动时自动建表或升级。默认要求迁移版本与依赖匹配。 |

## 上线、观察与回滚

1. 按[现有发布流程](production-deployment.md)打包 backend，保留默认引擎。确认同一 Release 含更新后的锁文件、生产依赖及 `.medusa/server/src/worker/{migrate,index}.js`。主机无需编译。核对模板的服务账号、Node 路径、内存限额和数据库连接预算。现有工作流不负责安装或重启新增 unit。
2. 在已授权的环境，使用对应版本 Node 和后端工作目录 `apps/backend`，确认 `DATABASE_URL` 指向目标业务库。单独执行一次 `npm run worker:migrate`，调用官方幂等迁移。确认任务 Schema 的权限与版本可用，再启用生产者。不要在尚未迁移的库启用新引擎，否则 Outbox 与任务会一起回滚。
3. 在隔离环境先验证 `ANALYTICS_ZERNIO_ENABLED=false`、`ANALYTICS_ZERNIO_MODE=dry_run` 和 GA4 dry run。核对两进程的 `NODE_ENV`、`BUSINESS_ENVIRONMENT`、`ANALYTICS_STOREFRONT_ORIGIN`、`ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS`、各渠道开关、凭据和模式一致。生产切换只改引擎，保持原有渠道配置。切勿用生产待发记录演练 dry run，预览会进入需手动重放的终态。
4. 将环境文件的引擎改为 `graphile_worker`，安装[服务模板](../deploy/systemd/d4u-medusa-worker.service)，重载 systemd 后启用单个 Worker，等价入口为 `npm run start:worker`。确认日志出现 `started`，再滚动重启 backend。旧进程保留旧环境，过渡期共享同一业务租约。每次切换 backend Release 都要同步重启 Worker，核对实际进程目录与版本。
5. 在 `/app/tracking` 核对各渠道结果、队列积压、失败率和重放。巡检每分钟最多恢复 25 条停留两分钟以上的到期记录，跳过仍有任务或有效租约的记录。后台批量 dispatch 立即补入到期孤儿，单条 replay 重置重试计数并替换为立即执行。两者的 processed 均表示已安排数。Worker 日志只记录固定事件和级别，诊断时只查任务数量、锁龄与业务脱敏摘要。
6. 回滚时先停 Worker，等 `draining`、`stopped`，再将引擎改为 `legacy` 并滚动重启 backend，确认恢复分钟轮询。不删除任务或 Schema。恢复新引擎时，已完成或终态的旧任务会空操作。若进程被强杀，业务租约两分钟过期，Graphile 自身的异常锁可能需四小时以上才自动释放，需监测各队列锁龄。

## 开发与验证

- 新业务在 `src/worker/registry.ts` 注册任务，标识按 `业务域.动作` 命名。将事务中的 `pg.PoolClient` 直接传入 `enqueueWebsiteJob`，独立任务可传 Pool。只传业务行 ID，禁止把客户资料、密钥放入 job、队列名或异常。定时任务可用 Graphile crontab 指向同一注册表。
- 优先级从高到低为 10（验证码和回执）、20（订单通知）、50（转化）、80（维护）。同名队列串行。Tracking 使用两条 server 队列和一条 Store 队列，默认保留两个并发位置供其他业务使用。每条事件并行分发，按渠道和模式跳过成功记录，沿用原有 HTTP 超时。
- 默认首次加六次重试。可重试失败落业务日志后抛出固定异常，Graphile 负责指数退避。业务表镜像预计重试时间供操作台和回滚使用。供应商要求更长等待时按 Retry-After 延后。终态失败保留 `failed` 或 `partial_failed` 且 `next_retry_at IS NULL`。外部服务已接收而进程未写完日志就崩溃时，仍需依靠目标端事件 ID 去重。
- 本地准备 Node 22.22+ 和 PATH 中的 PostgreSQL 17 工具，按后端构建配置执行 `npm ci`、`npm run build`、`npm run test:tracking-worker`。测试只使用临时 Unix socket，自动初始化、停止并删除 PG 数据目录。升级 Graphile 时重测迁移保护、退避时间与队列行为，升级 Medusa 时复核 Tracking HTTP 集成测试中的只读投影。
