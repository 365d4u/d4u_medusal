# D4U 落地页 V1 对接

共享类型和校验器位于 `packages/contracts/src/landing.ts`。通过 `@d4u/contracts` 引入，后端通过 `npm run sync:shared` 生成副本。V1 使用 `www`、当前启用的 `365D4U Storefront` 渠道和默认 USD 区域。预览需要 HTTPS 根地址 `STOREFRONT_URL`、员工 IAM 和 Redis。

## M2 CLI

下表路径统一加 `/admin/catalog-cli`。请求带 CLI Bearer 和 `X-D4U-CLI-Version`，后端默认最低版本为 `0.3.0`，最新提示为 `0.6.0`。新接口按 `whoami.permissions` 判断。原有 `cli_domains.catalog` 仍表示商品管理权限。超级管理员可访问全表。

| 方法与路径 | 任一权限 | 返回内容 |
| --- | --- | --- |
| GET `/storefront/config` | store-settings、landing-edit | StorefrontConfigResponse |
| GET `/catalog/list` | catalog-read、products | CatalogListResponse |
| GET `/catalog/products/:handle` | catalog-read、products | CatalogGetResponse，找不到时 HTTP 404 |
| GET `/landing/schema` | landing-edit、landing-preview、store-settings | LandingSchemaResponse，含 JSON Schema 和组件字段 |
| POST `/landing/validate` | landing-edit | LandingValidationResult，只读 |
| POST `/landing/preview` | landing-edit | LandingPreviewResponse，含预览链接和警告 |
| GET `/landing/:id` | landing-edit、landing-preview | LandingGetResponse，元数据与 `draft` |
| GET `/landing/:id/status` | landing-edit、landing-preview | LandingDraftMetadata |
| POST `/landing/:id/refresh` | landing-edit | LandingDraftMetadata，强刷成功只推进商品版本及数据时间 |
| POST `/landing/:id/revoke` | landing-edit | LandingDraftMetadata，保留配置并使所有设备失效 |

`CatalogListQuery` 的数组参数可用逗号分隔或重复同名参数。显式清单使用 `handles` 或 `ids` 二选一，优先于筛选和排序，按输入顺序保留重复项和不可用位置。默认每页 24 条，最多 100 条，`offset` 从 0 开始。用 `'href' in item` 判断是否有公开商品详情。非公开条目只含传入标识、状态和原因。公开缺货商品仍有详情，询价商品可无标准库存变体。

校验接口直接提交 `LandingPageDraftInput`。草稿 JSON 上限 128 KB。最小示例为

```json
{
  "key": "summer-rings",
  "blocks": [
    { "type": "stories", "handles": ["ring-a", "ring-b"] },
    { "type": "waterfall", "category_handle": "rings", "limit": 24 }
  ]
}
```

预览提交 `{ draft, draft_id?, revision? }`，也兼容把草稿字段平铺。首次创建省略后两项，更新携带最新编辑版本。HTTP 409 的 `REVISION_CONFLICT` 提供当前版本和最近编辑人，先读取草稿并确认差异再提交。HTTP 410 表示链接已撤销或过期。按 key 新建时可替换过期草稿，旧链接继续失效。缺货、下架、空选区和缺素材作为警告返回。非法结构返回字段路径和修复建议。

## M3 Web

稳定入口为 `/preview/landing/<draft_id>`。URL 不携带任何凭据。仅允许具备 landing-preview、landing-edit 或超级管理员权限的在职 IAM 员工访问。

1. 在具备员工会话的管理端上下文向 `POST /admin/landing-preview/handoff` 提交 `{ draft_id }`。沿用员工会话 Cookie 和同源校验。每台设备单独签发一次性 `code`，最长 60 秒。
2. BFF 向 `POST /store/internal/landing-preview/exchange` 提交 `{ code }`，获取 `{ draft_id, preview_token, expires_at }`。两条内部路由均带当前渠道的 `x-publishable-api-key` 和 `X-D4U-Landing-Preview-Internal-Secret`。后者由服务端读取 `LANDING_PREVIEW_INTERNAL_SECRET`，未设置时回退 `STOREFRONT_PREVIEW_INTERNAL_SECRET`。令牌只保存在服务端或安全的 HttpOnly Cookie。
3. BFF 以 `X-D4U-Landing-Preview-Session` 发送令牌，调用 `GET /store/internal/landing-preview/:id`。可传 `waterfall_page`、`waterfall_limit`、`waterfall_sort`、`waterfall_category_id`、`waterfall_tag_id`。页码范围为 1–100000，每页 4–48 条。按上方 stories 的商品 ID 去重后分页。响应类型为 `LandingPreviewSnapshotResponse`。
4. 以草稿和查询条件分别保存 ETag。条件读取使用 `If-None-Match`，值保留双引号，如 `"1:2"`。同设备查询不变且快照仍新鲜时可返回 304。200 和 304 都通过 `X-D4U-Landing-Session-Expires-At` 给出续签后的时间，最长 300 秒，受草稿到期时间限制。401 重新换票，403 停止访问，410 DRAFT_GONE 关闭预览，409 SNAPSHOT_CHANGED 重新读取。
5. 商品快照在单个后端进程内按站点、渠道、区域、币种及选品与查询条件合并并发请求。42 秒后重新取数，失败时保留已有数据时间并检查 `stale`、`stale_over_60s`。无旧快照或主动刷新失败返回 503。预览页禁用追踪，防御性请求头使用 `x-d4u-preview-mode: 1`。追踪接口对预览返回 202 和 `PREVIEW_IGNORED`。

## 草稿唯一性

`apps/backend/src/modules/landing/service.ts` 中的 `LANDING_DRAFT_KEY_SCOPE` 已定为 `owner`，与迁移中的部分唯一索引 `(site_key, created_by, page_key) WHERE revoked_at IS NULL` 一致。按 ID 协作遵循上表权限和版本检查。草稿保留创建人和最后编辑人的 ID 及姓名。
