import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import * as orderUi from '../src/lib/store-unified-orders-ui.ts'
import * as carrier from '../src/lib/storefront-carrier.ts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  fetchUnifiedOrderDetail,
  fetchUnifiedOrdersPage,
  isOrderMasterDisabledError,
  isSafeStorePaymentPath,
  sanitizeAccountNextPath,
  type StoreUnifiedOrderDetail,
  type StoreUnifiedOrderSummary,
} from '../src/lib/account-api.ts'
import {
  handlePreviewResourceRead,
  resolvePreviewResourceUpstreamPath,
  sanitizePreviewPayloadMedia,
} from '../src/lib/preview-orders-bff.ts'
import {
  createPreviewScopedFetch,
  rewriteToPreviewApiPath,
} from '../src/lib/preview-orders-client.ts'
import { StoreApiError } from '../src/lib/store-api.ts'
import {
  buildLegacyAccountProductDetailRedirectUrl,
  buildLegacyAccountProductsRedirectUrl,
} from '../src/lib/account-products-redirect.ts'
import {
  MOBILE_TABBAR_ITEMS,
  MOBILE_TABBAR_ORDERS_HREF,
  getActiveMobileTabId,
  shouldShowOrdersTabTooltip,
} from '../src/lib/mobile-tabbar.ts'
import {
  UNIFIED_MEDIA_STAGE_LABELS,
  UNIFIED_STAGE_LABELS,
  UNIFIED_STAGE_MEDIA_BUCKET_LABELS,
  UNIFIED_THRESHOLD_STAGE_LABELS,
  aggregateUnifiedOrderCurrencies,
  formatBespokePaymentSummaryLine,
  formatBespokeProgressPercent,
  formatBigIntMinorMoney,
  formatStandardOrderPaymentLabel,
  formatStandardOrderPriceSummary,
  getSafeStoreProductPublicUrl,
  projectUnifiedOrderDisplay,
  resolveUnifiedOrderCoverUrl,
  sanitizeUnifiedOrderForPreview,
  summarizeUnifiedOrderPayments,
} from '../src/lib/store-unified-orders-ui.ts'
import {
  handleUnifiedOrderDetail,
  handleUnifiedOrdersList,
  parseUnifiedOrdersListQuery,
} from '../src/lib/unified-orders-bff.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_SRC = path.resolve(THIS_DIR, '../src')
const VALID_43_VIEW = 'V'.repeat(43)
const VALID_43_TOKEN = 'T'.repeat(43)

function makeBespokeDetail(
  overrides: Partial<Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'bespoke' }>> = {}
): Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'bespoke' }> {
  return {
    id: 'ORD_BESPOKE_01',
    order_no: 'CD26DEC0001',
    legacy_order_no: null,
    title: '18K Yellow Gold Emerald Signet Ring',
    preview_url: 'https://img.3654u.top/ring-preview.jpg',
    status: 'active',
    created_at: '2026-12-20T10:00:00.000Z',
    currency_code: 'usd',
    minor_digits: 2,
    product_total_cents: '120000',
    shipping_fee_cents: '3000',
    adjustment_cents: '0',
    grand_total_cents: '123000',
    total_paid_cents: '42000',
    balance_cents: '81000',
    paid_ratio_bps: 3500,
    shipping_carrier: null,
    tracking_number: null,
    shipping_at: null,
    delivered_at: null,
    fulfillment_mode: 'bespoke',
    current_stage: 'cad',
    milestones: {
      sketch: '2026-12-21T08:00:00.000Z',
      cad: '2026-12-22T09:00:00.000Z',
      production: null,
      ready: null,
      shipping: null,
      delivered: null,
    },
    thresholds: {
      policy_mode: 'deposit_plus_ratio',
      product_total_cents: '120000',
      shipping_fee_cents: '3000',
      grand_total_cents: '123000',
      total_paid_cents: '42000',
      stages: [
        { stage_no: 1, stage: 'sketch', threshold_cents: '10000', threshold_ratio_bps: 833, is_met: true, shortfall_cents: '0' },
        { stage_no: 2, stage: 'cad', threshold_cents: '34000', threshold_ratio_bps: 2833, is_met: true, shortfall_cents: '0' },
        { stage_no: 3, stage: 'production', threshold_cents: '70000', threshold_ratio_bps: 5833, is_met: false, shortfall_cents: '28000' },
        { stage_no: 4, stage: 'shipping', threshold_cents: '123000', threshold_ratio_bps: 10000, is_met: false, shortfall_cents: '81000' },
      ],
    },
    items: [{ title: '18K Yellow Gold Emerald Signet Ring', sku: 'CUSTOM-RING-01', quantity: '1' }],
    payments: [
      { kind: 'paid', amount_cents: '42000', occurred_at: '2026-12-20T10:05:00.000Z' },
    ],
    pending_payments: [
      { amount_cents: '81000', bill_total_cents: '81000', payment_path: '/pay/inv_abc123' },
    ],
    stage_media: {
      sketch: [{ type: 'image', url: 'https://img.3654u.top/sketch1.jpg' }],
      cad: [{ type: 'image', url: 'https://img.3654u.top/cad1.jpg' }],
      production: [{ type: 'video', url: 'https://img.3654u.top/wax.mp4' }],
      finished: [],
    },
    ...overrides,
  }
}

