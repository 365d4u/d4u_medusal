# 网站后台任务与 Tracking 切换

网站共用一个 `d4u-medusa-worker` 进程和同库 `d4u_medusa.graphile_worker`。业务状态、操作台统计和脱敏投递记录仍来自 `d4u_tracking_outbox_event` 和 `d4u_tracking_delivery_log`。不对 Medusa 表做 DDL 或增加触发器。独立进程只读查询客户、订单和账单所需字段，复用原有付款人核验和 Adapter，不加载 Medusa 的应用启动流程。

| 后端和 Worker 配置 | 默认值 | 作用 |
| --- | --- | --- |
| `TRACKING_DELIVERY_ENGINE` | `legacy`（生产必须 `graphile_worker`） | 仅精确值 `graphile_worker` 启用新链路。原 `src/jobs/tracking-outbox.ts` 已在 Step 1C-2 删除，生产启动强校验该值必须为 `graphile_worker`。 |
| `CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE` | `legacy`（生产必须 `graphile_worker`） | 定制单出站。原 `src/jobs/custom-order-outbox.ts` 已删除，生产启动强校验必须为 `graphile_worker`。 |
| `ORDER_CENTER_EVENTS_DELIVERY_ENGINE` | `legacy`（启用通道时生产必须 `graphile_worker`） | 订单中心事件出站。原 `src/jobs/order-center-events.ts` 已删除，生产显式设置或启用对应目标时强校验必须为 `graphile_worker`。 |
| `WEBSITE_WORKER_CONCURRENCY` | `5` | 单进程并发数，1 到 100。共享 PG 池上限为并发数加 3。 |
| `WEBSITE_WORKER_POLL_INTERVAL_MS` | `2000` | 通知之外的兜底轮询间隔，正整数毫秒。 |
| `WEBSITE_WORKER_AUTO_MIGRATE` | `false` | 已停用。启动只检查版本，不能自动建表或升级。 |

## 上线、观察与回滚

1. 按[发布流程](production-deployment.md)先升级 69 的受限助手。独立构建在 `apps/backend` 执行 `npm run worker:build`，制品含 `dist/worker/{migrate,index}.js`、外置 map、SQL 和精简运行依赖清单及锁。主机无需编译。
2. 首次初始化 Graphile 时，在已授权的环境核对目标库，使用对应版本 Node 和发布工作目录 `apps/backend` 单独执行 `node dist/worker/migrate.js`。确认任务 Schema 权限与版本可用后再启用生产者。
3. 在隔离环境先验证 `ANALYTICS_ZERNIO_ENABLED=false`、`ANALYTICS_ZERNIO_MODE=dry_run` 和 GA4 dry run。核对两进程的 `NODE_ENV`、`BUSINESS_ENVIRONMENT`、`ANALYTICS_STOREFRONT_ORIGIN`、`ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS`、各渠道开关、凭据和模式一致。生产切换只改引擎，保持原有渠道配置。切勿用生产待发记录演练 dry run，预览会进入需手动重放的终态。
4. 将环境文件的引擎改为 `graphile_worker`，安装[服务模板](../deploy/systemd/d4u-medusa-worker.service)，重载 systemd 后启用单个 Worker，等价入口为 `node dist/worker/index.js`。确认日志出现 `started`，再滚动重启 backend。旧进程保留旧环境，过渡期共享同一业务租约。每次切换 backend Release 都要同步重启 Worker，核对实际进程目录与版本。
5. 在 `/app/tracking` 核对各渠道结果、队列积压、失败率和重放。巡检每分钟最多恢复 25 条停留两分钟以上的到期记录，跳过仍有任务或有效租约的记录。后台批量 dispatch 立即补入到期孤儿，单条 replay 重置重试计数并替换为立即执行。两者的 processed 均表示已安排数。Worker 日志只记录固定事件和级别，诊断时只查任务数量、锁龄与业务脱敏摘要。
6. **回滚约束（Step 1C-2 起已生效）**：上述 10 个原 `apps/backend/src/jobs/*` 定时轮询任务已全部迁入 `worker 69` 并从当前代码库删除，**仅将 `*_DELIVERY_ENGINE` 改回 `legacy` 无法恢复分钟级轮询**（且生产启动门禁会拒绝启动）。如需回滚，须先停 `worker 69` 等 `draining`、`stopped`，再将 `165` 后端与 `69` 同步回退到仍包含旧调度器的匹配 Release，不删除任务表或 Schema。恢复新版本时，已完成或终态的旧任务会空操作。若进程被强杀，业务租约两分钟过期，Graphile 自身的异常锁可能需四小时以上才自动释放，需监测各队列锁龄。

