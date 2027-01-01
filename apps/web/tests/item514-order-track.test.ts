import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'

import nextConfig from '../next.config.ts'
import robots from '../src/app/robots.ts'
import { shouldShowFloatingContact } from '../src/content/pages/contact-config.ts'
import {
  isContactChannelsExcludedRoute,
} from '../src/lib/contact-channels-routes.ts'
import { shouldShowMobileBottomTabBar } from '../src/lib/mobile-tabbar.ts'
import {
  ORDER_TRACK_DESCRIPTION,
  ORDER_TRACK_GALLERY_KINDS,
  ORDER_TRACK_GALLERY_LABELS,
  ORDER_TRACK_MAX_RESPONSE_BYTES,
  ORDER_TRACK_METADATA,
  ORDER_TRACK_SIGN_IN_HREF,
  ORDER_TRACK_STAGE_LABELS,
  ORDER_TRACK_TITLE,
  computeTrackSummary,
  confirmOrderProgressTrack,
  formatTrackMilestoneDate,
  formatTrackUsd,
  getTrackItemAmountCents,
  isOrderTrackPath,
  isPureNotificationTrack,
  isValidOrderProgressToken,
  orderGalleriesWithFocus,
  resolveOrderProgressTrack,
  sanitizeConfirmRequest,
  sanitizeConfirmResponse,
  sanitizeTrackPaymentUrl,
  sanitizeTrackResponse,
  selectDistinctHeaderPreview,
  type OrderProgressTrackItem,
} from '../src/lib/order-progress-track.ts'
import { DEFAULT_BRAND_OG_IMAGE_URL } from '../src/lib/seo-metadata.ts'
import { shouldSetSmsSeedForRequest } from '../src/lib/sms-rotation.ts'
import {
  formatPaymentCardItemKind,
  isFlowMilestoneItem,
  isSelfServeDepositReceipt,
  paymentTargetId,
  resolvePaymentCardItemReference,
  resolvePaymentCardItemTitle,
  type PublicFlowMilestoneCardItem,
} from '../src/lib/store-api.ts'
import { isPrivateTrackingPage } from '../src/lib/tracking/attribution.ts'
import { isSensitivePrivacyRoute } from '../src/lib/tracking/clarity.ts'
import {
  resetTrackingDispatcherForTests,
  setTrackingAdaptersForTests,
  track,
} from '../src/lib/tracking/dispatcher.ts'
import {
  createDocumentNavigationState,
  processDocumentNavigation,
} from '../src/lib/tracking/navigation.ts'
import type { DispatchedWebEvent, WebTrackingAdapter } from '../src/lib/tracking/types.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'

const MULTI_TOKEN = `pt_${'M'.repeat(43)}`
const STANDARD_TOKEN = `pt_${'R'.repeat(43)}`
const ALL_ZERO_TOKEN = `pt_${'Z'.repeat(43)}`
const CONFLICT_TOKEN = `pt_${'C'.repeat(43)}`
const PAYMENT_DISABLED_TOKEN = `pt_${'D'.repeat(43)}`
const EXPIRE_ON_CONFIRM_TOKEN = `pt_${'G'.repeat(43)}`
const EMPTY_GALLERIES_TOKEN = `pt_${'E'.repeat(43)}`
const EXPIRED_TOKEN = `pt_${'X'.repeat(43)}`
const FINISHED_RECONFIRM_TOKEN = `pt_${'F'.repeat(43)}`
const HISTORICAL_APPROVED_ZERO_TOKEN = `pt_${'H'.repeat(43)}`
const NOT_FOUND_TOKEN = `pt_${'N'.repeat(43)}`
const INVALID_TOKEN = 'invalid-short-token'

const FLOW_SINGLE_CARD_TOKEN = `pc_${'S'.repeat(43)}`
const FLOW_ALL_CARD_TOKEN = `pc_${'A'.repeat(43)}`
const FLOW_PAID_CARD_TOKEN = `pc_${'P'.repeat(43)}`

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

function buildSampleTimeline() {
  return [
    { stage: 'sketch' as const, updated_at: '2026-12-01' },
    { stage: 'cad' as const, updated_at: '2026-12-05T14:30:00.000Z' },
    { stage: 'production' as const, updated_at: '2026-12-12' },
    { stage: 'ready' as const, updated_at: null },
    { stage: 'shipping' as const, updated_at: null },
    { stage: 'delivered' as const, updated_at: null },
  ]
}

const MULTI_ITEMS: OrderProgressTrackItem[] = [
  {
    item_id: 'opi_sketch_free',
    order_no: 'CD26DEC0001',
    product_title: 'Custom ring',
    thumbnail_url: 'https://img.3654u.top/track/ring-hero.jpg',
    current_stage: 'sketch',
    focus_stage: 'sketch',
    milestone_label: null,
    next_amount_cents: 0,
    status: 'pending',
    confirmed_at: null,
    paid_at: null,
    payment_url: null,
    timeline: buildSampleTimeline(),
    media_groups: [
      {
        kind: 'sketch',
        media: Array.from({ length: 5 }, (_, i) => ({
          type: 'image' as const, url: `https://img.3654u.top/track/sketch-1-${i + 1}.jpg`,
        })),
      },
    ],
  },
  {
    item_id: 'opi_cad_300',
    order_no: 'CD260401002',
    product_title: 'Custom pendant',
    thumbnail_url: 'https://img.3654u.top/track/pendant-hero.jpg',
    current_stage: 'cad',
    focus_stage: 'cad',
    milestone_label: '3D Design Fee',
    next_amount_cents: 30000,
    status: 'pending',
    confirmed_at: null,
    paid_at: null,
    payment_url: null,
    timeline: buildSampleTimeline(),
    media_groups: [
      {
        kind: 'sketch',
        media: [{ type: 'image', url: 'https://img.3654u.top/track/sketch-2.jpg' }],
      },
      {
        kind: 'cad',
        media: [
          { type: 'image', url: 'https://img.3654u.top/track/cad-full.webp' },
          { type: 'image', url: 'https://img.3654u.top/track/cad-crop.webp' },
        ],
      },
    ],
  },
  {
    item_id: 'opi_cast_300',
    order_no: 'CD260401003',
    product_title: 'Custom bracelet',
    thumbnail_url: 'https://img.3654u.top/track/bracelet-hero.jpg',
    current_stage: 'production',
    focus_stage: 'casting',
    milestone_label: 'Final Balance',
    next_amount_cents: 30000,
    status: 'pending',
    confirmed_at: null,
    paid_at: null,
    payment_url: null,
    timeline: buildSampleTimeline(),
    media_groups: [
      {
        kind: 'wax',
        media: [{ type: 'image', url: 'https://img.3654u.top/track/wax-1.jpg' }],
      },
      {
        kind: 'casting',
        media: [{ type: 'video', url: 'https://img.3654u.top/track/casting-1.mp4' }],
      },
    ],
  },
]

const STANDARD_ITEM: OrderProgressTrackItem = {
  ...MULTI_ITEMS[0]!,
  item_id: 'opi_standard',
  order_no: '#687',
  product_title: 'Gold Band',
  fulfillment_mode: 'standard',
  order_status: 'shipping',
  shipping_carrier: '顺丰',
  tracking_number: 'SF687',
  thumbnail_url: null,
  milestone_label: 'Deposit',
  media_groups: [
    ...MULTI_ITEMS.flatMap(item => item.media_groups),
    { kind: 'finished', media: [
      { type: 'image', url: 'https://img.3654u.top/track/band.jpg' },
      { type: 'video', url: 'https://img.3654u.top/track/band.mp4' },
    ] },
  ],
}

const MULTI_ACTIVE_PAYLOAD = {
  status: 'active' as const,
  link_id: 'OPL_11112222333344445555666677778888',
  currency_code: 'usd',
  expires_at: '2027-03-23T00:00:00.000Z',
  summary: computeTrackSummary(MULTI_ITEMS),
  items: MULTI_ITEMS,
}

const SAMPLE_FLOW_CARD_ITEMS: PublicFlowMilestoneCardItem[] = [
  {
    item_type: 'flow_order_milestone',
    kind: 'flow_order_milestone',
    item_kind: 'flow_order_milestone',
    target_type: 'flow_order_milestone',
    progress_link_item_id: 'opi_cad_300',
    order_id: 'ORD_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    order_no: 'CD260401002',
    focus_stage: 'cad',
    milestone_label: '3D Design Fee',
    label: 'Custom pendant · 3D Design Fee',
    thumbnail_url: 'https://img.3654u.top/track/pendant-hero.jpg',
    amount_cents: 30000,
    suggested_amount_cents: 30000,
    allow_amount_edit: false,
    allow_customer_deselect: false,
  },
  {
    item_type: 'flow_order_milestone',
    kind: 'flow_order_milestone',
    item_kind: 'flow_order_milestone',
    target_type: 'flow_order_milestone',
    progress_link_item_id: 'opi_cast_300',
    order_id: 'ORD_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    order_no: 'CD260401003',
    focus_stage: 'casting',
    milestone_label: 'Final Balance',
    label: 'Custom bracelet · Final Balance',
    thumbnail_url: 'https://img.3654u.top/track/bracelet-hero.jpg',
    amount_cents: 30000,
    suggested_amount_cents: 30000,
    allow_amount_edit: false,
    allow_customer_deselect: false,
  },
]