function makeStandardDetail(
  overrides: Partial<Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'standard' }>> = {}
): Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'standard' }> {
  return {
    id: 'ORD_STD_01',
    order_no: '#501',
    legacy_order_no: '#501',
    title: 'Cuban Link Bracelet 18K',
    preview_url: 'https://img.3654u.top/bracelet.jpg',
    status: 'shipped',
    created_at: '2026-12-18T10:00:00.000Z',
    currency_code: 'usd',
    minor_digits: 2,
    product_total_cents: '95000',
    shipping_fee_cents: '0',
    adjustment_cents: '0',
    grand_total_cents: '95000',
    total_paid_cents: '95000',
    balance_cents: '0',
    paid_ratio_bps: 10000,
    shipping_carrier: 'FedEx',
    tracking_number: 'FX987654321',
    shipping_at: '2026-12-19T15:00:00.000Z',
    delivered_at: null,
    fulfillment_mode: 'standard',
    stage_media: { sketch: [], cad: [], production: [], finished: [] },
    items: [{ title: 'Cuban Link Bracelet 18K', sku: 'CLB-18K', quantity: '1' }],
    payments: [
      { kind: 'paid', amount_cents: '95000', occurred_at: '2026-12-18T10:01:00.000Z' },
    ],
    pending_payments: [],
    ...overrides,
  }
}

