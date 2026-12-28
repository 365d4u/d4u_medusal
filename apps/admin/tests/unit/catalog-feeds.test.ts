import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AdminApiError } from '../../src/lib/api-client.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  CATALOG_FEED_EXCLUSION_REASONS,
  CATALOG_FEED_PLATFORMS,
  CATALOG_FEED_PLATFORM_META,
  buildCustomIncludedFeedUrl,
  formatCatalogFeedCacheTtl,
  formatCatalogFeedCustomLabels,
  formatCatalogFeedHealthPercent,
  getCatalogFeedCapabilities,
  getExclusionReasonTone,
  getTopExclusionReasons,
  isSafeCatalogFeedHref,
  normalizeCatalogFeedQuery,
  platformSupportsCustomFeeds,
  translateCatalogFeedAvailability,
  translateCatalogFeedExclusionReason,
  translateCatalogFeedRevalidationStatus,
} from '../../src/lib/catalog-feeds.ts'
import { formatPhase3Error } from '../../src/lib/phase3-api.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(__dirname, '../../src')

test('Admin BFF proxy guard allowlists /admin/tracking/feeds/{status,audit,sample,refresh} and blocks invalid methods/paths', () => {
  const allowed: Array<[string[], string]> = [
    [['tracking', 'feeds', 'status'], 'GET'],
    [['tracking', 'feeds', 'audit'], 'GET'],
    [['tracking', 'feeds', 'sample'], 'GET'],
    [['tracking', 'feeds', 'refresh'], 'POST'],
  ]

  for (const [segments, method] of allowed) {
    const segRes = validateAdminProxySegments(segments, method)
    assert.equal(segRes.ok, true, `Expected allowed segment: ${segments.join('/')}`)
    if (segRes.ok) {
      const methodRes = validateAdminProxyMethod(segRes.prefix, segRes.adminPath, method)
      assert.equal(methodRes.ok, true, `Expected allowed method: ${method} ${segRes.adminPath}`)
    }
  }

  // Wrong HTTP methods -> 405
  for (const [segments, wrongMethod] of [
    [['tracking', 'feeds', 'status'], 'POST'],
    [['tracking', 'feeds', 'audit'], 'DELETE'],
    [['tracking', 'feeds', 'sample'], 'PUT'],
    [['tracking', 'feeds', 'refresh'], 'GET'],
  ] as Array<[string[], string]>) {
    const segRes = validateAdminProxySegments(segments, wrongMethod)
    assert.equal(segRes.ok, true)
    if (segRes.ok) {
      const methodRes = validateAdminProxyMethod(segRes.prefix, segRes.adminPath, wrongMethod)
      assert.equal(methodRes.ok, false)
      if (!methodRes.ok) assert.equal(methodRes.status, 405)
    }
  }

  // Disallowed feed subpaths -> 403
  for (const badSegments of [
    ['tracking', 'feeds'],
    ['tracking', 'feeds', 'export'],
    ['tracking', 'feeds', 'status', 'extra'],
  ]) {
    const res = validateAdminProxySegments(badSegments, 'GET')
    assert.equal(res.ok, false)
    if (!res.ok) assert.equal(res.status, 403)
  }
})

test('Catalog feed query normalization and custom feed URL builder enforce Google ready-to-ship only rule', () => {
  assert.equal(platformSupportsCustomFeeds('google'), false)
  assert.equal(platformSupportsCustomFeeds('meta'), true)
  assert.equal(platformSupportsCustomFeeds('pinterest'), true)

  assert.deepEqual(normalizeCatalogFeedQuery('google', true), {
    platform: 'google',
    includeCustom: false,
  })
  assert.deepEqual(normalizeCatalogFeedQuery('meta', true), {
    platform: 'meta',
    includeCustom: true,
  })
  assert.deepEqual(normalizeCatalogFeedQuery('pinterest', true), {
    platform: 'pinterest',
    includeCustom: true,
  })

  assert.equal(
    buildCustomIncludedFeedUrl('https://www.365d4u.com/feeds/google.xml', 'google'),
    null
  )
  assert.equal(
    buildCustomIncludedFeedUrl('https://www.365d4u.com/feeds/meta.xml', 'meta'),
    'https://www.365d4u.com/feeds/meta.xml?include_custom=1'
  )
  assert.equal(
    buildCustomIncludedFeedUrl('https://www.365d4u.com/feeds/pinterest.xml', 'pinterest'),
    'https://www.365d4u.com/feeds/pinterest.xml?include_custom=1'
  )
})

