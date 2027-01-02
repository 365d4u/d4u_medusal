# 展示站发布（Phase 1）

## 首次启用

1. 按仓库规范独立执行 `npm run sql:migrate`，确认目标库已安装 Graphile Worker schema。进程启动只读校验迁移。迁移创建空的 default 状态行，初始化前快照、状态和写请求返回 503。
2. 165 与 worker 69 使用相同的环境、数据库和私有 R2。沿用 `r2FileOptions` 的环境和公开桶配置，同时提供独立的 `R2_PRIVATE_BUCKET`、`R2_PRIVATE_ACCESS_KEY_ID`、`R2_PRIVATE_SECRET_ACCESS_KEY`。只对私有前缀下的 `site/uploads/` 设置临时对象清理策略，保留 `site/snapshots/` 用于拉取和回滚。预签名 URL 有效期 600 秒，预览审批窗口为 24 小时。
3. 配置 `CF_SITE_API_TOKEN`、`CF_ACCOUNT_ID`、`CF_SITE_WORKER_NAME=d4u-site`。目标需启用 Version URLs，令牌需能查询账户 Workers 子域名、上传资产及版本、创建和查询部署。版本包含 SSR 入口、全部相对模块和 ASSETS 绑定。预览使用 `workers.dev/?__no_track=1`，链接可公开访问，如需限制请配置 Cloudflare Access。参见 [Direct Uploads](https://developers.cloudflare.com/workers/static-assets/direct-upload/) 和 [Version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)。
4. 在 worker 69 配置下方的 SSR 公开变量，挂载只读的 `apps/site` 模板，先在对应平台按锁文件执行 `npm ci --include=dev`。模板需要顶层 Wrangler，在独立沙箱内执行 `wrangler deploy --dry-run` 打包 SSR 模块并注入 Workers 兼容层。仅通过 Versions API 上传预览。源码树默认定位同仓的 `apps/site`，独立打包部署时显式设置 `SITE_TEMPLATE_DIR` 为绝对路径。Linux 需要 `/usr/bin/bwrap` 和可用的用户命名空间，macOS 本地测试使用 sandbox-exec。沙箱不可用时构建失败。上传的 Astro/TS 会在构建中执行，子进程不继承凭证、不可联网，生产还应限制构建用户的内存、磁盘和进程数。不要向展示站 Worker 绑定私密生产凭证。
5. 核实模板与当前线上 CF 版本一致。以下手动命令从仓库根目录执行，使用系统 tar 打包模板，按清单写入护栏版本、路径策略和版本 0 快照，不切流。已有基线时拒绝重复初始化。旧 LP 试验快照不能作为 M3 基线。

```sh
cd apps/backend
node -r ts-node/register scripts/site-bootstrap.ts "$CF_LIVE_VERSION_ID" "$STAFF_USER_ID"
```

## 首页 SSR 运行时配置

worker 69 上传版本时将以下专用变量写为 Cloudflare 的 `plain_text` 绑定。首页从 `Astro.locals.runtime.env` 读取它们。构建子进程不接收这些变量。

| worker 69 环境变量 | Edge 绑定 | 取值要求 |
| --- | --- | --- |
| `CF_SITE_MEDUSA_BACKEND_URL` | `MEDUSA_BACKEND_URL` | 必填。公开 Store API 的 HTTPS 源地址，例如 `https://medusa.365d4u.com`，不含凭证、路径、查询参数或片段。 |
| `CF_SITE_MEDUSA_PUBLISHABLE_KEY` | `MEDUSA_PUBLISHABLE_KEY` | 必填。使用与该环境和销售渠道匹配的 `pk_` 开头的公开密钥，禁止填写后台密钥。 |
| `CF_SITE_TRACKING_ALLOWED_HOSTS` | `PUBLIC_TRACKING_ALLOWED_HOSTS` | 可选。多个域名用逗号分隔，例如 `www.365d4u.com,365d4u.com`。留空时省略该绑定，使用模板默认域名。 |

缺少必填值或格式不合法时，上传会在首次 Cloudflare 请求前失败，不回退到后端同名变量。已有版本的部署与回滚不依赖这些上传配置。版本元数据通过 [`keep_bindings`](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/) 保留已有 `secret_text` 绑定。发布前确认这些密钥可以由展示站代码访问，禁止把后台私密凭证放在此 Worker 上。

## 权限与发布边界

- `landing-preview` 可读状态、预览、审批和历史。拉取源码、申请上传、提交预览和送审需要 `landing-edit`。仅超级管理员可审批或回滚。Phase 1 只开放 required 审批策略。
- 上传完整 gzip 压缩的 ustar，路径相对 `apps/site`，使用普通文件和目录。压缩包及展开的 tar 流各不超过 20 MiB，最多 2000 个文件。拒绝链接、特殊文件、重复路径、PAX 和 GNU 扩展。
- 清单允许编辑 `src/pages/index.astro`、`src/sections/home/**`、`src/blocks/**`、`src/content/pages/*.json`、`src/styles/custom.css` 和 `public/_site/images/**`。数据库只能收紧范围。服务端对比发布基线和模板 SHA-256，运行模板的 `node scripts/site-guardrails.mjs --json`，合并违规信息后才执行构建。
- 每个写请求传独立的 Idempotency-Key。预签名失效后重新申请新键，收到 SITE_VERSION_CONFLICT 时重新拉取基线。

## 切流恢复

审批和回滚在 PG 站点锁下预留一条内部状态 202 的幂等记录，使用固定 release_id 作为 Cloudflare 的 `workers/message` 标记。只有一个未完成意图可占用站点。正常路径直接调用 [100% 部署](https://developers.cloudflare.com/api/workers/deployments/methods/create/)，不会重建。实际时延由外部 API 与边缘生效时间决定。

如果切流后提交失败，503 的 details 会携带 release_id、cf_version_id 和 cf_deployment_id。**以原账号、actor_mode、请求参数和 Idempotency-Key 重试**。重试会先查 [当前部署](https://developers.cloudflare.com/api/workers/deployments/methods/list/)，标记与 100% 流量版本吻合时只补写 PG，即使预览此时已过期也能完成。API 无法确认、回执不符或检测到外部切换时停止写入，核对部署历史与 PG 后再重试。禁止同时通过其他管道部署此 Worker。