## 开发与验证

- 新业务在 `src/worker/registry.ts` 注册任务，标识按 `业务域.动作` 命名。将事务中的 `pg.PoolClient` 直接传入 `enqueueWebsiteJob`，独立任务可传 Pool。只传业务行 ID，禁止把客户资料、密钥放入 job、队列名或异常。定时任务可用 Graphile crontab 指向同一注册表。
- 优先级从高到低为 10（验证码和回执）、20（订单通知）、50（转化）、80（维护）。同名队列串行。Tracking 使用两条 server 队列和一条 Store 队列，默认保留两个并发位置供其他业务使用。每条事件并行分发，按渠道和模式跳过成功记录，沿用原有 HTTP 超时。
- 默认首次加六次重试。可重试失败落业务日志后抛出固定异常，Graphile 负责指数退避。业务表镜像预计重试时间供操作台和回滚使用。供应商要求更长等待时按 Retry-After 延后。终态失败保留 `failed` 或 `partial_failed` 且 `next_retry_at IS NULL`。外部服务已接收而进程未写完日志就崩溃时，仍需依靠目标端事件 ID 去重。
- 本地准备 Node 22.22+ 和 PATH 中的 PostgreSQL 17 工具，按后端构建配置执行 `npm ci`、`npm run build`、`npm run test:tracking-worker`。测试只使用临时 Unix socket，自动初始化、停止并删除 PG 数据目录。升级 Graphile 时重测迁移保护、退避时间与队列行为，升级 Medusa 时复核 Tracking HTTP 集成测试中的只读投影。

## PDS 订单媒体增量同步

默认关闭，独立于 Tracking。先在目标环境应用客户账户迁移 `Migration20261226180900` 和 `npm run worker:migrate`。仅在授权启用正式媒体写入后，将 Cloudflare Worker 的 `POC_ONLY` 显式设为字符串 `false`，再单独配置并重启网站 Worker。保留现有 R2 HEAD 读取配置。回滚时关闭 PDS 开关并重启 Worker，保留追踪表、待执行任务和旧 R2 对象。

| 变量 | 默认及用途 |
| --- | --- |
| `PDS_AUTO_SYNC_ENABLED` | 仅精确值 `true` 注册四个任务与定时器，默认 `false` |
| `PDS_BASE_URL` | `https://bj21063.api.aliyunfile.com` |
| `PDS_API_KEY` | 仅网站 Worker 持有，需有目标盘搜索、文件元数据和获取下载链接权限 |
| `PDS_AUTO_SYNC_INTERVAL_MINUTES` | 默认 10，Graphile 分钟字段步长 1–59，建议选 60 的约数 |
| `PDS_AUTO_SYNC_LOOKBACK_MINUTES` | 默认 90，从各盘水位向前重叠，首次只取最近窗口 |
| `PDS_AUTO_SYNC_DRIVES` | 默认 `1070,1040`，分别负责前四阶段与 B每日出货成品 |
| `PDS_AUTO_SYNC_MAX_FILES_PER_SCAN` | 默认每盘每轮 500 个新增加工任务。按更新时间升序扫描，截断时水位只推进到最后入队文件的更新时间（不超过扫描开始时间），回看中已入队的相同内容不占配额 |
| `MEDIA_PROCESSOR_URL` | HTTPS 服务根地址，如 `https://d4u-media-processor.team-gpt.workers.dev` |
| `MEDIA_PROCESSOR_HMAC_SECRET` | 与 Cloudflare Worker 配置相同的签名密钥 |
| `MEDIA_PROCESSOR_KEY_PREFIX` | 默认 `c365/order-media`。POC 键隔离到复核，绝不发布为订单媒体 |

