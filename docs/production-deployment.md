# 正式服务器部署

## 生产发布统一使用 GitHub Actions

[官网](https://www.365d4u.com)和[管理后台](https://madmin.365d4u.com/app/login)的生产变更先合入 `main`，再通过 [Deploy production](https://github.com/365d4u/d4u_medusal/actions/workflows/deploy-production.yml) 发布。工作流见 [deploy-production.yml](../.github/workflows/deploy-production.yml)。这条规则适用于所有电脑和所有服务。正式库查询继续使用 Biz 的 `d4u_medusa_prod`。Biz 负责核对、发起工作流和验收，只有 Actions 可以上传和切换。测试站与其他项目沿用原流程。

### 核对主分支与线上版本

1. 在本项目的 `main` 上工作。执行 `git fetch origin --prune`、`git status --short --branch --untracked-files=all` 和 `git log --left-right --oneline origin/main...HEAD`。检查已暂存、未暂存、未跟踪内容。逐处保留并整合协作者的修改，遇到冲突核实双方意图，禁止强推或清除他人工作。
2. 运行 `biz start`、`biz context`，再运行 `biz project deploy d4u_medusa_prod --status` 和 `biz project deploy d4u_medusa_prod --check`。按服务核对正在运行的代码与 main，并检查工作区与 main 的差异。完整保留线上独有修改并先合入 Git。再对照最近的 Actions 记录。展开部署作业的 `Stage, assemble, activate and collect old releases`，检查 `ACTIVATE_OK`、`ACTIVE`、`SVC_` 和 `GC_PROTECTED` 中的进程目录。按实际执行到的步骤核实失败的任务，烟测失败时可能已经切换。逐服务核实对应的提交、版本号、差异、依赖和回滚版本。未选中的服务可能继续使用旧版本目录。发现活动版本变化、未整合的线上改动、并发部署或数据库迁移时先查清并处理。
3. 将本次变更完整合入并在 `main` 上测试。推送前再次获取远端更新，必要时整合并重测。正常执行 `git push origin main`，运行 `git ls-remote --symref origin HEAD refs/heads/main`，确认默认分支为 `main`、远程 HEAD、远程 main 和本地 `git rev-parse HEAD` 完全一致。工作区须干净。推送失败、版本不确定或存在未合入内容时停止发布。

### 选择服务、发布与验收

仅核验工作流和已运行站点时，可以分别在 `--check` 和 `--yes --plan <plan_sha256>` 后加 `--verify-only`。待发布的业务代码与迁移仍会列出。此模式不构建、不上传、不切换、不执行迁移，也不会清理缓存或历史版本。验证计划不能用于发布待上线的代码。

- 在干净、已推送的 `main` 再执行 `biz project deploy d4u_medusa_prod --check`。逐项审查 `service_diffs`、`removed` 和 `blocked`。仅在没有阻断项且测试通过时执行 `biz project deploy d4u_medusa_prod --yes --plan <plan_sha256>`。等价入口是 `python scripts/deploy-production.py plan` 和 `publish --plan <plan_sha256>`。使用已登录的 GitHub CLI、系统 Git 凭据或具备仓库 Actions 读写权限的 GH_TOKEN。不得打印令牌。
- Biz 核对管理员权限和线上基线，按差异选择 backend、web、admin，并绑定完整提交与一次运行。无应用变更时只执行 verify 烟测。兼容服务变更、未核验的迁移或未知线上版本会阻止发布。旧兼容服务 3 个社交链接模板按已核实的历史提交单独比较并原样保留。默认排空 15 秒，保留 3 个版本及进程引用的目录。
- 查询回执使用 `biz project deploy d4u_medusa_prod --status --receipt <run_id>`。超时先查原运行和实际生效状态。计划过期或运行失败必须重新核实，禁止重放旧运行。
- 工作流串行发布，预检依赖锁及活动目录。上传和切换前都要匹配预检时的活动版本及本次 `main` 提交号。切换后核对活动目录，完成回收和公网烟测。发生漂移时先重新核对 Git 和生产状态，整合、重测并重新选择提交，禁止改走其他上传渠道。
- 记录工作流链接、提交、发布前后版本、服务状态、回滚版本和受保护目录。验收首页、结账、后台、后端健康及本次业务功能。需要回退时先检查数据库兼容性，在主分支提交并验证针对本次改动的回退，再通过同一 Actions 工作流发布受影响的服务。保留业务新增数据和此前可恢复的版本。

### 已经单独完成的生产迁移

日常发布不执行数据库迁移。遇到新增的 Medusa 迁移类，先停下核对影响、备份、回滚兼容性及独立迁移的实际结果。只有在确认清单中每个文件均已在生产成功执行、核对数据库结构并保存执行回执后，生产环境管理员才可将预检返回的 `migration_set_sha256` 登记为 GitHub 的 `production` 环境变量 `MEDUSA_APPLIED_MIGRATIONS_SHA256`。不得用仓库级变量代替，不要在变量中存放凭据。未执行、未确认或只有预检结果时禁止登记。

Biz 需要 GitHub 环境变量读取权限来核对这项记录。重新预检，确认 `migrations_attested` 为真、`blocked` 为空，再按正常流程审阅发布。工作流在构建、上传和切换前都按迁移文件路径与 Git 对象号重新计算摘要。增删、改写或替换文件会使原记录失效。旧迁移修改、删除及独立 SQL 文件仍须单独处理。部署系统不会写入该变量或自动执行迁移。

### 基线与漂移

Actions 的活动目录形如 `YYYYMMDD-提交号-r运行号`。旧工具依据另一套 `.d4u-managed.json` 可能返回 `MEDUSA_UNVERIFIED`。核对 Actions 的完整提交、目标服务、实际活动目录和进程路径，依据每个服务最近一次成功切换的运行记录解释版本差异。禁止把旧清单改写成当前目录来消除告警。出现真实漂移时保留现场并先整合差异。

## 2026-12-20 正式域名切换

顾客入口为 [www.365d4u.com](https://www.365d4u.com)。根域名跳转到 www。员工在 [madmin 登录](https://madmin.365d4u.com/app/login)，可进入[全部订单](https://madmin.365d4u.com/app/orders)或[历史 WooCommerce 账单](https://madmin.365d4u.com/app/orders/legacy?tab=wp)。旧 [WooCommerce 后台](https://woo.365d4u.com/wp-admin/) 仅供查阅。服务工作目录通过 `/var/www/d4u_medusa` 指向当前发布。

切换于 03:11:11 UTC 完成。WooCommerce 快照截至 03:07:06 UTC，切换前后再次检查了原库最后更新时间和数量。共迁移 72,830 张有效订单及 3 条退款，覆盖 943 件商品。原 Medusa 独有商品和 23 条旧归档保留。源站自动草稿及结账草稿未作为可收款账单导入。

- 原付款链接的密钥按单号校验摘要。只访问账单不会新增订单。顾客开始操作付款时才在 Medusa 以原编号创建支付记录。新订单仍从 200000 段分配。旧记录的金额使用 WooCommerce 的含调整总额。
- 原钱海和 PayPal 回调路径由新后端接收。新账单使用独立 PayPal、钱海信用卡、钱海托管 Apple Pay、Klarna 和 Cash App Afterpay。PayPal 内的 Apple Pay 保持关闭。钱海达到 1,000 美元默认受限，沿用已有逐单豁免。已迁移的旧 WooCommerce 账单单独对 Klarna 和 Afterpay 放开该金额限制，由渠道审批。信用卡、Apple Pay、新账单与购物车保留原限额。
- 分期仅向美国账单地址的美元订单开放。正式环境使用 `WOO_KLARNA_*` 和 `WOO_AFTERPAY_*` 的独立终端。通过 `OCEAN_KLARNA_ENABLED` 和 `OCEAN_AFTERPAY_ENABLED` 分别开关新交易。停用时保留原凭据以校验在途回调。授权待确认的交易不得计作已收款。
- 购物车一次提交联系信息、地址和支付方式。后端确认免运费及总额后才能发起支付。若没有可用的免费配送方式，表单停止提交。顶部 PayPal 按钮使用同一套表单校验。
- CRM 使用原建单地址。代理必须覆盖 `X-Forwarded-For` 并且仅允许回环代理向后端传递配置的 CRM Worker 地址。保留请求幂等键，关闭该来源的账单二次邮件。结算通知使用 Medusa 的付款事件。
- 旧版 PHP 收银台已脱离 www 的收款流程。旧媒体还允许通过 Nginx 静态读取。清退旧文件前应先迁走被历史商品引用的资源并重新验收。切换后新订单的权威数据在 Medusa，禁止直接恢复旧库覆盖新收款。
- 生产路由、建表、快照、回滚及核对结果保存在服务器受限目录 `/data/d4u_medusal/shared/backups/20261220-720cad5-ad924df`。最新路由快照在 `woo-mobile/www.next`、`admin-host/{medusa,madmin}.next` 和 `woo-domain/woo.conf`。最初的 `*.go.conf` 已被后续变更取代。回滚应用前先核对切换后创建的账单、回调及支付状态，确保这些账单仍有入口。
- 联调覆盖了隔离库 CRM 建单、重复请求、旧单转入支付、钱海签名与回调重放、线上账单页面和生产支付策略。没有用正式资金付款，也没有真机授权 Apple Pay。

### 后台登录和旧域名

- [域名配置](../deploy/domains/)中的 madmin 代理到同一套正式后台。沿用 www 的 Nginx 限流区。www 和 medusa 的 HTTPS 服务在其他跳转前执行 `if ($d4u_console_page) { return 302 https://madmin.365d4u.com$request_uri; }`。保留原域名的接口和静态资源供已打开的标签页使用。旧域名已有的会话不会自动复制到新域名。
- `apps/storefront` 设置 `FEISHU_CONSOLE_ORIGIN=https://madmin.365d4u.com`。它与后端均保留 `FEISHU_CALLBACK_ORIGIN=https://medusa.365d4u.com`。登录发起和完成均在 madmin。注册回调与后台登录由同一个 8100 进程处理，临时凭据仅驻留内存 45 秒。若扩容，需先让两个域名共用支持单次消费的存储。正式管理员需要通过原有权限检查。
- 付款事件发往 `https://www.365d4u.com/v1/order-paid`。www 的 HTTPS 服务包含 `/etc/nginx/snippets/d365-order-paid-relay.conf`。旧域名继续接收 PayPal 原生回调 `/hooks/payment/paypal_paypal` 和飞书回调。迁移这两处外部登记并复测前，保留 medusa 的 DNS 和 HTTPS 证书。
- WooCommerce 的 `home` 和 `siteurl` 指向 `https://woo.365d4u.com`。保留 `wp-content/mu-plugins/woo-archive.php`，顾客付款转到 www，旧站不再接收顾客新订单。
- [Woo 手机 App](woocommerce-compatibility.md) 使用 www。正式后端设置 `WOO_MOBILE_ENABLED=true`，保留员工权限检查。在 www 的 HTTPS 服务中，先于 PHP 拒绝规则加载 [Woo Mobile 配置](../deploy/domains/www-woo-mobile.inc)，线上文件为 `/etc/nginx/snippets/d365-www-woo-mobile.conf`。订单路径继续沿用原有 `^~ /wp-json/wc/v3/orders` 代理，保留访问日志关闭和错误日志脱敏配置。不要把 Woo App 的登录或 XML-RPC 请求转交给 PHP。

两个 HTTPS 服务共用以下 Nginx HTTP 级映射。

```nginx
map "$request_method:$uri" $d4u_console_page {
    default 0;
    ~^(GET|HEAD):/app/(?:api|_next)(?:/|$) 0;
    ~^(GET|HEAD):/app(?:/|$) 1;
}
```

## 以前的部署记录

2026-09-23 已部署到 `165.154.134.51:2204` 的 `/data/d4u_medusal`，连接 `10.11.181.67:5432/d4u_medusa`。数据库初始为空，重新从正式 WordPress 只读导出并导入；没有复制测试站的 Medusa 测试订单。

## 2026-09 运行状态（历史记录）

| 服务 | systemd 名称 | 本机监听 |
|---|---|---|
| Medusa 后台/API | d4u-medusa-backend | 127.0.0.1:9055 |
| Storefront | d4u-medusa-storefront | 127.0.0.1:8100 |
| 专用 Redis | d4u-medusa-redis | 127.0.0.1:6389 |

Node.js 22.22.2、Redis 7.2.16 安装在 `shared/runtime`。Redis 使用独立目录、端口、密码和 AOF；原系统 Redis 6379 未变。Redis 发布包已与 [官方 SHA256 清单](https://github.com/redis/redis-hashes/blob/master/README) 核对。

数据库返回 PostgreSQL 17.5-ucloudrel1、`ssl=off`；对应内网连接显式使用 `sslmode=disable`，解决 Medusa 对非本地地址默认发起 SSL 握手导致的初始化超时。

后端健康、前端健康、首页、账单创建页面、管理后台均 HTTP 200；管理员登录验证成功；商品接口返回 794 个已发布商品。服务已启用开机启动。

## 2026-09 数据对账（历史记录）

| 数据 | 数量 |
|---|---:|
| 商品 | 821 |
| 规格 | 4,323 |
| 客户 | 6,313 |
| 历史订单归档 | 52,927 |
| 收藏账户 | 2,180 |
| 评论 | 882 |
| 新 Medusa 订单 | 0 |
| 通知任务 | 0 |
| 下一笔新订单号 | 200000 |

历史订单是可查询归档，不是重新生成的可收款/发货订单。商品、客户及历史订单来自本次重新导出的正式数据；页面展示配置、直播等展示内容仍有较早同日快照。正式切换前须同步此后旧站新增或修改的数据，现有导入脚本不是完整增量同步器。

对账结果：服务器 `shared/deployment-verification.json`、`shared/service-verification.json`，本地 `.private/production-data-verification.json`、`.private/production-service-verification.json`。

## 2026-09-26 访问入口（已停用旧入口）

- 前台：https://medusa.365d4u.com/
- 管理后台：https://medusa.365d4u.com/app/
- 独立账单页面：https://medusa.365d4u.com/invoices/new/

DNS 指向 165.154.134.51。独立 Nginx vhost 已启用 HTTPS，HTTP 自动跳转；Let's Encrypt 证书已配置自动续期与 reload hook；当前证书信息见下方域名切换记录。STORE/ADMIN/AUTH CORS、STOREFRONT_URL、PUBLIC_BACKEND_URL 均使用新域名。新站暂保留 noindex，避免与现有 WordPress 重复收录。

现有 www.365d4u.com 的 WordPress vhost 与原备份逐字节一致；此次发布没有切换旧站。

生产收款配置：

- PayPal、Oceanpayment 信用卡及 CHECKOUT_ENABLED 已启用，使用原站正式商户配置。PayPal 正式 OAuth 校验通过。
- 新增独立 PayPal webhook `/hooks/payment/paypal_paypal`，订阅 PAYMENT.CAPTURE.COMPLETED；原 WooCommerce webhook 保留。共享商户应用的非 Medusa 订单事件在验签后忽略。
- Oceanpayment 回调地址为 `https://medusa.365d4u.com/webhooks/oceanpayment`；订单额度限制为 1000 USD（大于等于该金额默认不支持 Ocean，可由后台对单笔账单豁免）。
- 用户明确暂不添加新域名 Apple Pay 白名单，因此前端及后端 Apple Pay provider 均关闭，区域仅关联 PayPal 和 Ocean 信用卡。
- 正式邮件/队列已启用；BUSINESS_ENVIRONMENT=production，目标为 salted_fish@qq.com / order_paid。PAID_NOTIFICATIONS_START_AT 设置为启用时间，历史订单不补发通知。
- 已通过 24 项支付相关自动化测试、后端/管理端构建，以及新域名首页、后台、管理员登录、375px 手机端账单创建和列表页面检查。没有创建正式测试账单、发起真实扣款或发送虚假付款通知。
- 全站等价迁移遗留项见 `acceptance.md`。域名发布及配置校验不代表已完成真实支付验收；Apple Pay 真机验收也仍待完成。

SMTP 认证及生产 order_paid 队列只读连通性验证通过；新订单仍为 0，下一单号为 200000，通知任务为 0。原 WordPress vhost 已再次校验未改动。

验证报告：本地 `.private/production-domain-verification.json`、`.private/production-payment-readiness.json`。新域名发布脚本为 `scripts/configure-production-domain.py`；正式支付启用脚本为 `scripts/activate-production-payments.py`，其运行前须完成支付测试和后端构建。

## 运维位置

- 私有环境：`apps/backend/.env`、`apps/storefront/.env`，文件权限 0600。
- 管理员账号：`support@365d4u.com`，随机密码在服务器 `shared/admin-bootstrap.json` 与本地 `.private/production-deployment.json`；未写入代码或文档。
- 初始化日志：`bootstrap.log`、`bootstrap-resume.log`。
- Redis 升级前备份：`shared/backups/redis-before-7.2.16.tar.gz`。
- WordPress Nginx 原配置只读备份：本地 `.private/production-original-nginx.conf`。
- 旧环境的完整暂存入口为 `scripts/deploy-production.py --stage-full`，只在单独准备新环境时使用。初次对账脚本为 `scripts/finalize-production.cjs`。日常发布按本页开头的增量流程处理。

查看运行状态：`systemctl status d4u-medusa-backend d4u-medusa-storefront d4u-medusa-redis`。业务日志用对应 unit 的 `journalctl` 查看。如需发布，按本文顶部的 Biz 与 GitHub Actions 流程操作。

## 后台飞书登录（2026-12-08）

[后台登录页](https://medusa.365d4u.com/app/login) 同时提供「使用飞书登录」和 Medusa 原生邮箱密码表单。正式站通过企业标识和 `FEISHU_ADMIN_BINDINGS` 中的飞书员工 ID 关联现有的 `support@365d4u.com` 管理员，授权成功后进入 `/app/orders`。独立账单页使用邮箱密码登录。

正式回调为 `https://medusa.365d4u.com/api/staff/feishu/callback`。已验收飞书官方授权入口、PKCE、安全 cookie 和错误回调，正式管理员的真人授权仍待验收。飞书接入前的备份位于 `/data/d4u_medusal/shared/backups/feishu-admin-only-20261208030006-62a348`。双入口发布前的后台首页和配置备份位于 `/data/d4u_medusal/shared/backups/admin-dual-login-20261208054915-9887d2`。

## WooCommerce 兼容接口（2026-09-26）

已将订单列表/详情、批量状态和 Respond/CRM 建单接口部署到 Medusa 生产站（当前 medusa.365d4u.com），并同步部署到测试站。当前生产版本较测试站旧，本次只对现有账单模块做兼容增量修改，没有整体覆盖测试站的后台功能。订单编号不变，原 WordPress 域名及外部调用方不切换。

生产备份：`/data/d4u_medusal/shared/backups/woo-compat-20260926-095320`。已启用兼容建单、现有调用方凭据和 Asia/Shanghai 时区，完成查询/鉴权/无效参数验证；未创建生产测试订单或执行数据导入。历史归档缺失字段仍待补齐。详细配置、测试和回滚边界见 [WooCommerce 兼容说明](woocommerce-compatibility.md)。

## 2026-09-26 正式域名切换（已按用户要求撤销，仅保留操作记录）

生产入口改为 `https://www.custom365d.com`。按用户明确要求，`medusa.365d4u.com` 的 HTTP/HTTPS 页面、订单接口和支付回调全部返回 **410 Gone**，不跳转、不代理，也不兼容旧链接。旧 vhost 仅保留停用响应与 ACME 证书续期路径，避免落入其他站点的默认虚拟主机。测试站仍使用 `testmedusa.365d4u.com`。

新域名此前存在未启用的旧 WordPress vhost，已先备份再替换。由于服务器留有该域名的旧证书 archive，本次使用独立证书名称 `d4u-medusa-custom365d`，SAN 为 `www.custom365d.com`，有效期至 2026-12-25 01:28:53 UTC。证书路径 `/etc/letsencrypt/live/d4u-medusa-custom365d/`，webroot 为 `/data/d4u_medusal/shared/acme`，沿用证书续期后的 Nginx reload hook。

只更新生产 Nginx 和两个应用 env 中的公开域名/CORS，再重启 backend、storefront；应用代码、订单编号、数据库和其他配置未变。PayPal 通过官方 webhook PATCH 更新已有 Medusa webhook 的 URL 为 `https://www.custom365d.com/hooks/payment/paypal_paypal`，保留 webhook ID 和事件订阅，其他 WordPress webhook 未变。Oceanpayment 的新支付会话由更新后的 `PUBLIC_BACKEND_URL` / `STOREFRONT_URL` 生成新域名回调与回跳地址，Apple Pay 仍关闭。

验证：HTTPS、首页/健康/后台/账单页、管理员登录和 CORS、手机端账单界面、Woo 订单鉴权查询/分页与状态接口、旧域名所有业务路径 410、三个服务 active。浏览器检查未发起对旧 Medusa 域名的请求。此次没有创建订单或发起真实支付；当前没有生产账单可用于现有付款链接抽样，因此付款链接域名通过运行环境配置确认，不宣称完成真实付款验收。`www.365d4u.com` 及其他已启用站点配置逐字节核对未变。

部署脚本：`scripts/migrate-production-domain.py`（一次性切换；默认只读预检，`--apply` 执行，成功后重复运行会拒绝覆盖已启用新站）。UI 验证：`node scripts/check-production-domain.cjs`。常规生产发布/验证脚本中的入口也已更新为新域名。

备份：`/data/d4u_medusal/shared/backups/domain-custom365d-20260926-022826`，`manifest.json` 对应各 `original-N` 文件，包含切换前的两个 vhost 与两份 env，另有 PayPal webhook 快照和验收报告。回退时须同时恢复这些文件、撤销新站 enabled 软链接并恢复原 PayPal webhook URL，执行 `nginx -t` 后重载及重启应用；不恢复数据库。私有本地验收报告：`.private/production-custom-domain-verification.json`、`.private/production-domain-verification.json`。

## 2026-09-26 用户撤销域名切换

按用户要求恢复 `medusa.365d4u.com` 的原有 Nginx vhost、两个应用的公开 URL/CORS 与 PayPal webhook URL；撤下 `www.custom365d.com` 的 enabled 配置，并还原其原先未启用的旧配置。独立 custom365d 证书保留，续期配置移入回退备份停用。支付商户、Woo 兼容接口、订单数据和编号、测试环境均不变。常规发布脚本和当前入口文档也恢复原域名。

恢复脚本：`scripts/restore-production-domain.py`。期间发现 `medusa.365d4u.com` 的 DNS 已不存在（1.1.1.1 与 223.5.5.5 均返回 NXDOMAIN），已请用户恢复 `medusa → 165.154.134.51` 的 A 记录。服务器验收可定向连接已知 IP，仍验证 HTTPS 主机名与证书，不能将此结果等同于公网 DNS 已恢复。最终配置验收记录保存于 `.private/production-domain-restore-verification.json`。

用户随后确认恢复解析，已通过 1.1.1.1、223.5.5.5 和本机正常 DNS 确认 A 记录为 `165.154.134.51`；不使用 DNS 覆盖的公网 HTTPS 首页、健康、后台和账单页面均返回 200。管理员登录/CORS、Woo 查询和状态接口验证通过，PayPal webhook 已核实恢复原地址，三个应用服务均 active。回退备份为 `/data/d4u_medusal/shared/backups/domain-revert-20260926-024852`。

飞书登录接入仅进行了源码和说明排查，没有发布 Medusa 登录代码、修改 SSO 服务或修改飞书应用配置。

正式收款发布从 /etc/order-paid-relay/medusa-client.env 加载三个客户端配置项。生产、测试 systemd drop-in 和客户端文件模板在 deploy/paid-queue。常规重建前先恢复对应环境的私有文件，再运行部署。生产域名重建保留独立的正式和测试 relay 路由。测试只投 chatmq/test/order_paid_test。