test('Bilingual exclusion reasons, custom labels, availability, health formatting, and permissions work for zh-CN and en', () => {
  for (const platform of CATALOG_FEED_PLATFORMS) {
    assert.ok(CATALOG_FEED_PLATFORM_META[platform].nameZh.length > 0)
    assert.ok(CATALOG_FEED_PLATFORM_META[platform].nameEn.length > 0)
  }

  for (const reason of CATALOG_FEED_EXCLUSION_REASONS) {
    const zh = translateCatalogFeedExclusionReason(reason, 'zh-CN')
    const en = translateCatalogFeedExclusionReason(reason, 'en')
    assert.ok(zh.length > 0 && zh !== reason, `Missing zh translation for ${reason}`)
    assert.ok(en.length > 0 && en !== reason, `Missing en translation for ${reason}`)
  }

  assert.equal(getExclusionReasonTone('missing_valid_image'), 'warning')
  assert.equal(getExclusionReasonTone('missing_usd_price'), 'warning')
  assert.equal(getExclusionReasonTone('not_published'), 'muted')

  assert.deepEqual(
    getTopExclusionReasons({ not_published: 2, missing_valid_image: 8, missing_usd_price: 5 }, 2),
    [
      { reason: 'missing_valid_image', count: 8 },
      { reason: 'missing_usd_price', count: 5 },
    ]
  )

  const sampleLabelsZh = formatCatalogFeedCustomLabels(
    {
      custom_label_0: 'ready_to_ship',
      custom_label_1: 'cuban-chains',
      custom_label_2: '300_to_1000',
      custom_label_3: 'on_sale',
      custom_label_4: 'featured',
    },
    'zh-CN'
  )
  assert.equal(sampleLabelsZh.length, 5)
  assert.equal(sampleLabelsZh[0].label, '现货标品')
  assert.equal(sampleLabelsZh[1].label, 'Cuban Chains')
  assert.equal(sampleLabelsZh[2].label, '$300–$1,000')
  assert.equal(sampleLabelsZh[3].label, '特价促销')
  assert.equal(sampleLabelsZh[4].label, '精选主推')

  const sampleLabelsEn = formatCatalogFeedCustomLabels(
    {
      custom_label_0: 'custom_jewelry',
      custom_label_1: 'uncategorized',
      custom_label_2: 'over_1000',
      custom_label_3: 'regular',
      custom_label_4: 'standard',
    },
    'en'
  )
  assert.deepEqual(
    sampleLabelsEn.map(l => l.label),
    ['Custom Jewelry', 'Uncategorized', '> $1,000', 'Regular Price', 'Standard']
  )

  assert.equal(translateCatalogFeedAvailability('in_stock', 'zh-CN'), '现货可售')
  assert.equal(translateCatalogFeedAvailability('in_stock', 'en'), 'In Stock')
  assert.equal(translateCatalogFeedAvailability('out_of_stock', 'zh-CN'), '暂时缺货')
  assert.equal(translateCatalogFeedAvailability('out_of_stock', 'en'), 'Out of Stock')

  assert.equal(formatCatalogFeedHealthPercent(0.955), '95.5%')
  assert.equal(formatCatalogFeedHealthPercent(1), '100%')
  assert.equal(formatCatalogFeedHealthPercent(null), '—')

  assert.equal(formatCatalogFeedCacheTtl(900, 'en'), '15m cache')
  assert.equal(formatCatalogFeedCacheTtl(900, 'zh-CN'), '每 15 分钟更新')

  assert.ok(translateCatalogFeedRevalidationStatus('succeeded', 'en').includes('synced'))
  assert.ok(translateCatalogFeedRevalidationStatus('degraded', 'zh-CN').includes('自动同步'))
  assert.ok(translateCatalogFeedRevalidationStatus('disabled', 'en').includes('refreshed'))

  assert.deepEqual(getCatalogFeedCapabilities(true), { canView: true, canRefresh: true })
  assert.deepEqual(getCatalogFeedCapabilities(false), { canView: true, canRefresh: false })

  assert.equal(isSafeCatalogFeedHref('https://www.365d4u.com/product/iced-ring'), true)
  assert.equal(isSafeCatalogFeedHref('javascript:alert(1)'), false)
  assert.equal(isSafeCatalogFeedHref(null), false)

  assert.ok(
    formatPhase3Error(new AdminApiError(503, 'err', 'CATALOG_FEED_UNAVAILABLE'), 'zh-CN').includes(
      '商品目录服务'
    )
  )
  assert.ok(
    formatPhase3Error(new AdminApiError(400, 'err', 'INVALID_FEED_INPUT'), 'en').includes(
      'Invalid catalog feed'
    )
  )
})

test('Catalog Feeds UI panel obeys zero backdrop-blur and plain e-commerce copy guardrails', () => {
  for (const rel of [
    'components/tracking/tracking-catalog-feeds-panel.tsx',
    'components/tracking/tracking-workbench.tsx',
  ]) {
    const src = readFileSync(path.join(ADMIN_SRC, rel), 'utf8')
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    assert.equal(
      /backdrop-blur|backdrop-filter|backdropFilter/i.test(stripped),
      false,
      `${rel} must not use backdrop-blur`
    )
  }

  const panelSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/tracking/tracking-catalog-feeds-panel.tsx'),
    'utf8'
  )
  for (const forbidden of ['Redis', 'singleflight', 'HMAC', 'Medusa']) {
    assert.equal(
      panelSrc.includes(forbidden),
      false,
      `Catalog feeds panel must not expose low-level term: ${forbidden}`
    )
  }
})