test('Customer BFF forwards unified orders list and detail with Cache-Control: private, no-store and strict query/ID validation', async () => {
  const env = {
    MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_123',
  }
  const capturedUrls: string[] = []
  const capturedAuth: Array<string | null> = []

  const mockFetch: typeof fetch = async (input, init) => {
    capturedUrls.push(String(input))
    capturedAuth.push(new Headers(init?.headers).get('authorization'))
    if (String(input).includes('/ORD_BESPOKE_01')) {
      return Response.json({ order: makeBespokeDetail() }, { status: 200 })
    }
    return Response.json(
      { orders: [makeBespokeDetail()], count: 1, limit: 20, offset: 0 },
      { status: 200 }
    )
  }

  // Valid list request
  const listRes = await handleUnifiedOrdersList(
    new Request('https://www.365d4u.com/account/api/unified-orders?fulfillment_mode=bespoke&q=CD26DEC&limit=20&offset=0', {
      method: 'GET',
      headers: { cookie: 'd4u_cust_at=valid_access_token' },
    }),
    { env, fetchImpl: mockFetch }
  )
  assert.equal(listRes.status, 200)
  assert.equal(listRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(
    capturedUrls[0],
    'http://127.0.0.1:9000/store/account/orders/unified?limit=20&offset=0&fulfillment_mode=bespoke&q=CD26DEC'
  )
  assert.equal(capturedAuth[0], 'Bearer valid_access_token')

  // Valid detail request
  const detailRes = await handleUnifiedOrderDetail(
    new Request('https://www.365d4u.com/account/api/unified-orders/ORD_BESPOKE_01', {
      method: 'GET',
      headers: { cookie: 'd4u_cust_at=valid_access_token' },
    }),
    'ORD_BESPOKE_01',
    { env, fetchImpl: mockFetch }
  )
  assert.equal(detailRes.status, 200)
  assert.equal(detailRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(
    capturedUrls[1],
    'http://127.0.0.1:9000/store/account/orders/unified/ORD_BESPOKE_01'
  )

  // Reject invalid query parameters, traversal IDs, non-GET methods, and detail query strings
  assert.equal(parseUnifiedOrdersListQuery(new URLSearchParams('email=x@y.com')).ok, false)
  assert.equal(parseUnifiedOrdersListQuery(new URLSearchParams('limit=99')).ok, false)
  assert.equal(parseUnifiedOrdersListQuery(new URLSearchParams('fulfillment_mode=invoice')).ok, false)

  const badIdRes = await handleUnifiedOrderDetail(
    new Request('https://www.365d4u.com/account/api/unified-orders/..'),
    '..',
    { env, fetchImpl: mockFetch }
  )
  assert.equal(badIdRes.status, 400)
  assert.equal(badIdRes.headers.get('cache-control'), 'private, no-store')

  const badQueryDetail = await handleUnifiedOrderDetail(
    new Request('https://www.365d4u.com/account/api/unified-orders/ORD_BESPOKE_01?email=spoof'),
    'ORD_BESPOKE_01',
    { env, fetchImpl: mockFetch }
  )
  assert.equal(badQueryDetail.status, 400)

  const postBlocked = await handleUnifiedOrdersList(
    new Request('https://www.365d4u.com/account/api/unified-orders', { method: 'POST' }),
    { env, fetchImpl: mockFetch }
  )
  assert.equal(postBlocked.status, 405)
})

test('Preview BFF & client allowlist forward unified-orders strictly read-only, never send customer bearer, and strip pending_payments & untrusted media', async () => {
  // Client path rewrite allowlist
  assert.equal(
    rewriteToPreviewApiPath(
      VALID_43_VIEW,
      '/account/api/unified-orders?fulfillment_mode=bespoke&q=CD26DEC&limit=20'
    ),
    `/account/preview-orders/${VALID_43_VIEW}/api/unified-orders?limit=20&fulfillment_mode=bespoke&q=CD26DEC`
  )
  assert.equal(
    rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/unified-orders/ORD_BESPOKE_01'),
    `/account/preview-orders/${VALID_43_VIEW}/api/unified-orders/ORD_BESPOKE_01`
  )
  // Reject POST, unknown query, and bad IDs
  assert.equal(
    rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/unified-orders', 'POST'),
    null
  )
  assert.equal(
    rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/unified-orders?email=a@b.com'),
    null
  )
  assert.equal(
    rewriteToPreviewApiPath(VALID_43_VIEW, '/account/api/unified-orders/ORD_BESPOKE_01?foo=bar'),
    null
  )

  // Server upstream routing
  const listUpstream = resolvePreviewResourceUpstreamPath(
    ['unified-orders'],
    new URLSearchParams('fulfillment_mode=standard&limit=10')
  )
  assert.equal(listUpstream.ok, true)
  if (listUpstream.ok) {
    assert.equal(
      listUpstream.upstreamPath,
      '/api/internal/storefront-preview/unified-orders?limit=10&fulfillment_mode=standard'
    )
  }

  const detailUpstream = resolvePreviewResourceUpstreamPath(
    ['unified-orders', 'ORD_BESPOKE_01'],
    new URLSearchParams()
  )
  assert.equal(detailUpstream.ok, true)
  if (detailUpstream.ok) {
    assert.equal(
      detailUpstream.upstreamPath,
      '/api/internal/storefront-preview/unified-orders/ORD_BESPOKE_01'
    )
  }

  // End-to-end preview resource read: never forwards customer cookie/bearer, strips pending_payments and bad media URLs
  let forwardedHeaders: Headers | null = null
  const previewDetailRes = await handlePreviewResourceRead(
    new Request(
      `https://www.365d4u.com/account/preview-orders/${VALID_43_VIEW}/api/unified-orders/ORD_BESPOKE_01`,
      {
        method: 'GET',
        headers: {
          cookie: `d4u_cust_at=secret_customer_jwt; __Secure-d4u_orders_preview=${VALID_43_TOKEN}`,
        },
      }
    ),
    { view: VALID_43_VIEW, resource: ['unified-orders', 'ORD_BESPOKE_01'] },
    {
      env: {
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
        STOREFRONT_PREVIEW_INTERNAL_SECRET: 'internal-secret',
      },
      fetchImpl: async (_url, init) => {
        forwardedHeaders = new Headers(init?.headers)
        return Response.json({
          order: makeBespokeDetail({
            stage_media: {
              sketch: [
                { type: 'image', url: 'https://img.3654u.top/sketch1.jpg' },
                { type: 'image', url: 'https://evil.example/tracker.png' },
              ],
              cad: [{ type: 'image', url: 'https://img.365d4u.cn/cad.jpg' }],
              production: [],
              finished: [],
            },
            pending_payments: [
              { amount_cents: '81000', bill_total_cents: '81000', payment_path: '/pay/inv_leak' },
            ],
          }),
        })
      },
    }
  )

  assert.equal(previewDetailRes.status, 200)
  assert.equal(previewDetailRes.headers.get('cache-control'), 'private, no-store')
  assert.ok(forwardedHeaders)
  assert.equal((forwardedHeaders as Headers).get('authorization'), null)
  assert.equal((forwardedHeaders as Headers).get('cookie'), null)
  const previewBody = (await previewDetailRes.json()) as { order: Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'bespoke' }> }
  assert.deepEqual(previewBody.order.pending_payments, [])
  assert.deepEqual(previewBody.order.stage_media.sketch, [
    { type: 'image', url: 'https://img.3654u.top/sketch1.jpg' },
  ])
  assert.deepEqual(previewBody.order.stage_media.cad, [
    { type: 'image', url: 'https://img.365d4u.cn/cad.jpg' },
  ])

  // Direct sanitizer check
  const sanitized = sanitizePreviewPayloadMedia({ order: makeBespokeDetail() }) as {
    order: { pending_payments: unknown[] }
  }
  assert.deepEqual(sanitized.order.pending_payments, [])
})

test('P0 fallback guardrail: ONLY 404 ORDER_MASTER_DISABLED allows fallback; 401/403/404 ORDER_NOT_FOUND/503 NEVER trigger fallback', () => {
  assert.equal(
    isOrderMasterDisabledError(
      new StoreApiError(404, 'ORDER_MASTER_DISABLED', 'Disabled')
    ),
    true
  )
  const nonFallbackErrors = [
    new StoreApiError(401, 'AUTH_REQUIRED', 'Sign in required'),
    new StoreApiError(401, 'SESSION_REVOKED', 'Session revoked'),
    new StoreApiError(403, 'READ_ONLY_PREVIEW_FORBIDDEN', 'Forbidden'),
    new StoreApiError(403, 'ORDER_ACCESS_DENIED', 'Denied'),
    new StoreApiError(404, 'ORDER_NOT_FOUND', 'Not found'),
    new StoreApiError(404, 'NOT_FOUND', 'Not found'),
    new StoreApiError(503, 'ORDER_MASTER_UNAVAILABLE', 'Unavailable'),
    new Error('Network error'),
  ]
  for (const err of nonFallbackErrors) {
    assert.equal(
      isOrderMasterDisabledError(err),
      false,
      `Must NEVER fall back on ${err instanceof StoreApiError ? `${err.status} ${err.code}` : err.message}`
    )
  }
})

test('Client unified orders fetchers work with preview scoped fetch and validate responses', async () => {
  const scoped = createPreviewScopedFetch(VALID_43_VIEW, async (url) => {
    const s = String(url)
    if (s.includes('/unified-orders/ORD_BESPOKE_01')) {
      return Response.json({ order: makeBespokeDetail({ pending_payments: [] }) })
    }
    return Response.json({
      orders: [makeBespokeDetail(), makeStandardDetail()],
      count: 2,
      limit: 20,
      offset: 0,
    })
  })

  const page = await fetchUnifiedOrdersPage({ limit: 20, offset: 0 }, { fetchImpl: scoped })
  assert.equal(page.count, 2)
  assert.equal(page.orders.length, 2)

  const detail = await fetchUnifiedOrderDetail('ORD_BESPOKE_01', { fetchImpl: scoped })
  assert.equal(detail.id, 'ORD_BESPOKE_01')
  assert.equal(detail.fulfillment_mode, 'bespoke')

  assert.equal(sanitizeAccountNextPath('/account/orders/ORD_BESPOKE_01'), '/account/orders/ORD_BESPOKE_01')
  assert.equal(isSafeStorePaymentPath('/pay/inv_token_123'), true)
  assert.equal(isSafeStorePaymentPath('https://evil.com/pay/inv_1'), false)
  assert.equal(isSafeStorePaymentPath('/pay/../admin'), false)
})

test('Client normalizes legacy group-only responses and validates flat media equally for both modes', async () => {
  for (const order of [makeBespokeDetail(), makeStandardDetail()]) {
    const fetchDetail = (stage_media: unknown) => fetchUnifiedOrderDetail(order.id, {
      fetchImpl: async () => Response.json({ order: { ...order, stage_media, stage_media_groups: [] } }),
    })
    const legacy = await fetchDetail(undefined)
    assert.deepEqual(legacy.stage_media, { sketch: [], cad: [], production: [], finished: [] })
    assert.deepEqual(legacy.stage_media_groups, [])
    await assert.rejects(fetchDetail({ finished: [] }), { code: 'INVALID_UPSTREAM_RESPONSE' })
  }
})

function renderDetail(order: StoreUnifiedOrderDetail) {
  const require = createRequire(import.meta.url)
  const imports: Record<string, unknown> = {
    '@/lib/store-unified-orders-ui': orderUi,
    '@/lib/storefront-carrier': carrier,
    '@/components/ui/Badge': { Badge: 'span' },
    'next/link': { default: 'a' },
  }
  const load = (file: string) => {
    const source = readFileSync(path.join(WEB_SRC, 'components/account', file), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    })
    const exports = {}
    new Function('require', 'exports', outputText)((id: string) => imports[id] ?? require(id), exports)
    return exports
  }
  imports['./StudioOrderMedia'] = load('StudioOrderMedia.tsx')
  const { UnifiedOrderDetailView } = load('UnifiedOrderDetailView.tsx') as {
    UnifiedOrderDetailView: React.FC<{ order: StoreUnifiedOrderDetail }>
  }
  return renderToStaticMarkup(React.createElement(UnifiedOrderDetailView, { order }))
}