function buildFlowCardResponse(
  cardNo: string,
  items: PublicFlowMilestoneCardItem[],
  paid = false
) {
  const total = items.reduce((sum, i) => sum + i.amount_cents, 0)
  return {
    card_no: cardNo,
    status: paid ? 'paid' : 'open',
    effective_status: paid ? 'paid' : 'open',
    masked_customer_email: 'j***@example.com',
    currency_code: 'usd',
    total_amount_cents: total,
    suggested_total_cents: total,
    expires_at: '2027-03-23T00:00:00.000Z',
    ocean_over_limit: false,
    ocean_exempt: false,
    payment_policy: {
      methods: {
        paypal_ppcp: { enabled: true },
        ocean_card: { enabled: true },
        ocean_applepay: { enabled: false },
        klarna: { enabled: false },
        afterpay: { enabled: false },
      },
      applepay_hosted: false,
      ocean_sandbox: true,
      ocean: { enabled: true, threshold: 250000, currency: 'usd' },
      installment_currencies: ['USD'],
      installment_countries: ['US'],
    },
    items,
    receipt: paid
      ? {
          amount_cents: total,
          currency_code: 'usd',
          payment_method: 'paypal_ppcp',
          masked_customer_email: 'j***@example.com',
          paid_at: '2026-12-23T12:00:00.000Z',
          items: items.map((i) => ({
            item_type: 'flow_order_milestone' as const,
            progress_link_item_id: i.progress_link_item_id,
            order_id: i.order_id,
            order_no: i.order_no,
            focus_stage: i.focus_stage,
            milestone_label: i.milestone_label,
            title: i.label,
            amount_cents: i.amount_cents,
          })),
        }
      : null,
  }
}

async function listen(server: Server): Promise<number> {
  server.listen(0, HOST)
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return addr.port
}

