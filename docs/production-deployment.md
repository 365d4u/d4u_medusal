# 正式服务器部署

## 2026-12-31 退役旧 Express 前台 `d4u-medusa-storefront`（`:8100`，Step 1A）

`165` 上冻结的旧 `d4u-medusa-storefront`（`127.0.0.1:8100`）已从生产反代与部署守卫中清退；`apps/storefront` 目录代码暂留，便于随时回滚。CRM 自动开单（`/wp-json/cus365d/v1/auto_create_order`、`get_order_status`）与 Woo Mobile App（`deploy/domains/www-woo-mobile.inc`）契约保持 100% 不变。

- **`www.365d4u.com` 收口**：`location = /health`、`location ^~ /payit/`（含 `/payit/<id>/<key>/thank-you`）、`location ^~ /checkout/order-pay/`、`location ^~ /payment/return` 全部由 `d4u_medusa_web`（`apps/web`）承接；清理残留的 `= /api/collection`、`^~ /assets/`、`^~ /invoices/`、`^~ /api/staff/`、`= /api/staff/login`、`^~ /api/invoices/`（其中 `^~ /api/invoices/` 以静默 `404` 拒绝，避免密钥写入日志）。
- **`madmin.365d4u.com` 收口**：彻底退役 `/app/invoices`、`/app/invoices/`、`/invoices`、`^~ /invoices/`（不保留 `302` 跳转，直接返回 `404`；新收款账单工作台入口为 `/app/payment-bills`，由 `location ^~ /app/` 正常承接）；移除原指向 `:8100` 的 `^~ /assets/`、`^~ /api/staff/`、`= /api/staff/login`、`^~ /api/invoices/`、`^~ /api/staff/feishu/`；保留 `/app*`、`/app/preview/landing/`、`/app/preview/category/`、`/app/api/auth/login` 及 365D IAM `/auth/staff/iam/*` 链路不变。
- **部署守卫收口**：`scripts/production_inventory.py` 校验 backend（单实例或至少一个活动槽）、`d4u-medusa-admin`、`d4u-medusa-web@3001`/`@3011`；`scripts/production_guard.py` 仅追踪 `("backend", "web", "admin")`。

### Step 1A 生产切换与 1 秒回滚步骤

1. **前置确认**：先合入 `main` 并通过 Actions `targets=web` 部署新版 `apps/web`（使 `/health`、`/payment/return`、`/payit/<id>/<key>/thank-you` 提前就绪）；在 `165` 核实 `apps/backend/.env` 中 `UNIFIED_PAYMENT_INVOICE_ENABLED=true`。
2. **备份与更新 Nginx**：备份当前 `www.365d4u.com` 与 `madmin.365d4u.com` vhost 配置至 `/data/d4u_medusal/shared/backups/retire-8100-<ts>/`；按本仓 `deploy/domains/madmin.365d4u.com.conf` 与 `scripts/configure-nginx.py` 规则移除全部 14 条 `:8100` 反代及 `madmin` 旧 `/invoices*`、`/app/invoices` 规则，执行 `nginx -t && systemctl reload nginx`。
3. **公网验收**：抽检 `https://www.365d4u.com/health`（200 JSON `{"storefront":"ok","backend":"ok"}`）、`GET /payit/<id>/<key>`、`GET /payit/<id>/<key>/thank-you`、`GET /checkout/order-pay/<id>/?pay_for_order=true&key=...`、`GET/POST /payment/return/`（303）、`https://madmin.365d4u.com/app/payment-bills`（正常访问）以及 `https://madmin.365d4u.com/invoices/new/`、`/app/invoices`（404），并核验 CRM/Woo Mobile 路径正常。
4. **停服释放内存**：确认无误后执行 `systemctl disable --now d4u-medusa-storefront`，检查 `free -m` / `/proc/meminfo` `MemAvailable` 增量（预计释放 ~64 MiB）并运行 Actions `targets=verify` 确认部署守卫绿灯。
5. **1 秒回滚**：如发现任何异常，执行 `systemctl enable --now d4u-medusa-storefront`，还原备份的 `www`/`madmin` Nginx 配置并执行 `nginx -t && systemctl reload nginx` 即可立即恢复。

## Item 1114 Phase B · Backend 双槽蓝绿首次切换（一次性约 5 秒交接）、`d4u-actions-deploy` 升级与 1 秒回滚手册