test('standard and bespoke orders share five galleries, flat fallback and preview sanitation', () => {
  const buckets = ['sketch', 'cad', 'wax', 'casting', 'finished'] as const
  const stage_media_groups = buckets.map(bucket => ({
    bucket,
    versions: [{ version_no: 1, media: [{ type: 'image' as const, url: `https://img.3654u.top/${bucket}.jpg`, version_no: 1 }] }],
  }))
  const stage_media = { sketch: stage_media_groups[0].versions[0].media, cad: [], production: [], finished: [] }
  for (const readOnlyPreview of [false, true]) {
    for (const versioned of [true, false]) {
      const input = { stage_media, stage_media_groups: versioned ? stage_media_groups : undefined }
      const custom = projectUnifiedOrderDisplay(makeBespokeDetail(input), { readOnlyPreview })
      const standard = projectUnifiedOrderDisplay(makeStandardDetail(input), { readOnlyPreview })
      assert.deepEqual(standard.stageMediaGroups, custom.stageMediaGroups)
      assert.deepEqual(standard.stageMediaGroups.map(group => group.stage), versioned ? buckets : ['sketch'])
    }
  }
})

test('bespoke gallery renders the five latest images and falls back when that revision is empty', () => {
  const versions = [1, 2].map(version_no => ({
    version_no,
    media: Array.from({ length: version_no === 1 ? 4 : 5 }, (_, i) => ({
      type: 'image' as const, url: `https://img.3654u.top/sketch-${version_no}-${i}.jpg`, version_no,
    })),
  }))
  const order = makeBespokeDetail({ stage_media_groups: [{ bucket: 'sketch', versions }] })
  const html = renderDetail(order)
  assert.match(html, /1 \/ 5/)
  assert.match(html, /sketch-2-0.jpg/)
  assert.match(html, /sketch-2-4.jpg/)
  assert.doesNotMatch(html, /sketch-1-|unified-media-version|· v\d/)
  versions[1].media = []
  const fallback = renderDetail(order)
  assert.match(fallback, /1 \/ 4/)
  assert.match(fallback, /sketch-1-0.jpg/)
  assert.doesNotMatch(fallback, /sketch-2-/)
})

test('standard orders show the latest published stage media without bespoke steps or payments', () => {
  const order = makeStandardDetail({
    stage_media_groups: [{
      bucket: 'finished',
      versions: [1, 2].map(version_no => ({
        version_no,
        media: [{ type: 'image', url: `https://img.3654u.top/finished-v${version_no}.jpg`, version_no }],
      })),
    }],
  })
  const extra = { ...order.stage_media_groups![0], bucket: 'cad' as const }
  const mixed = { ...order, stage_media_groups: [extra, ...order.stage_media_groups!] }
  const preview = sanitizePreviewPayloadMedia({ order: mixed }) as { order: typeof mixed }
  assert.equal(preview.order.stage_media_groups.find(g => g.bucket === 'cad')?.versions.length, 2)
  const html = renderDetail(mixed)
  assert.match(html, /unified-standard-stage-media/)
  assert.match(html, /Finished Piece/)
  assert.match(html, /finished-v2.jpg/)
  assert.doesNotMatch(html, /unified-media-version|finished-v1|· v\d/)
  assert.match(html, /unified-media-group-cad/)
  assert.doesNotMatch(html, /unified-bespoke|unified-media-group-(sketch|wax|casting)|Deposit/)
  assert.match(html, /Studio Photos/)
  assert.match(renderDetail(makeStandardDetail()), /unified-stage-media-empty/)
  assert.match(renderDetail(makeBespokeDetail({ stage_media: makeStandardDetail().stage_media })), /unified-stage-media-empty/)
  for (const readOnlyPreview of [true, false]) {
    const display = projectUnifiedOrderDisplay(mixed, { readOnlyPreview })
    assert.equal(display.showStageMedia, true)
    assert.deepEqual(display.stageMediaGroups.map(g => g.label), ['3D Design', 'Finished Piece'])
    assert.deepEqual(display.stageMediaGroups[0].media, [{ type: 'image', url: 'https://img.3654u.top/finished-v2.jpg' }])
    assert.equal(display.showMilestones || display.showThresholds || display.showBespokeProgress, false)
  }
})

