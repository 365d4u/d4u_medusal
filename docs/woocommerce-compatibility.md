# WooCommerce 订单接口兼容层

**2026-12-20 更新**　www 已切换到 Medusa。旧账单、支付回调与 CRM 接入以[正式部署记录](production-deployment.md)为准。建单路径保留，只有指定 CRM 工作节点可以调用。请求体包含 `name`、`amount`、`crm_id`、`note` 和 `request_id`。请求头 `Idempotency-Key` 必须与 `request_id` 一致，使用 CRM 的 `payment-request:<id>` 格式。美元金额保留两位小数。成功返回 `success`、`order_id`、`payment_url` 和 `source=CRM`。公开写入及 Respond 写入未启用。以下为早期协议记录。

2026-09-26 实现，并按用户要求部署到测试站和 Medusa 生产站。依据 [调用方盘点](wordpress-order-api-migration-audit.md)，覆盖已发现客户端的订单读取和 Respond/CRM 建单协议。**Medusa 新订单编号保持原样；WordPress 旧编号继续查询历史归档。** 原 WordPress 域名和外部调用方配置未切换。

## 官方 Woo 手机 App 手工建单

2026-12-20 已在正式站开通。Woo App 中输入 `www.365d4u.com`，选择使用店铺凭据，以具有订单或账单权限的 Medusa 员工邮箱和密码登录。有开账单权限的员工可在 Orders 中点加号，选择 Add Custom Amount / Fixed Amount，填写名称和美元金额后点 Create。测试站仍使用 `testmedusa.365d4u.com`。

