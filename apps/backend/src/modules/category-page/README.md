# 分类页 V1 接口

共享契约入口为 `packages/contracts/src/category-page.ts`。在仓库根目录运行 `npm ci --prefix packages/contracts` 后可使用 `@d4u/contracts/category-page`。后端运行 `npm run sync:shared` 生成本地副本。生产使用站点键 `www`。

## Store 与预览

- `GET /store/category-pages/:id` 接受分类 ID 或 handle。未发布或已重置返回 `{ "live_version": null, "config": null }`。已发布返回 `category`、`live_version`、`config`、`config_sha256` 和 `featured_carousels`。后者按 section ID 索引，每项为当前销售渠道可见的 `CatalogProductCard[]`。商品实时解析，配置摘要不包含商品变化。
- 预览入口为 `{STOREFRONT_URL}/preview/category/{draft_id}`。Admin BFF 用员工 IAM 会话向 `POST /admin/category-preview/handoff` 提交 `{draft_id}`，得到 60 秒一次性 `code`。
- Web BFF 用 Store publishable key 和 `X-D4U-Category-Preview-Internal-Secret` 调用 `POST /store/internal/category-preview/exchange`，请求体为 `{code}`。密钥来自 `CATEGORY_PREVIEW_INTERNAL_SECRET`，缺省时使用 `STOREFRONT_PREVIEW_INTERNAL_SECRET`。返回 `draft_id`、`preview_token`、`expires_at`。只在受保护的 HttpOnly Cookie 中保存令牌。
- 读草稿调用 `GET /store/internal/category-preview/:id`，同时发送以上两个请求头和 `X-D4U-Category-Preview-Session`。响应头 `X-D4U-Category-Session-Expires-At` 给出滑动过期时间，最长 300 秒。返回 `draft`、已合并拟修改字段的 `category`、`config`、`entity_patch`、`live_version` 和 `featured_carousels`。预览依赖 `REDIS_URL`，与 landing 的票据及会话隔离。

## 发布与失效

发布请求必须提供 `draft_id`、`revision`、`expected_live_version` 和 `confirm_publish: true`。首次发布和重置后期望版本为 `null`。`dry_run: true` 只做检查。回滚默认保留当前分类实体，`restore_entity: true` 同时恢复目标版本的名称、描述和启用状态。重置保留版本历史。

提交后向 `STOREFRONT_REVALIDATE_URL` POST JSON，`tags` 为 `category-page:<category_id>` 和 `category-index`，`paths` 包含 `/product-category/<handle>`。`X-D4U-Revalidate-Internal-Secret` 使用 `STOREFRONT_REVALIDATE_INTERNAL_SECRET`，`X-D4U-Revalidate-Timestamp` 为毫秒时间戳。`X-D4U-Revalidate-Signature` 为同一密钥对时间戳、英文句点与原始请求体拼接结果计算的 HMAC-SHA256 十六进制值。缺少配置或两次请求均失败时返回 `degraded`，可通过 `d4u category page revalidate <handle>` 重试。

## 本地集成测试

在本机独立 PG17 上运行 `npx medusa db:migrate`，从迁移完成的空库复制一个名称匹配 `item548_test_<数字>` 的一次性测试库。设置 `CATEGORY_PAGE_TEST_DATABASE_URL` 指向该库的 127.0.0.1 地址，在 `apps/backend` 运行 `node -r ts-node/register --test tests/category-page.test.ts`。测试会写入模拟 IAM 数据和商品，并对版本表临时添加失败约束。每次重新运行都需使用新的空库。
