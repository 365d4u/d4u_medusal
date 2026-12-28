import {
  CATALOG_FEED_PLATFORMS,
  type CatalogFeedAuditItem,
  type CatalogFeedAuditReport,
  type CatalogFeedExclusionReason,
  type CatalogFeedPlatform,
  type CatalogFeedPlatformStatus,
  type CatalogFeedRefreshResponse,
  type CatalogFeedSampleItem,
  type CatalogFeedSampleResponse,
  type CatalogFeedStatusResponse,
} from '../../../../packages/contracts/src/catalog-feeds.ts'
import type { AdminLocale } from './i18n'

export {
  CATALOG_FEED_PLATFORMS,
  type CatalogFeedAuditItem,
  type CatalogFeedAuditReport,
  type CatalogFeedExclusionReason,
  type CatalogFeedPlatform,
  type CatalogFeedPlatformStatus,
  type CatalogFeedRefreshResponse,
  type CatalogFeedSampleItem,
  type CatalogFeedSampleResponse,
  type CatalogFeedStatusResponse,
}

export interface CatalogFeedPlatformMeta {
  platform: CatalogFeedPlatform
  nameZh: string
  nameEn: string
  subtitleZh: string
  subtitleEn: string
  supportsCustom: boolean
}

export const CATALOG_FEED_PLATFORM_META: Record<CatalogFeedPlatform, CatalogFeedPlatformMeta> = {
  google: {
    platform: 'google',
    nameZh: 'Google Shopping',
    nameEn: 'Google Shopping',
    subtitleZh: 'Google 商家中心标准现货商品目录',
    subtitleEn: 'Google Merchant Center ready-to-ship catalog',
    supportsCustom: false,
  },
  meta: {
    platform: 'meta',
    nameZh: 'Meta 商业目录',
    nameEn: 'Meta Commerce',
    subtitleZh: 'Facebook 与 Instagram 商店及动态目录广告',
    subtitleEn: 'Facebook & Instagram Shops and Advantage+ catalog ads',
    supportsCustom: true,
  },
  pinterest: {
    platform: 'pinterest',
    nameZh: 'Pinterest 商品目录',
    nameEn: 'Pinterest Catalog',
    subtitleZh: 'Pinterest 购物商品与目录推广素材',
    subtitleEn: 'Pinterest Shopping Pins and catalog campaigns',
    supportsCustom: true,
  },
}

export const CATALOG_FEED_EXCLUSION_REASONS: readonly CatalogFeedExclusionReason[] = [
  'missing_valid_image',
  'missing_usd_price',
  'custom_missing_estimate',
  'custom_quote_excluded',
  'placeholder_custom_product',
  'legacy_semi_custom',
  'not_published',
  'missing_handle',
  'out_of_stock_excluded',
] as const

const EXCLUSION_REASON_LABELS: Record<CatalogFeedExclusionReason, { zh: string; en: string }> = {
  not_published: { zh: '未上架 / 草稿', en: 'Draft / Unpublished' },
  placeholder_custom_product: { zh: '定制占位商品', en: 'Custom Placeholder' },
  legacy_semi_custom: { zh: '旧版半定制款', en: 'Legacy Semi-Custom' },
  custom_quote_excluded: { zh: '定制仅报价（默认不收录）', en: 'Custom Quote Only' },
  custom_missing_estimate: { zh: '定制缺少预估参考价', en: 'Missing Custom Estimate' },
  missing_usd_price: { zh: '缺少美元售价', en: 'Missing USD Price' },
  missing_valid_image: { zh: '缺少有效商品主图', en: 'Missing Valid Image' },
  missing_handle: { zh: '缺少商品链接标识', en: 'Missing Product Handle' },
  out_of_stock_excluded: { zh: '缺货已排除', en: 'Out of Stock' },
}

const ACTIONABLE_EXCLUSION_REASONS = new Set<string>([
  'missing_valid_image',
  'missing_usd_price',
  'custom_missing_estimate',
  'missing_handle',
])

export function platformSupportsCustomFeeds(platform: CatalogFeedPlatform): boolean {
  return CATALOG_FEED_PLATFORM_META[platform].supportsCustom
}

export function normalizeCatalogFeedQuery(
  platform: CatalogFeedPlatform,
  includeCustom: boolean
): { platform: CatalogFeedPlatform; includeCustom: boolean } {
  return {
    platform,
    includeCustom: platformSupportsCustomFeeds(platform) ? Boolean(includeCustom) : false,
  }
}

export function buildCustomIncludedFeedUrl(
  feedUrl: string,
  platform: CatalogFeedPlatform
): string | null {
  if (!platformSupportsCustomFeeds(platform)) return null
  const trimmed = typeof feedUrl === 'string' ? feedUrl.trim() : ''
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    parsed.searchParams.set('include_custom', '1')
    return parsed.toString()
  } catch {
    const base = trimmed.split('?')[0]
    return `${base}?include_custom=1`
  }
}

export function translateCatalogFeedExclusionReason(
  reason: CatalogFeedExclusionReason | string,
  locale: AdminLocale
): string {
  const entry = EXCLUSION_REASON_LABELS[reason as CatalogFeedExclusionReason]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : reason
}