正式站已验证设备授权及撤销、查询新旧订单、销售与收入报表、商品查询、创建和丢弃草稿。设备配对接口使用 www，网页登录使用 [madmin](https://madmin.365d4u.com/app/login)。如果手机之前配对的是 WordPress 站点，需要重新授权。旧 WordPress 设备凭据不会被复制到 Medusa。

Woo iOS 23.3 在员工登录成功后向 `/?rest_route=/wp/v2/users/me/application-passwords` 申请设备授权，还会通过 `/?rest_route=/` 识别店铺。[www 的 Nginx 配置](../deploy/domains/www-woo-mobile.inc) 仅对首页首个参数为 `rest_route` 的指定移动端路径做内部改写，复用 `/wp-json/` 的鉴权、限流和日志保护。保留原请求方法、正文和其余查询参数。若旧版 iPhone 提示无法获取应用密码，先核对该地址未登录时是否返回 401 JSON，返回商城 HTML 表示未命中接口。可在装有 Nginx 的 Linux 环境运行 `python3 scripts/probe-woo-mobile-nginx.py` 做隔离验证。

首页业绩、热销产品、订单搜索和订单详情沿用后台订单权限。拥有全店订单读取权限的员工可以查看 Medusa 和已迁移的 Woo 历史订单。其余员工可以查看本人在 App 和后台开出的账单。店铺按付款日期统计销售，待付款账单可搜索，实际收款后计入销售额。自定义金额计入销售额，热销榜只统计关联商品的销售数量。

订单搜索支持完整单号（可带 `#`）、客户姓名、邮箱、电话、地址、交易号、商品名称和手工填写的项目名。如果完整数字命中可见单号，结果只显示该单，避免其他订单的交易号恰好包含同一串数字。

Medusa 提供站点发现、员工设备授权和自定义金额订单接口。此流程独立于旧 WordPress/Woo 服务。启用开关为 `WOO_MOBILE_ENABLED=true`。员工可在[正式站设备管理](https://www.365d4u.com/wp-login.php)登录后撤销设备。仅有飞书单点登录的账号需要具备可用于站点登录的 Medusa 员工邮箱密码。

App 保存的草稿只在员工名下保存表单。提交为 pending 后，适配器复用现有 Medusa 账单流程生成正式编号和付款链接，并记录员工身份。重复提交同一草稿会返回同一笔单。客户端直接创建 pending 订单时可以用 `Idempotency-Key` 安全重试。正式单的状态变更通过现有业务流程处理。

Android 26.1 先通过 `POST /wp-json/wc/v3/orders/` 保存自定义金额草稿，再通过 `PUT /wp-json/wc/v3/orders/{id}/` 提交。iOS 对同一草稿使用 POST。Android 退出并确认丢弃时，DELETE 仅允许移除当前员工尚未提交的草稿。

2026-12-10 在公开测试域名验证了站点发现、原生登录请求、浏览器授权回调、设备撤销、草稿提交、订单详情、付款链接以及原有系统密钥权限。验证单 #200031 金额 USD 1.23，已收款 0，支付会话 0，账单邮件关闭。官方 App 的实际 iPhone 界面仍待验证。测试站本次备份位于 `/var/www/d4u_medusa/shared/backups/woo-mobile-20261210-011339`。

同日 14:03 的 Android 26.1 实机请求在提交草稿时收到 404。测试站补上 PUT 路由后，按该版本的请求格式提交得到待付款单 #200032，金额 USD 1.00。重复提交返回同一订单号，付款链接可打开，数据库中收款和支付会话均为零。本次修复备份位于 `/var/www/d4u_medusa/shared/backups/woo-mobile-20261210-060944`。

在独立 Android 模拟器安装官方 Woo 26.1 后，通过界面输入名称和 USD 1.00 并点击「创建」，生成待付款单 #200033。随后从列表重新打开同一订单，备注接口返回 HTTP 200，详情页正常显示。数据库确认该单未发起支付。详情备注修复的测试站备份位于 `/var/www/d4u_medusa/shared/backups/woo-mobile-20261210-061857`。

2026-12-10 使用官方 Android 26.1 核验了「我的商店」。切换「今年」显示 19,837 笔已付款订单和 5 款热销商品。「今天」显示 0 笔。测试站 9 月报表的 2,055 笔、USD 412,933 已分别与旧 Woo 归档和 Medusa 收款记录合并核对，统计日界使用店铺时区 Asia/Shanghai。

iOS 26.1 的热销榜请求 `GET /wp-json/wc-analytics/reports/products?extended_info=true`，Android 26.1 使用 `/wp-json/wc-analytics/leaderboards` 并按商品 ID 补取详情。两端读取同一份销售数据。收入报表的区间起止时间按 iOS 日期格式返回，订单列表支持 iOS 的 `_fields`、GMT 时间范围和 `modified_after` 增量同步。测试站已按两端的请求格式分别验收旧单、新单、按名称搜索和待付款单重复提交。

同日以 Swift 6.1.2 运行官方 Woo iOS 26.1 的网络响应解析器，核验了测试站返回的新旧订单详情、搜索列表、备注、9 月业绩与热销榜。30 个图表区间和 5 个商品缩略图均解析成功。该项在 Linux 上验证网络协议，iPhone 端界面仍待真机核验。

## 原有系统集成接口

| 方法与路径 | 行为 |
|---|---|
| `GET /wp-json/wc/v3/orders` | 合并历史归档和 Medusa 非草稿订单，统一过滤/分页；顶层数组；`X-WP-Total`、`X-WP-TotalPages` |
| `GET /wp-json/wc/v3/orders/{id}` | 数字 ID 定位旧归档或 Medusa display_id；无记录为 Woo 风格 404；不接收 Medusa 内部字符串 ID |
| `GET/POST /wp-json/cus365d/v1/get_order_status` | `order_ids` 数组、逗号字符串；返回 `success/data`，每条为 `status/source_type/exists`；不存在为 null/空字符串/false |
| `POST /wp-json/cus365d/v1/auto_create_order` | 接收 `name/amount/note`、恰有一个 `respond_id/crm_id`；返回 HTTP 200 与 `success/order_id/payment_url/source` |

读取列表支持 `page`（默认 1）、`per_page`（默认 10，上限 100）、`status`（默认 any）、`after/before`、`orderby=date/id/modified` 和 `order=asc/desc`。after/before 按创建时间进行排他边界筛选；未含时区的时间按配置的旧站时区解释。空页仍保留总数/总页数。同时间订单以数字编号稳定排序。

标准订单接口接受 HTTP Basic 或 query 的 `consumer_key/consumer_secret`，凭据错误为 401，服务端未配置凭据为 503。两个 cus365d 接口保留旧版不要求员工登录的调用方式；建单增加显式上线开关，默认关闭。批量状态最多接受 1000 项。响应均 no-store。

## 新旧编号、状态和付款链接

- 旧号查 `d4u_content_record` 的 `order:{id}`，新号查 Medusa `order.display_id`，不调用 setval、不修改已发出的编号。任一编号同时命中两套数据时返回 409 `woocommerce_order_id_conflict`；列表也会拒绝输出存在编号冲突的混合数据。
- Medusa 的 Klarna 和 Afterpay 分期订单全额收款后返回 `paid`（已支付）。账单当前付款会话的服务端回执已验签、渠道及交易信息匹配且批准码为 `80000` 时，Woo 列表、详情和状态查询也显示 `paid`，不再提示付款。批准后失败或取消会撤销该显示。实际收款前不填写 `date_paid`，不生成入账凭据。已完成、取消和全额退款状态优先。
- 其他 Native 订单收款达到订单总额后返回 `processing`，已完成的已付订单为 `completed`；全额退款为 `refunded`，部分退款仍保留已付状态并带退款条目；仅授权/部分收款为 `on-hold`，取消为 `cancelled`，其他为 `pending`。历史订单保留原 Woo 状态。付款尝试失败不自动等同于整个 Medusa 订单失败。
- API 建单复用现有 createInvoice 和支付集合，不直接调用支付渠道。原接口 amount 的整数截断语义保留，例如 12.9 → 12；新系统已有上限保留：标题 200 字、note 2000 字、金额 USD 1,000,000。
- 建单保留来源标记、`_respond/_crm` 和 customer note；API 操作人记作 `api:woocommerce-compat`，不伪装员工。不会额外发送邮件/Respond 消息。正常付款之后仍进入现有已付款通知流程，通知也支持 CRM 来源。
- Item 186 起，原生人工账单的 `payment_url` 使用[统一收款链接](invoices.md)，格式为 `/pay/inv_<base36 编号>.<24 字符摘要>`。订单详情 `order_key` 保留 `wc_order_{32位摘要}` 兼容值。调用方应直接使用 `payment_url`，不要从 URL 提取或比对 `order_key`。旧 `wc_order_`、`mo_` 和 64 位 token 链接仍可通过编号接口验证。
- 可传 `Idempotency-Key`（最多 200 字）复用现有账单创建锁/指纹；同键同内容复用订单，同键改内容或来源返回 409。老调用不传键时每次独立建单，不能按同名同金额擅自去重；调用方超时重试应使用稳定幂等键。

## 历史字段完整性

现有历史归档足够返回已保存的订单号、状态、金额、地址和部分时间/来源，但不是原始 Woo REST 快照。未补全时响应包含 `X-D4U-Legacy-Partial: true`，不伪造原 order_key、PayPal 元数据、Respond 关联 ID、退款或可支付链接。该响应头用于上线前对账，不能以基础查询成功替代数据完整验收。

提供一次性维护命令：

```powershell
# 文件必须留在私有目录；内容是 Woo GET /orders 返回的原始对象数组。
$env:WORDPRESS_ORDER_API_SNAPSHOT = 'E:\d4u_medusal\.private\woo-orders-page.json'
$env:BUSINESS_ENVIRONMENT = 'test'
$env:NODE_ENV = 'development'
$env:CONFIRM_LEGACY_IMPORT = 'import-woocommerce-contract'
Set-Location apps/backend
npx medusa exec ./src/scripts/import-woocommerce-contract.ts
```

仅允许在隔离测试库执行，先确认 DATABASE_URL 指向测试库。每个文件 1–10000 条，允许按原 API 分页分文件导入。

导入器只给已存在的 shop_order 归档补入 `woo_rest`，不创建新 Medusa 订单，不触发工作流/收款/通知。验证 ID 唯一、必需字段和时间，拒绝比归档旧的快照；一份文件在一个事务内完成，任一缺失归档/错误都会整批回滚。重复导入同版本安全。响应优先使用完整快照，查询索引逻辑也使用快照的创建/更新时间、状态和金额。

本次未导出或导入真实订单。不要在补充后直接重跑会覆盖 payload 的旧全量 import-history；后续全量同步须保留/更新 `woo_rest`。完整快照仍需要在切换前刷新，不能把一次导入当持续同步。

## 上线配置与路由

在目标后端的私有环境中配置：

- `WOO_COMPAT_CONSUMER_KEY`、`WOO_COMPAT_CONSUMER_SECRET`：当前调用方使用的一对 key/secret；或用 `WOO_COMPAT_API_KEYS` JSON 数组配置多对。没有自动读取 WordPress 密钥，也没有生成/替换调用方凭据。
- `WOO_COMPAT_TIMEZONE`：原 WordPress 站点时区，默认 UTC；正式切换前必须核对。查询参数带 Z/偏移量时按明确时间解释。
- `WOO_COMPAT_CREATE_ENABLED=true`：准备承接建单后再开启。
- `STOREFRONT_URL`：返回付款链接的正式 Origin，沿用已有配置。

`scripts/configure-nginx.py` 已加入标准订单和 cus365d 到后端 9055 的路由、限流和关闭 URL 访问日志；正式域名脚本复用该模板。Medusa 的 Morgan URL/referrer token 同时对 key/secret query 参数脱敏，包含百分号编码的参数名。两台服务器已应用范围限定的接口路由和代码。

部署代码、凭据和 Nginx 后，先使用独立 Medusa 域名测试。两个硬编码 www 地址的调用方不会自动切换；需在后续上线任务中修改调用配置或切换旧域名。chat_analysis_app 的域名白名单仍需支持过渡域名；此次未修改其他项目。

## 验证与边界

新增 `tests/woocommerce-compat.test.ts`，用隔离 PGlite PostgreSQL 引擎验证真实查询 SQL；测试数据均为 fixture。测试覆盖两种鉴权及失败响应、参数、时区、PHP 金额规则、来源优先级、新旧密钥、敏感信息排除、HTTP 返回契约、合并分页、付款/退款状态、编号冲突，以及快照幂等/旧版本拒绝/事务回滚。PGlite 仅为开发测试依赖，不进入业务数据库。

验证命令：`npm test`、`npm run build:backend`。不需要连接生产数据库或运行外部调用方脚本。

本次本地验证结果：全套 **65 项测试通过**（含 11 项兼容测试及子测试），Medusa 后端和管理端构建通过。SQL 验证使用 PGlite。部署后的接口验收见下节；没有为本次发布发起支付渠道扣款。

## 2026-09-26 双环境发布记录

| 环境 | 入口 | 回滚备份 |
|---|---|---|
| 测试 | https://testmedusa.365d4u.com | `/var/www/d4u_medusa/shared/backups/woo-compat-20260926-095109` |
| Medusa 生产 | https://medusa.365d4u.com | `/data/d4u_medusal/shared/backups/woo-compat-20260926-095320` |

生产域名切换已按用户要求撤销，当前继续使用 `medusa.365d4u.com`，`www.custom365d.com` 不再作为本项目入口。原 WordPress 的 `www.365d4u.com` 未切换。域名恢复记录见 [生产部署记录](production-deployment.md)。

发布脚本为 `scripts/deploy-woocommerce-compat.py`，复核脚本为 `scripts/verify-woocommerce-deployment.py`。由于生产账单/后台版本早于测试站，发布器以每个环境当前代码为基础，只补入兼容 helper、来源元数据、幂等指纹和密钥校验；没有顺带升级生产站的账单邮件、员工后台或媒体模块。发布的目标源码和编译文件保存在本机私有 staging 目录，可与服务器逐文件核对。

两个环境均启用 `WOO_COMPAT_CREATE_ENABLED=true`。通过原站 REST index 核实其时区为 `Asia/Shanghai`，两边兼容层使用该时区。生产配置了已发现调用方使用的两对既有凭据；测试使用独立生成的凭据。凭据只保存于私有文件和服务器 env，不写入此文档。

两边均通过列表/详情、历史归档、Basic 和 query 鉴权、批量状态 GET/POST、不存在订单及无效建单参数检查。生产未创建测试订单、未导入历史数据或执行 schema 迁移。测试站创建并保留 #200022（Respond）与 #200023（CRM）两张各 USD 1.00 的未付款验证单，用于验证整数金额、重复提交幂等、改内容冲突和付款链接；没有扣款或发送邮件/消息。

私有验收报告：`.private/woo-test-verification.json`、`.private/woo-production-verification.json`。原域名仍由 WordPress 提供服务；外部项目硬编码 www 的调用仍然访问原站。生产历史接口仍返回 `X-D4U-Legacy-Partial: true`，补齐快照和旧未付款订单承接继续作为切换前条件。

备份包含原代码、后端 env、原虚拟主机配置以及新增文件清单；发布失败会恢复本次覆盖文件，并移除本次新增的代码文件，不回滚或删除订单数据。应用服务只重启 Medusa backend，Nginx 仅重载指定站点改动，storefront 和 Redis 持续运行。

此兼容层覆盖盘点到的调用行为，并非整个 WooCommerce REST API 的完整替代。新订单的商品内部 ID、退款 ID 与原 Woo 不同；尚未提供 Woo 商品/客户/退款 CRUD 或未发现的过滤参数。旧未付款订单归档不会因此成为可收款 Medusa 订单，旧密钥的支付承接仍需独立迁移。`cron_task` 直接读 Woo 库的付款补偿也不会自动转向本接口。

下一次上线应核对：编号无交集、历史快照已补齐、时区及两种鉴权通过、原调用方字段/分页结果一致、新建单返回链接能在测试环境付款，并处理旧订单在途支付和直接读库任务。发生故障时可关闭建单开关；已创建的新单及其回调需继续保留，不能只靠域名回退丢弃它们。