test('Standard orders use minimalist e-commerce summary; bespoke keeps progress/milestones/media without 4-cell thresholds; preview hides payment links; zero double-counting', () => {
  // 1) Standard (Ready-to-Ship) order projection
  const stdOrder = makeStandardDetail()
  const stdDisplay = projectUnifiedOrderDisplay(stdOrder, { readOnlyPreview: false })
  assert.equal(stdDisplay.showBespokeProgress, false)
  assert.equal(stdDisplay.showThresholds, false)
  assert.equal(stdDisplay.showMilestones, false)
  assert.equal(stdDisplay.showStageMedia, true)
  assert.equal(stdDisplay.thresholds.length, 0)
  assert.equal(stdDisplay.milestones.length, 0)
  assert.equal(stdDisplay.stageMediaGroups.length, 0)
  assert.equal(stdDisplay.standardPaymentLabel, 'Paid')
  assert.equal(stdDisplay.standardPriceSummary, '$950.00 · Paid')
  assert.equal(stdDisplay.refundedTotalText, null)
  assert.equal(stdDisplay.refundPayments.length, 0)

  // 2) Bespoke (Custom) order projection: 4-cell decimal thresholds are removed on storefront
  const bespokeOrder = makeBespokeDetail()
  const bespokeCustomer = projectUnifiedOrderDisplay(bespokeOrder, { readOnlyPreview: false })
  assert.equal(bespokeCustomer.showBespokeProgress, true)
  assert.equal(bespokeCustomer.showThresholds, false)
  assert.equal(bespokeCustomer.thresholds.length, 0)
  assert.equal(bespokeCustomer.showMilestones, true)
  assert.equal(bespokeCustomer.showStageMedia, true)
  assert.equal(bespokeCustomer.paidProgressHeadline, '35%')
  assert.equal(bespokeCustomer.bespokeProgressPercentLabel, '35%')
  assert.equal(
    bespokeCustomer.bespokePaymentSummaryLine,
    '$420.00 paid of $1,230.00 · $810.00 remaining'
  )
  assert.equal(bespokeCustomer.milestones.length, 6)
  assert.equal(bespokeCustomer.milestones[0].label, 'Sketch')
  assert.equal(bespokeCustomer.milestones[1].state, 'current')
  assert.deepEqual(
    bespokeCustomer.stageMediaGroups.map((g) => g.stage),
    ['sketch', 'cad', 'production']
  )
  assert.equal(bespokeCustomer.stageMediaGroups[0].label, 'Sketch')
  assert.equal(UNIFIED_STAGE_LABELS.sketch, 'Sketch')
  assert.equal(UNIFIED_MEDIA_STAGE_LABELS.sketch, 'Sketch')
  assert.equal(UNIFIED_STAGE_MEDIA_BUCKET_LABELS.sketch, 'Sketch')
  assert.equal(UNIFIED_THRESHOLD_STAGE_LABELS[1], 'Sketch')
  assert.equal(bespokeCustomer.pendingPayments.length, 1)
  assert.equal(bespokeCustomer.pendingPayments[0].payment_path, '/pay/inv_abc123')

  // 3) Read-only preview MUST suppress pending_payments even if present in payload
  const bespokePreview = projectUnifiedOrderDisplay(bespokeOrder, { readOnlyPreview: true })
  assert.deepEqual(bespokePreview.pendingPayments, [])

  // 4) Zero double-counting: main-table net paid is authoritative whether payments[] has rows or is empty
  const withPaymentsSummary = summarizeUnifiedOrderPayments(bespokeOrder)
  assert.equal(withPaymentsSummary.netPaidText, '$420.00')
  const noPaymentsSummary = summarizeUnifiedOrderPayments(
    makeBespokeDetail({ payments: [] })
  )
  assert.equal(noPaymentsSummary.netPaidText, '$420.00')

  // Per-currency aggregation with BigInt precision
  const totals = aggregateUnifiedOrderCurrencies([
    makeBespokeDetail({ total_paid_cents: '42000', balance_cents: '81000' }),
    makeStandardDetail({ total_paid_cents: '95000', balance_cents: '0' }),
  ] as StoreUnifiedOrderSummary[])
  assert.equal(totals.length, 1)
  assert.equal(totals[0].currencyCode, 'USD')
  assert.equal(formatBigIntMinorMoney(totals[0].netPaidCents, 'usd', 2), '$1,370.00')
  assert.equal(formatBigIntMinorMoney(totals[0].balanceCents, 'usd', 2), '$810.00')
})