Graphile 用结构化 crontab 注册带点任务名。四项优先级均为 80。`pds.scan_recent` 分页搜索 UTC 创建和更新时间，`pds.process_file` 在 `pds_media_dispatch` 队列串行换取 900 秒链接并提交，429 由 Graphile 退避。网站 Worker 只处理 JSON 和 R2 HEAD。首次延迟 5 秒，后续每 8 秒调 `pds.poll_file`，最多 35 次。过期或处理失败允许重新提交两次，坏媒体和轮询耗尽隔离。作业参数不含签名 URL 和文件名。

`pds.commit_stage` 先核对 R2 大小、类型、缓存和校验和，再在订单行锁内重读素材与回执。增量扫描仅识别订单目录下的改稿子目录及文件名。同盘同文件内容变化且旧素材仍在时，旧映射、URL 与时间戳必须仍匹配，隐藏行不得恢复。以原素材 `captured_at` 为基准（缺失时用创建时间），一小时内允许原位修正，超过一小时保留原行并升版。同批文件按源更新时间归入当前最高非保护版本，窗口为一小时，显式更高改稿秩可提前升版。自动写入每版最多 9 张，超限转复核。不会写进度队列或发送通知。

同盘同 `pds_file_id` 内容变化且扫描时原 `stage_media_id` 已被删除时，以回执上次记录的源更新时间为基准。间隔小于或等于一小时（含整一小时）或缺少时间依据，标记 `needs_review / receipt_changed`。严格超过一小时且通过人工阶段保护时，按规则 A 新建下一版，同批改稿合入同一版。提交成功后回执指向新行，原人工版本保持不变。扫描后才删除的旧行仍转复核。

含人工素材的版本和含隐藏行的版本冻结。人工阶段以所有人工行创建、更新时间的最大值为准，只有源更新时间严格超过该时间一小时的文件才进入加工。提交时再次检查时间和全阶段 SHA-256，包括隐藏行。旧版有隐藏行时仍可把全新内容写入新版本，不恢复旧图。含其他受保护来源（如 `legacy_shipping_media`）的阶段仍跳过。历史签名清单和手工月份补导沿用原有人工阶段保护。

### 在 69 重放人工阶段被跳过的文件

发布并重启新版 `d4u-medusa-worker` 后，确认已启用 PDS 增量任务。在 69 使用服务账号和对应 Release 的环境执行预览，再执行入队。

```sh
cd /var/www/d4u_medusa/apps/backend
sudo -u d4umedusa /data/d4u_medusal/shared/runtime/node-v22.22.2-linux-x64/bin/node --env-file=.env .medusa/server/src/lib/pds-media/replay.js --dry-run --order-no CD26DEC1586
sudo -u d4umedusa /data/d4u_medusal/shared/runtime/node-v22.22.2-linux-x64/bin/node --env-file=.env .medusa/server/src/lib/pds-media/replay.js --apply --order-no CD26DEC1586
```

预期首次预览 `count=4`，若数量变化先核实回执。只选取 `skipped_protected` 且原因为 `skipped_protected_admin_stage`、满足上述时间条件且无已知 SHA-256 重复的文件。`--all` 可替代 `--order-no CD26DEC1586` 检查全部订单。按订单在同一事务内更新为 `pending` 并投递 `pds.process_file`，不重置扫描水位。再次运行应为 0。入队数不代表最终发布数，待处理完成后核对 V1 四张人工图未变、V2 四张图及其回执均已提交。

巡检 `d4u_pds_sync_state` 的水位、计数和错误码，按 `d4u_pds_media_file.status` 汇总失败、卡住和复核数量。文件名可能包含客户信息，避免打印整行或任务请求。仅在新建的空白本机 PG17 库 `media_809` 完成上述迁移及后台构建后，以 `BUSINESS_ENVIRONMENT=test`、`DATABASE_URL` 指向 127.0.0.1 高端口、`PDS_MEDIA_TEST_PG_DIR` 指向该实例数据目录运行 `node --test tests/pds-auto-sync.pg.cjs`。测试使用真实 Graphile 和模拟远端服务，完成后销毁临时实例。

### 标品历史阶段素材补导

