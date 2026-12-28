# 三平台商品目录对接

共享类型见 `packages/contracts/src/catalog-feeds.ts`。旧 `/store/catalog-feed` JSON 和 `/feeds/catalog.xml` 不变。

## Web 代理

- 官网公开地址为 `/feeds/google.xml`、`/feeds/meta.xml`、`/feeds/pinterest.xml`。后端 `GET /store/feeds/{platform}[.xml]` 无需登录，Medusa 在进入所有 Store 路由前校验 `x-publishable-api-key`。Web 可沿用现有 Store 请求头。后端另有相同的匿名 `GET /feeds/{platform}[.xml]`，可供无法发送该请求头的爬虫使用。两者都固定读取活跃的 `365D4U Storefront` 渠道。
- 默认仅标品。仅 Meta 和 Pinterest 支持 `?include_custom=1`，Google 强制按 0 处理。代理仅允许 0 或 1，按完整 URL 区分缓存，转发 `If-None-Match`，保留 304、ETag、XML 类型、Cache-Control 和 X-Robots-Tag。失败时保留错误状态，避免用空 XML 覆盖目录。
- Web 代理的缓存和内部签名重验路由需支持 `catalog-feeds` tag。Redis TTL 900 秒，故障回退进程内 60 秒。刷新清除并预热全部五种组合，再调用签名重验。生成时间仅在管理端返回。URL 基于 `ANALYTICS_STOREFRONT_ORIGIN`，默认 `https://www.365d4u.com`。

## Admin

使用现有 365D IAM 和 tracking 管理请求。以下相对于 `/admin/tracking/feeds/`，CLI 使用同一处理器的 `/admin/catalog-cli/tracking/feeds/` 路径。

| 请求 | 权限 | 响应 |
| --- | --- | --- |
| GET status | tracking 或 tracking-manage | `{platforms: CatalogFeedPlatformStatus[]}`，三平台默认目录 |
| GET audit | 同上 | `CatalogFeedAuditReport`，顶层状态、include_custom、health、limit 和 excluded |
| GET sample | 同上 | `{platform,include_custom,item_count,items}`，附图为 additional_image_links 数组 |
| POST refresh，空 JSON 对象 | tracking-manage | `{platforms,revalidation}`，写入员工审计。重验状态为 succeeded、degraded 或 disabled |

audit 和 sample 支持 `?platform=meta&include_custom=1&limit=5`。默认 google、0。audit 默认 50，范围 1–1000。sample 默认 5，范围 1–100。limit 仅截取明细。排除数按整件商品计，部分无效变体不会让有效同款消失。软删除不参与统计。health 中 image_rate、multi_image_rate 和 category_coverage 为收录商品占比（0–1），sale_count 按特价条目计。缺图另见 missing_valid_image。

## 商品与追踪口径

- 标品单变体和多变体均为每个有效变体一行，`g:id = variant.id`，`g:item_group_id = product.id`。定制详情页不选变体，每件一行，两个 ID 均用 `product.id`。Meta Pixel、Pinterest Tag、直连 CAPI 和 Zernio 目录事件优先走 `metaProductContentId(item_id, sku)`。SKU 仅为追踪缺失或无效 ID 的回退，Feed 不生成 SKU 或 handle 别名。没有选中变体的商品事件可回退到商品 ID。
- GA4 Web 取事件 item_id，标准购买的 GA4 MP 保留安全的 variant ID。定制付款、发票和非商品事件可能使用脱敏 ID 或订单引用，不能据此匹配目录。核对入口为 Web tracking/events、meta-pixel、pinterest、ga4 和后端 tracking/native、capi、zernio、ga4-mp。
- 标品使用 Medusa 区域 USD 计价、活动和配额校验，按有效售价划分价格带。缺货保留 out_of_stock。定制为按需制作，按 in_stock 展示，仅使用正数 USD estimated_total_min_cents，查询不取定金。图片沿用官网公开 CDN 白名单。
- US 标准运费按官网 `apps/web/src/content/pages/shipping.ts`，低于 300 USD 收 35 USD，达到 300 USD 免费。仓库 `scripts/configure-store.ts` 初始化美国区默认免费，仅国际区有 300 门槛。上线前请核对实际结账配置与公开政策。