由 Server & Deploy Lead 在 165 执行。首次交接保留当前版本，只有监听者变化。外部 vhost、BFF、Worker 和业务调用继续访问 `127.0.0.1:9055`。Nginx 接管后只代理一个槽，日常发布在 9057、9058 之间交替。外层仍负责覆盖可信转发头和限制上传，内层保留原值，沿用 madmin、woo 的最大值 90m（www 为 12m）。SSE 关闭响应缓冲，读空闲超时 300 秒。跨越排空和进程退出的长连接需要客户端重连。

### 1. 预备和预热

先合入双态 inventory，用 Actions verify 留下旧实例基线。冻结发布、GC 和其他 Nginx reload。确认 Phase A 的 SIGTERM 排空已随当前版本上线，两个进程短时共存不会重复处理任务，数据库连接数有余量。首次交接在低峰进行，5 秒是目标，实际受旧进程释放端口影响（TimeoutStopSec=30）。在已审核的仓库根目录用 root Bash 执行，以下代码块共用同一个 shell。

```bash
set -euo pipefail
base=/data/d4u_medusal
release=$(readlink -f /var/www/d4u_medusa)
slots=$base/slots
bin=/usr/local/sbin
conf=/etc/nginx/conf.d
save=$base/shared/backups/backend-$(date +%Y%m%d-%H%M%S)
install -d -m 0700 "$save"
cp -a "$bin/d4u-actions-deploy" "$save/"
systemctl cat d4u-medusa-backend.service >"$save/legacy.unit"
nginx -T >"$save/nginx.before" 2>&1
systemctl is-active --quiet d4u-medusa-backend.service
test -f "$release/apps/backend/.env"
test -f "$release/apps/backend/.medusa/server/start-cli.cjs"
awk '/^MemAvailable:/ {ok=($2>=614400)} END {exit !ok}' /proc/meminfo
listeners=$(ss -H -ltn 'sport = :9057 or sport = :9058')
test -z "$listeners"
test ! -e "$conf/d4u-medusa-backend-upstream.conf"
test ! -e "$conf/d4u-medusa-backend-loopback.conf"
install -m 0644 deploy/systemd/d4u-medusa-backend@.service /etc/systemd/system/
install -m 0755 deploy/scripts/d4u-backend-switch.sh "$bin/d4u-backend-switch"
systemctl daemon-reload
mkdir -p "$slots"
ln -sT "$release" "$slots/backend-9057"
systemctl start d4u-medusa-backend@9057.service
timeout 45 bash -c '
  n=0
  while (( n < 2 )); do
    if [[ $(curl --noproxy "*" -fsS -m3 -o /dev/null -w "%{http_code}" http://127.0.0.1:9057/ready) == 200 ]]; then
      ((++n))
    else n=0; fi
    sleep 0.5
  done'
```

确认 `ss -ltnp` 仅见回环监听，核对四份 EnvironmentFile 可读，不打印内容。预热失败保留旧服务，停掉 9057，查 `journalctl -u d4u-medusa-backend@9057`。此时不要运行日常切槽脚本。

### 2. 接管 9055

先准备下一节的部署程序副本，暂不放行 Actions。仅首次安装默认 upstream，日后重复覆盖会误切回 9057。先做语法检查，确认通过再停旧进程。

```bash
install -m 0644 deploy/nginx/d4u-medusa-backend-{upstream,loopback}.conf "$conf/"
nginx -t
systemctl enable d4u-medusa-backend@9057.service
systemctl stop d4u-medusa-backend.service
systemctl reload nginx
curl --noproxy '*' -fsS --retry 3 --retry-connrefused -m3 -D - -o /dev/null http://127.0.0.1:9055/health
```

确认 200 且 `X-D4U-Backend: 127.0.0.1:9057`，再执行 `systemctl disable d4u-medusa-backend.service`。检查公网健康、IAM、SSE、上传，使用测试账单验证 Woo Mobile 登录、订单查询、CRM 的 `auto_create_order` 幂等重放与 `get_order_status`、`/payit/`，避免真实扣款或额外创单。首次交接若失败，执行下列恢复步骤。若尚未安装配置，只移动已安装的文件。等旧 Nginx worker 释放监听后再启动原服务。