标品与定制单均支持五个素材阶段。员工手动管理素材不受订单状态限制。PDS 自动导入和补导仍对两类订单执行相同的资格检查，排除已取消、已删除和测试订单，保留原有阶段保护。增量任务重新发现 `skipped_ineligible` 文件时会重评资格，即使内容哈希未变。搜索只覆盖创建或更新时间落在回看窗口内的文件。窗口外的文件不会因为订单资格变化自动重新出现。无需重置扫描水位，也不要批量修改回执状态。

历史增量扫描可能留下 `last_error IS NULL` 或 `last_error = 'stage_guard'` 两种回执。旧版扫描只写跳过状态，更新时清空原因。自 `40ca3820` 起，扫描会记录资格检查失败的原因码。定向补导仅接受这两种值，其他原因（包括回收站、同单重复及未知错误码）均不进入补导。

上线后可在授权环境执行以下只读盘点，按标品订单和阶段汇总全部历史跳过记录。清单保留测试单、已删除订单、有发布地址及其他错误码的记录，便于核查。候选数量只反映回执条件，仍需逐单确认归属、订单状态和阶段保护。

```sql
SELECT o.id AS order_id, o.order_no, o.status AS order_status, o.is_test, o.deleted_at,
       f.stage_bucket, count(*) AS skipped_files,
       count(*) FILTER (WHERE f.committed_url IS NULL AND
         (f.last_error IS NULL OR f.last_error = 'stage_guard')) AS candidate_files,
       count(*) FILTER (WHERE f.last_error IS NULL) AS missing_reason_files,
       array_agg(DISTINCT f.last_error) FILTER (WHERE f.last_error IS NOT NULL) AS reasons
FROM d4u_pds_media_file f
JOIN d4u_order o ON upper(btrim(o.order_no)) = f.order_no
WHERE o.fulfillment_mode = 'standard'
  AND f.drive_id = '1070' AND f.status = 'skipped_ineligible'
  AND f.stage_bucket IN ('sketch','cad','wax','casting')
  AND f.stage_media_id IS NULL
GROUP BY o.id, o.order_no, o.status, o.is_test, o.deleted_at, f.stage_bucket
ORDER BY o.order_no, o.id, f.stage_bucket;
```

选定范围后，按实际单号和阶段替换下方示例值，保留查询结果作前后对照。单号需唯一，订单必须是未删除、未取消、非测试标品。核实 `1070` 上待恢复的两条回执均为 `skipped_ineligible`，`last_error` 为 SQL `NULL` 或 `stage_guard`，且 `stage_media_id` 和 `committed_url` 均为 SQL `NULL`。仅凭旧原因码无法证明当时被拦的原因。

```sql
BEGIN TRANSACTION READ ONLY;
SELECT o.id, o.fulfillment_mode, o.is_test, o.deleted_at, o.status,
       q.status AS queue_status, q.notify_bucket, q.updated_at AS queue_updated_at
FROM d4u_order o LEFT JOIN d4u_order_progress_queue q ON q.order_id = o.id
WHERE upper(btrim(o.order_no)) = 'CD26DEC1667';

SELECT f.pds_file_id, f.generation, f.status, f.last_error, f.source_updated_at,
       f.stage_media_id, f.committed_url IS NOT NULL AS published,
       m.source_system, m.gallery_kind, m.is_visible
FROM d4u_pds_media_file f LEFT JOIN d4u_order_stage_media m ON m.id = f.stage_media_id
WHERE f.drive_id = '1070' AND f.order_no = 'CD26DEC1667' AND f.stage_bucket = 'sketch'
ORDER BY f.pds_file_id;

SELECT source_system, is_visible, count(*)
FROM d4u_order_stage_media
WHERE gallery_kind = 'sketch' AND (upper(btrim(order_no)) = 'CD26DEC1667'
  OR order_id IN (SELECT id FROM d4u_order WHERE upper(btrim(order_no)) = 'CD26DEC1667'))
GROUP BY source_system, is_visible;
COMMIT;
```

在已构建的同版本 `apps/backend` 目录中使用现有 PDS 回填环境变量。月份以盘上实际目录为准。以下示例假设目录在 2026 年 12 月。先运行只读预检，核对 `preflight` 的 `files=2`、`pending=2`、`stages=1` 且无跳过项。若数量或来源有差异，先核对增量任务是否已完成、文件是否移动或存在同阶段其他素材。