describe('Item 514 Upgrade Stage 2: Multi-order track, confirm proxy & flow_order_milestone unit contracts', () => {
  it('validates pt_ tokens, enlarges max response bound to 1 MiB, and short-circuits invalid tokens', async () => {
    assert.equal(ORDER_TRACK_MAX_RESPONSE_BYTES, 1024 * 1024)
    assert.equal(isValidOrderProgressToken(MULTI_TOKEN), true)

    for (const bad of [
      '',
      'expired',
      'pt_short',
      `pt_${'A'.repeat(42)}`,
      `pt_${'A'.repeat(44)}`,
      `tok_${'A'.repeat(43)}`,
      null,
      undefined,
    ]) {
      assert.equal(isValidOrderProgressToken(bad), false)
    }

    let fetchCalls = 0
    const result = await resolveOrderProgressTrack(INVALID_TOKEN, {
      env: {
        MEDUSA_BACKEND_URL: 'https://api.example.test',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test',
      },
      fetchImpl: async () => {
        fetchCalls += 1
        throw new Error('should not call backend')
      },
    })
    assert.deepEqual(result, { kind: 'expired', reason: 'invalid_format' })
    assert.equal(fetchCalls, 0)
  })

  it('whitelists multi-order payload from POST /store/track/resolve and strips all PII & non-CDN media', async () => {
    let seenHeaders: Headers | null = null
    const activeRes = await resolveOrderProgressTrack(MULTI_TOKEN, {
      env: {
        MEDUSA_BACKEND_URL: 'https://api.example.test/',
        MEDUSA_PUBLISHABLE_KEY: 'pk_track_unit',
      },
      fetchImpl: async (_input, init) => {
        seenHeaders = new Headers(init?.headers)
        return Response.json({
          ...MULTI_ACTIVE_PAYLOAD,
          customer_email: 'secret@example.com',
          crm_id: 'CRM_SECRET',
          customer_no: 'CUS_SECRET',
          items: MULTI_ACTIVE_PAYLOAD.items.map((item) => ({
            ...item,
            customer_name: 'Jane Secret',
            shipping_address: '123 Secret St',
            total_cents: 999999,
            tracking_number: '1Z999AA10123456784',
            milestone_label: item.milestone_label ?? 'Arbitrary Staff Note With PII',
            media_groups: [
              ...item.media_groups,
              {
                kind: 'polish',
                media: [{ type: 'image', url: 'https://img.3654u.top/track/hidden-polish.jpg' }],
              },
              {
                kind: 'sketch',
                media: [
                  { type: 'image', url: 'https://evil.example/leak.jpg' },
                  { type: 'image', url: 'https://img.365d4u.cn/private.jpg' },
                ],
              },
            ],
          })),
        })
      },
    })

    assert.equal(seenHeaders!.get('x-publishable-api-key'), 'pk_track_unit')
    assert.equal(seenHeaders!.get('cookie'), null)
    assert.equal(seenHeaders!.get('authorization'), null)
    assert.equal(activeRes.kind, 'active')
    assert.equal(activeRes.data.items.length, 3)
    assert.equal(activeRes.data.summary.total_items, 3)
    assert.equal(activeRes.data.summary.remaining_amount_cents, 60000)

    const serialized = JSON.stringify(activeRes.data)
    for (const forbidden of [
      'secret@example.com',
      'CRM_SECRET',
      'CUS_SECRET',
      'Jane Secret',
      '123 Secret St',
      '999999',
      '1Z999AA10123456784',
      'Arbitrary Staff Note',
      'hidden-polish.jpg',
      'evil.example',
      'img.365d4u.cn',
    ]) {
      assert.equal(serialized.includes(forbidden), false, `must strip ${forbidden}`)
    }
  })

  it('consumes items[].amount_cents (per-order custom amounts & $0) and computes summary totals accurately', () => {
    const customAmountPayload = {
      status: 'active',
      link_id: 'OPL_CUSTOM_AMOUNTS_1',
      currency_code: 'usd',
      expires_at: '2027-03-23T00:00:00.000Z',
      summary: {
        total_items: 3,
        pending_count: 3,
        confirmed_unpaid_count: 0,
        confirmed_no_payment_count: 0,
        paid_count: 0,
        total_amount_cents: 50000,
        remaining_amount_cents: 50000,
      },
      items: [
        {
          ...MULTI_ITEMS[0]!,
          amount_cents: 30000,
          next_amount_cents: undefined,
        },
        {
          ...MULTI_ITEMS[1]!,
          amount_cents: 20000,
          next_amount_cents: 20000,
        },
        {
          ...MULTI_ITEMS[2]!,
          amount_cents: 0,
          next_amount_cents: 0,
        },
      ],
    }

    const sanitized = sanitizeTrackResponse(customAmountPayload)
    assert.ok(sanitized && sanitized.status === 'active')
    assert.equal(getTrackItemAmountCents(sanitized.items[0]!), 30000)
    assert.equal(sanitized.items[0]!.amount_cents, 30000)
    assert.equal(sanitized.items[0]!.next_amount_cents, 30000)
    assert.equal(getTrackItemAmountCents(sanitized.items[1]!), 20000)
    assert.equal(getTrackItemAmountCents(sanitized.items[2]!), 0)
    assert.equal(sanitized.summary.total_amount_cents, 50000)
    assert.equal(sanitized.summary.remaining_amount_cents, 50000)

    // Mismatched amount_cents vs next_amount_cents is rejected fail-closed
    const mismatched = sanitizeTrackResponse({
      ...customAmountPayload,
      items: [
        {
          ...MULTI_ITEMS[0]!,
          amount_cents: 30000,
          next_amount_cents: 10000,
        },
      ],
    })
    assert.equal(mismatched, null)

    // All-$0 summary yields 0 total & remaining
    const allZeroSummary = computeTrackSummary([
      { status: 'pending', amount_cents: 0, next_amount_cents: 0 },
      { status: 'pending', amount_cents: 0, next_amount_cents: 0 },
    ])
    assert.equal(allZeroSummary.total_amount_cents, 0)
    assert.equal(allZeroSummary.remaining_amount_cents, 0)
  })

  it('sanitizes confirm requests, responses, payment URLs, and maps 200/409/410/429 upstream responses', async () => {
    assert.deepEqual(
      sanitizeConfirmRequest({ token: MULTI_TOKEN, mode: 'single', item_ids: ['opi_1'] }),
      { token: MULTI_TOKEN, mode: 'single', item_ids: ['opi_1'] }
    )
    assert.equal(
      sanitizeConfirmRequest({ token: MULTI_TOKEN, mode: 'single', item_ids: ['opi_1', 'opi_2'] }),
      null
    )
    assert.equal(
      sanitizeConfirmRequest({ token: MULTI_TOKEN, mode: 'all', extra: true }),
      null
    )

    assert.equal(sanitizeTrackPaymentUrl('/pay/pc_abcdef123456'), '/pay/pc_abcdef123456')
    assert.equal(sanitizeTrackPaymentUrl('https://evil.example/pay/123'), null)
    assert.equal(sanitizeTrackPaymentUrl('//evil.example/pay/123'), null)
    assert.equal(sanitizeTrackPaymentUrl('/pay/../secret'), null)

    assert.deepEqual(
      sanitizeConfirmResponse({
        status: 'confirmed_unpaid',
        item_ids: ['opi_1'],
        total_amount_cents: 30000,
        payment_url: '/pay/pc_abcdef123456',
      }),
      {
        status: 'confirmed_unpaid',
        item_ids: ['opi_1'],
        total_amount_cents: 30000,
        payment_url: '/pay/pc_abcdef123456',
      }
    )
    assert.equal(
      sanitizeConfirmResponse({
        status: 'confirmed_unpaid',
        item_ids: ['opi_1'],
        total_amount_cents: 30000,
        payment_url: 'https://evil.example/steal',
      }),
      null
    )

    const env = {
      MEDUSA_BACKEND_URL: 'https://api.example.test',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
    }
    const okRes = await confirmOrderProgressTrack(
      { token: MULTI_TOKEN, mode: 'single', item_ids: ['opi_sketch_free'] },
      {
        env,
        fetchImpl: async () =>
          Response.json({
            status: 'confirmed_no_payment',
            item_ids: ['opi_sketch_free'],
            total_amount_cents: 0,
            payment_url: null,
          }),
      }
    )
    assert.equal(okRes.status, 200)

    const pendingRes = await confirmOrderProgressTrack(
      { token: CONFLICT_TOKEN, mode: 'all' },
      {
        env,
        fetchImpl: async () =>
          Response.json({ code: 'PAYMENT_PENDING' }, { status: 409 }),
      }
    )
    assert.deepEqual(pendingRes, { status: 409, body: { code: 'PAYMENT_PENDING' } })

    const expiredRes = await confirmOrderProgressTrack(
      { token: EXPIRED_TOKEN, mode: 'all' },
      {
        env,
        fetchImpl: async () => Response.json({ code: 'EXPIRED' }, { status: 410 }),
      }
    )
    assert.deepEqual(expiredRes, { status: 410, body: { code: 'EXPIRED' } })
  })

  it('handles flow_order_milestone helpers in store-api without confusing with custom_order_id', () => {
    const flowItem = SAMPLE_FLOW_CARD_ITEMS[0]!
    assert.equal(isFlowMilestoneItem(flowItem), true)
    assert.equal(paymentTargetId(flowItem), 'opi_cad_300')
    assert.equal(resolvePaymentCardItemReference(flowItem), 'CD260401002')
    assert.equal(resolvePaymentCardItemTitle(flowItem), 'Custom pendant · 3D Design Fee')
    assert.equal(formatPaymentCardItemKind(flowItem.item_kind), 'Milestone Payment')
    assert.equal(
      isSelfServeDepositReceipt({
        is_self_serve_deposit: true,
        amount_cents: 30000,
        currency_code: 'usd',
        payment_method: 'paypal_ppcp',
        masked_customer_email: 'j***@example.com',
        paid_at: '2026-12-23T00:00:00.000Z',
        items: [
          {
            item_type: 'flow_order_milestone',
            progress_link_item_id: 'opi_cad_300',
            order_id: 'ORD_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            order_no: 'CD260401002',
            focus_stage: 'cad',
            milestone_label: '3D Design Fee',
            title: 'Custom pendant · 3D Design Fee',
            amount_cents: 30000,
          },
        ],
      }),
      false
    )
  })

  it('promotes focus_stage gallery first, formats USD deterministically, and enforces headers/robots/zero-tracking', async () => {
    const ordered = orderGalleriesWithFocus(MULTI_ITEMS[2]!.media_groups, 'casting')
    assert.equal(ordered[0]?.kind, 'casting')
    assert.equal(ordered[0]?.isLatestUpdate, true)
    assert.equal(formatTrackUsd(30000), '$300.00')
    assert.equal(formatTrackUsd(0, { compactZero: true }), '$0')
    assert.equal(formatTrackMilestoneDate('2026-12-05T14:30:00.000Z'), 'Dec 5, 2026')
    assert.equal(selectDistinctHeaderPreview(MULTI_ITEMS[0]!), 'https://img.3654u.top/track/ring-hero.jpg')

    assert.deepEqual(ORDER_TRACK_METADATA.title, { absolute: ORDER_TRACK_TITLE })
    assert.equal(ORDER_TRACK_METADATA.description, ORDER_TRACK_DESCRIPTION)
    const ogImages = ORDER_TRACK_METADATA.openGraph?.images
    assert.ok(Array.isArray(ogImages) && (ogImages[0] as { url: string }).url === DEFAULT_BRAND_OG_IMAGE_URL)

    const headerRules = await nextConfig.headers!()
    for (const source of ['/track/:path*', '/api/track/:path*']) {
      const rule = headerRules.find((r) => r.source === source)
      assert.ok(rule, `next.config.ts must declare ${source} headers`)
      const map = Object.fromEntries(rule.headers.map((h) => [h.key, h.value]))
      assert.equal(map['Referrer-Policy'], 'no-referrer')
      assert.equal(map['Cache-Control'], 'private, no-store, max-age=0')
      assert.equal(map['X-Robots-Tag'], 'noindex, nofollow')
    }

    const robotsConfig = robots()
    const rules = Array.isArray(robotsConfig.rules) ? robotsConfig.rules : [robotsConfig.rules]
    assert.ok(rules.some((r) => Array.isArray(r.disallow) && r.disallow.includes('/track')))

    const samplePath = `/track/${MULTI_TOKEN}`
    assert.equal(isOrderTrackPath(samplePath), true)
    assert.equal(isContactChannelsExcludedRoute(samplePath), true)
    assert.equal(shouldSetSmsSeedForRequest(samplePath, 'GET'), false)
    assert.equal(isSensitivePrivacyRoute(samplePath), true)
    assert.equal(isPrivateTrackingPage(samplePath), true)
    assert.equal(shouldShowFloatingContact(samplePath), true)
    assert.equal(shouldShowMobileBottomTabBar(samplePath), false)

    const trackedEvents: DispatchedWebEvent[] = []
    const spyAdapter: WebTrackingAdapter = {
      name: 'debug_console',
      isEnabled: () => true,
      track: (ev) => {
        trackedEvents.push(ev)
      },
    }
    setTrackingAdaptersForTests([spyAdapter])
    const writtenCookies: string[] = []
    processDocumentNavigation(
      {
        pathname: samplePath,
        search: '?utm_source=sms',
        referrer: 'https://s.365d4u.com/p/Ab12Cd34',
        origin: 'https://www.365d4u.com',
        cookies: {
          readCookieHeader: () => '',
          writeCookie: (val) => writtenCookies.push(val),
          isSecureContext: () => true,
        },
      },
      createDocumentNavigationState()
    )
    assert.equal(trackedEvents.length, 0)
    assert.equal(writtenCookies.length, 0)
    assert.equal(track({ event_name: 'page_view', properties: { page_path: samplePath } }), null)
    resetTrackingDispatcherForTests()
  })

  it('keeps zero backdrop-blur, backdrop-filter, Crisp references, or technical jargon in track sources', () => {
    const files = [
      'src/app/track/[token]/page.tsx',
      'src/app/track/expired/page.tsx',
      'src/app/api/track/confirm/route.ts',
      'src/components/track/OrderTrackView.tsx',
      'src/components/track/OrderTrackExpiredView.tsx',
      'src/lib/order-progress-track.ts',
    ]
    const forbiddenCode = new RegExp(
      [
        'backdrop' + '-(blur|filter)',
        '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',
        '\\bcrisp\\b',
      ].join('|'),
      'i'
    )
    for (const rel of files) {
      const content = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(content, forbiddenCode, `${rel} must not contain forbidden tokens`)
    }
    const uiFiles = [
      'src/components/track/OrderTrackView.tsx',
      'src/components/track/OrderTrackExpiredView.tsx',
      'src/app/track/expired/page.tsx',
      'src/app/track/[token]/page.tsx',
    ]
    const forbiddenJargon = /\b(?:R2|BFF|Cloudflare|Staging|Medusa|PostgreSQL|Token)\b/
    const forbiddenSmsCopy = /\b(?:sms|text message)\b/i
    for (const rel of uiFiles) {
      const content = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(content, forbiddenJargon, `${rel} must not expose technical jargon`)
      assert.doesNotMatch(content, forbiddenSmsCopy, `${rel} must not restrict links to SMS/text message`)
    }
  })

  it('keeps standard shipping details and all public galleries on a mixed notice', () => {
    const items = [STANDARD_ITEM, MULTI_ITEMS[0]!]
    const view = sanitizeTrackResponse({ ...MULTI_ACTIVE_PAYLOAD, items, summary: computeTrackSummary(items) })
    assert.ok(view?.status === 'active')
    const [standard, bespoke] = view.items
    assert.deepEqual(standard.media_groups.map(group => group.kind), [...ORDER_TRACK_GALLERY_KINDS])
    assert.equal(standard.focus_stage, 'sketch')
    assert.deepEqual(standard.timeline, [])
    assert.equal(standard.milestone_label, null)
    assert.equal(standard.current_stage, null)
    assert.equal(standard.tracking_number, 'SF687')
    assert.equal(bespoke.media_groups[0].kind, 'sketch')
  })

  it('supports 5th finished bucket (Finished Piece), real product titles, and platform-neutral expired copy', async () => {
    assert.deepEqual(ORDER_TRACK_GALLERY_KINDS, ['sketch', 'cad', 'wax', 'casting', 'finished'])
    assert.equal(ORDER_TRACK_STAGE_LABELS.sketch, 'Sketch')
    assert.equal(ORDER_TRACK_GALLERY_LABELS.sketch, 'Sketch')
    assert.equal(ORDER_TRACK_GALLERY_LABELS.finished, 'Finished Piece')

    const withFinished = sanitizeTrackResponse({
      status: 'active',
      link_id: 'OPL_FINISHED_TEST_1',
      currency_code: 'usd',
      expires_at: '2027-03-23T00:00:00.000Z',
      summary: {
        total_items: 1,
        pending_count: 0,
        confirmed_unpaid_count: 1,
        confirmed_no_payment_count: 0,
        paid_count: 0,
        total_amount_cents: 0,
        remaining_amount_cents: 0,
      },
      items: [
        {
          ...MULTI_ITEMS[2]!,
          item_id: 'opi_finished_piece',
          product_title: '18K Emerald Cut Halo Ring',
          focus_stage: 'finished',
          amount_cents: 0,
          next_amount_cents: 0,
          status: 'confirmed_unpaid',
          payment_url: null,
          media_groups: [
            {
              kind: 'casting',
              media: [{ type: 'image', url: 'https://img.3654u.top/track/cast-1.jpg' }],
            },
            {
              kind: 'polish',
              media: [{ type: 'image', url: 'https://img.3654u.top/track/polish-hidden.jpg' }],
            },
            {
              kind: 'finished',
              media: [
                { type: 'image', url: 'https://img.3654u.top/track/finished-1.jpg' },
                { type: 'video', url: 'https://img.3654u.top/track/finished-video.mp4' },
              ],
            },
          ],
        },
      ],
    })
    assert.ok(withFinished && withFinished.status === 'active')
    const item = withFinished.items[0]!
    assert.equal(item.product_title, '18K Emerald Cut Halo Ring')
    assert.equal(item.focus_stage, 'finished')
    assert.equal(item.payment_url, null)
    assert.deepEqual(
      item.media_groups.map((g) => g.kind),
      ['casting', 'finished']
    )

    const ordered = orderGalleriesWithFocus(item.media_groups, item.focus_stage)
    assert.equal(ordered[0]?.kind, 'finished')
    assert.equal(ordered[0]?.label, 'Finished Piece')
    assert.equal(ordered[0]?.isLatestUpdate, true)
    assert.equal(ordered[0]?.media.length, 2)

    assert.equal(isPureNotificationTrack([]), false)
    assert.equal(isPureNotificationTrack(MULTI_ITEMS), false)
    assert.equal(
      isPureNotificationTrack(
        MULTI_ITEMS.map((item) => ({ ...item, amount_cents: 0, next_amount_cents: 0 }))
      ),
      true
    )
    // Paid positive-amount link has remaining_amount_cents=0, NOT pure notification
    const paidPositiveItem: OrderProgressTrackItem = {
      ...MULTI_ITEMS[1]!,
      amount_cents: 30000,
      next_amount_cents: 30000,
      status: 'paid',
    }
    assert.equal(isPureNotificationTrack([paidPositiveItem]), false)

    // confirmOrderProgressTrack preserves 403 PROGRESS_PAYMENT_DISABLED verbatim
    const disabledConfirm = await confirmOrderProgressTrack(
      { token: PAYMENT_DISABLED_TOKEN, mode: 'single', item_ids: ['opi_cad_300'] },
      {
        env: {
          MEDUSA_BACKEND_URL: 'http://backend.local',
          MEDUSA_PUBLISHABLE_KEY: 'pk_test',
        },
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'PROGRESS_PAYMENT_DISABLED' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
      }
    )
    assert.deepEqual(disabledConfirm, {
      status: 403,
      body: { code: 'PROGRESS_PAYMENT_DISABLED' },
    })

    const expiredViewSrc = readFileSync(
      join(WEB_ROOT, 'src/components/track/OrderTrackExpiredView.tsx'),
      'utf8'
    )
    assert.ok(
      expiredViewSrc.includes(
        'To protect your privacy, order progress links automatically expire and are no longer valid. Sign in with the email address used on your order to view your complete order history and crafting milestones anytime.'
      )
    )
  })
})

