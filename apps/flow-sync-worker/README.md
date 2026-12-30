# Flow 增量同步与发货素材转存

独立 Node 22 包。同步进程只读 Flow PostgreSQL，网站写入统一通过机器令牌访问 Medusa。媒体进程只需网站 API 和对象存储凭据。两个进程各自轮询，互不等待。

## 启用前

1. 网站执行 customer-account 的 Migration20261225021500，配置 FLOW_SYNC_API_TOKEN 和 R2_PUBLIC_URL。确认网站已有隐藏草稿商品 `d4u-custom-jewelry-generic` 及 SKU `CUSTOM-JEWELRY-GENERIC`。商品缺失时批次回滚。只允许 Worker 从内网直连后端，入口不经过运营台代理。
2. 为同步进程配置仅有目标表 SELECT 权限的 PG 账号。所有读取在同一 `BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ` 快照中完成，释放连接后才上传批次。首次无水位会扫描历史数据，先跑 dry-run 核对规模。
3. 在目标机安装 Node 22、npm 和含 HEIF 解码、libx264 和 AAC 的 ffmpeg 以及 ffprobe。在包目录执行 `npm ci && npm run build`。sharp 使用目标平台原生依赖，保留 optional dependencies。
4. 使用权限 0600 的环境文件。仅在各服务间共享机器令牌，避免将数据库 URL、令牌、响应正文、原图 URL 或客户资料写入日志。

| 变量 | 作用 |
| --- | --- |
| FLOW_SYNC_API_URL | 后端根地址，HTTPS 或同机 http://127.0.0.1:9000 |
| FLOW_SYNC_API_TOKEN | 两个进程与后端一致的专用随机令牌，通过 X-Flow-Sync-Token 发送 |
| FLOW_DATABASE_URL | 仅同步和对账使用，Flow 只读连接串 |
| POLL_SECONDS | 两个进程每轮结束后等待的秒数，默认 180 |
| OVERLAP_MINUTES | 单表时间水位回退分钟数，默认 10 |
| BATCH_SIZE | 单次写入条数，默认 100，上限 250 |
| LAG_ALERT_SECONDS | 对账最大允许水位延迟，默认 900 |
| MEDIA_LIMIT | 单轮最多领取任务数，默认 20，上限 100 |
| CONCURRENCY | 媒体并发数，默认 1，上限 4，512M 实例建议保留 1 |
| MEDIA_SOURCE_ORIGINS | 逗号分隔的完整 HTTPS 源列表，默认 https://img.365d4u.cn 。配置后替换默认列表，只加入可信公网图床。禁止重定向 |
| MAX_FILE_BYTES | 下载和压缩结果各自的上限，默认 104857600，上限 536870912 |
| R2_ENDPOINT、R2_BUCKET | 媒体服务使用的 S3 根地址和桶名 |
| R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY | 媒体服务的受限写入凭据 |
| R2_PUBLIC_URL | 后端与媒体服务统一使用 https://img.3654u.top ，现有展示表限定此域名 |
| TMPDIR | 可选，临时目录的父目录。每条任务均在独立子目录操作，finally 中递归清理 |

## 命令

在环境变量已加载的包目录执行。默认无参数启动同步 daemon。

```sh
node dist/index.js --dry-run
node dist/index.js --once
node dist/index.js --daemon
node dist/index.js sync --once --since 2026-12-24 --dry-run
node dist/index.js sync --once --since 2026-12-24
node dist/index.js reconcile --once
node dist/index.js reconcile --once --dry-run
node dist/index.js media --once
node dist/index.js media --daemon
```

dry-run 只读取水位和源快照。正式同步按客户、订单、发货素材和删单分批提交，最后一次请求提交全部流的水位。中途失败保留旧水位，下一轮可重放。单号重复或更新水位已过期时，后端拒绝有歧义的批次。每个环境运行一个同步 daemon。

回扫只接受 `sync --once --since YYYY-MM-DD`，起点为指定日期北京时间零点（含），截止于本轮只读快照。按产品更新时间或兼容分类迁移时间选取订单，读取当前整单实付。仅提交订单页，校验原水位，不修改任何游标，也不重放客户、冲突、素材和删单事件。先 dry-run，检查 `counts.orders`（窗口内有效载荷总数，包含旧单）及 `skipped.orders`。正式回扫期间暂停同步 daemon，完成或失败后恢复。中断可重跑同一窗口，恢复后用 `reconcile --once --dry-run` 核对。

升级时先更新后端，再更新 worker。旧后端会拒绝新增的客户字段 `updated_at`，新后端兼容不带该字段的旧 worker。客户更新时间保留源库微秒精度，同一批的重复 `crm_id` 归更新时间最新的客户，时间相同或均缺失时按客户号升序取首位。其余客户保留档案并清空该绑定。后端在同一事务内先释放旧归属再写入新归属，水位按毫秒比较。