export function getExclusionReasonTone(reason: string): 'warning' | 'muted' {
  return ACTIONABLE_EXCLUSION_REASONS.has(reason) ? 'warning' : 'muted'
}

export function getTopExclusionReasons(
  breakdown: Record<string, number> | null | undefined,
  limit = 3
): Array<{ reason: string; count: number }> {
  if (!breakdown || typeof breakdown !== 'object') return []
  return Object.entries(breakdown)
    .filter(([, count]) => typeof count === 'number' && Number.isFinite(count) && count > 0)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, Math.max(0, limit))
    .map(([reason, count]) => ({ reason, count }))
}

export function translateCatalogFeedAvailability(
  availability: CatalogFeedSampleItem['availability'] | string,
  locale: AdminLocale
): string {
  if (availability === 'in_stock') {
    return locale === 'en' ? 'In Stock' : '现货可售'
  }
  if (availability === 'out_of_stock') {
    return locale === 'en' ? 'Out of Stock' : '暂时缺货'
  }
  return availability
}

export interface CatalogFeedCustomLabelBadge {
  slot: 'custom_label_0' | 'custom_label_1' | 'custom_label_2' | 'custom_label_3' | 'custom_label_4'
  label: string
  raw: string
}

function formatCategoryLabel(raw: string, locale: AdminLocale): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'uncategorized') {
    return locale === 'en' ? 'Uncategorized' : '未分类'
  }
  return trimmed
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, ch => ch.toUpperCase())
}

export function formatCatalogFeedCustomLabels(
  item: Pick<
    CatalogFeedSampleItem,
    'custom_label_0' | 'custom_label_1' | 'custom_label_2' | 'custom_label_3' | 'custom_label_4'
  >,
  locale: AdminLocale
): CatalogFeedCustomLabelBadge[] {
  const isEn = locale === 'en'

  const label0 =
    item.custom_label_0 === 'custom_jewelry'
      ? isEn
        ? 'Custom Jewelry'
        : '定制珠宝'
      : isEn
        ? 'Ready to Ship'
        : '现货标品'

  const label1 = formatCategoryLabel(item.custom_label_1, locale)

  const label2 =
    item.custom_label_2 === 'under_300'
      ? '< $300'
      : item.custom_label_2 === '300_to_1000'
        ? '$300–$1,000'
        : '> $1,000'

  const label3 =
    item.custom_label_3 === 'on_sale'
      ? isEn
        ? 'On Sale'
        : '特价促销'
      : isEn
        ? 'Regular Price'
        : '常规价'

  const label4 =
    item.custom_label_4 === 'featured'
      ? isEn
        ? 'Featured'
        : '精选主推'
      : item.custom_label_4 === 'custom'
        ? isEn
          ? 'Custom'
          : '定制款'
        : isEn
          ? 'Standard'
          : '常规款'

  return [
    { slot: 'custom_label_0', label: label0, raw: item.custom_label_0 },
    { slot: 'custom_label_1', label: label1, raw: item.custom_label_1 },
    { slot: 'custom_label_2', label: label2, raw: item.custom_label_2 },
    { slot: 'custom_label_3', label: label3, raw: item.custom_label_3 },
    { slot: 'custom_label_4', label: label4, raw: item.custom_label_4 },
  ]
}

export function formatCatalogFeedHealthPercent(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—'
  const pct = Math.max(0, Math.min(100, rate * 100))
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`
}

export function formatCatalogFeedCacheTtl(
  ttlSeconds: number | null | undefined,
  locale: AdminLocale
): string {
  if (typeof ttlSeconds !== 'number' || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    return '—'
  }
  const mins = Math.round(ttlSeconds / 60)
  if (mins >= 1) {
    return locale === 'en' ? `${mins}m cache` : `每 ${mins} 分钟更新`
  }
  return locale === 'en' ? `${Math.round(ttlSeconds)}s cache` : `每 ${Math.round(ttlSeconds)} 秒更新`
}

export function translateCatalogFeedRevalidationStatus(
  status: CatalogFeedRefreshResponse['revalidation']['status'],
  locale: AdminLocale
): string {
  const isEn = locale === 'en'
  switch (status) {
    case 'succeeded':
      return isEn
        ? 'Catalog feeds refreshed and storefront URLs synced.'
        : '商品目录已重新生成，官网公开订阅链接已同步更新。'
    case 'degraded':
      return isEn
        ? 'Catalog feeds regenerated; storefront edge cache will sync shortly.'
        : '商品目录已重新生成，官网公开缓存将在稍后自动同步。'
    case 'disabled':
    default:
      return isEn ? 'Catalog feeds refreshed.' : '商品目录已刷新完成。'
  }
}

export function getCatalogFeedCapabilities(canManageTracking: boolean): {
  canView: boolean
  canRefresh: boolean
} {
  return {
    canView: true,
    canRefresh: Boolean(canManageTracking),
  }
}

export function isSafeCatalogFeedHref(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}