```bash
mv "$conf"/d4u-medusa-backend-{upstream,loopback}.conf "$save/"
nginx -t && systemctl reload nginx
timeout 10 bash -c 'while ss -H -ltn "sport = :9055" | grep -q .; do sleep 0.2; done'
systemctl enable --now d4u-medusa-backend.service
curl --noproxy '*' -fsS --retry 10 --retry-connrefused -m3 http://127.0.0.1:9055/health
systemctl disable --now d4u-medusa-backend@9057.service
install -m 0755 "$save/d4u-actions-deploy" "$bin/d4u-actions-deploy"
```

### 3. 升级 /usr/local/sbin/d4u-actions-deploy

服务器脚本未入仓。以下为 Bash 函数内替换片段，先核对线上解释器、局部变量和错误回退路径。保留原有参数白名单、锁、摘要校验、权限、Web/Admin 操作和输出。先用 `cp -a "$bin/d4u-actions-deploy" "$bin/d4u-actions-deploy.next"` 制作副本。在函数外加入以下公共函数，兼容交接前状态。

```bash
backend_port() {
    local response port
    if systemctl is-active --quiet d4u-medusa-backend.service; then
        echo 9055
        return 0
    fi
    response=$(curl --noproxy '*' -fsS -m3 -D - -o /dev/null -w '%{http_code}' http://127.0.0.1:9055/health) || return 1
    [[ $(tail -n1 <<< "$response") == 200 ]] || return 1
    port=$(tr -d '\r' <<< "$response" | sed -nE 's/^X-D4U-Backend: 127\.0\.0\.1:(9057|9058)$/\1/ip')
    [[ $port == 9057 || $port == 9058 ]] || return 1
    systemctl is-active --quiet "d4u-medusa-backend@$port.service" || return 1
    echo "$port"
}
```

**cmd_status** 中替换旧 backend 的单 unit 查询，保留原 `ACTIVE=/data/d4u_medusal/releases/...` 行。**cmd_preflight** 中也用以下片段替换旧 backend 强制 active 判断，保留 `ACTIVE_BASENAME`、三项 `LOCK_SHA_*`、内存与磁盘输出。若原函数从通用服务循环检查 backend，须同步从该循环移出 backend，避免重复检查。

```bash
local serving
serving=$(backend_port) || { echo 'SVC_BACKEND=inactive'; return 1; }
printf 'SVC_BACKEND=active\nBACKEND_PORT=%s\n' "$serving"
```

**cmd_activate** 中移除旧 backend restart（包括通用 restart 列表）。在已校验 release 和 targets、尚未更新 current 时保存旧 release，在原 backend 激活位置执行以下逻辑。此处 `release` 是已校验的 basename，`targets` 是逗号分隔字符串，`drain_seconds` 由原参数解析器限制在 0–60。若现场已有绝对路径，直接使用该路径。切槽脚本只管理 backend 槽链接，current 仍由原部署程序统一原子更新。

```bash
local previous_release backend_switched=0 backend_dir
previous_release=$(readlink -f /var/www/d4u_medusa) || return 1
backend_dir="/data/d4u_medusal/releases/$release"
case ",$targets," in
    *,backend,*)
        /usr/local/sbin/d4u-backend-switch "$backend_dir" \
            --drain-seconds "${drain_seconds:-15}" || return 1
        backend_switched=1
        ;;
esac
```

将原错误处理器的 backend restart 替换为以下片段。若原函数已更新 current 或其他服务，切槽失败也必须进入原有整体恢复分支（将上面的 `return 1` 接入现场的失败处理器）。单次切槽自身失败无需二次切换。后续步骤失败时须先回切已成功的新槽，再恢复其他服务及 current，禁止继续 GC 或推进 69。

```bash
if (( backend_switched )); then
    /usr/local/sbin/d4u-backend-switch "$previous_release" --drain-seconds 0 || return 1
    backend_switched=0
fi
```

`cmd_gc` 已扫描 slots 和 /proc，无需修改。完成交接后执行 `bash -n "$bin/d4u-actions-deploy.next" && mv -Tf "$bin/d4u-actions-deploy.next" "$bin/d4u-actions-deploy"`。分别运行 status、preflight、Actions verify，核对当前 release、服务摘要和端口。先演练两次受控切换及重启后的单槽自启，再恢复日常发布。生产 CI 不执行迁移。

### 4. 1 秒回滚窗口与故障处理