```sh
node scripts/pds-cloud-backfill.mjs --months 2026-12 --kinds stages --recover-standard CD26DEC1667:sketch --dry-run
```

仅在预检与只读核查一致且获准写入后，将末尾的 `--dry-run` 换成 `--apply`。留存执行时间、版本和两轮 JSON 摘要。定向模式只处理指定单号和阶段，要求待加工集合与未发布的历史回执按文件 ID 和内容哈希完全匹配。提交时在锁内复查订单归属、回执和保护条件。人工上传、隐藏及旧版发货素材会阻止该阶段写入，已有可见 Croper 素材仍按原整阶段替换规则处理。出现 `recovery_mismatch`、复核或失败结果时停止并核查，切勿移除定向参数扩大范围。

执行后重跑只读 SQL，确认两条回执已提交、可见素材来源为 `pds_order_media` 且推进队列未因导入变化。重复预检应为 `pending=0`。补导不改变增量水位，不发送邮件或客户通知。

## 账单邮件（P20）

后端与 Worker 的 `INVOICE_EMAIL_DELIVERY_ENGINE` 默认均为 `legacy`，只有精确值 `graphile_worker` 启用新链路。两端都必须设置 `INVOICE_EMAIL_ENABLED=true` 并核对 `BUSINESS_ENVIRONMENT`、`STOREFRONT_URL` 与 SMTP 配置。默认由分钟任务直接投递，Worker 不注册账单任务。使用既有任务 Schema，无需新增迁移。

新链路先启动 Worker，再切换后端。新建、联系人更新、重发与缺失账本补偿在同一事务内保存两份邮件与对应的 `invoice.send_email` 任务。串行队列 `invoice_email` 使用优先级 20，任务仅含 `record_id`，键为 `invoice_email:<record_id>`。Worker 读取账本内已渲染的模板快照并复核最新订单和收件人，客户信成功后才允许内部抄送。

分钟任务只补入队，不调用 SMTP。每轮最多补 25 条到期且缺少有效任务的账本记录。SMTP 退避由账本控制，明确未提交或拒收后等待至少一小时，最多尝试两次。两分钟租约过期或结果不明时记为 `uncertain`，人工核查后再决定是否重发。Graphile 仅对基础设施异常重试，最多三次，不能绕过账本状态。监控到期积压、队列锁龄、`failed` 和 `uncertain` 数量，禁止输出邮件内容。

原 `src/jobs/invoice-email.ts` 已在 Step 1C-2 迁出删除，启用 `INVOICE_EMAIL_ENABLED=true` 时生产必须保持 `INVOICE_EMAIL_DELIVERY_ENGINE=graphile_worker`（改回 `legacy` 无法恢复轮询且会被启动门禁拒绝）。如需回滚，须等待 Worker 优雅退出并将 `165` 后端回退到含旧调度器的匹配 Release，已完成账本不会被残留任务重发。构建后执行 `node --test tests/invoice-email-worker.pg.cjs`，使用临时 PG17 私有套接字与模拟 SMTP。

## 支付回执和收款通知（P10、P20）

后端和 `d4u-medusa-worker` 的 `PAID_NOTIFICATIONS_DELIVERY_ENGINE` 默认为 `legacy`。仅精确值 `graphile_worker` 启用队列。两端都需设置 `PAID_NOTIFICATIONS_ENABLED=true`，保持相同的业务环境、站点、`PAID_NOTIFICATIONS_START_AT`、`CUSTOMER_PAID_EMAIL_START_AT` 及原 SMTP 和 relay 配置。分期客户通知仍沿用首次启用时间。复用现有任务 Schema、通知账本和复核表，无新增迁移。

| 通知 | 优先级 |
| --- | --- |
| 客户全额确认邮件（含 PDF）、所有 `order-paid-relay` 推送（含自助单） | P10 |
| 内部收款邮件、自助单内部邮件、挂起、Klarna 和 Afterpay 批准或失败通知、客户分期重试提醒 | P20 |

先启用 Worker，再切换后端。新建待发账本和 `paid_notifications.deliver` 任务同事务提交。任务仅含 `{record_id}`，键为 `paid_notification:<record_id>`。终态不入队。Worker 从账本读取邮件快照、附件或推送内容，复核最新订单、付款人和交易状态。订阅器和回执触发器只负责生成通知。此模式禁用调用 `deliverNotification` 的手工直发脚本。

