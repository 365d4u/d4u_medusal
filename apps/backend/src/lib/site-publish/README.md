# 展示站发布（Phase 1）

## 首次启用

1. 按仓库规范独立执行 `npm run sql:migrate`，确认目标库已安装 Graphile Worker schema。进程启动只读校验迁移。迁移创建空的 default 状态行，初始化前快照、状态和写请求返回 503。
2. 165 与 worker 69 使用相同的环境、数据库和私有 R2。沿用 `r2FileOptions` 的环境和公开桶配置，同时提供独立的 `R2_PRIVATE_BUCKET`、`R2_PRIVATE_ACCESS_KEY_ID`、`R2_PRIVATE_SECRET_ACCESS_KEY`。只对私有前缀下的 `site/uploads/` 设置临时对象清理策略，保留 `site/snapshots/` 用于拉取和回滚。预签名 URL 有效期 600 秒，预览审批窗口为 24 小时。
3. 配置 `CF_SITE_API_TOKEN`、`CF_ACCOUNT_ID`、`CF_SITE_WORKER_NAME`。目标为启用 Version URLs 的独立静态展示站 Worker，令牌需能查询账户 Workers 子域名、上传资产及版本、创建部署。预览域名处于模板的零追踪范围。链接本身可公开访问，如需限制请配置 Cloudflare Access。参见 [Direct Uploads](https://developers.cloudflare.com/workers/static-assets/direct-upload/) 和 [Version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)。
4. 给 worker 69 挂载固定的只读模板，将 `SITE_PUBLISH_TEMPLATE_DIR` 设为该模板 `apps/lp` 的绝对路径。提前根据锁文件完成 `npm ci`，并保留相对位置 `../../packages/contracts/src`。子进程仅运行模板的 Astro，临时目录内使用独立缓存，不继承数据库、R2、Cloudflare 等凭证。
5. 用已核对的线上版本源码生成完整快照。以下命令从仓库根目录执行。确认 `CF_LIVE_VERSION_ID` 是当前已部署的版本，`STAFF_USER_ID` 是操作员的 IAM ID。脚本写私有快照与版本 0，不切流，已有基线时会拒绝重复初始化。

```sh
COPYFILE_DISABLE=1 tar --format=ustar -czf /tmp/site-baseline.tar.gz -C apps/lp \
  src public astro.config.mjs package.json package-lock.json tsconfig.json wrangler.jsonc
cd apps/backend
node -r ts-node/register scripts/site-bootstrap.ts /tmp/site-baseline.tar.gz "$CF_LIVE_VERSION_ID" "$STAFF_USER_ID"
```

## 权限与发布边界

- `landing-preview` 可读状态、预览、审批和历史。拉取源码、申请上传、提交预览和送审需要 `landing-edit`。仅超级管理员可审批或回滚。Phase 1 只开放 required 审批策略。
- 上传完整 gzip 压缩的 ustar，路径相对 `apps/lp`，使用普通文件和目录。压缩包及展开的 tar 流各不超过 20 MiB，最多 2000 个文件。拒绝链接、特殊文件、重复路径、PAX 和 GNU 扩展。默认可编辑 `src/content/pages/<slug>.json` 和 `public/images/` 下的 PNG、JPEG、WebP、GIF、AVIF 图片。数据库路径规则只能缩小这个范围。构建会检查快照中的非编辑文件与只读模板一致。
- 每个写请求传独立的 Idempotency-Key。重试复用原键与参数，预签名失效后重新申请新键。收到 SITE_VERSION_CONFLICT 时重新拉取基线。
- 审批与回滚仅执行一次 [100% 部署请求](https://developers.cloudflare.com/api/workers/deployments/methods/create/)，不重建。实际耗时取决于外部 API 和边缘生效速度。PG 与 Cloudflare 没有分布式事务。若部署请求超时或部署成功后数据库提交失败，暂停写入，核对线上部署和当前发布记录，确认一致后再恢复。不要通过其他管道同时部署同一 Worker。