- 排空期间旧槽仍热。看到 stderr 的 `DRAIN_PID` 后，用 `ps -p "$pid" -o args=` 核实该 PID 正在执行本次 d4u-backend-switch，确认旧槽仍 active 且 /ready 为 200，立即 `kill -TERM "$pid"`。脚本会中断等待，原子还原 upstream、校验并 reload，确认 9055 命中旧槽后停新槽。约 1 秒指热回切发起到流量恢复的目标，不含停进程耗时。不要用 KILL，不要并发手改配置。排空为 0 时没有人工回切窗口。
- 已停旧槽时需重新预热。通过原部署程序整体回退，backend 步骤等价于 `/usr/local/sbin/d4u-backend-switch "$(readlink -f /data/d4u_medusal/slots/backend-9057)" --slot 9057 --drain-seconds 0`（示例当前 9058）。核对 current、实际服务版本和 69，避免只改 upstream。首次恢复单实例也需要冷启动，无法保证 1 秒。
- 默认 `D4U_BACKEND_MIN_AVAIL_MIB=600`、`D4U_BACKEND_HEALTH_TIMEOUT=45`、`DRAIN_SECONDS=15`。若回滚无法确认，脚本保留可能仍在接流量的进程。暂停发布，用 `nginx -T`、9055 探针头、两槽 /ready、`systemctl is-enabled` 和日志核对，恢复到仅实际接流量的健康槽 active 且 enabled。重跑 verify 后才可恢复发布。

## 2026-12-30 生产域名退役

`medusa.365d4u.com` 已下线。后端公网路由及 PayPal、CRM 回调统一使用 `www.365d4u.com`，内部路由仅放行白名单中的 69 服务器。运营台及 IAM/CLI 使用 `madmin.365d4u.com`。下方历史记录中的旧域名不再适用。

## 生产发布统一使用 GitHub Actions