分钟任务补建缺失账本，每轮最多补入 25 条到期且缺少有效任务的记录，另可将 25 条过期 SMTP 租约转入复核。消费者按 ID 用 `SKIP LOCKED` 领取两分钟租约。SMTP 明确失败时至少间隔一小时，最多尝试两次。结果不明或租约过期时标记 `uncertain`，同时写入 `d4u_notification_review`（`job=paid-delivery`），人工核查前切勿重发。relay 必须同时确认 `routed=true` 和原 `message_id`，失败按账本指数退避，总计最多六次。Graphile 仅对基础设施错误最多尝试三次。关注积压、锁龄、复核和失败数量，禁止打印账本内容。

原 `src/jobs/paid-notifications.ts` 已在 Step 1C-2 迁出删除，启用 `PAID_NOTIFICATIONS_ENABLED=true` 时生产必须保持 `PAID_NOTIFICATIONS_DELIVERY_ENGINE=graphile_worker`（仅改回 `legacy` 无法恢复轮询且会被启动门禁拒绝）。如需回滚，须等待 Worker 优雅退出并将 `165` 后端回退到含旧调度器的匹配 Release，保留其他任务开关、旧任务和账本。在途投递仍受同一租约保护，恢复新版本时终态任务会直接结束。构建后在后端目录执行 `node --test tests/paid-notifications-worker.pg.cjs`，使用自动清理的 PG17 私有套接字、模拟 SMTP 和模拟 relay。

## 定制单与订单中心出站（P10、P20）

两个开关独立。默认由原后端投递，两个模块均不写 Graphile，Worker 也不注册相应任务。启用前确认业务库已有 Graphile Schema，版本与当前 Worker 匹配。本阶段没有新迁移。核对两端的数据库、业务环境、启用时间、渠道开关、目标地址、队列和凭据一致。先切换并启动 Worker，确认 `started` 后再切换后端。入队失败会回滚所属业务事务。

| 模块 | 任务与唯一键 | 载荷 | 优先级 |
| --- | --- | --- | --- |
| 定制单 | `custom_outbox.deliver_event`，`custom_outbox:<id>` | `{event_id}` 对应 `d4u_custom_outbox_event.id` | 定金及其余客户收款回执邮件 P10。飞书、AMQP、签名 Webhook 全部 P20 |
| 订单中心 | `order_center.deliver_event`，`order_center:<id>` | `{delivery_id}` 对应 `d4u_order_delivery.id` | 每个目标独立 P20，含全款和退款结算 |

队列模式下，定制渠道记录与任务同事务写入，定金不再注册提交后快发。订单中心订阅器和原投影事务为每个待发目标入队。分钟任务继续扫描缺失事件，补齐缺失目标，保留已存事件的发生时间。仅待发目标入队。两项巡检均不直发，每分钟每个已启用渠道或目标最多补入 20 条到期且缺少有效任务的记录。不会覆盖已锁定或仍在退避的任务。Worker 按 ID 回读业务表，以 `SKIP LOCKED` 领取两分钟租约，仅持有对应租约的进程能写回结果。业务失败沿用原账本退避，Graphile 仅对基础设施异常尝试至多三次。

- 定制单保留 `CUSTOM_ORDER_NOTIFY_SINCE` 对客户邮件和定金飞书的双时间核验，以及发信前的归属、账本与退款核验。SMTP 结果不明或租约过期转 `suppressed`，错误码 `SMTP_UNCONFIRMED`，需人工核查。其他渠道沿用 `max_attempts` 和死信规则。
- 订单中心保留 `ORDER_CENTER_EVENTS_START_AT`、目标指纹、签名 Webhook、AMQP confirm 和发货资格复核。最多投递八次。回执未知或发送租约过期转 `held`，错误码 `DELIVERY_OUTCOME_UNKNOWN`。核对远端回执后才可通过原有审计入口按单一目标 replay。普通巡检不会释放该状态。
- 原 `src/jobs/custom-order-outbox.ts` 与 `src/jobs/order-center-events.ts` 已在 Step 1C-2 迁出删除，生产严禁仅改回 `legacy` 期望恢复轮询。如需回滚任一模块，须优雅停止 Worker 并将 `165` 后端回退到含旧调度器的匹配 Release，保留其他开关、业务记录与队列；恢复新版时终态任务会自动跳过。监测到期积压、任务锁龄、死信和待人工核查数量，勿打印载荷或凭据。