- new_products 和 new_product_media 的本地 timestamp 按 Asia/Shanghai 解释，其他时间列为 timestamptz。订单、媒体和对账均排除空单号、TEST_WEB_ 前缀或标题以 [Test] 开头的测试单。优先读取 product_type，去首尾空白并转大写。G0、G1 为 standard，G2、G3、GX 为 bespoke；非空未知码中止本轮，不推进水位。空码沿用 custom_type，主值为空才取 new_product_custom_type_compat.custom_type，定制品、高定品、半定品为 bespoke，其余为 standard。仅 bespoke 使用通用定制商品。存量仅修分类请按[校正说明](../../docs/website-worker.md#flow-产品订单分类校正item-987)运行 `repair-fulfillment-mode --dry-run`。
- Flow 订单只认来源 `legacy_flow_migration`、活跃、未合并、审核 `ok` 或 `clean` 且无 conflict/hold 身份的档案。客户增量、冲突对账和合档时，按 `detail_json.flow_customer_no` 补绑未删除、非测试、无原生单关联且单号唯一的无主 `legacy_flow` 订单，更新版本和时间并移除已消费的客户号。明确清空的客户号不可回退。没有此字段时，沿用原有的 `ok` 档案和 flow_staging 来源映射规则，无映射时要求两侧单号唯一。
- 每轮正式同步提交 `new_products` 水位时，后端沿 `idx_d4u_order_customer` 的空客户号范围巡检一页，最多处理 250 行。分页位置保存在 `last_stats.repair_after`，按创建时间降序、订单 ID 升序推进，到末尾后下一轮从头开始。没有源增量也能补绑，无需改 Flow 更新时间。dry-run、指定日期回扫和摘要对账均不触发此巡检。
- 付款明细 new_product_payment_detail_allocations 变更只决定哪些订单需要刷新。按 product_no 从 new_products_with_work_fields 读取 total_received_amount 作为整单实付。商品价 total_price_amount 缺失或为负时商品额和总价都传 null，已知总价只加一次 shipping_fee，负运费和负实付归零。
- 取消和完成优先于普通制作阶段。结合英文状态映射、中文阶段、阶段子状态和物流签收证据解析终态。非终态售后和未知阶段保守置 hold。标题、电话及联络渠道清除控制字符和多余空白后分别限制在 500、128、128 个 UTF-16 单元内。
- 每轮同步通过 `state?conflicts=1` 获取本地冲突邮箱。在同一只读快照中查询这些邮箱的全部活跃归属和全库多客冲突集，客户增量提交后按邮箱分页发送 `conflict_snapshot`。即使没有客户更新也会对账。每个邮箱的归属不可拆页，空数组表示已无人持有。仅在确认唯一归属、账号与凭据一致、无其他有效身份或独立拒绝记录后恢复。已验证身份、人工撤销和订单挂起状态保留。新后端兼容旧同步请求，升级 worker 前须先升级后端。
- 唯一持有人恢复前逐条核对同邮箱 revoked 身份。旧行无账号或与胜出身份已有账号一致时，无需释放账号。其余情况只允许复用与旧号、邮箱和导入元数据一致的未验证 Flow 静默账号。旧号不能有有效订单（含明确指向旧号的无主单），账号不能有任何原生订单、认证身份、密码、OAuth、会话或已消费 OTP 记录。证据不足继续保留冲突。通过后在同一事务中保留撤销历史、解除空壳占位、更新账号的 Flow 归属、恢复身份和补绑订单，不写凭据或发送通知。最后一个冲突解除时同步档案恢复为 `ok`，历史 `clean` 保持原值。
- 客户邮箱为完整快照，跨档案冲突不静默建号。删除后档案置 hold，优先采用 merged_into_customer_no。respond_merge 的 merged_contact_id 和 final_primary_contact_id 分别以文本匹配 new_customers.respond_id。仅接受两端各自唯一、不同且目标唯一的归属，不据历史付款或联络信息推断归属。无法安全解析的行计入 skipped.merges。异常标识、邮箱快照、金额或媒体 URL 跳过并按类别计数。删单事件在同一快照二次排除仍存在的单号。
- 对账比较非取消 Flow 产品订单的数量与排序后单号的 SHA-256，网站侧排除软删除和测试单。count_delta 为网站数减源数。日志仅包含计数和告警结果。缺水位、滞后、摘要不同或数量不同会告警。正式对账将摘要写入 reconcile 流，dry-run 不落库。
- 媒体按需逐条领取，租约 15 分钟，超时可重新领取。图片为最长边 2048 的 WebP，质量 82。HEIC、HEIF 和 AVIF 识别为图片，sharp 解码失败后在 macOS 上尝试 sips，再由 ffmpeg 单帧解码。视频转 H.264 / AAC MP4，等比缩放到宽不超过 1080、高不超过 1920 的偶数尺寸、CRF 24、medium、128k、faststart。按压缩内容散列写入 `c365/order-media/finished/<前两位>/<SHA-256>.webp` 或 .mp4。条件 PUT 返回 412 可复用，公网 HEAD 必须为 200。回调重试间隔依次为 1、2、4、8 分钟，第 5 次失败后停止。来源不在白名单时标记 skipped。
- 单次命令退出码 0 表示成功，1 表示配置或执行错误，2 表示对账告警或本轮有转存失败。daemon 捕获异常后只输出固定错误码并等待下一轮。

## 69 订单主图一次性补齐

先更新后端，再更新 Worker，无需数据库迁移。增量按媒体的创建或更新时间重读订单，预览图、主图、缩略图变化无需产品更新时间变化。取 `preview_image_raw` 中首个标记 `is_primary=true` 的附件，未标记时按原顺序取首个有效链接，原字段为空或空数组时沿用媒体索引中最新的预览图或主图。只接受 HTTP(S)，保留域名、路径、参数原文。无效主图保留旧封面。缩略图只触发重读，阶段图和参考图不参与封面选择。

在 69 暂停 `prod-flow@sync.service`，避免增量推进导致旧快照被拒绝。使用该服务的账号和环境变量，在已构建的 Worker 发布目录执行以下命令。结束后无论成功或失败都恢复同步服务。

```sh
node dist/index.js backfill-preview --apply
```

可先将 `--apply` 换成 `--dry-run` 只读核对。示例输出（数量以实际为准）：

```json
{"command":"backfill-preview","dry_run":false,"scanned":10000,"eligible":9800,"changed":120}
```

全量扫描符合常规过滤条件的 Flow 订单（含 CD26DEC0747 等旧单），不依赖日期。scanned 为源行数，eligible 为单号唯一且主图有效的源订单数，changed 为实际更新数（预演为预计更新数）。每次从只读游标取 500 行，上传每批默认 100 条（BATCH_SIZE 上限 250），批间等待 250 毫秒。网站仅更新唯一匹配、未删除、非测试的 legacy_flow 订单的 preview_url、updated_at 和 version。不新建订单、不触发通知或媒体任务、不改增量水位。失败可重跑，数据不变时再次执行应为 changed=0。

## testmedusa 独立 systemd 模板

示例路径为 /opt/testmedusa/flow-sync-worker，使用无登录权限的 flow-sync 系统用户。共用模板放在 /etc/systemd/system/testmedusa-flow@.service。两个实例分别读取 /etc/testmedusa/flow-sync.env 和 /etc/testmedusa/flow-media.env。

```ini
[Unit]
Description=testmedusa Flow %i
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=flow-sync
Group=flow-sync
WorkingDirectory=/opt/testmedusa/flow-sync-worker
EnvironmentFile=/etc/testmedusa/flow-%i.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node dist/index.js %i --daemon
Restart=on-failure
RestartSec=20
Nice=10
CPUQuota=50%
MemoryMax=512M
UMask=0077
PrivateTmp=true
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now testmedusa-flow@sync.service testmedusa-flow@media.service
sudo systemctl is-active testmedusa-flow@sync.service testmedusa-flow@media.service
```

## 本地验收

纯函数来自 `packages/contracts/src/flow-product-type.ts`。变更后在本包执行 `npm run sync:shared`，提交生成文件。构建自动执行 `check:shared`，独立发布包使用随包提供的副本。

```sh
npm ci
./node_modules/.bin/tsc --noEmit
npm run build
npm test
```

默认跑本机 HTTP、真实 sharp 与 ffmpeg、条件上传、412 复用、限流、拒绝重定向与临时文件清理测试。PG17 联测需同一仓库的 backend 依赖。仅对全新本机临时集群执行，示例假定 56590 端口、postgres 用户和已配置本地 Medusa 测试环境。先在空库 base659 运行网站已有迁移，再复制出 worker_659。测试自行建立模拟 Flow 表，不要指向已有库。

```sh
export PGHOST=127.0.0.1 PGPORT=56590 PGUSER=postgres BUSINESS_ENVIRONMENT=test
export FLOW_SYNC_TEST_PG_DIR="$(psql -d postgres -Atc 'SHOW data_directory')"
createdb base659
(cd ../backend && DATABASE_URL=postgresql://postgres@127.0.0.1:56590/base659 ./node_modules/.bin/medusa db:migrate)
createdb -T base659 worker_659
createdb flow_659
DATABASE_URL=postgresql://postgres@127.0.0.1:56590/worker_659 npm test
createdb -T base659 website_659
(cd ../backend && DATABASE_URL=postgresql://postgres@127.0.0.1:56590/website_659 node -r ts-node/register --test tests/flow-sync.test.ts)
createdb -T base659 repair_982
(cd ../backend && DATABASE_URL=postgresql://postgres@127.0.0.1:56590/repair_982 node -r ts-node/register --test tests/flow-sync-repair.test.ts)
createdb -T base659 crm_664
(cd ../backend && DATABASE_URL=postgresql://postgres@127.0.0.1:56590/crm_664 node -r ts-node/register --test tests/flow-sync-crm.test.ts)
```

确认全部测试通过、跳过数为零。联测经过真实 Medusa 路由与本地对象存储模拟服务，核对只读保护、时间重叠、实付、合并与删单、网站账号和素材、进度队列及摘要告警。验收结束后停止并删除本次创建的临时集群。