[官网](https://www.365d4u.com)和[管理后台](https://madmin.365d4u.com/app/login)的生产变更先合入 `main`，再通过 [Deploy production](https://github.com/365d4u/d4u_medusal/actions/workflows/deploy-production.yml) 发布。工作流见 [deploy-production.yml](../.github/workflows/deploy-production.yml)。这条规则适用于所有电脑和所有服务。正式库查询继续使用 Biz 的 `d4u_medusa_prod`。有发布权限的同事可以直接从 GitHub 发起，也可以使用 Biz 预检和发起工作流。只有 Actions 可以上传和切换。测试站与其他项目沿用原流程。

### 核对主分支与线上版本

1. 在本项目的 `main` 上工作。执行 `git fetch origin --prune`、`git status --short --branch --untracked-files=all` 和 `git log --left-right --oneline origin/main...HEAD`。检查已暂存、未暂存、未跟踪内容。逐处保留并整合协作者的修改，遇到冲突核实双方意图，禁止强推或清除他人工作。
2. 核对实际运行版本和待发布差异。可直接从 Actions 选择 verify 查看主分支与各服务的差异，或通过 Biz 的 `biz project deploy d4u_medusa_prod --status` 和 `--check` 核对全量文件。逐项审阅删除、迁移和线上独有修复，遇到意图不明或漂移先整合。
3. 将本次变更完整合入并在 `main` 上测试。推送前再次获取远端更新，必要时整合并重测。正常执行 `git push origin main`，运行 `git ls-remote --symref origin HEAD refs/heads/main`，确认默认分支为 `main`、远程 HEAD、远程 main 和本地 `git rev-parse HEAD` 完全一致。工作区须干净。推送失败、版本不确定或存在未合入内容时停止发布。

### 选择服务、发布与验收

有仓库 Actions 运行权限和 production 环境使用权限即可直接运行 Deploy production。从 main 选择 targets 并传入已核对的 40 位 expected_sha。无需 Biz 票据、迁移摘要或 Biz 管理员账号。命令示例用于核验，正式发布时选择实际变更的服务组合。

```bash
gh workflow run deploy-production.yml --ref main -f targets=verify -f expected_sha="$(git rev-parse HEAD)"
```

- verify 只检查线上版本、差异、后端健康和公网入口，不构建、不上传、不切换。发现迁移时先单独核实数据库实际状态、兼容性、备份和回滚。迁移路径会显示在运行日志中。工作流只发代码，不执行迁移或数据回填。
- Actions 直接核对生产目录、各服务提交、启动文件、依赖锁及可读构建文件。旧受限管理后台仅核对已确认的提交和可读启动文件。兼容服务原样保留。新版本包内记录每个服务的提交和文件摘要，未更新的服务保留原版本。上传和切换前核对 main 与线上快照，切换后验收实际版本、页面和健康状态。保留回滚版本。
- 预检通过后，backend、web、admin 按所选目标并行构建。激活任务校验本次尝试的压缩包摘要，再向 165 上传。涉及 backend 时，69 并行预传，完成 stage 后才允许 165 切换，165 验活后才切换 69。耗时见激活日志中的 `[timing]`。
- `prune-caches` 在构建或激活失败时也清理本次运行的临时制品，异常中断时保留期为 1 天。重试请选择 **Re-run all jobs**，单独重跑失败任务可能缺少已清理的制品。
- 也可使用 Biz。先 `biz start`、`biz context`，再执行 `biz project deploy d4u_medusa_prod --check`，审阅后执行 `biz project deploy d4u_medusa_prod --yes --plan <plan_sha256>`。计划摘要只在本机核对，不作为 Actions 入参。两次命令均可加 `--verify-only`。回执查询用 `--status --receipt <run_id>`。
- 超时或烟测失败时先查看原运行和实际活动版本。回退时在 main 上提交并测试针对本次变动的回退，沿用同一 Actions 入口，保留新增业务数据。

## Worker 69 独立制品与首次升级

单选 `worker` 只读 69 的活动版本并向 69 发版，不连接 165。预检核对活动版本的 Git 祖先和后端、共享包差异，上传和切换前分别复核 main 与活动路径。包含 `backend` 的原有组合会并行构建两份制品，165 收 `backend.tar.gz`，69 收 `worker.tar.gz`。两台都准备好、165 切换验活后才推进 69。共享库或 SQL 变更需要兼顾两端兼容性，独立发 worker 不会更新 165 的版本记录。

### 首次发布前由主机管理员升级

仓库不管理线上受限助手的源码。先备份 69 的 `/usr/local/sbin/d4u-worker-deploy`、现役 unit、drop-in 和 current 指向。升级同一助手，保留原 sudo 白名单、参数校验、互斥、目录属主检查、旧版回滚分支和退出码。以下路径均相对于 `/opt/d4u-medusa-worker`。

1. 在 `shared/` 预置现役 PDF 字体和许可证，核对与仓库 `apps/backend/assets/fonts/` 一致。通过 `shared/backend.env` 设置 `INVOICE_PDF_FONT=/opt/d4u-medusa-worker/shared/fonts/NotoSansCJKsc-Regular.otf`，确认 d4umedusa 可读。保留 `shared/order-paid-client.env` 和 `10-live-chat-outbound.conf` 加载的 `shared/live-chat-outbound.env`。不依赖本机 Redis，保持 `WEBSITE_WORKER_AUTO_MIGRATE` 关闭。
2. `stage --release RELEASE --stage-id ID` 从 `actions-stage/ID/worker.tar.gz` 暂存到新建的 `releases/RELEASE/apps/backend`。同时出现新旧包时拒绝。先校验归档，仅允许常规文件和目录，拒绝绝对路径、路径穿越、重复项、符号链接和硬链接。文件清单与 `scripts/production_package.sh` 的 worker 分支一致，必须包含两份 JS、两份 map、基线 SQL、package.json 和 package-lock.json。新分支移除旧的 Medusa 入口、依赖及后端 revision 检查。只收到旧包时沿用原分支。
3. 在新后端目录以非 root 账号、干净环境运行以下命令，不加载生产环境文件。可用预热的 npm 缓存，安装或加载失败必须中止 stage，不能复用旧后端依赖。此时 current 和运行进程不变。

   ```bash
   export PATH=/opt/d4u-medusa-worker/runtime/node-v22.22.2-linux-x64/bin:/usr/bin:/bin
   npm ci --omit=dev --ignore-scripts --no-audit --no-fund
   test ! -e node_modules/@medusajs
   node -e "require('./dist/worker/index.js'); require('./dist/worker/migrate.js')"
   ```

4. `activate --release RELEASE` 根据制品选择 unit。首次新格式切换时安装[仓库模板](../deploy/systemd/d4u-medusa-worker.service)，保留原 drop-in，执行 `systemctl daemon-reload`，原子更新 current 后重启 `d4u-medusa-worker`。核对新 PID 的实际目录、命令行、active、零重启、本次启动日志中出现 `"event":"started"`。失败时立即恢复原 current 和匹配它的 unit，重载、重启、复核，返回非零，禁止 GC。跨格式人工回退也必须同时恢复匹配的 unit。
5. `status` 保留 `ACTIVE=/opt/d4u-medusa-worker/releases/RELEASE`、`SVC_WORKER`、`WORKER_NRESTARTS`，`gc --keep N` 保留活动版本和回退版本。先离线演练 stage、验活和回退，再让 `preflight` 在保留 `ACTIVE_BASENAME`、`SVC_WORKER`、`SHARED_ENV_READY` 和资源指标的同时输出独立一行 `WORKER_BUNDLE=v1`。没有该行时 Actions 只允许核验 69，阻止新制品发布。

应用启动只读检查随包的 SQL。仅在版本表缺失且只有空基线标记时豁免。已有表的校验和不符、版本缺失或新增业务 SQL 未应用都会阻断启动。迁移必须另行授权和执行。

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

### 后台登录和旧域名（12 月 20 日切换记录，旧域名配置已失效）

- [域名配置](../deploy/domains/)中的 madmin 代理到同一套正式后台。沿用 www 的 Nginx 限流区。www 和 medusa 的 HTTPS 服务在其他跳转前执行 `if ($d4u_console_page) { return 302 https://madmin.365d4u.com$request_uri; }`。保留原域名的接口和静态资源供已打开的标签页使用。旧域名已有的会话不会自动复制到新域名。
- `apps/storefront` 设置 `FEISHU_CONSOLE_ORIGIN=https://madmin.365d4u.com`。它与后端均保留 `FEISHU_CALLBACK_ORIGIN=https://medusa.365d4u.com`。登录发起和完成均在 madmin。注册回调与后台登录由同一个 8100 进程处理，临时凭据仅驻留内存 45 秒。若扩容，需先让两个域名共用支持单次消费的存储。正式管理员需要通过原有权限检查。
- 付款事件发往 `https://www.365d4u.com/v1/order-paid`。www 的 HTTPS 服务包含 `/etc/nginx/snippets/d365-order-paid-relay.conf`。旧域名继续接收 PayPal 原生回调 `/hooks/payment/paypal_paypal` 和飞书回调。当时为兼容外部登记暂时保留了旧域名的 DNS 和 HTTPS 证书。
- WooCommerce 的 `home` 和 `siteurl` 指向 `https://woo.365d4u.com`。保留 `wp-content/mu-plugins/woo-archive.php`，顾客付款转到 www，旧站不再接收顾客新订单。
- [Woo 手机 App](woocommerce-compatibility.md) 使用 www。正式后端设置 `WOO_MOBILE_ENABLED=true`，保留员工权限检查。在 www 的 HTTPS 服务中，先于 PHP 拒绝规则加载 [Woo Mobile 配置](../deploy/domains/www-woo-mobile.inc)，线上文件为 `/etc/nginx/snippets/d365-www-woo-mobile.conf`。订单路径继续沿用原有 `^~ /wp-json/wc/v3/orders` 代理，保留访问日志关闭和错误日志脱敏配置。不要把 Woo App 的登录或 XML-RPC 请求转交给 PHP。

落地页预览依赖 [madmin 代理配置](../deploy/domains/madmin.365d4u.com.conf) 中的独立路径 `/app/preview/landing/`。该路径用 `proxy_hide_header Referrer-Policy` 隐藏上游同名头，只返回一个 `Referrer-Policy: strict-origin`，并显式保留父级的 `X-Robots-Tag: noindex`。其他后台路径继续使用 `no-referrer`。若代理在桥接页追加 `no-referrer`，没有页面级策略兜底时，浏览器会把表单来源改为 `null`，Web 将拒绝换票。变更代理时检查已登录桥接页的实际响应头，确认表单直接 POST 到 `https://www.365d4u.com/preview/landing/api/exchange`，来源为 `https://madmin.365d4u.com`，Referer 不含草稿路径，成功后返回 303。不要记录短码或会话 Cookie。

本地用两个终端验证 Chromium 和 WebKit。先从仓库根目录运行 `cd apps/admin && NEXT_PUBLIC_BASE_PATH=/app npm run build && NEXT_PUBLIC_BASE_PATH=/app ./node_modules/.bin/next start -H 127.0.0.1 -p 39123`，再从根目录运行 `cd apps/web && node --import ./tests/ts-resolve-hook.mjs --experimental-strip-types --test tests/landing-exchange.browser.ts`。测试拦截外部请求，模拟签发和消费短码。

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
| Medusa 后台/API | d4u-medusa-backend 或 backend@9057 / @9058 | 127.0.0.1:9055 |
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

验证报告：本地 `.private/production-domain-verification.json`、`.private/production-payment-readiness.json`。新域名发布脚本为 `scripts/configure-production-domain.py`。当时的一次性支付启用脚本已移除。

## 运维位置

- 私有环境：`apps/backend/.env`、`apps/storefront/.env`，文件权限 0600。
- 管理员账号：`support@365d4u.com`，随机密码在服务器 `shared/admin-bootstrap.json` 与本地 `.private/production-deployment.json`；未写入代码或文档。
- 初始化日志：`bootstrap.log`、`bootstrap-resume.log`。
- Redis 升级前备份：`shared/backups/redis-before-7.2.16.tar.gz`。
- WordPress Nginx 原配置只读备份：本地 `.private/production-original-nginx.conf`。
- 旧环境的完整暂存入口为 `scripts/deploy-production.py --stage-full`，只在单独准备新环境时使用。初次对账脚本为 `scripts/finalize-production.cjs`。日常发布按本页开头的增量流程处理。

查看运行状态：`systemctl status d4u-medusa-backend d4u-medusa-admin d4u-medusa-web@3001 d4u-medusa-web@3011 d4u-medusa-redis`（`d4u-medusa-storefront` 已于 2026-12-31 退役）。业务日志用对应 unit 的 `journalctl` 查看。如需发布，按本文顶部的 Biz 与 GitHub Actions 流程操作。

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

本次域名切换的一次性部署和 UI 验证脚本已移除。常规生产发布/验证脚本中的入口也已更新为新域名。

备份：`/data/d4u_medusal/shared/backups/domain-custom365d-20260926-022826`，`manifest.json` 对应各 `original-N` 文件，包含切换前的两个 vhost 与两份 env，另有 PayPal webhook 快照和验收报告。回退时须同时恢复这些文件、撤销新站 enabled 软链接并恢复原 PayPal webhook URL，执行 `nginx -t` 后重载及重启应用；不恢复数据库。私有本地验收报告：`.private/production-custom-domain-verification.json`、`.private/production-domain-verification.json`。

## 2026-09-26 用户撤销域名切换

按用户要求恢复 `medusa.365d4u.com` 的原有 Nginx vhost、两个应用的公开 URL/CORS 与 PayPal webhook URL；撤下 `www.custom365d.com` 的 enabled 配置，并还原其原先未启用的旧配置。独立 custom365d 证书保留，续期配置移入回退备份停用。支付商户、Woo 兼容接口、订单数据和编号、测试环境均不变。常规发布脚本和当前入口文档也恢复原域名。

此次域名恢复的一次性脚本已移除。期间发现 `medusa.365d4u.com` 的 DNS 已不存在（1.1.1.1 与 223.5.5.5 均返回 NXDOMAIN），已请用户恢复 `medusa → 165.154.134.51` 的 A 记录。服务器验收可定向连接已知 IP，仍验证 HTTPS 主机名与证书，不能将此结果等同于公网 DNS 已恢复。最终配置验收记录保存于 `.private/production-domain-restore-verification.json`。

用户随后确认恢复解析，已通过 1.1.1.1、223.5.5.5 和本机正常 DNS 确认 A 记录为 `165.154.134.51`；不使用 DNS 覆盖的公网 HTTPS 首页、健康、后台和账单页面均返回 200。管理员登录/CORS、Woo 查询和状态接口验证通过，PayPal webhook 已核实恢复原地址，三个应用服务均 active。回退备份为 `/data/d4u_medusal/shared/backups/domain-revert-20260926-024852`。

飞书登录接入仅进行了源码和说明排查，没有发布 Medusa 登录代码、修改 SSO 服务或修改飞书应用配置。

正式收款发布从 /etc/order-paid-relay/medusa-client.env 加载三个客户端配置项。生产、测试 systemd drop-in 和客户端文件模板在 deploy/paid-queue。常规重建前先恢复对应环境的私有文件，再运行部署。生产域名重建保留独立的正式和测试 relay 路由。测试只投 chatmq/test/order_paid_test。