构建后在后端目录执行 `node --test tests/outbox-worker.pg.cjs`。测试使用自动清理的 PG17 私有套接字和模拟传输。可将 `OUTBOX_WORKER_ROOT` 指向含独立 `npm ci --omit=dev` 依赖及同版 `.medusa/server/src` 的目录，用该目录的生产入口消费终态任务并验证 SIGTERM。

## 定时任务迁入 Worker Crontab（Step 1C-2）

为彻底释放 `165` 主 API 进程的分钟级 Redis Cron 唤醒与队列负载，除仍强依赖 Medusa 原生工作流（`completeCartWorkflow` / `capturePaymentWorkflow` / `Modules.ORDER.createOrders`）的 6 个兜底任务外，原 `apps/backend/src/jobs/` 中其余 10 个纯 PG / 外部 HTTP 定时与巡检任务已全部迁入 `apps/backend/src/worker/cron.ts` 并随 `d4u-medusa-worker`（`worker 69`）自动注册与优雅退出。

- 所有迁移 Cron 均使用 `PRIORITY_LOW`（80），绝不抢占 P10（验证码/回执/客户付款邮件/relay）、P20（账单/出站通知）或 P50（转化归因）。
- 每项 Cron 拥有独立 `queueName` + `jobKey`（`jobKeyMode: 'preserve_run_at'`）+ `maxAttempts: 1` + PG `pg_try_advisory_lock` 防重入锁，避免慢任务堆积或跨实例并发冲突。
- `worker 69` 严禁静态或动态导入 `@medusajs/*` 运行期包，且无本机 Redis（`127.0.0.1:6389` 仅在 `165`），以下全部任务均经纯 PG 与无 Redis 验证。

| 任务标识（`src/worker/cron.ts`） | 原 `src/jobs/` 文件（已删除） | Cron（UTC） | 启用开关 | 作用与批大小上限 |
| --- | --- | --- | --- | --- |
| `tracking.repair_outbox` | `tracking-outbox.ts` | `* * * * *` | `TRACKING_DELIVERY_ENGINE=graphile_worker` | 每分钟最多补入 25 条停留 2 分钟以上的到期孤儿追踪事件 |
| `custom_outbox.repair_pending` | `custom-order-outbox.ts` | `* * * * *` | `CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE=graphile_worker` | 回收过期租约，每已启用渠道每分钟最多补入 20 条到期记录 |
| `order_center.reconcile_and_repair` | `order-center-events.ts` | `* * * * *` | `ORDER_CENTER_EVENTS_DELIVERY_ENGINE=graphile_worker` | 补扫缺失订单中心事件，挂起过期租约并每目标最多补入 20 条 |
| `invoice.reconcile_emails` | `invoice-email.ts` | `* * * * *` | `INVOICE_EMAIL_DELIVERY_ENGINE=graphile_worker` 且 `INVOICE_EMAIL_ENABLED=true` | 纯 PG 补建缺失账单邮件账本并每轮最多补入 25 条到期任务 |
| `paid_notifications.reconcile` | `paid-notifications.ts` | `* * * * *` | `PAID_NOTIFICATIONS_DELIVERY_ENGINE=graphile_worker` 且 `PAID_NOTIFICATIONS_ENABLED=true` | 纯 PG 补建缺失付款/自助/挂起/分期账本，过期 SMTP 转复核并每轮最多补入 25 条 |
| `staff.sync_directory` | `staff-directory.ts` | `* * * * *` | `STAFF_IAM_ENABLED=true` | 同步飞书/IAM 员工组织目录（自带 `pg_try_advisory_xact_lock` 与冷却窗口） |
| `daily_shipments.sync` | `feishu-daily-shipments.ts` | `*/10 * * * *` | `DAILY_FEISHU_ENABLED=true` | 同步飞书每日出货素材至 R2；未配置或 `READY_FILE` 缺失时静默跳过不报错（上线前需将 `/etc/d4u-daily.env` 同步至 69 `shared/daily.env` 并挂载 systemd drop-in） |
| `customization.expire_guest_deposits` | `guest-deposit-expiry.ts` | `13 * * * *` | 默认启用（`WEBSITE_WORKER_CRON_DISABLED=true` 可关闭） | 每小时第 13 分回收最多 100 条未触碰过期游客定金草稿 |
| `customer_auth.maintenance` | `customer-auth-maintenance.ts` | `* * * * *` | 默认启用（`WEBSITE_WORKER_CRON_DISABLED=true` 可关闭） | 纯 PG 清理过期 OTP/会话/轮换回执（批 200）并投递 `password_reset` 邮件出站（批 20） |
| `orders.reconcile_paid` | `reconcile-paid-orders.ts` | `* * * * *` | `PAID_ORDER_PROJECTION_ENABLED=true` | 纯 PG 48h 增量对账与 UTC 18:00 全量对账（每页 100 条游标分页） |