describe('Item 514 Upgrade Stage 2: /track/[token], /api/track/confirm & /pay/[token] Playwright E2E', () => {
  let medusaServer: Server | null = null
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let workspace: string | null = null
  let origin = ''
  let backendOrigin = ''
  let context: BrowserContext | null = null
  let page: Page | null = null
  const resolveCalls: Array<{ token: unknown; publishableKey: string | null; cookie: string | null }> = []
  const confirmCalls: Array<{
    token: unknown
    mode: unknown
    item_ids: unknown
    cookie: string | null
  }> = []

  before(async () => {
    medusaServer = createServer(async (req, res) => {
      const url = req.url || '/'
      const method = req.method || 'GET'
      let raw = ''
      for await (const chunk of req) raw += chunk

      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, x-publishable-api-key')

      if (method === 'OPTIONS') {
        res.writeHead(204).end()
        return
      }

      if (url === '/store/track/resolve' && method === 'POST') {
        const parsed = raw ? (JSON.parse(raw) as { token?: unknown }) : {}
        resolveCalls.push({
          token: parsed.token,
          publishableKey: (req.headers['x-publishable-api-key'] as string | undefined) ?? null,
          cookie: (req.headers['cookie'] as string | undefined) ?? null,
        })
        if (
          parsed.token === MULTI_TOKEN ||
          parsed.token === CONFLICT_TOKEN ||
          parsed.token === PAYMENT_DISABLED_TOKEN ||
          parsed.token === EXPIRE_ON_CONFIRM_TOKEN
        ) {
          res.writeHead(200).end(JSON.stringify(MULTI_ACTIVE_PAYLOAD))
          return
        }
        if (parsed.token === STANDARD_TOKEN) {
          const items = [STANDARD_ITEM]
          res.writeHead(200).end(JSON.stringify({ ...MULTI_ACTIVE_PAYLOAD, items, summary: computeTrackSummary(items) }))
          return
        }
        if (parsed.token === ALL_ZERO_TOKEN) {
          const zeroItems: OrderProgressTrackItem[] = [
            { ...MULTI_ITEMS[0]!, amount_cents: 0, next_amount_cents: 0 },
            {
              ...MULTI_ITEMS[1]!,
              milestone_label: null,
              amount_cents: 0,
              next_amount_cents: 0,
            },
          ]
          res.writeHead(200).end(
            JSON.stringify({
              ...MULTI_ACTIVE_PAYLOAD,
              summary: computeTrackSummary(zeroItems),
              items: zeroItems,
            })
          )
          return
        }
        if (parsed.token === EMPTY_GALLERIES_TOKEN) {
          const emptyItem: OrderProgressTrackItem = {
            ...MULTI_ITEMS[0]!,
            thumbnail_url: null,
            media_groups: [],
          }
          res.writeHead(200).end(
            JSON.stringify({
              ...MULTI_ACTIVE_PAYLOAD,
              summary: computeTrackSummary([emptyItem]),
              items: [emptyItem],
            })
          )
          return
        }
        if (parsed.token === FINISHED_RECONFIRM_TOKEN) {
          const finishedItem: OrderProgressTrackItem = {
            ...MULTI_ITEMS[2]!,
            item_id: 'opi_finished_reconfirm',
            order_no: 'CD26DEC0999',
            product_title: '18K Emerald Cut Halo Ring',
            current_stage: 'ready',
            focus_stage: 'finished',
            milestone_label: null,
            amount_cents: 0,
            next_amount_cents: 0,
            status: 'confirmed_unpaid',
            confirmed_at: '2026-12-20T00:00:00.000Z',
            paid_at: null,
            payment_url: null,
            media_groups: [
              {
                kind: 'casting',
                media: [{ type: 'image', url: 'https://img.3654u.top/track/casting-1.jpg' }],
              },
              {
                kind: 'finished',
                media: [
                  { type: 'image', url: 'https://img.3654u.top/track/finished-ring.webp' },
                  { type: 'video', url: 'https://img.3654u.top/track/finished-ring.mp4' },
                ],
              },
            ],
          }
          res.writeHead(200).end(
            JSON.stringify({
              ...MULTI_ACTIVE_PAYLOAD,
              summary: computeTrackSummary([finishedItem]),
              items: [finishedItem],
            })
          )
          return
        }
        if (parsed.token === HISTORICAL_APPROVED_ZERO_TOKEN) {
          const approvedZeroItems: OrderProgressTrackItem[] = [
            {
              ...MULTI_ITEMS[0]!,
              amount_cents: 0,
              next_amount_cents: 0,
              status: 'confirmed_no_payment',
              confirmed_at: '2026-12-20T00:00:00.000Z',
            },
            {
              ...MULTI_ITEMS[1]!,
              milestone_label: null,
              amount_cents: 0,
              next_amount_cents: 0,
              status: 'confirmed_no_payment',
              confirmed_at: '2026-12-20T00:05:00.000Z',
            },
          ]
          res.writeHead(200).end(
            JSON.stringify({
              ...MULTI_ACTIVE_PAYLOAD,
              summary: computeTrackSummary(approvedZeroItems),
              items: approvedZeroItems,
            })
          )
          return
        }
        if (parsed.token === EXPIRED_TOKEN) {
          res.writeHead(200).end(JSON.stringify({ status: 'expired' }))
          return
        }
        if (parsed.token === NOT_FOUND_TOKEN) {
          res.writeHead(404).end(JSON.stringify({ status: 'not_found' }))
          return
        }
        res.writeHead(400).end(JSON.stringify({ code: 'INVALID_REQUEST' }))
        return
      }

      if (url === '/store/track/confirm' && method === 'POST') {
        const parsed = raw
          ? (JSON.parse(raw) as { token?: unknown; mode?: unknown; item_ids?: unknown })
          : {}
        confirmCalls.push({
          token: parsed.token,
          mode: parsed.mode,
          item_ids: parsed.item_ids,
          cookie: (req.headers['cookie'] as string | undefined) ?? null,
        })

        if (parsed.token === CONFLICT_TOKEN) {
          res.writeHead(409).end(JSON.stringify({ code: 'PAYMENT_PENDING' }))
          return
        }
        if (parsed.token === PAYMENT_DISABLED_TOKEN) {
          res.writeHead(403).end(
            JSON.stringify({
              code: 'PROGRESS_PAYMENT_DISABLED',
              message: 'Progress payment disabled.',
            })
          )
          return
        }
        if (parsed.token === EXPIRE_ON_CONFIRM_TOKEN) {
          res.writeHead(410).end(JSON.stringify({ code: 'EXPIRED' }))
          return
        }
        if (parsed.mode === 'single' && Array.isArray(parsed.item_ids)) {
          const target = parsed.item_ids[0]
          if (target === 'opi_finished_reconfirm') {
            res.writeHead(200).end(
              JSON.stringify({
                status: 'confirmed_no_payment',
                item_ids: ['opi_finished_reconfirm'],
                total_amount_cents: 0,
                payment_url: null,
              })
            )
            return
          }
          if (target === 'opi_sketch_free') {
            res.writeHead(200).end(
              JSON.stringify({
                status: 'confirmed_no_payment',
                item_ids: ['opi_sketch_free'],
                total_amount_cents: 0,
                payment_url: null,
              })
            )
            return
          }
          if (target === 'opi_cad_300') {
            res.writeHead(200).end(
              JSON.stringify({
                status: 'confirmed_unpaid',
                item_ids: ['opi_cad_300'],
                total_amount_cents: 30000,
                payment_url: `/pay/${FLOW_SINGLE_CARD_TOKEN}`,
              })
            )
            return
          }
        }
        if (parsed.mode === 'all') {
          res.writeHead(200).end(
            JSON.stringify({
              status: 'confirmed_unpaid',
              item_ids: ['opi_sketch_free', 'opi_cad_300', 'opi_cast_300'],
              total_amount_cents: 60000,
              payment_url: `/pay/${FLOW_ALL_CARD_TOKEN}`,
            })
          )
          return
        }
        res.writeHead(400).end(JSON.stringify({ code: 'INVALID_REQUEST' }))
        return
      }

      if (url === `/store/payment-cards/${FLOW_SINGLE_CARD_TOKEN}` && method === 'GET') {
        res
          .writeHead(200)
          .end(JSON.stringify(buildFlowCardResponse('PC-FLOW-SINGLE', [SAMPLE_FLOW_CARD_ITEMS[0]!], false)))
        return
      }
      if (url === `/store/payment-cards/${FLOW_ALL_CARD_TOKEN}` && method === 'GET') {
        res
          .writeHead(200)
          .end(JSON.stringify(buildFlowCardResponse('PC-FLOW-ALL', SAMPLE_FLOW_CARD_ITEMS, false)))
        return
      }
      if (url === `/store/payment-cards/${FLOW_PAID_CARD_TOKEN}` && method === 'GET') {
        res
          .writeHead(200)
          .end(JSON.stringify(buildFlowCardResponse('PC-FLOW-PAID', SAMPLE_FLOW_CARD_ITEMS, true)))
        return
      }

      res.writeHead(404).end('{}')
    })

    const backend = `http://${HOST}:${await listen(medusaServer)}`
    backendOrigin = backend
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      APP_ORIGIN: 'https://www.365d4u.com',
      NEXT_PUBLIC_SITE_URL: 'https://www.365d4u.com',
      MEDUSA_BACKEND_URL: backend,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item514_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item514_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM514_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item514-'))
      cwd = join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(resolve(WEB_ROOT, '../../packages'), join(workspace, 'packages'), 'dir')
      for (const file of ['src', 'public', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json']) {
        await cp(join(WEB_ROOT, file), join(cwd, file), { recursive: true })
      }
      const build = spawn(process.execPath, [cli, 'build'], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      for (const s of [build.stdout, build.stderr]) s.on('data', (c) => { out += c })
      assert.equal((await once(build, 'close'))[0], 0, out.slice(-4000))
    }

    const probe = createServer()
    const port = await listen(probe)
    origin = `http://${HOST}:${port}`
    await new Promise<void>((r) => probe.close(() => r()))

    nextProc = spawn(process.execPath, [cli, 'start', '-H', HOST, '-p', String(port)], { cwd, env })
    await new Promise<void>((resolveReady, rejectReady) => {
      let out = ''
      const timer = setTimeout(() => rejectReady(new Error(out)), 20000)
      nextProc!.once('exit', () => { clearTimeout(timer); rejectReady(new Error(out)) })
      nextProc!.stderr!.on('data', (d) => { out += d })
      nextProc!.stdout!.on('data', (d) => {
        out += d
        if (out.includes('Ready in')) {
          clearTimeout(timer)
          resolveReady()
        }
      })
    })
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc?.pid && nextProc.exitCode == null) {
      const done = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      await done
    }
    medusaServer?.closeAllConnections()
    medusaServer?.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  beforeEach(async () => {
    resolveCalls.length = 0
    confirmCalls.length = 0
    context = await browser!.newContext({
      baseURL: origin,
      hasTouch: true,
      reducedMotion: 'reduce',
      viewport: { width: 390, height: 844 },
    })
    page = await context.newPage()
    page.setDefaultTimeout(7000)
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.hostname === 'img.3654u.top') {
        if (url.pathname.endsWith('.mp4')) {
          return route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(0) })
        }
        return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
      }
      if (url.origin !== origin && url.origin !== backendOrigin) return route.abort()
      return route.continue()
    })
  })

  afterEach(async () => {
    await context?.close()
    context = null
    page = null
  })

  it('uses the same five published images for the stage count, hero and lightbox', async () => {
    await page!.goto(`/track/${MULTI_TOKEN}`, { waitUntil: 'networkidle' })
    const gallery = page!.getByTestId('track-gallery-focus')
    assert.match(await gallery.getByTestId('track-gallery-toggle-sketch').innerText(), /5 items/)
    assert.equal(await gallery.getByTestId('studio-stage-counter').innerText(), '1 / 5')
    const hero = gallery.getByTestId('studio-stage-hero-image')
    assert.equal(await hero.getAttribute('src'), 'https://img.3654u.top/track/sketch-1-1.jpg')
    await gallery.getByTestId('studio-stage-thumb-4').click()
    assert.equal(await hero.getAttribute('src'), 'https://img.3654u.top/track/sketch-1-5.jpg')
    await gallery.getByTestId('studio-stage-hero-trigger').click()
    assert.equal(await page!.getByTestId('studio-lightbox-counter').innerText(), '5 / 5')
    assert.doesNotMatch(await page!.getByRole('dialog').innerText(), /\bv\d+\b/i)
  })

  it('shows standard stage photos, video, shipping and contact without studio milestones', async () => {
    await page!.goto(`/track/${STANDARD_TOKEN}`, { waitUntil: 'networkidle' })
    const text = await page!.locator('body').innerText()
    for (const label of ['Gold Band', '#687', 'Shipped', 'SF Express', 'SF687', 'Studio Previews', 'Sketch', '3D Design', 'Wax Mold', 'Finished Piece', 'Message Us']) {
      assert.ok(text.includes(label), label)
    }
    assert.doesNotMatch(text, /Deposit|Crafting Milestones/)
    assert.equal(await page!.getByTestId('track-progress-stepper').count(), 0)
    assert.equal(await page!.getByTestId('track-gallery-focus').getAttribute('data-gallery-kind'), 'sketch')
    await page!.getByTestId('track-gallery-toggle-finished').click()
    const gallery = page!.getByTestId('track-gallery-body-finished')
    const heroImg = gallery.getByTestId('studio-stage-hero-image')
    assert.equal(await heroImg.evaluate(img => getComputedStyle(img).objectFit), 'contain')
    assert.equal(await heroImg.getAttribute('src'), 'https://img.3654u.top/track/band.jpg')
    // Switch to 2nd item (video) via thumbnail strip and open fullscreen video lightbox
    await gallery.getByTestId('studio-stage-thumb-1').click()
    assert.equal(await gallery.getByTestId('studio-stage-counter').innerText(), '2 / 2')
    await gallery.getByTestId('studio-stage-hero-trigger').click()
    assert.equal(await page!.getByRole('dialog').locator('video[controls]').count(), 1)
    await page!.getByRole('dialog').getByRole('button', { name: 'Close preview' }).click()
    await page!.getByRole('dialog').waitFor({ state: 'hidden' })
  })

  it('renders multi-order tab-paginated track page with collapsed history galleries, vertical stacked actions, site-wide FloatingContactWidget (0 token leak), 0 cookies, 0 PII, 0 backdrop-filter, and 0 overflow on 390x844 & 1280x800', async () => {
    const response = await page!.goto(`/track/${MULTI_TOKEN}`, { waitUntil: 'networkidle' })
    assert.ok(response)
    assert.equal(response.status(), 200)

    const headers = await response.allHeaders()
    assert.equal(headers['referrer-policy'], 'no-referrer')
    assert.equal(headers['cache-control'], 'private, no-store, max-age=0')
    assert.equal(headers['x-robots-tag'], 'noindex, nofollow')
    assert.equal(headers['set-cookie'], undefined)
    assert.deepEqual(await context!.cookies(), [])

    // Compact multi-piece summary bar & mobile sticky bottom bar
    const summaryText = await page!.getByTestId('track-multi-summary').innerText()
    assert.ok(summaryText.includes('3 pieces'))
    assert.ok(summaryText.includes('$600.00 due'))
    assert.equal(
      await page!.getByTestId('track-approve-all-btn').innerText(),
      'Approve All & Pay $600.00'
    )
    const mobileSummary = page!.getByTestId('track-mobile-summary-bar')
    await mobileSummary.waitFor({ state: 'visible' })
    assert.equal(await mobileSummary.evaluate((el) => getComputedStyle(el).position), 'sticky')
    assert.ok(await mobileSummary.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))

    // Tablist renders all 3 tabs; default renders ONLY piece 1 (never stacks piece 2/3)
    const tablist = page!.getByTestId('track-piece-tablist')
    await tablist.waitFor({ state: 'visible' })
    assert.equal(await tablist.getAttribute('role'), 'tablist')
    assert.equal(
      await page!.getByTestId('track-piece-tab-opi_sketch_free').getAttribute('aria-selected'),
      'true'
    )
    assert.equal(await page!.getByTestId('track-tab-badge-opi_sketch_free').innerText(), '$0')
    assert.equal(await page!.getByTestId('track-tab-badge-opi_cad_300').innerText(), '$300')
    assert.equal(await page!.getByTestId('track-tab-badge-opi_cast_300').innerText(), '$300')

    await page!.getByTestId('track-item-card-opi_sketch_free').waitFor({ state: 'visible' })
    assert.equal(await page!.getByTestId('track-item-card-opi_cad_300').count(), 0)
    assert.equal(await page!.getByTestId('track-item-card-opi_cast_300').count(), 0)
    assert.equal(await page!.getByTestId('track-piece-counter').innerText(), '1 / 3')
    assert.equal(await page!.getByTestId('track-prev-piece-btn').isDisabled(), true)
    assert.equal(await page!.getByTestId('track-next-piece-btn').isDisabled(), false)
    assert.ok(
      (await page!.getByTestId('track-item-milestone-opi_sketch_free').innerText()).includes(
        'Design Confirmation · $0'
      )
    )
    assert.ok(
      (await page!.getByTestId('track-item-no-payment-hint-opi_sketch_free').innerText()).includes(
        'No payment required'
      )
    )

    // Verify action buttons are stacked vertically on mobile (390x844)
    const mobileActionBox = await page!.getByTestId('track-item-action-opi_sketch_free').boundingBox()
    const mobileContactBox = await page!.getByTestId('track-item-contact-opi_sketch_free').boundingBox()
    assert.ok(mobileActionBox && mobileContactBox)
    assert.ok(
      mobileContactBox.y >= mobileActionBox.y + mobileActionBox.height - 1,
      'mobile buttons must be stacked vertically'
    )
    assert.ok(
      Math.abs(mobileContactBox.width - mobileActionBox.width) <= 2,
      'mobile primary and secondary buttons must share full width'
    )

    // Switch to Tab 2 -> renders ONLY piece 2
    await page!.getByTestId('track-piece-tab-opi_cad_300').click()
    const cadCard = page!.getByTestId('track-item-card-opi_cad_300')
    await cadCard.waitFor({ state: 'visible' })
    assert.equal(await page!.getByTestId('track-item-card-opi_sketch_free').count(), 0)
    assert.equal(await page!.getByTestId('track-item-card-opi_cast_300').count(), 0)
    assert.equal(
      await page!.getByTestId('track-piece-tab-opi_cad_300').getAttribute('aria-selected'),
      'true'
    )
    assert.equal(await page!.getByTestId('track-piece-counter').innerText(), '2 / 3')
    assert.ok(
      (await page!.getByTestId('track-item-milestone-opi_cad_300').innerText()).includes(
        '3D Design Fee · $300.00'
      )
    )

    // Studio Previews default: ONLY Latest Update ('cad') expanded; earlier stage ('sketch') collapsed
    assert.equal(
      await cadCard.getByTestId('track-gallery-focus').getAttribute('data-expanded'),
      'true'
    )
    await cadCard.getByTestId('track-gallery-body-cad').waitFor({ state: 'visible' })
    assert.equal(
      await cadCard.getByTestId('track-gallery-sketch').getAttribute('data-expanded'),
      'false'
    )
    assert.equal(await cadCard.getByTestId('track-gallery-body-sketch').count(), 0)

    // Image zoom dialog on default-expanded Latest Update ('cad'): verify high-res hero, thumbnail switch, 200% zoom, and Original link
    const cadGalleryBody = cadCard.getByTestId('track-gallery-body-cad')
    assert.equal(
      await cadGalleryBody.getByTestId('studio-stage-hero-image').getAttribute('src'),
      'https://img.3654u.top/track/cad-full.webp'
    )
    assert.equal(await cadGalleryBody.getByTestId('studio-stage-counter').innerText(), '1 / 2')
    const heroBox = await cadGalleryBody.getByTestId('studio-stage-hero-trigger').boundingBox()
    assert.ok(heroBox && heroBox.width >= 260 && heroBox.height >= 320, 'hero stage must be large and legible on mobile')
    await cadGalleryBody.getByTestId('studio-stage-thumb-1').click()
    assert.equal(
      await cadGalleryBody.getByTestId('studio-stage-hero-image').getAttribute('src'),
      'https://img.3654u.top/track/cad-crop.webp'
    )
    assert.equal(await cadGalleryBody.getByTestId('studio-stage-counter').innerText(), '2 / 2')
    await cadGalleryBody.getByTestId('studio-stage-prev').click()
    assert.equal(await cadGalleryBody.getByTestId('studio-stage-counter').innerText(), '1 / 2')

    await cadCard.getByRole('button', { name: 'Open 3D Design · 1' }).click()
    const imgDialog = page!.getByRole('dialog')
    await imgDialog.waitFor({ state: 'visible' })
    assert.equal(
      await imgDialog.locator('img').getAttribute('src'),
      'https://img.3654u.top/track/cad-full.webp'
    )
    assert.equal(await imgDialog.getAttribute('data-zoom'), '1')
    assert.equal(
      await imgDialog.getByTestId('studio-lightbox-original-link').getAttribute('href'),
      'https://img.3654u.top/track/cad-full.webp'
    )
    assert.equal(
      await imgDialog.getByTestId('studio-lightbox-original-link').getAttribute('target'),
      '_blank'
    )
    // Zoom toggle 100% -> 200% -> 300% -> 100%
    await imgDialog.getByTestId('studio-lightbox-zoom-toggle').click()
    assert.equal(await imgDialog.getAttribute('data-zoom'), '2')
    assert.equal(await imgDialog.getByTestId('studio-lightbox-zoom-toggle').innerText(), '200%')
    await imgDialog.getByTestId('studio-lightbox-zoom-in').click()
    assert.equal(await imgDialog.getAttribute('data-zoom'), '3')
    await imgDialog.getByTestId('studio-lightbox-zoom-toggle').click()
    assert.equal(await imgDialog.getAttribute('data-zoom'), '1')
    // Lightbox Next switches to item 2 and updates Original link
    await imgDialog.getByTestId('studio-lightbox-next').click()
    assert.equal(
      await imgDialog.locator('img').getAttribute('src'),
      'https://img.3654u.top/track/cad-crop.webp'
    )
    assert.equal(
      await imgDialog.getByTestId('studio-lightbox-original-link').getAttribute('href'),
      'https://img.3654u.top/track/cad-crop.webp'
    )
    await imgDialog.getByRole('button', { name: 'Close preview' }).click()
    await imgDialog.waitFor({ state: 'hidden' })

    // Expanding collapsed historical stage ('sketch') reveals its media and supports image zoom
    await cadCard.getByTestId('track-gallery-toggle-sketch').click()
    assert.equal(
      await cadCard.getByTestId('track-gallery-sketch').getAttribute('data-expanded'),
      'true'
    )
    await cadCard.getByTestId('track-gallery-body-sketch').waitFor({ state: 'visible' })
    await cadCard.getByRole('button', { name: 'Open Sketch · 1' }).click()
    await imgDialog.waitFor({ state: 'visible' })
    assert.equal(
      await imgDialog.locator('img').getAttribute('src'),
      'https://img.3654u.top/track/sketch-2.jpg'
    )
    await imgDialog.getByRole('button', { name: 'Close preview' }).click()
    await imgDialog.waitFor({ state: 'hidden' })

    // Contact Us opens site-wide FloatingContactWidget panel (0 token leak, 0 Crisp)
    await page!.getByTestId('track-item-contact-opi_cad_300').click()
    const floatingWidget = page!.getByTestId('floating-contact-widget')
    await floatingWidget.waitFor({ state: 'visible' })
    assert.equal(await floatingWidget.getAttribute('data-open'), 'true')
    const contactPanel = page!.getByTestId('floating-contact-panel')
    await contactPanel.waitFor({ state: 'visible' })
    assert.ok(
      (await contactPanel.getByTestId('floating-contact-reference-order').innerText()).includes(
        'CD260401002'
      )
    )
    await contactPanel.getByTestId('floating-contact-copy-order').waitFor({ state: 'visible' })
    assert.equal(await contactPanel.getByTestId('floating-contact-channel-live-chat').count(), 0)
    const contactAudit = await contactPanel.evaluate((el, tok) => {
      const links = Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href') || '')
      return {
        linkCount: links.length,
        hasTokenInHref: links.some((href) => href.includes(tok)),
        hasTokenInHtml: el.innerHTML.includes(tok),
        hasContactFallback: links.includes('/contact'),
      }
    }, MULTI_TOKEN)
    assert.ok(contactAudit.linkCount >= 2, 'must expose direct contact channels and /contact')
    assert.equal(contactAudit.hasTokenInHref, false, 'must never leak token into external links')
    assert.equal(contactAudit.hasTokenInHtml, false, 'must never leak token into widget DOM')
    assert.equal(contactAudit.hasContactFallback, true)
    await page!.keyboard.press('Escape')
    await contactPanel.waitFor({ state: 'hidden' })

    // Next Piece button -> switches cleanly to piece 3; defaults ONLY 'casting' expanded, 'wax' collapsed
    await page!.getByTestId('track-next-piece-btn').click()
    const castCard = page!.getByTestId('track-item-card-opi_cast_300')
    await castCard.waitFor({ state: 'visible' })
    assert.equal(await page!.getByTestId('track-item-card-opi_cad_300').count(), 0)
    assert.equal(await page!.getByTestId('track-piece-counter').innerText(), '3 / 3')
    assert.equal(await page!.getByTestId('track-next-piece-btn').isDisabled(), true)
    assert.equal(
      await castCard.getByTestId('track-gallery-focus').getAttribute('data-expanded'),
      'true'
    )
    assert.equal(
      await castCard.getByTestId('track-gallery-wax').getAttribute('data-expanded'),
      'false'
    )
    assert.equal(await castCard.getByTestId('track-gallery-body-wax').count(), 0)

    await castCard.getByRole('button', { name: 'Open Silver Mold & Casting · 1' }).click()
    await imgDialog.waitFor({ state: 'visible' })
    const videoProps = await imgDialog.locator('video').evaluate((el) => ({
      src: el.getAttribute('src'),
      controls: el.hasAttribute('controls'),
      playsInline: el.hasAttribute('playsinline'),
      preload: el.getAttribute('preload'),
    }))
    assert.deepEqual(videoProps, {
      src: 'https://img.3654u.top/track/casting-1.mp4',
      controls: true,
      playsInline: true,
      preload: 'none',
    })
    await imgDialog.getByRole('button', { name: 'Close preview' }).click()
    await imgDialog.waitFor({ state: 'hidden' })

    // Previous Piece button returns to piece 2
    await page!.getByTestId('track-prev-piece-btn').click()
    await page!.getByTestId('track-item-card-opi_cad_300').waitFor({ state: 'visible' })
    assert.equal(await page!.getByTestId('track-piece-counter').innerText(), '2 / 3')

    // Zero backdrop-filter & zero overflow on 390x844
    const mobileAudit = await page!.evaluate(() => {
      const all = Array.from(
        document.querySelectorAll('main, main *, [data-testid="floating-contact-widget"], [data-testid="floating-contact-widget"] *')
      )
      const hasBlur = all.some((el) => {
        const s = getComputedStyle(el)
        const bf = s.backdropFilter || 'none'
        const wbf =
          (s as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter ||
          'none'
        return bf !== 'none' || wbf !== 'none'
      })
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasBlur,
      }
    })
    assert.equal(mobileAudit.overflowX, false, 'mobile 390x844 must have zero overflow')
    assert.equal(mobileAudit.hasBlur, false, 'mobile 390x844 must have zero backdrop-filter')

    // Desktop 1280x800: verify stacked buttons & zero horizontal overflow
    await page!.setViewportSize({ width: 1280, height: 800 })
    const desktopActionBox = await page!.getByTestId('track-item-action-opi_cad_300').boundingBox()
    const desktopContactBox = await page!.getByTestId('track-item-contact-opi_cad_300').boundingBox()
    assert.ok(desktopActionBox && desktopContactBox)
    assert.ok(
      desktopContactBox.y >= desktopActionBox.y + desktopActionBox.height - 1,
      'desktop 1280x800 buttons must be stacked vertically'
    )
    assert.ok(
      Math.abs(desktopContactBox.width - desktopActionBox.width) <= 2,
      'desktop 1280x800 primary and secondary buttons must share full width'
    )
    const desktopOverflow = await page!.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    )
    assert.equal(desktopOverflow, false, 'desktop 1280x800 must have zero overflow')
    assert.deepEqual(await context!.cookies(), [])
  })

  it('approves $0 item in-place with live Tab badge & summary sync, redirects positive single item to /pay, and approves all to combined /pay with flow_order_milestone rendering', async () => {
    await page!.setViewportSize({ width: 1280, height: 800 })
    await page!.goto(`/track/${MULTI_TOKEN}`, { waitUntil: 'networkidle' })

    // 1. $0 single-item approval in place (on default Tab 1)
    const confirmResponsePromise = page!.waitForResponse(
      (res) => res.url().endsWith('/api/track/confirm') && res.request().method() === 'POST'
    )
    await page!.getByTestId('track-item-action-opi_sketch_free').click()
    const confirmRes = await confirmResponsePromise
    assert.equal(confirmRes.status(), 200)
    const confirmHeaders = await confirmRes.allHeaders()
    assert.equal(confirmHeaders['referrer-policy'], 'no-referrer')
    assert.ok((confirmHeaders['cache-control'] || '').includes('no-store'))
    assert.equal(confirmHeaders['set-cookie'], undefined)

    await page!.getByTestId('track-item-status-opi_sketch_free').waitFor({ state: 'visible' })
    assert.ok(
      (await page!.getByTestId('track-item-status-opi_sketch_free').innerText()).includes(
        'Approved ✓'
      )
    )
    assert.equal(new URL(page!.url()).pathname, `/track/${MULTI_TOKEN}`)
    assert.equal(
      await page!.getByTestId('track-tab-badge-opi_sketch_free').innerText(),
      'Approved ✓'
    )
    assert.ok(
      (await page!.getByTestId('track-summary-meta').innerText()).includes('2 awaiting action')
    )
    assert.deepEqual(await context!.cookies(), [])

    // 2. Switch to Tab 2 -> positive single-item approval -> redirects to /pay/[card_token] rendering flow_order_milestone
    await page!.getByTestId('track-piece-tab-opi_cad_300').click()
    await page!.getByTestId('track-item-card-opi_cad_300').waitFor({ state: 'visible' })
    await Promise.all([
      page!.waitForURL(`**/pay/${FLOW_SINGLE_CARD_TOKEN}`),
      page!.getByTestId('track-item-action-opi_cad_300').click(),
    ])
    const singleFlowRow = page!.getByTestId('card-item-opi_cad_300')
    await singleFlowRow.waitFor({ state: 'visible' })
    assert.equal(await singleFlowRow.getAttribute('data-item-type'), 'flow_order_milestone')
    const singleRowText = await singleFlowRow.innerText()
    assert.ok(singleRowText.includes('CD260401002'))
    assert.ok(singleRowText.includes('3D Design Fee'))
    assert.ok(singleRowText.includes('Locked'))
    assert.ok(singleRowText.includes('$300.00'))

    // 3. Multi-order Approve All & Pay -> redirects to combined /pay/[card_token] with 2 locked flow milestones
    await page!.goto(`/track/${MULTI_TOKEN}`, { waitUntil: 'networkidle' })
    await Promise.all([
      page!.waitForURL(`**/pay/${FLOW_ALL_CARD_TOKEN}`),
      page!.getByTestId('track-approve-all-btn').click(),
    ])
    const row1 = page!.getByTestId('card-item-opi_cad_300')
    const row2 = page!.getByTestId('card-item-opi_cast_300')
    await row1.waitFor({ state: 'visible' })
    await row2.waitFor({ state: 'visible' })
    assert.equal(await row1.locator('input[type="checkbox"]').isDisabled(), true)
    assert.equal(await row2.locator('input[type="checkbox"]').isDisabled(), true)
    assert.ok((await row2.innerText()).includes('Final Balance'))
    assert.ok((await row2.innerText()).includes('CD260401003'))

    // 4. Paid flow_order_milestone receipt rendering on /pay/[token]
    await page!.goto(`/pay/${FLOW_PAID_CARD_TOKEN}`, { waitUntil: 'domcontentloaded' })
    await page!.getByTestId('card-paid-receipt').waitFor({ state: 'visible' })
    const paidReceiptText = await page!.getByTestId('card-paid-receipt').innerText()
    assert.ok(paidReceiptText.includes('$600.00'))
    assert.ok(paidReceiptText.includes('CD260401002'))
    assert.ok(paidReceiptText.includes('3D Design Fee'))
    assert.ok(paidReceiptText.includes('CD260401003'))
    assert.ok(paidReceiptText.includes('Final Balance'))
  })

  it('shows 409 PAYMENT_PENDING alert with Refresh button and redirects to /track/expired on 410', async () => {
    await page!.goto(`/track/${CONFLICT_TOKEN}`, { waitUntil: 'networkidle' })
    await page!.getByTestId('track-piece-tab-opi_cad_300').click()
    await page!.getByTestId('track-item-action-opi_cad_300').click()
    const pendingBanner = page!.getByTestId('track-payment-pending-banner')
    await pendingBanner.waitFor({ state: 'visible' })
    assert.ok((await pendingBanner.innerText()).includes('in progress'))
    await page!.getByTestId('track-refresh-status-btn').waitFor({ state: 'visible' })

    // 403 PROGRESS_PAYMENT_DISABLED on historical positive-amount link shows calm consultant banner
    // without pretending item is paid/approved or exposing internal jargon
    await page!.goto(`/track/${PAYMENT_DISABLED_TOKEN}`, { waitUntil: 'networkidle' })
    await page!.getByTestId('track-piece-tab-opi_cad_300').click()
    await page!.getByTestId('track-item-action-opi_cad_300').click()
    const disabledBanner = page!.getByTestId('track-payment-disabled-banner')
    await disabledBanner.waitFor({ state: 'visible' })
    const disabledText = await disabledBanner.innerText()
    assert.ok(disabledText.toLowerCase().includes('consultant'))
    assert.doesNotMatch(disabledText, /\b(?:Flow|BFF|R2|PROGRESS_PAYMENT_DISABLED)\b/i)
    assert.equal(new URL(page!.url()).pathname, `/track/${PAYMENT_DISABLED_TOKEN}`)
    assert.equal(await page!.getByTestId('track-item-status-opi_cad_300').count(), 0)
    await page!.getByTestId('track-item-action-opi_cad_300').waitFor({ state: 'visible' })
    await page!.getByTestId('track-payment-disabled-contact-btn').click()
    const disabledContactPanel = page!.getByTestId('floating-contact-panel')
    await disabledContactPanel.waitFor({ state: 'visible' })
    assert.equal(
      await disabledContactPanel.evaluate((el, tok) => el.innerHTML.includes(tok), PAYMENT_DISABLED_TOKEN),
      false
    )
    await page!.keyboard.press('Escape')
    await disabledContactPanel.waitFor({ state: 'hidden' })

    await page!.goto(`/track/${EXPIRE_ON_CONFIRM_TOKEN}`, { waitUntil: 'networkidle' })
    await Promise.all([
      page!.waitForURL('**/track/expired'),
      page!.getByTestId('track-approve-all-btn').click(),
    ])
    await page!.getByTestId('track-expired-view').waitFor({ state: 'visible' })
  })

  it('omits multi-piece tabs on single-piece links, shows gentle empty gallery copy, and renders friendly expired views', async () => {
    const emptyRes = await page!.goto(`/track/${EMPTY_GALLERIES_TOKEN}`, {
      waitUntil: 'networkidle',
    })
    assert.equal(emptyRes?.status(), 200)
    assert.equal(await page!.getByTestId('track-multi-summary').count(), 0)
    assert.equal(await page!.getByTestId('track-piece-tablist').count(), 0)
    assert.equal(await page!.getByTestId('track-piece-pager').count(), 0)
    assert.equal(await page!.getByTestId('track-mobile-summary-bar').count(), 0)
    assert.equal(
      (await page!.getByTestId('track-galleries-empty').innerText()).trim(),
      'Studio previews will appear here as each crafting stage completes.'
    )
    assert.equal(await page!.getByTestId('track-item-action-opi_sketch_free').count(), 0)
    assert.equal(
      (await page!.getByTestId('track-item-contact-opi_sketch_free').innerText()).trim(),
      'Message Us'
    )

    // All-$0 multi-order link (pure notification mode): hides all $0/$0.00 amounts,
    // removes self-serve Approve Design / Approve All buttons & mobile bottom bar,
    // and elevates unified solid-black Contact Us primary CTA
    const zeroRes = await page!.goto(`/track/${ALL_ZERO_TOKEN}`, { waitUntil: 'networkidle' })
    assert.equal(zeroRes?.status(), 200)
    const zeroMainText = await page!.getByTestId('track-order-view').innerText()
    assert.doesNotMatch(zeroMainText, /\$0(?:\.00)?/)
    assert.equal(zeroMainText.toLowerCase().includes('no payment'), false)
    assert.doesNotMatch(
      zeroMainText,
      /Approve Design|Approve All|Pending approval|awaiting approval|Tap Approve|Request Revisions/i
    )
    assert.equal(zeroMainText.includes('Ready to Confirm'), false)
    assert.ok(
      (await page!.getByTestId('track-summary-meta').innerText()).includes(
        '2 pieces · Ready to review'
      )
    )
    assert.equal(await page!.getByTestId('track-tab-badge-opi_sketch_free').count(), 0)
    assert.equal(await page!.getByTestId('track-tab-badge-opi_cad_300').count(), 0)
    const zeroMilestoneText = await page!
      .getByTestId('track-item-milestone-opi_sketch_free')
      .innerText()
    assert.equal(zeroMilestoneText.includes('·'), false)
    assert.ok(zeroMilestoneText.includes('Sketch Update'))
    assert.equal(zeroMilestoneText.includes('2D Design'), false)
    assert.ok(zeroMilestoneText.includes('Ready to Review'))
    assert.equal(await page!.getByTestId('track-item-no-payment-hint-opi_sketch_free').count(), 0)
    assert.equal(await page!.getByTestId('track-mobile-summary-bar').count(), 0)
    assert.equal(await page!.getByTestId('track-mobile-approve-all-btn').count(), 0)
    assert.equal(await page!.getByTestId('track-approve-all-btn').count(), 0)
    assert.equal(await page!.getByTestId('track-item-action-opi_sketch_free').count(), 0)
    assert.equal(
      await page!.getByTestId('track-item-actions-opi_sketch_free').locator('button').count(),
      1
    )
    assert.equal(
      (await page!.getByTestId('track-item-contact-hint-opi_sketch_free').innerText()).trim(),
      'Ready to confirm or request changes? Contact our team anytime.'
    )

    const zeroContactBtn = page!.getByTestId('track-item-contact-opi_sketch_free')
    assert.equal((await zeroContactBtn.innerText()).trim(), 'Message Us')
    const zeroContactColors = await zeroContactBtn.evaluate((el) => {
      const s = getComputedStyle(el)
      return { bg: s.backgroundColor, color: s.color }
    })
    assert.equal(zeroContactColors.bg, 'rgb(11, 11, 11)')
    assert.equal(zeroContactColors.color, 'rgb(255, 255, 255)')

    // Clicking unified Contact Us opens site-wide contact channels (0 Crisp, 0 token leak, 0 confirm API calls)
    await zeroContactBtn.click()
    const zeroContactPanel = page!.getByTestId('floating-contact-panel')
    await zeroContactPanel.waitFor({ state: 'visible' })
    assert.ok(
      (await zeroContactPanel.getByTestId('floating-contact-reference-order').innerText()).includes(
        'CD26DEC0001'
      )
    )
    assert.equal(await zeroContactPanel.getByTestId('floating-contact-channel-live-chat').count(), 0)
    const zeroContactAudit = await zeroContactPanel.evaluate((el, tok) => {
      const links = Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href') || '')
      return {
        linkCount: links.length,
        hasTokenInHtml: el.innerHTML.includes(tok),
        hasContactFallback: links.includes('/contact'),
      }
    }, ALL_ZERO_TOKEN)
    assert.ok(zeroContactAudit.linkCount >= 2)
    assert.equal(zeroContactAudit.hasTokenInHtml, false)
    assert.equal(zeroContactAudit.hasContactFallback, true)
    assert.equal(confirmCalls.length, 0)
    await page!.keyboard.press('Escape')
    await zeroContactPanel.waitFor({ state: 'hidden' })

    // Verify desktop viewport also has no Approve buttons, no overflow, and single Contact Us primary CTA
    await page!.setViewportSize({ width: 1280, height: 800 })
    assert.equal(await page!.getByTestId('track-approve-all-btn').count(), 0)
    assert.equal(await page!.getByTestId('track-item-action-opi_sketch_free').count(), 0)
    assert.equal(
      await page!.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false
    )
    await page!.setViewportSize({ width: 390, height: 844 })

    // Historical already-confirmed $0 link preserves read-only Approved state with Contact Us CTA
    const histApprovedRes = await page!.goto(`/track/${HISTORICAL_APPROVED_ZERO_TOKEN}`, {
      waitUntil: 'networkidle',
    })
    assert.equal(histApprovedRes?.status(), 200)
    assert.ok(
      (await page!.getByTestId('track-all-complete-badge').innerText()).includes(
        'All Designs Approved'
      )
    )
    assert.equal(
      await page!.getByTestId('track-tab-badge-opi_sketch_free').innerText(),
      'Approved ✓'
    )
    assert.ok(
      (await page!.getByTestId('track-item-status-opi_sketch_free').innerText()).includes(
        'Approved ✓'
      )
    )
    assert.equal(await page!.getByTestId('track-approve-all-btn').count(), 0)
    assert.equal(await page!.getByTestId('track-item-action-opi_sketch_free').count(), 0)
    assert.equal(
      (await page!.getByTestId('track-item-contact-opi_sketch_free').innerText()).trim(),
      'Message Us'
    )

    for (const tc of [
      { path: `/track/${EXPIRED_TOKEN}`, expectBackendCall: true },
      { path: `/track/${NOT_FOUND_TOKEN}`, expectBackendCall: true },
      { path: `/track/${INVALID_TOKEN}`, expectBackendCall: false },
      { path: '/track/expired', expectBackendCall: false },
    ]) {
      resolveCalls.length = 0
      const response = await page!.goto(tc.path, { waitUntil: 'networkidle' })
      assert.equal(response?.status(), 200)
      assert.equal(resolveCalls.length, tc.expectBackendCall ? 1 : 0)
      const cta = page!.getByTestId('track-expired-signin-cta')
      assert.equal(await cta.getAttribute('href'), ORDER_TRACK_SIGN_IN_HREF)
      const expiredText = await page!.getByTestId('track-expired-view').innerText()
      assert.ok(
        expiredText.includes(
          'To protect your privacy, order progress links automatically expire and are no longer valid. Sign in with the email address used on your order to view your complete order history and crafting milestones anytime.'
        )
      )
      assert.doesNotMatch(expiredText, /\b(?:sms|text message)\b/i)
    }

    // 5th bucket 'finished' (Finished Piece) + real product title in pure notification mode:
    // shows neutral Finished Piece Update / Ready to Review and unified Contact Us CTA (no Approve Design)
    const finishedRes = await page!.goto(`/track/${FINISHED_RECONFIRM_TOKEN}`, {
      waitUntil: 'networkidle',
    })
    assert.equal(finishedRes?.status(), 200)
    assert.ok((await page!.getByTestId('track-order-header').innerText()).includes('18K Emerald Cut Halo Ring'))
    const finishedMilestoneText = await page!
      .getByTestId('track-item-milestone-opi_finished_reconfirm')
      .innerText()
    assert.ok(finishedMilestoneText.includes('Finished Piece Update'))
    assert.ok(finishedMilestoneText.includes('Ready to Review'))
    assert.equal(finishedMilestoneText.includes('Ready to Confirm'), false)
    const focusGallery = page!.getByTestId('track-gallery-focus')
    assert.equal(await focusGallery.getAttribute('data-gallery-kind'), 'finished')
    assert.equal(await focusGallery.getAttribute('data-expanded'), 'true')
    assert.ok((await focusGallery.innerText()).includes('Finished Piece'))
    assert.equal(await page!.getByTestId('track-item-action-opi_finished_reconfirm').count(), 0)
    const finishedContactBtn = page!.getByTestId('track-item-contact-opi_finished_reconfirm')
    assert.equal((await finishedContactBtn.innerText()).trim(), 'Message Us')
    await finishedContactBtn.click()
    const finishedContactPanel = page!.getByTestId('floating-contact-panel')
    await finishedContactPanel.waitFor({ state: 'visible' })
    assert.ok(
      (
        await finishedContactPanel
          .getByTestId('floating-contact-reference-order')
          .innerText()
      ).includes('CD26DEC0999')
    )
    await page!.keyboard.press('Escape')
    await finishedContactPanel.waitFor({ state: 'hidden' })
  })
})