test('Phase 4B UI components enforce zero backdrop-blur, zero technical jargon, zero refund buttons, and strict ORDER_MASTER_DISABLED fallback', () => {
  const files = [
    'components/account/UnifiedOrderDetailView.tsx',
    'components/account/UnifiedOrderDetailClient.tsx',
    'components/account/AccountOverviewClient.tsx',
    'components/account/AccountProductsClient.tsx',
    'components/account/AccountStandardOrdersClient.tsx',
    'components/account/PreviewOrdersViewClient.tsx',
  ]
  for (const rel of files) {
    const src = readFileSync(path.join(WEB_SRC, rel), 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${rel} must never contain backdrop-blur or backdrop-filter`
    )
    assert.equal(
      /\bd4u_order\b|\bPostgreSQL\b|\bBIGINT\b|\bCroper\b|发起退款|执行退款/i.test(src),
      false,
      `${rel} must never expose internal engineering words or refund action buttons`
    )
  }

  for (const rel of [
    'components/account/AccountOverviewClient.tsx',
    'components/account/AccountProductsClient.tsx',
    'components/account/AccountStandardOrdersClient.tsx',
  ]) {
    const src = readFileSync(path.join(WEB_SRC, rel), 'utf8')
    assert.equal(
      src.includes('isOrderMasterDisabledError'),
      true,
      `${rel} must gate legacy fallback strictly on isOrderMasterDisabledError`
    )
  }
})

test('Item 523 Phase 5B: product_public_url anti-404 guard, multi-item line_items, and manual-refund net paid display', () => {
  // 1) Generic / unpublished custom product MUST NEVER produce a product link even if product_handle is present
  assert.equal(
    getSafeStoreProductPublicUrl({
      product_public_url: null,
      is_generic_custom_product: true,
    }),
    null
  )
  assert.equal(
    getSafeStoreProductPublicUrl({
      product_public_url: '/product/d4u-custom-jewelry-generic',
      is_generic_custom_product: true,
    }),
    null
  )
  // Reject non-/product/ or external URLs
  assert.equal(
    getSafeStoreProductPublicUrl({
      product_public_url: 'https://evil.example/product/x',
      is_generic_custom_product: false,
    }),
    null
  )
  // Accept valid published product_public_url verbatim
  assert.equal(
    getSafeStoreProductPublicUrl({
      product_public_url: '/product/cuban-link-18k',
      is_generic_custom_product: false,
    }),
    '/product/cuban-link-18k'
  )

  // 2) Bespoke generic custom order after manual refund ($1200 total, $420 paid - $120 manual refund = $300 net)
  const genericRefundedBespoke = makeBespokeDetail({
    product_id: 'prod_generic_custom',
    product_title: 'Custom Jewelry',
    product_handle: 'd4u-custom-jewelry-generic',
    product_public_url: null,
    is_generic_custom_product: true,
    total_paid_cents: '30000',
    balance_cents: '93000',
    paid_ratio_bps: 2500,
    payment_status: 'partially_paid',
    payments: [
      { kind: 'paid', amount_cents: '42000', occurred_at: '2026-12-20T10:05:00.000Z' },
      { kind: 'refunded', amount_cents: '12000', occurred_at: '2026-12-24T01:00:00.000Z' },
    ],
  })
  const bespokeView = projectUnifiedOrderDisplay(genericRefundedBespoke, { readOnlyPreview: false })
  assert.equal(bespokeView.productPublicUrl, null)
  assert.equal(bespokeView.isGenericCustomProduct, true)
  assert.equal(bespokeView.paymentSummary.netPaidText, '$300.00')
  assert.equal(bespokeView.paymentSummary.balanceText, '$930.00')
  assert.equal(bespokeView.paymentSummary.paymentStateLabel, 'Partially Paid')
  assert.equal(bespokeView.refundedTotalText, '$120.00')
  assert.equal(bespokeView.paidProgressHeadline, '25%')
  assert.equal(bespokeView.payments.length, 2)

  // 3) Standard multi-item order with published product_public_url and product_thumbnail fallback
  const multiItemStd = makeStandardDetail({
    preview_url: null,
    product_id: 'prod_cuban',
    product_title: 'Cuban Link Bracelet 18K',
    product_thumbnail: 'https://img.3654u.top/cuban-thumb.jpg',
    product_public_url: '/product/cuban-link-bracelet-18k',
    is_generic_custom_product: false,
    payment_status: 'paid_in_full',
    line_items: [
      {
        product_id: 'prod_cuban',
        variant_id: 'var_1',
        product_title: 'Cuban Link Bracelet 18K',
        product_handle: 'cuban-link-bracelet-18k',
        product_thumbnail: 'https://img.3654u.top/cuban-thumb.jpg',
        is_generic_custom_product: false,
        sku: 'CLB-18K-8IN',
        quantity: '1',
      },
      {
        product_id: 'prod_pendant',
        variant_id: 'var_2',
        product_title: 'Emerald Cross Pendant',
        product_handle: null,
        product_thumbnail: 'https://img.3654u.top/pendant-thumb.jpg',
        is_generic_custom_product: false,
        sku: 'ECP-18K',
        quantity: '2',
      },
    ],
  })
  assert.equal(resolveUnifiedOrderCoverUrl(multiItemStd), 'https://img.3654u.top/cuban-thumb.jpg')
  const stdView = projectUnifiedOrderDisplay(multiItemStd, { readOnlyPreview: false })
  assert.equal(stdView.productPublicUrl, '/product/cuban-link-bracelet-18k')
  assert.equal(stdView.displayItems.length, 2)
  assert.equal(stdView.displayItems[0].title, 'Cuban Link Bracelet 18K')
  assert.equal(stdView.displayItems[1].quantity, '2')

  // 4) Preview sanitization strips untrusted product_thumbnail and unsafe product_public_url
  const sanitized = sanitizeUnifiedOrderForPreview({
    ...multiItemStd,
    product_thumbnail: 'https://evil.example/pixel.png',
    product_public_url: 'https://evil.example/phish',
    line_items: [
      {
        ...multiItemStd.line_items![0],
        product_thumbnail: 'https://evil.example/pixel.png',
      },
    ],
  })
  assert.equal(sanitized.product_thumbnail, null)
  assert.equal(sanitized.product_public_url, null)
  assert.equal(sanitized.line_items?.[0].product_thumbnail, null)

  const sanitizedBff = sanitizePreviewPayloadMedia({
    order: {
      preview_url: 'https://img.3654u.top/ok.jpg',
      product_thumbnail: 'https://evil.example/bad.jpg',
      product_public_url: '/product/d4u-custom-jewelry-generic',
      is_generic_custom_product: true,
      line_items: [
        { product_thumbnail: 'https://evil.example/bad2.jpg' },
        { product_thumbnail: 'https://img.3654u.top/ok2.jpg' },
      ],
    },
  }) as {
    order: {
      product_thumbnail: string | null
      product_public_url: string | null
      line_items: Array<{ product_thumbnail: string | null }>
    }
  }
  assert.equal(sanitizedBff.order.product_thumbnail, null)
  assert.equal(sanitizedBff.order.product_public_url, null)
  assert.equal(sanitizedBff.order.line_items[0].product_thumbnail, null)
  assert.equal(sanitizedBff.order.line_items[1].product_thumbnail, 'https://img.3654u.top/ok2.jpg')

  // 5) Static guard: NO account component may ever synthesize `/product/${...product_handle}`
  for (const rel of [
    'components/account/UnifiedOrderDetailView.tsx',
    'components/account/AccountProductsClient.tsx',
    'components/account/AccountStandardOrdersClient.tsx',
    'components/account/AccountOverviewClient.tsx',
    'lib/store-unified-orders-ui.ts',
  ]) {
    const src = readFileSync(path.join(WEB_SRC, rel), 'utf8')
    assert.equal(
      /\/product\/.*\$\{.*product_handle|product_handle.*\/product\//i.test(src),
      false,
      `${rel} must NEVER construct a storefront URL from product_handle`
    )
  }
})

test('Unified /account/orders consolidation: legacy /account/products redirects, single nav entry, Ready-to-Ship minimalism, and Custom no-threshold progress', () => {
  // 1) Legacy /account/products and /account/products/[id] redirect helpers preserve query params safely
  assert.equal(buildLegacyAccountProductsRedirectUrl(), '/account/orders')
  assert.equal(
    buildLegacyAccountProductsRedirectUrl({ mode: 'custom', q: 'CD26DEC' }),
    '/account/orders?mode=custom&q=CD26DEC'
  )
  assert.equal(
    buildLegacyAccountProductsRedirectUrl(new URLSearchParams('preview_orders_tip=1')),
    '/account/orders?preview_orders_tip=1'
  )
  assert.equal(
    buildLegacyAccountProductDetailRedirectUrl('ORD_123', { from: 'email' }),
    '/account/orders/ORD_123?from=email'
  )
  assert.equal(
    buildLegacyAccountProductDetailRedirectUrl('../evil', { q: 'x' }),
    '/account/orders?q=x'
  )

  const legacyListPageSrc = readFileSync(
    path.join(WEB_SRC, 'app/account/products/page.tsx'),
    'utf8'
  )
  const legacyDetailPageSrc = readFileSync(
    path.join(WEB_SRC, 'app/account/products/[id]/page.tsx'),
    'utf8'
  )
  assert.equal(legacyListPageSrc.includes('redirect(buildLegacyAccountProductsRedirectUrl('), true)
  assert.equal(
    legacyDetailPageSrc.includes('redirect(buildLegacyAccountProductDetailRedirectUrl('),
    true
  )

  // 2) Single unified orders navigation entry in AccountShell, AccountOverviewClient, and MobileBottomTabBar
  assert.equal(MOBILE_TABBAR_ORDERS_HREF, '/account/orders')
  const mobileOrdersTab = MOBILE_TABBAR_ITEMS.find((item) => item.id === 'orders')
  assert.equal(mobileOrdersTab?.label, 'Orders')
  assert.equal(mobileOrdersTab?.href, '/account/orders')
  assert.equal(getActiveMobileTabId('/account/orders'), 'orders')
  assert.equal(getActiveMobileTabId('/account/products'), 'orders')
  assert.equal(shouldShowOrdersTabTooltip('/account/orders'), false)
  assert.equal(shouldShowOrdersTabTooltip('/account/products'), false)

  const shellSrc = readFileSync(path.join(WEB_SRC, 'components/account/AccountShell.tsx'), 'utf8')
  assert.equal(shellSrc.includes("href: '/account/orders'"), true)
  assert.equal(shellSrc.includes("href: '/account/products'"), false)

  const overviewSrc = readFileSync(
    path.join(WEB_SRC, 'components/account/AccountOverviewClient.tsx'),
    'utf8'
  )
  assert.equal(overviewSrc.includes("href: '/account/orders'"), true)
  assert.equal(overviewSrc.includes("href: '/account/products'"), false)

  // 3) Unified orders page has All / Custom / Ready-to-Ship filter pills and zero 3-column Net Paid/Balance ledger on standard cards
  const ordersListSrc = readFileSync(
    path.join(WEB_SRC, 'components/account/AccountStandardOrdersClient.tsx'),
    'utf8'
  )
  assert.equal(ordersListSrc.includes("label: 'All'"), true)
  assert.equal(ordersListSrc.includes("label: 'Custom'"), true)
  assert.equal(ordersListSrc.includes("label: 'Ready-to-Ship'"), true)
  assert.equal(ordersListSrc.includes('standard-order-price-status'), true)
  assert.equal(ordersListSrc.includes('unified-list-bespoke-summary-'), true)

  // 4) Standard order summary formatting & refund exception
  assert.deepEqual(
    formatStandardOrderPaymentLabel({
      grand_total_cents: '29900',
      total_paid_cents: '29900',
      balance_cents: '0',
      payment_status: 'paid_in_full',
    }),
    { label: 'Paid', variant: 'success' }
  )
  assert.equal(
    formatStandardOrderPriceSummary({
      currency_code: 'usd',
      minor_digits: 2,
      grand_total_cents: '29900',
      total_paid_cents: '29900',
      balance_cents: '0',
      payment_status: 'paid_in_full',
    }),
    '$299.00 · Paid'
  )

  const stdRefunded = projectUnifiedOrderDisplay(
    makeStandardDetail({
      grand_total_cents: '29900',
      product_total_cents: '29900',
      total_paid_cents: '24900',
      balance_cents: '5000',
      payment_status: 'partially_paid',
      payments: [
        { kind: 'paid', amount_cents: '29900', occurred_at: '2026-12-18T10:01:00.000Z' },
        { kind: 'refunded', amount_cents: '5000', occurred_at: '2026-12-20T12:00:00.000Z' },
      ],
    }),
    { readOnlyPreview: false }
  )
  assert.equal(stdRefunded.refundedTotalText, '$50.00')
  assert.equal(stdRefunded.refundPayments.length, 1)

  // 5) Bespoke single-line progress summary (partial vs paid in full) & complete removal of 4-cell thresholds from UnifiedOrderDetailView
  assert.equal(
    formatBespokeProgressPercent({
      grand_total_cents: '120000',
      total_paid_cents: '60000',
      balance_cents: '60000',
      paid_ratio_bps: 5000,
      payment_status: 'partially_paid',
    }),
    '50%'
  )
  assert.equal(
    formatBespokePaymentSummaryLine({
      currency_code: 'usd',
      minor_digits: 2,
      grand_total_cents: '120000',
      total_paid_cents: '60000',
      balance_cents: '60000',
      payment_status: 'partially_paid',
    }),
    '$600.00 paid of $1,200.00 · $600.00 remaining'
  )
  assert.equal(
    formatBespokePaymentSummaryLine({
      currency_code: 'usd',
      minor_digits: 2,
      grand_total_cents: '120000',
      total_paid_cents: '120000',
      balance_cents: '0',
      payment_status: 'paid_in_full',
    }),
    '$1,200.00 paid in full'
  )

  const detailViewSrc = readFileSync(
    path.join(WEB_SRC, 'components/account/UnifiedOrderDetailView.tsx'),
    'utf8'
  )
  assert.equal(detailViewSrc.includes('unified-bespoke-thresholds'), false)
  assert.equal(detailViewSrc.includes('unified-threshold-stage-'), false)
  assert.equal(detailViewSrc.includes('unified-bespoke-payment-summary-line'), true)
  assert.equal(detailViewSrc.includes('unified-standard-order-summary'), true)
  assert.equal(detailViewSrc.includes('standard-detail-refunded'), true)
})

test('UnifiedOrderDetailView hides Shipping fee row in Payments and Order Summary cards while keeping totals and Shipping & Tracking card', () => {
  // 1) Bespoke order with non-zero shipping fee and tracking info
  const bespokePaidShipping = makeBespokeDetail({
    shipping_fee_cents: '3000',
    grand_total_cents: '123000',
    shipping_carrier: 'FedEx',
    tracking_number: 'FX123456789',
    shipping_at: '2026-12-23T12:00:00.000Z',
  })
  const bespokeHtml = renderDetail(bespokePaidShipping)
  const paymentsSection = bespokeHtml.match(
    /<section[^>]*data-testid="unified-order-payments"[\s\S]*?<\/section>/
  )?.[0]
  assert.ok(paymentsSection, 'Payments section must render for bespoke order')
  assert.doesNotMatch(paymentsSection, /<dt[^>]*>Shipping<\/dt>/)
  assert.doesNotMatch(paymentsSection, /\$30\.00/)
  assert.doesNotMatch(paymentsSection, /Complimentary/)
  assert.match(paymentsSection, /<dt[^>]*>Product Total<\/dt>[\s\S]*?\$1,200\.00/)
  assert.match(paymentsSection, /<dt[^>]*>Order Total<\/dt>[\s\S]*?\$1,230\.00/)
  assert.match(paymentsSection, /<dt[^>]*>Paid<\/dt>[\s\S]*?\$420\.00/)
  assert.match(paymentsSection, /<dt[^>]*>Remaining<\/dt>[\s\S]*?\$810\.00/)
  // Shipment / tracking card remains intact
  assert.match(bespokeHtml, /data-testid="unified-order-shipping"/)
  assert.match(bespokeHtml, /Shipping &amp; Tracking/)
  assert.match(bespokeHtml, /FX123456789/)

  // 2) Bespoke order with complimentary ($0) shipping
  const bespokeFreeShippingHtml = renderDetail(
    makeBespokeDetail({ shipping_fee_cents: '0', grand_total_cents: '120000' })
  )
  const freePaymentsSection = bespokeFreeShippingHtml.match(
    /<section[^>]*data-testid="unified-order-payments"[\s\S]*?<\/section>/
  )?.[0]
  assert.ok(freePaymentsSection, 'Payments section must render when shipping is complimentary')
  assert.doesNotMatch(freePaymentsSection, /<dt[^>]*>Shipping<\/dt>/)
  assert.doesNotMatch(freePaymentsSection, /Complimentary/)

  // 3) Standard order hides Shipping row in Order Summary while keeping Subtotal, Total, and Shipping & Tracking card
  const stdHtml = renderDetail(makeStandardDetail({ shipping_fee_cents: '0' }))
  const stdSummarySection = stdHtml.match(
    /<section[^>]*data-testid="unified-standard-order-summary"[\s\S]*?<\/section>/
  )?.[0]
  assert.ok(stdSummarySection, 'Order Summary section must render for standard order')
  assert.doesNotMatch(stdSummarySection, /<dt[^>]*>Shipping<\/dt>/)
  assert.doesNotMatch(stdSummarySection, /Complimentary/)
  assert.match(stdSummarySection, /<dt[^>]*>Subtotal<\/dt>[\s\S]*?\$950\.00/)
  assert.match(stdSummarySection, /<dt[^>]*>Total<\/dt>[\s\S]*?\$950\.00/)
  assert.match(stdHtml, /data-testid="unified-order-shipping"/)
  assert.match(stdHtml, /FX987654321/)

  // 4) Underlying payment summary calculation still retains shippingFeeText and grandTotalText
  const summary = summarizeUnifiedOrderPayments(bespokePaidShipping)
  assert.equal(summary.shippingFeeText, '$30.00')
  assert.equal(summary.grandTotalText, '$1,230.00')
})