仍保留在 `apps/backend/src/jobs/`（`165`）的 6 个 Medusa 原生工作流兜底任务（留待 Step 3 / Step 5 彻底替换原生结账与账单后移除）：`invoice-installment-recovery.ts`、`storefront-checkout-recovery.ts`、`storefront-checkout-expiry.ts`、`unified-payment-expiry.ts`、`unified-payment-recovery.ts`、`custom-order-payment-recovery.ts`。

## Flow 产品订单分类校正（Item 987）

这条命令在独立的 `apps/flow-sync-worker` 发布目录运行。先发布 165 的 backend，再在 69 暂停 `prod-flow@sync.service` 并更新 Worker。后端兼容旧载荷，反向顺序会使旧后端拒绝新字段。无数据库迁移。沿用同步服务账号、只读 Flow 连接和内网 API 机器令牌，确认通用定制草稿 SKU `CUSTOM-JEWELRY-GENERIC` 已存在。避免与增量、历史导入或回扫并行。

1. 在同一受控窗口执行预检。省略参数也是只读预检。

   ```sh
   node dist/index.js repair-fulfillment-mode --dry-run
   ```

2. 核对 `counts`。盘点基线为 `bespoke_to_standard=1808`、`standard_to_bespoke=16`，合计 1,824 笔模式变化。另计 `metadata_only`（只补或更新类型证据）、`lines_only`（模式相同但需修正占位行，可能同时补证据）和 `same`。实际写入量为两个方向加上后两类待修项。数量与基线不同或出现异常跳过时，先核实同期增量、来源或关联情况。不要强制覆盖隔离单。

3. 确认预检后执行，再复核。禁止用 `sync --since` 替代，它会刷新整单。

   ```sh
   node dist/index.js repair-fulfillment-mode --apply
   node dist/index.js repair-fulfillment-mode --dry-run
   ```

4. 在源数据未变时，复检的两个方向、`metadata_only`、`lines_only` 均应为 0，已修订单应计入 `same`。对照跳过分布、进度队列与前后台抽样展示。恢复新版同步服务，观察水位和失败计数。异常中断时仅当前批回滚，已提交批次保留；排除原因后重新预检再执行。若暂不继续，恢复同步服务。常规 reconcile 仅核对单号摘要，无法验证分类。

命令仅从 Flow 读取非测试产品的单号和类型，空类型不参加，未知非空码在提交首批前报错。按 `BATCH_SIZE`（默认 100、上限 250）通过既有 `apply-batch` 的独立 action 处理，校验原水位，不推进游标。写入时使用同步事务锁及订单行锁，仅更新唯一匹配的有效 `legacy_flow` 订单的模式、`detail_json.flow_product_type`、版本、更新时间和必要的占位商品行。定制缺商品行时补通用行，标品只移除通用 SKU 与占位标记同时匹配的行，保留真实 SKU。金额、实付、状态、阶段、归属、支付关联、通知和队列均不变。

`skipped_*` 按原因隔离源单号异常、两侧重号、未匹配或已删除、非 Flow、测试、原生关联模式冲突、历史待核和异常快照。每类最多输出三条 `samples`，仅含原因及按源库非测试产品 `product_no COLLATE "C"` 排序（含空类型）从 1 开始的位置。位置只对本次快照有效，不含单号、客户或令牌。
