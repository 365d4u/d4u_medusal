import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { build } from 'esbuild'
import { chromium, type Browser, type Page, type Route } from 'playwright'
import {
  MAX_TRACKING_OFFSET,
  TrackingApiError,
  buildTrackingAttributionsQuery,
  buildTrackingEventsQuery,
  canPerformTrackingWrite,
  clampTrackingOffset,
  collectClickIds,
  evaluateTrackingChannelReadiness,
  extractTouchAdHierarchy,
  formatDurationMs,
  formatSuccessRate,
  formatTrackingAmount,
  getAttributionProtectionKind,
  getTrackingPaginationState,
  isAuthoritativeEvent,
  isEventReplayable,
  localizeTrackingWarning,
  mapTrackingErrorMessage,
  trackingApi,
  validateAttributionsResponse,
  validateEventDetailResponse,
  validateEventsResponse,
  validateOverviewResponse,
  validateTrackingTextFilter,
} from '../src/admin/lib/tracking-api'
import type {
  AdminTrackingAttributionsResponse,
  AdminTrackingEventResponse,
  AdminTrackingEventsResponse,
  AdminTrackingOverviewResponse,
  TrackingAttributionRecord,
  TrackingOutboxEvent,
} from '../src/shared/contracts/tracking'

interface Deferred<T = void> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeEvent(overrides: Partial<TrackingOutboxEvent> = {}): TrackingOutboxEvent {
  const id = overrides.id ?? 'outbox_01'
  const eventId = overrides.event_id ?? 'std_pay_pay_01'
  const eventName = overrides.event_name ?? 'purchase'
  const source = overrides.source ?? 'server'
  const valueCents = overrides.value_cents === undefined ? 129900 : overrides.value_cents
  const currency = overrides.currency === undefined ? 'USD' : overrides.currency
  const orderType = overrides.order_type === undefined ? 'standard' : overrides.order_type
  const paymentStage =
    overrides.payment_stage === undefined ? 'standard_full' : overrides.payment_stage

  return {
    id,
    event_id: eventId,
    event_name: eventName,
    source,
    entity_type: 'order',
    entity_id: 'order_01JTEST',
    customer_id: 'cus_01JTEST',
    order_type: orderType,
    payment_stage: paymentStage,
    currency,
    value_cents: valueCents,
    status: 'failed',
    retry_count: 2,
    max_retries: 6,
    next_retry_at: '2026-12-15T10:30:00.000Z',
    last_error: 'meta_capi: Invalid fbc parameter on 1 destination',
    dispatched_at: null,
    created_at: '2026-12-15T10:00:00.000Z',
    updated_at: '2026-12-15T10:05:00.000Z',
    payload_json: {
      event_id: eventId,
      event_name: eventName,
      event_time: '2026-12-15T09:59:58.000Z',
      source,
      order_type: orderType,
      payment_stage: paymentStage,
      currency,
      value_cents: valueCents,
      items: [{ item_id: 'var_ring_01', sku: 'RING-18K-OVAL', quantity: 1, price_cents: 129900 }],
      attribution: {
        anonymous_id: 'anon_01',
        crm_contact_id: 'crm_8842',
        zernio_visitor_id: 'zvis_99',
        first_touch: {
          utm_source: 'meta',
          utm_campaign: 'holiday_rings',
          ad_id: 'ad_7788',
          landing_page: '/rings',
        },
        last_touch: {
          utm_source: 'meta',
          utm_medium: 'paid_social',
          utm_campaign: 'holiday_rings',
          ad_id: 'ad_7788',
          fbclid: 'IwAR_click_01',
        },
      },
      metadata: {
        order_no: 'ORD-1024',
      },
    },
    ...overrides,
  }
}

function makeAttribution(
  overrides: Partial<TrackingAttributionRecord> = {}
): TrackingAttributionRecord {
  return {
    id: 'attr_01',
    entity_type: 'custom_order',
    entity_id: 'co_01JTEST',
    source_locked: true,
    customer_id: 'cus_01JTEST',
    anonymous_id: 'anon_1564fe62',
    crm_contact_id: 'crm_contact_42',
    zernio_visitor_id: 'zvis_1001',
    first_utm_source: 'instagram',
    first_utm_campaign: 'bespoke_q4',
    first_ad_id: 'ad_1001',
    last_utm_source: 'meta',
    last_utm_medium: 'paid_social',
    last_utm_campaign: 'retargeting_q4',
    last_ad_id: 'ad_2002',
    last_adset_id: 'adset_505',
    last_campaign_id: 'camp_909',
    fbclid: 'fb_click_12345',
    gclid: 'g_click_67890',
    ttclid: null,
    fbp: 'fb.1.1700000000.123456',
    fbc: 'fb.1.1700000000.fb_click_12345',
    first_touch_json: {
      utm_source: 'instagram',
      utm_campaign: 'bespoke_q4',
      ad_id: 'ad_1001',
      landing_page: '/custom-jewelry',
      captured_at: '2026-12-10T08:00:00.000Z',
    },
    last_touch_json: {
      utm_source: 'meta',
      utm_medium: 'paid_social',
      utm_campaign: 'retargeting_q4',
      ad_id: 'ad_2002',
      adset_id: 'adset_505',
      campaign_id: 'camp_909',
      fbclid: 'fb_click_12345',
      landing_page: '/rings',
      captured_at: '2026-12-14T15:20:00.000Z',
    },
    created_at: '2026-12-10T08:00:00.000Z',
    updated_at: '2026-12-14T15:20:00.000Z',
    ...overrides,
  }
}

function makeStaffMe(
  options: {
    superAdmin?: unknown
    pages?: string[]
    enabled?: boolean
  } = {}
) {
  return {
    auth_provider: 'staff-iam',
    iam_profile: {
      subject: 'staff-001',
      display_name: 'Ops Tester',
      email: 'ops@365d4u.com',
      avatar_url: null,
    },
    grant: {
      enabled: options.enabled ?? true,
      super_admin: options.superAdmin ?? false,
      pages: options.pages ?? ['tracking'],
      create_invoices: false,
      manage_payment_limit: false,
    },
    pages: [
      { id: 'tracking', label: 'Tracking reports', paths: ['/tracking'] },
      { id: 'orders', label: 'Orders', paths: ['/order-center'] },
    ],
  }
}

describe('tracking-api pure helpers, validators & HTTP client', () => {
  test('canPerformTrackingWrite enforces strict boolean enabled and super_admin', () => {
    assert.equal(canPerformTrackingWrite(null), false)
    assert.equal(canPerformTrackingWrite(undefined), false)
    assert.equal(
      canPerformTrackingWrite({
        enabled: true,
        super_admin: true,
        pages: [],
        create_invoices: false,
        manage_payment_limit: false,
      }),
      true
    )
    assert.equal(
      canPerformTrackingWrite({
        enabled: false,
        super_admin: true,
        pages: ['tracking'],
        create_invoices: false,
        manage_payment_limit: false,
      }),
      false
    )
    for (const invalid of ['true', 1, 0, null, false]) {
      assert.equal(
        canPerformTrackingWrite({
          enabled: true,
          super_admin: invalid as unknown as boolean,
          pages: ['tracking'],
          create_invoices: false,
          manage_payment_limit: false,
        }),
        false
      )
    }
  })

  test('isEventReplayable, isAuthoritativeEvent, and getAttributionProtectionKind classify accurately', () => {
    assert.equal(isEventReplayable('failed'), true)
    assert.equal(isEventReplayable('partial_failed'), true)
    assert.equal(isEventReplayable('skipped_dry_run'), true)
    assert.equal(isEventReplayable('pending'), false)
    assert.equal(isEventReplayable('sent'), false)

    assert.equal(isAuthoritativeEvent('purchase', 'server'), true)
    assert.equal(isAuthoritativeEvent('custom_payment_received', 'server'), true)
    assert.equal(isAuthoritativeEvent('add_to_cart', 'web'), false)
    assert.equal(isAuthoritativeEvent('lead', 'app'), false)

    // P1-3 (R3): distinguish CRM-linked vs locked business order vs ordinary session/cart first-touch lock vs unlocked
    assert.equal(
      getAttributionProtectionKind({
        entity_type: 'custom_order',
        source_locked: true,
        crm_contact_id: 'crm_1',
      }),
      'crm_locked'
    )
    for (const orderEntity of ['order', 'custom_order', 'invoice'] as const) {
      assert.equal(
        getAttributionProtectionKind({
          entity_type: orderEntity,
          source_locked: true,
          crm_contact_id: null,
        }),
        'source_locked'
      )
    }
    for (const sessionEntity of ['session', 'cart'] as const) {
      assert.equal(
        getAttributionProtectionKind({
          entity_type: sessionEntity,
          source_locked: true,
          crm_contact_id: null,
        }),
        'session_first_touch_locked'
      )
    }
    assert.equal(
      getAttributionProtectionKind({
        entity_type: 'session',
        source_locked: false,
        crm_contact_id: null,
      }),
      'unlocked'
    )
  })

  test('extractTouchAdHierarchy keeps first and last touches strictly separate (P2-1)', () => {
    const record = makeAttribution({
      first_ad_id: 'ad_1001',
      last_ad_id: null,
      last_adset_id: 'adset_B',
      last_campaign_id: 'camp_B',
      first_touch_json: { utm_source: 'instagram', ad_id: 'ad_1001' },
      last_touch_json: { utm_source: 'meta', adset_id: 'adset_B', campaign_id: 'camp_B' },
    })
    const groups = extractTouchAdHierarchy(record)
    assert.deepEqual(groups.first, { adId: 'ad_1001', adsetId: null, campaignId: null })
    assert.deepEqual(groups.last, { adId: null, adsetId: 'adset_B', campaignId: 'camp_B' })
  })

  test('clampTrackingOffset and getTrackingPaginationState handle shrink, empty, and MAX_TRACKING_OFFSET (P2-4)', () => {
    assert.equal(clampTrackingOffset(25, 25, 25), 0)
    assert.equal(clampTrackingOffset(50, 26, 25), 25)
    assert.equal(clampTrackingOffset(25, 0, 25), 0)
    assert.equal(clampTrackingOffset(MAX_TRACKING_OFFSET + 50, MAX_TRACKING_OFFSET + 100, 25), MAX_TRACKING_OFFSET)

    assert.deepEqual(getTrackingPaginationState(0, 0, 0, 25), {
      start: 0,
      end: 0,
      hasPrev: false,
      hasNext: false,
      nextOffset: 25,
      prevOffset: 0,
      hitOffsetCap: false,
    })

    const capped = getTrackingPaginationState(MAX_TRACKING_OFFSET, 25, MAX_TRACKING_OFFSET + 50, 25)
    assert.equal(capped.hasNext, false)
    assert.equal(capped.hitOffsetCap, true)
    assert.equal(capped.hasPrev, true)
  })

  test('evaluateTrackingChannelReadiness separates mode from channel availability (P2-5)', () => {
    const baseCounts = { pending: 1, sent: 0, partial_failed: 0, failed: 0, skipped_dry_run: 0 }
    // dry_run works locally even with no adapters enabled
    assert.deepEqual(
      evaluateTrackingChannelReadiness({
        mode: 'dry_run',
        enabled_adapters: [],
        counts: baseCounts,
        test_code_configured: false,
        success_rate_24h: null,
        warnings: ['Dry run only. No network delivery.'],
      }),
      { ready: true, reason: 'dry_run_local' }
    )
    // dry_run WITH blocking config warnings -> NOT ready (dispatch/replay will fail instead of skipped_dry_run)
    assert.deepEqual(
      evaluateTrackingChannelReadiness({
        mode: 'dry_run',
        enabled_adapters: [],
        counts: baseCounts,
        test_code_configured: false,
        success_rate_24h: null,
        warnings: ['Invalid ANALYTICS_ZERNIO_DESTINATION_IDS', 'Dry run only. No network delivery.'],
      }),
      { ready: false, reason: 'dry_run_config_warnings' }
    )
    // production with all adapters disabled -> blocked
    assert.deepEqual(
      evaluateTrackingChannelReadiness({
        mode: 'production',
        enabled_adapters: [],
        counts: baseCounts,
        test_code_configured: false,
        success_rate_24h: null,
        warnings: ['Production mode can send real conversions.'],
      }),
      { ready: false, reason: 'no_adapters' }
    )
    // test with no adapters -> blocked
    assert.deepEqual(
      evaluateTrackingChannelReadiness({
        mode: 'test',
        enabled_adapters: [],
        counts: baseCounts,
        test_code_configured: true,
        success_rate_24h: null,
        warnings: [],
      }),
      { ready: false, reason: 'no_adapters' }
    )
    // test missing test_code -> blocked
    assert.deepEqual(
      evaluateTrackingChannelReadiness({
        mode: 'test',
        enabled_adapters: ['zernio'],
        counts: baseCounts,
        test_code_configured: false,
        success_rate_24h: null,
        warnings: ['Missing ANALYTICS_ZERNIO_TEST_CODE'],
      }),
      { ready: false, reason: 'missing_test_code' }
    )
    // production ready
    assert.deepEqual(
      evaluateTrackingChannelReadiness({
        mode: 'production',
        enabled_adapters: ['zernio'],
        counts: baseCounts,
        test_code_configured: false,
        success_rate_24h: 0.99,
        warnings: ['Production mode can send real conversions.'],
      }),
      { ready: true, reason: 'production_ready' }
    )
  })

  test('localizeTrackingWarning and mapTrackingErrorMessage localize known warnings and network/malformed errors (P2-6)', () => {
    assert.match(localizeTrackingWarning('Dry run only. No network delivery.', 'zhCN'), /仅本地空跑模式/)
    assert.match(localizeTrackingWarning('Dry run only. No network delivery.', 'en'), /Zero external network delivery/)
    assert.match(localizeTrackingWarning('Custom backend notice', 'zhCN'), /配置诊断：Custom backend notice/)

    assert.match(
      mapTrackingErrorMessage(new TypeError('Failed to fetch'), 'fallback', 'zhCN'),
      /网络请求失败/
    )
    assert.match(
      mapTrackingErrorMessage(new TrackingApiError('Bad JSON', 200, 'INVALID_RESPONSE'), 'fallback', 'zhCN'),
      /异常或残缺的数据结构/
    )
    assert.match(
      mapTrackingErrorMessage(new TrackingApiError('Conflict', 409, 'EVENT_NOT_REPLAYABLE'), 'fallback', 'en'),
      /409/
    )
  })

  test('query builders, formatters, click IDs and filter validators behave safely', () => {
    assert.equal(
      buildTrackingEventsQuery({
        status: 'failed',
        event_name: 'purchase',
        order_type: 'custom',
        q: '  cst_pay_12  ',
        limit: 25,
        offset: 50,
      }),
      'status=failed&event_name=purchase&order_type=custom&q=cst_pay_12&limit=25&offset=50'
    )
    assert.equal(
      buildTrackingAttributionsQuery({
        entity_type: 'custom_order',
        entity_id: ' co_01 ',
        ad_id: ' ad_9 ',
        utm_source: ' meta ',
        limit: 25,
        offset: 0,
      }),
      'entity_type=custom_order&entity_id=co_01&ad_id=ad_9&utm_source=meta&limit=25&offset=0'
    )

    assert.match(formatTrackingAmount(129900, 'USD', 'en'), /1,299\.00/)
    assert.equal(formatTrackingAmount(null, 'USD', 'en'), '—')
    assert.equal(formatSuccessRate(null, 'en'), '—')
    assert.equal(formatSuccessRate(0.9625, 'en'), '96.3%')
    assert.equal(formatDurationMs(142), '142 ms')
    assert.equal(formatDurationMs(1850), '1.85 s')

    assert.equal(validateTrackingTextFilter('order_01', 'id', 'en'), null)
    assert.ok(validateTrackingTextFilter('user@example.com', 'text', 'en'))
    assert.ok(validateTrackingTextFilter('bad id with spaces', 'id', 'en'))
    assert.ok(validateTrackingTextFilter('x'.repeat(201), 'text', 'en'))

    const clicks = collectClickIds(makeAttribution())
    assert.deepEqual(
      clicks.map(c => c.key),
      ['fbclid', 'gclid', 'fbp', 'fbc']
    )
  })

  test('2xx payload validators reject malformed responses while accepting valid empty lists and nulls (P2-8)', async t => {
    // Direct validator assertions
    assert.throws(() => validateOverviewResponse({}), /INVALID_RESPONSE|Invalid response/)
    assert.throws(
      () =>
        validateOverviewResponse({
          mode: 'dry_run',
          enabled_adapters: [],
          test_code_configured: false,
          success_rate_24h: null,
          warnings: [],
          // missing counts
        }),
      /overview\.counts/
    )
    assert.doesNotThrow(() =>
      validateOverviewResponse({
        mode: 'dry_run',
        enabled_adapters: [],
        test_code_configured: false,
        success_rate_24h: null,
        counts: { pending: 0, sent: 0, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
        warnings: [],
      })
    )
    assert.throws(() => validateEventsResponse({}), /events pagination/)
    assert.throws(
      () =>
        validateEventsResponse({
          events: [{ ...makeEvent(), payload_json: { event_id: 'x' } }],
          count: 1,
          limit: 25,
          offset: 0,
        }),
      /payload_json\.items/
    )
    // Valid empty list passes cleanly
    assert.deepEqual(validateEventsResponse({ events: [], count: 0, limit: 25, offset: 0 }), {
      events: [],
      count: 0,
      limit: 25,
      offset: 0,
    })

    // R3 P2-8: Reject malformed nested elements & object-typed nullable string fields
    const baseEvent = makeEvent()
    assert.throws(
      () =>
        validateEventDetailResponse({
          event: {
            ...baseEvent,
            payload_json: { ...baseEvent.payload_json, items: [null] },
          },
          deliveries: [],
        }),
      /payload_json\.items\[\]/
    )
    assert.throws(
      () =>
        validateAttributionsResponse({
          attributions: [{ ...makeAttribution(), crm_contact_id: { key: 'bad' } }],
          count: 1,
          limit: 25,
          offset: 0,
        }),
      /attribution\.crm_contact_id/
    )
    assert.throws(
      () =>
        validateAttributionsResponse({
          attributions: [{ ...makeAttribution(), first_touch_json: { utm_source: { bad: 1 } } }],
          count: 1,
          limit: 25,
          offset: 0,
        }),
      /first_touch_json\.utm_source/
    )

    // HTTP client tests: empty 200 body, 200 {}, valid dispatch, 409 replay
    const originalFetch = globalThis.fetch
    t.after(() => {
      globalThis.fetch = originalFetch
    })

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/admin/tracking/overview') {
        return new Response('', { status: 200 })
      }
      if (url.startsWith('/admin/tracking/events?')) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/admin/tracking/dispatch') {
        return new Response(JSON.stringify({ processed: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/admin/tracking/events/ev_conflict/replay') {
        return new Response(JSON.stringify({ code: 'EVENT_NOT_REPLAYABLE' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ code: 'AUTH_REQUIRED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    await assert.rejects(
      () => trackingApi.getOverview(),
      (err: unknown) => err instanceof TrackingApiError && err.code === 'INVALID_RESPONSE'
    )
    await assert.rejects(
      () => trackingApi.listEvents({ limit: 25, offset: 0 }),
      (err: unknown) => err instanceof TrackingApiError && err.code === 'INVALID_RESPONSE'
    )
    assert.deepEqual(await trackingApi.dispatch(25), { processed: 0 })
    await assert.rejects(
      () => trackingApi.replayEvent('ev_conflict'),
      (err: unknown) =>
        err instanceof TrackingApiError && err.status === 409 && err.code === 'EVENT_NOT_REPLAYABLE'
    )
  })
})

describe('/app/tracking Admin UI browser verification (P1 + P2 regressions)', () => {
  let bundle = ''
  let browser: Browser

  before(async () => {
    const root = resolve(__dirname, '..')
    const built = await build({
      stdin: {
        resolveDir: root,
        loader: 'tsx',
        contents: `
          import React from 'react'
          import { createRoot } from 'react-dom/client'
          import { BrowserRouter } from 'react-router-dom'
          import i18next from 'i18next'
          import { Toaster } from '@medusajs/ui'
          import resources from './src/admin/i18n'
          import { setAdminLocale } from './src/admin/lib/admin-i18n'
          import TrackingPage from './src/admin/routes/tracking/page'

          ;(window as any).__setTrackingTestLocale = async (lng: 'en' | 'zhCN') => {
            await setAdminLocale(lng)
          }

          await i18next.init({ lng: 'zhCN', resources, interpolation: { escapeValue: false } })
          createRoot(document.getElementById('root')!).render(
            <BrowserRouter basename="/app">
              <Toaster />
              <TrackingPage />
            </BrowserRouter>
          )
        `,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      minify: true,
      format: 'esm',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
    })
    bundle = built.outputFiles[0].text
    browser = await chromium.launch({
      channel: existsSync(chromium.executablePath()) ? 'chromium' : 'chrome',
    })
  })

  after(async () => {
    await browser?.close()
  })

  interface MockHarness {
    staffMeStatus: number
    staffMeBody: unknown
    overviewHandler: () => Promise<{ status: number; json?: unknown; rawBody?: string }> | { status: number; json?: unknown; rawBody?: string }
    eventsHandler: (url: URL) => Promise<{ status: number; json?: unknown; rawBody?: string }> | { status: number; json?: unknown; rawBody?: string }
    eventDetailHandler: (id: string) => Promise<{ status: number; json?: unknown }> | { status: number; json?: unknown }
    replayHandler: (id: string) => Promise<{ status: number; json?: unknown }> | { status: number; json?: unknown }
    dispatchHandler: () => Promise<{ status: number; json?: unknown }> | { status: number; json?: unknown }
    attributionsHandler: (url: URL) => Promise<{ status: number; json?: unknown }> | { status: number; json?: unknown }
  }

  async function mountCustom(page: Page, overrides: Partial<MockHarness> = {}) {
    const requests: Array<{ method: string; path: string; search: string; body?: unknown }> = []
    const pageErrors: Error[] = []
    page.on('pageerror', err => pageErrors.push(err))

    const defaultEvents = [
      makeEvent({ id: 'evt_A', event_id: 'std_pay_A', status: 'failed' }),
      makeEvent({
        id: 'evt_B',
        event_id: 'cst_pay_B',
        event_name: 'custom_payment_received',
        order_type: 'custom',
        payment_stage: 'custom_deposit',
        value_cents: 50000,
        status: 'skipped_dry_run',
        last_error: null,
      }),
      makeEvent({
        id: 'evt_C',
        event_id: 'web_add_to_cart_C',
        event_name: 'add_to_cart',
        source: 'web',
        order_type: null,
        payment_stage: null,
        value_cents: null,
        status: 'sent',
        last_error: null,
      }),
    ]

    const defaultOverview: AdminTrackingOverviewResponse = {
      mode: 'dry_run',
      enabled_adapters: ['zernio'],
      counts: { pending: 2, sent: 18, partial_failed: 1, failed: 3, skipped_dry_run: 5 },
      test_code_configured: true,
      success_rate_24h: 0.947,
      warnings: ['Dry run only. No network delivery.'],
    }

    const defaultAttributions = [makeAttribution()]

    const harness: MockHarness = {
      staffMeStatus: 200,
      staffMeBody: makeStaffMe({ superAdmin: true }),
      overviewHandler: () => ({ status: 200, json: defaultOverview }),
      eventsHandler: url => {
        const statusParam = url.searchParams.get('status')
        const limit = Number(url.searchParams.get('limit') ?? 25)
        const offset = Number(url.searchParams.get('offset') ?? 0)
        const filtered = statusParam
          ? defaultEvents.filter(ev => ev.status === statusParam)
          : defaultEvents
        const res: AdminTrackingEventsResponse = {
          events: filtered.slice(offset, offset + limit),
          count: filtered.length,
          limit,
          offset,
        }
        return { status: 200, json: res }
      },
      eventDetailHandler: id => {
        const found = defaultEvents.find(ev => ev.id === id)
        if (!found) return { status: 404, json: { code: 'EVENT_NOT_FOUND' } }
        const res: AdminTrackingEventResponse = {
          event: found,
          deliveries: [
            {
              id: `deliv_${id}`,
              outbox_event_id: found.id,
              event_id: found.event_id,
              adapter: 'zernio',
              mode: 'dry_run',
              status: found.status === 'failed' ? 'partial_failed' : 'skipped_dry_run',
              http_status: found.status === 'failed' ? 207 : null,
              request_summary_json: {
                method: 'POST',
                path: '/v2/tracking/events',
                idempotencyKey: found.event_id,
                body: { events: [{ eventName: 'Purchase', user: { email: 'sha256_hashed_demo' } }] },
              },
              response_summary_json:
                found.status === 'failed' ? { failures: ['meta_capi Invalid fbc parameter'] } : {},
              error_message: found.status === 'failed' ? 'meta_capi Invalid fbc parameter' : null,
              duration_ms: 148,
              created_at: '2026-12-15T10:05:00.000Z',
            },
          ],
        }
        return { status: 200, json: res }
      },
      replayHandler: id => {
        const found = defaultEvents.find(ev => ev.id === id)
        return { status: 200, json: { event_id: found?.event_id ?? id, processed: 1 } }
      },
      dispatchHandler: () => ({ status: 200, json: { processed: 2 } }),
      attributionsHandler: url => {
        const limit = Number(url.searchParams.get('limit') ?? 25)
        const offset = Number(url.searchParams.get('offset') ?? 0)
        const res: AdminTrackingAttributionsResponse = {
          attributions: defaultAttributions.slice(offset, offset + limit),
          count: defaultAttributions.length,
          limit,
          offset,
        }
        return { status: 200, json: res }
      },
      ...overrides,
    }

    const fulfillResult = (
      route: Route,
      result: { status: number; json?: unknown; rawBody?: string }
    ) => {
      if (result.rawBody !== undefined) {
        return route.fulfill({
          status: result.status,
          contentType: 'application/json',
          body: result.rawBody,
        })
      }
      return route.fulfill({ status: result.status, json: result.json })
    }

    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      const method = route.request().method()
      if (url.pathname === '/app/tracking' || url.pathname === '/app/login') {
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><div id="root"></div>',
        })
      }
      if (!url.pathname.startsWith('/admin/')) return route.abort()

      const body = route.request().postData()
      requests.push({
        method,
        path: url.pathname,
        search: url.search,
        body: body ? JSON.parse(body) : undefined,
      })

      if (url.pathname === '/admin/staff-access/me') {
        return route.fulfill({ status: harness.staffMeStatus, json: harness.staffMeBody })
      }
      if (url.pathname === '/admin/tracking/overview') {
        return fulfillResult(route, await harness.overviewHandler())
      }
      if (url.pathname === '/admin/tracking/events' && method === 'GET') {
        return fulfillResult(route, await harness.eventsHandler(url))
      }
      if (url.pathname === '/admin/tracking/dispatch' && method === 'POST') {
        return fulfillResult(route, await harness.dispatchHandler())
      }
      const replayMatch = url.pathname.match(/^\/admin\/tracking\/events\/([^/]+)\/replay$/)
      if (replayMatch && method === 'POST') {
        return fulfillResult(route, await harness.replayHandler(decodeURIComponent(replayMatch[1])))
      }
      const detailMatch = url.pathname.match(/^\/admin\/tracking\/events\/([^/]+)$/)
      if (detailMatch && method === 'GET') {
        return fulfillResult(
          route,
          await harness.eventDetailHandler(decodeURIComponent(detailMatch[1]))
        )
      }
      if (url.pathname === '/admin/tracking/attributions' && method === 'GET') {
        return fulfillResult(route, await harness.attributionsHandler(url))
      }
      return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } })
    })

    await page.goto('https://admin.invalid/app/tracking')
    await page.addScriptTag({ content: bundle, type: 'module' })
    return { requests, pageErrors, harness, defaultEvents, defaultOverview }
  }

  test('P1-1: per-ID replay mutex blocks A->B->A, list->drawer, persists across tabs, and handles out-of-order completion', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    const replayA = deferred<{ status: number; json: unknown }>()
    const replayB = deferred<{ status: number; json: unknown }>()
    const replayBStarted = deferred<void>()
    const replayCalls: string[] = []

    const { pageErrors } = await mountCustom(page, {
      replayHandler: async id => {
        replayCalls.push(id)
        if (id === 'evt_A') return replayA.promise
        if (id === 'evt_B') {
          replayBStarted.resolve()
          return replayB.promise
        }
        return { status: 200, json: { event_id: id, processed: 1 } }
      },
    })

    const btnA = page.getByTestId('tracking-event-replay-evt_A')
    const btnB = page.getByTestId('tracking-event-replay-evt_B')
    await btnA.waitFor()

    // Click A, then click B -> BOTH stay disabled (A does NOT re-enable when B is clicked!)
    await btnA.click()
    await page.waitForFunction(() => document.querySelector('[data-testid="tracking-event-replay-evt_A"]')?.hasAttribute('disabled'))
    await btnB.click()
    await page.waitForFunction(() => document.querySelector('[data-testid="tracking-event-replay-evt_B"]')?.hasAttribute('disabled'))
    await replayBStarted.promise
    assert.equal(await btnA.isDisabled(), true)
    assert.equal(await btnB.isDisabled(), true)
    assert.deepEqual(replayCalls, ['evt_A', 'evt_B'])

    // Open A's drawer while A is still in flight -> drawer replay button must also be disabled
    await page.getByTestId('tracking-event-inspect-evt_A').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.waitFor()
    assert.equal(await drawer.getByTestId('tracking-drawer-replay-btn').isDisabled(), true)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Switch tab to Attributions and back -> A & B remain disabled
    await page.getByTestId('tracking-tab-attributions').click()
    await page.getByTestId('tracking-attributions-table').waitFor()
    await page.getByTestId('tracking-tab-events').click()
    await btnA.waitFor()
    assert.equal(await btnA.isDisabled(), true)
    assert.equal(await btnB.isDisabled(), true)

    // Out-of-order completion: B resolves BEFORE A -> A MUST remain disabled!
    replayB.resolve({ status: 200, json: { event_id: 'cst_pay_B', processed: 1 } })
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="tracking-event-replay-evt_B"]')?.hasAttribute('disabled')
    )
    assert.equal(await btnA.isDisabled(), true)

    // Open B's drawer while A is still in-flight -> B's drawer button is NOT disabled / NOT showing A's spinner
    await page.getByTestId('tracking-event-inspect-evt_B').click()
    await drawer.waitFor()
    assert.equal(await drawer.getByTestId('tracking-drawer-replay-btn').isDisabled(), false)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Now finish A -> total replay POSTs for A = 1, B = 1
    replayA.resolve({ status: 200, json: { event_id: 'std_pay_A', processed: 1 } })
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="tracking-event-replay-evt_A"]')?.hasAttribute('disabled')
    )
    assert.deepEqual(replayCalls, ['evt_A', 'evt_B'])
    assert.deepEqual(pageErrors, [])
  })

  test('P1-2: overview 503/403 pauses writes, flags stale banner, calls refreshAccess on 403, and production mode requires confirmation', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    let overviewResp: { status: number; json: unknown } = {
      status: 503,
      json: { code: 'SERVICE_UNAVAILABLE' },
    }
    const { requests, pageErrors, defaultOverview } = await mountCustom(page, {
      overviewHandler: () => overviewResp,
    })

    // Initial 503: error alert visible, Dispatch and Replay disabled, 0 write POSTs
    await page.getByTestId('tracking-overview-error').waitFor()
    await page.getByTestId('tracking-event-row-evt_B').waitFor()
    assert.equal(await page.getByTestId('tracking-dispatch-btn').isDisabled(), true)
    assert.equal(await page.getByTestId('tracking-event-replay-evt_B').isDisabled(), true)

    // Recover to dry_run -> writes unlock
    overviewResp = { status: 200, json: defaultOverview }
    await page.getByTestId('tracking-overview-retry-btn').click()
    await page.getByTestId('tracking-mode-banner').waitFor()
    assert.equal(await page.getByTestId('tracking-dispatch-btn').isDisabled(), false)
    assert.equal(await page.getByTestId('tracking-event-replay-evt_B').isDisabled(), false)

    // Next refresh returns 403 -> old banner marked stale, writes disabled, refreshAccess (/me) triggered
    const meCountBefore = requests.filter(r => r.path === '/admin/staff-access/me').length
    overviewResp = { status: 403, json: { code: 'FORBIDDEN' } }
    await page.getByTestId('tracking-refresh-btn').click()
    await page.getByTestId('tracking-overview-stale-alert').waitFor()
    await page.getByTestId('tracking-mode-stale-badge').waitFor()
    assert.equal(await page.getByTestId('tracking-dispatch-btn').isDisabled(), true)
    assert.equal(await page.getByTestId('tracking-event-replay-evt_B').isDisabled(), true)
    assert.ok(
      requests.filter(r => r.path === '/admin/staff-access/me').length > meCountBefore,
      '403 overview should trigger StaffBoundary refreshAccess'
    )

    // Switch to production mode -> replaying historical skipped_dry_run evt_B requires explicit confirmation
    overviewResp = {
      status: 200,
      json: {
        ...defaultOverview,
        mode: 'production',
        warnings: ['Production mode can send real conversions.'],
      },
    }
    await page.getByTestId('tracking-overview-retry-btn').click()
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="tracking-event-replay-evt_B"]')?.hasAttribute('disabled')
    )

    await page.getByTestId('tracking-event-replay-evt_B').click()
    const prodDialog = page.getByTestId('tracking-prod-confirm-dialog')
    await prodDialog.waitFor()
    assert.match(await prodDialog.innerText(), /skipped_dry_run/)
    assert.match(await prodDialog.innerText(), /PRODUCTION/)

    // Cancel -> 0 replay POSTs sent
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await prodDialog.waitFor({ state: 'detached' })
    assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)

    // Confirm -> 1 replay POST sent
    await page.getByTestId('tracking-event-replay-evt_B').click()
    await prodDialog.waitFor()
    await page.getByTestId('tracking-prod-confirm-btn').click()
    await prodDialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.body.innerText.includes('安全重放事件 cst_pay_B'))
    assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 1)
    assert.deepEqual(pageErrors, [])
  })

  test('P1-3 & P2-1: accurate lock semantics (first-touch lock vs CRM lock) and touch-grouped ad hierarchy in zhCN & en', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    const sessionRecord = makeAttribution({
      id: 'attr_session',
      entity_type: 'session',
      entity_id: 'sess_01',
      source_locked: true,
      crm_contact_id: null,
      first_ad_id: 'ad_first_1',
      last_ad_id: null,
      last_adset_id: 'adset_last_2',
      last_campaign_id: 'camp_last_3',
      first_touch_json: { utm_source: 'instagram', ad_id: 'ad_first_1' },
      last_touch_json: { utm_source: 'meta', adset_id: 'adset_last_2', campaign_id: 'camp_last_3' },
    })
    const crmRecord = makeAttribution({
      id: 'attr_crm',
      entity_type: 'custom_order',
      entity_id: 'co_99',
      source_locked: true,
      crm_contact_id: 'crm_42',
    })

    const { pageErrors } = await mountCustom(page, {
      attributionsHandler: () => ({
        status: 200,
        json: { attributions: [sessionRecord, crmRecord], count: 2, limit: 25, offset: 0 },
      }),
    })

    await page.getByTestId('tracking-tab-attributions').click()
    await page.getByTestId('tracking-attr-row-attr_session').waitFor()

    // P1-3 zhCN: ordinary session with source_locked=true & crm_contact_id=null is NOT labeled CRM protected
    const sessionLockTextZh = await page.getByTestId('tracking-attr-lock-attr_session').innerText()
    assert.match(sessionLockTextZh, /来源已锁定（首触保留）/)
    assert.doesNotMatch(sessionLockTextZh, /CRM/)
    assert.match(await page.getByTestId('tracking-attr-lock-attr_crm').innerText(), /CRM\/客服关联保护/)

    // P2-1 zhCN: first-touch ad and last-touch adset/campaign are on separate touch lines with localized labels
    const firstAdZh = await page.getByTestId('tracking-attr-first-ad-attr_session').innerText()
    const lastAdZh = await page.getByTestId('tracking-attr-last-ad-attr_session').innerText()
    assert.match(firstAdZh, /首触：.*广告 ad_first_1/)
    assert.doesNotMatch(firstAdZh, /adset_last_2/)
    assert.match(lastAdZh, /末触：.*广告组 adset_last_2.*系列 camp_last_3/)
    assert.doesNotMatch(lastAdZh, /ad_first_1/)

    // Inspect session drawer -> explains first-touch preserved while last-touch can update
    await page.getByTestId('tracking-attr-inspect-attr_session').click()
    const drawer = page.getByTestId('tracking-attribution-drawer')
    await drawer.waitFor()
    assert.match(await drawer.getByTestId('tracking-attr-drawer-lock-notice').innerText(), /首触保留，末触可更新/)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Switch to English and re-verify
    await page.evaluate(() => (window as any).__setTrackingTestLocale('en'))
    await page.waitForFunction(() => document.body.innerText.includes('First-Party Attribution Records'))
    assert.equal(
      await page.getByTestId('tracking-attr-lock-attr_session').innerText(),
      'Source Locked (First Touch)'
    )
    assert.match(await page.getByTestId('tracking-attr-lock-attr_crm').innerText(), /CRM \/ CS Linked/)
    assert.match(await page.getByTestId('tracking-attr-first-ad-attr_session').innerText(), /1st:.*Ad ad_first_1/)
    assert.deepEqual(pageErrors, [])
  })

  test('R3 P1: silent dry_run -> production server switch triggers pre-submit overview verification and confirmation across Dispatch, row Replay, and drawer Replay', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    let currentOverview: AdminTrackingOverviewResponse = {
      mode: 'dry_run',
      enabled_adapters: ['zernio'],
      counts: { pending: 2, sent: 18, partial_failed: 1, failed: 3, skipped_dry_run: 5 },
      test_code_configured: true,
      success_rate_24h: 0.947,
      warnings: ['Dry run only. No network delivery.'],
    }
    let failOverviewStatus: number | null = null
    let pendingOverviewGate: Deferred<void> | null = null

    const { requests, pageErrors } = await mountCustom(page, {
      overviewHandler: async () => {
        if (pendingOverviewGate) {
          await pendingOverviewGate.promise
        }
        if (failOverviewStatus) {
          return { status: failOverviewStatus, json: { code: failOverviewStatus === 403 ? 'FORBIDDEN' : 'UNAVAILABLE' } }
        }
        return { status: 200, json: currentOverview }
      },
    })

    // Initial load finishes in dry_run
    await page.getByTestId('tracking-mode-banner').waitFor()
    await page.getByTestId('tracking-event-row-evt_B').waitFor()
    assert.match(await page.getByTestId('tracking-mode-banner').innerText(), /DRY RUN/)

    // Server silently switches to production WITHOUT user clicking refresh!
    const prodOverview: AdminTrackingOverviewResponse = {
      ...currentOverview,
      mode: 'production',
      warnings: ['Production mode can send real conversions.'],
    }
    currentOverview = prodOverview

    // 1) Dispatch button: holds lock during pre-submit overview check, prevents double click, opens production prompt
    pendingOverviewGate = deferred<void>()
    const overviewCountBeforeDispatch = requests.filter(r => r.path === '/admin/tracking/overview').length
    await page.getByTestId('tracking-dispatch-btn').click()
    assert.equal(await page.getByTestId('tracking-dispatch-btn').isDisabled(), true)
    pendingOverviewGate.resolve()
    pendingOverviewGate = null

    const dialog = page.getByTestId('tracking-prod-confirm-dialog')
    await dialog.waitFor()
    assert.ok(
      requests.filter(r => r.path === '/admin/tracking/overview').length > overviewCountBeforeDispatch,
      'Must re-verify GET /admin/tracking/overview before dispatch'
    )
    assert.match(await dialog.innerText(), /实时复核检测到运行模式已从.*切换为 PRODUCTION/)
    assert.equal(requests.filter(r => r.path === '/admin/tracking/dispatch').length, 0)

    // Cancel -> 0 dispatch POSTs, lock released
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(requests.filter(r => r.path === '/admin/tracking/dispatch').length, 0)
    assert.equal(await page.getByTestId('tracking-dispatch-btn').isDisabled(), false)

    // Reset page state back to dry_run to test silent switch on Row Replay & Drawer Replay
    currentOverview = { ...currentOverview, mode: 'dry_run', warnings: ['Dry run only. No network delivery.'] }
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() => (document.querySelector('[data-testid="tracking-mode-banner"]')?.textContent ?? '').includes('DRY RUN'))

    // 2) Silent switch to production -> Row Replay on skipped_dry_run evt_B
    currentOverview = prodOverview
    await page.getByTestId('tracking-event-replay-evt_B').click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /skipped_dry_run/)
    assert.equal(await page.getByTestId('tracking-event-replay-evt_B').isDisabled(), true)
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)
    assert.equal(await page.getByTestId('tracking-event-replay-evt_B').isDisabled(), false)

    // 3) Reset back to dry_run -> silent switch to production -> Drawer Replay on evt_B -> Confirm sends 1 POST
    currentOverview = { ...currentOverview, mode: 'dry_run', warnings: ['Dry run only. No network delivery.'] }
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() => (document.querySelector('[data-testid="tracking-mode-banner"]')?.textContent ?? '').includes('DRY RUN'))

    await page.getByTestId('tracking-event-inspect-evt_B').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.getByTestId('tracking-drawer-replay-btn').waitFor()

    currentOverview = prodOverview
    await drawer.getByTestId('tracking-drawer-replay-btn').click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /skipped_dry_run/)
    assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)
    await page.getByTestId('tracking-prod-confirm-btn').click()
    await dialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.body.innerText.includes('安全重放事件 cst_pay_B'))
    assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 1)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // 4) Pre-submit overview verification failure (403) aborts submission with 0 POSTs and calls refreshAccess
    const meBefore = requests.filter(r => r.path === '/admin/staff-access/me').length
    const dispatchBefore = requests.filter(r => r.path === '/admin/tracking/dispatch').length
    failOverviewStatus = 403
    await page.getByTestId('tracking-dispatch-btn').click()
    await page.getByTestId('tracking-overview-stale-alert').waitFor()
    assert.equal(requests.filter(r => r.path === '/admin/tracking/dispatch').length, dispatchBefore)
    assert.ok(requests.filter(r => r.path === '/admin/staff-access/me').length > meBefore)
    assert.deepEqual(pageErrors, [])
  })

  test('R3 P2: non-CRM locked order/custom_order/invoice use neutral lock copy in zhCN & en without session last-touch claims', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    const orderLocked = makeAttribution({
      id: 'attr_order_no_crm',
      entity_type: 'order',
      entity_id: 'ord_locked_1',
      source_locked: true,
      crm_contact_id: null,
      first_touch_json: null,
      first_utm_source: null,
      first_utm_campaign: null,
      first_ad_id: null,
    })
    const customLocked = makeAttribution({
      id: 'attr_custom_no_crm',
      entity_type: 'custom_order',
      entity_id: 'co_locked_2',
      source_locked: true,
      crm_contact_id: null,
    })
    const invoiceLocked = makeAttribution({
      id: 'attr_invoice_no_crm',
      entity_type: 'invoice',
      entity_id: 'inv_locked_3',
      source_locked: true,
      crm_contact_id: null,
    })

    const { pageErrors } = await mountCustom(page, {
      attributionsHandler: () => ({
        status: 200,
        json: {
          attributions: [orderLocked, customLocked, invoiceLocked],
          count: 3,
          limit: 25,
          offset: 0,
        },
      }),
    })

    await page.getByTestId('tracking-tab-attributions').click()
    await page.getByTestId('tracking-attr-row-attr_order_no_crm').waitFor()

    for (const id of ['attr_order_no_crm', 'attr_custom_no_crm', 'attr_invoice_no_crm']) {
      const badgeText = await page.getByTestId(`tracking-attr-lock-${id}`).innerText()
      assert.equal(badgeText, '来源已锁定')
    }

    await page.getByTestId('tracking-attr-inspect-attr_order_no_crm').click()
    const drawer = page.getByTestId('tracking-attribution-drawer')
    await drawer.waitFor()
    const noticeZh = await drawer.getByTestId('tracking-attr-drawer-lock-notice').innerText()
    assert.match(noticeZh, /来源已锁定/)
    assert.doesNotMatch(noticeZh, /首触保留|末触可更新|CRM/)

    await page.evaluate(() => (window as any).__setTrackingTestLocale('en'))
    await page.waitForFunction(() => document.body.innerText.includes('First-Party Attribution Details'))
    assert.equal(await drawer.getByTestId('tracking-attr-drawer-lock-badge').innerText(), 'Source Locked')
    const noticeEn = await drawer.getByTestId('tracking-attr-drawer-lock-notice').innerText()
    assert.match(noticeEn, /Source is locked on this record/)
    assert.doesNotMatch(noticeEn, /first-touch|last-touch|CRM/)
    assert.deepEqual(pageErrors, [])
  })

  test('R3 P2: dry_run config errors, test missing testCode, and production without adapters show accurate unready titles and confirmation copy', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    const baseCounts = { pending: 1, sent: 0, partial_failed: 0, failed: 0, skipped_dry_run: 0 }
    let overviewData: AdminTrackingOverviewResponse = {
      mode: 'dry_run',
      enabled_adapters: [],
      counts: baseCounts,
      test_code_configured: false,
      success_rate_24h: null,
      warnings: ['Invalid ANALYTICS_ZERNIO_DESTINATION_IDS', 'Dry run only. No network delivery.'],
    }

    const { pageErrors } = await mountCustom(page, {
      overviewHandler: () => ({ status: 200, json: overviewData }),
    })

    // 1) dry_run with blocking config errors -> does NOT promise skipped_dry_run
    await page.getByTestId('tracking-mode-banner').waitFor()
    const dryErrTextZh = await page.getByTestId('tracking-mode-banner').innerText()
    assert.match(dryErrTextZh, /存在配置异常，消费可能失败/)
    assert.match(dryErrTextZh, /不会标记为 skipped_dry_run/)
    assert.match(await page.getByTestId('tracking-channel-not-ready-badge').innerText(), /配置异常 · 可能失败/)

    // 2) test missing testCode -> title does NOT say "携带 testCode"
    overviewData = {
      mode: 'test',
      enabled_adapters: ['zernio'],
      counts: baseCounts,
      test_code_configured: false,
      success_rate_24h: null,
      warnings: ['Missing ANALYTICS_ZERNIO_TEST_CODE'],
    }
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-title"]')?.textContent ?? '').includes('测试模式（通道未就绪')
    )
    assert.doesNotMatch(await page.getByTestId('tracking-mode-title').innerText(), /携带 testCode/)

    // 3) production with all adapters disabled -> banner title says not ready, AND dispatch confirm still warns production & notes not ready
    overviewData = {
      mode: 'production',
      enabled_adapters: [],
      counts: baseCounts,
      test_code_configured: false,
      success_rate_24h: null,
      warnings: ['Production mode can send real conversions.'],
    }
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-title"]')?.textContent ?? '').includes('生产模式（通道未就绪')
    )
    assert.doesNotMatch(await page.getByTestId('tracking-mode-title').innerText(), /可向外部广告平台发送真实转化/)

    await page.getByTestId('tracking-dispatch-btn').click()
    const dialog = page.getByTestId('tracking-prod-confirm-dialog')
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /PRODUCTION（生产态），但通道尚未就绪/)
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await dialog.waitFor({ state: 'detached' })

    // Verify English banner title for unready production too
    await page.evaluate(() => (window as any).__setTrackingTestLocale('en'))
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-title"]')?.textContent ?? '').includes(
        'Production Mode (Channel Not Ready'
      )
    )
    assert.deepEqual(pageErrors, [])
  })

  test('R3 P2: malformed nested 2xx payloads (items:[null] and object crm_contact_id) enter retryable error state without crashing and recover on retry', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    let corruptDetail = true
    let corruptAttr = true
    const validEvent = makeEvent({ id: 'evt_A', event_id: 'std_pay_A', status: 'failed' })
    const validAttr = makeAttribution({ id: 'attr_ok', entity_id: 'co_ok_1' })

    const { pageErrors } = await mountCustom(page, {
      eventDetailHandler: () => ({
        status: 200,
        json: {
          event: corruptDetail
            ? { ...validEvent, payload_json: { ...validEvent.payload_json, items: [null] } }
            : validEvent,
          deliveries: [],
        },
      }),
      attributionsHandler: () => ({
        status: 200,
        json: {
          attributions: [
            corruptAttr ? ({ ...validAttr, crm_contact_id: { key: 'bad' } } as unknown) : validAttr,
          ],
          count: 1,
          limit: 25,
          offset: 0,
        },
      }),
    })

    // 1) Open event detail with items:[null] -> drawer shows retryable error, zero pageErrors, retry recovers
    await page.getByTestId('tracking-event-inspect-evt_A').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.getByText(/异常或残缺的数据结构/).waitFor()
    assert.equal(await page.getByTestId('tracking-workbench').count(), 1)
    assert.deepEqual(pageErrors, [])

    corruptDetail = false
    await drawer.getByRole('button', { name: '重试' }).click()
    await drawer.getByText('RING-18K-OVAL').waitFor()
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // 2) Switch to Attributions with crm_contact_id:{key:"bad"} -> shows retryable error, zero pageErrors, retry recovers
    await page.getByTestId('tracking-tab-attributions').click()
    const attrError = page.getByTestId('tracking-attributions-error')
    await attrError.waitFor()
    assert.match(await attrError.innerText(), /异常或残缺的数据结构/)
    assert.equal(await page.getByTestId('tracking-workbench').count(), 1)
    assert.deepEqual(pageErrors, [])

    corruptAttr = false
    await attrError.getByRole('button', { name: '重试' }).click()
    await page.getByTestId('tracking-attr-row-attr_ok').waitFor()
    assert.deepEqual(pageErrors, [])
  })

  test('R4 P1: delayed stale dry_run verification arriving after production overview never auto-submits across Dispatch, Row Replay, and Drawer Replay', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    const dryOverview: AdminTrackingOverviewResponse = {
      mode: 'dry_run',
      enabled_adapters: ['zernio'],
      counts: { pending: 2, sent: 18, partial_failed: 1, failed: 3, skipped_dry_run: 5 },
      test_code_configured: true,
      success_rate_24h: 0.947,
      warnings: ['Dry run only. No network delivery.'],
    }
    const prodOverview: AdminTrackingOverviewResponse = {
      ...dryOverview,
      mode: 'production',
      warnings: ['Production mode can send real conversions.'],
    }

    const overviewQueue: Array<() => Promise<{ status: number; json: unknown }>> = []
    let defaultOverviewResp: AdminTrackingOverviewResponse = dryOverview

    const { requests, pageErrors } = await mountCustom(page, {
      overviewHandler: async () => {
        const next = overviewQueue.shift()
        if (next) return next()
        return { status: 200, json: defaultOverviewResp }
      },
    })

    const dialog = page.getByTestId('tracking-prod-confirm-dialog')
    await page.getByTestId('tracking-mode-banner').waitFor()
    await page.getByTestId('tracking-event-row-evt_B').waitFor()

    // 1) Dispatch: hold slow dry_run reply, Refresh brings production first, then release stale dry_run
    const staleDispatchDry = deferred<{ status: number; json: unknown }>()
    overviewQueue.push(() => staleDispatchDry.promise)
    overviewQueue.push(async () => ({ status: 200, json: prodOverview }))

    await page.getByTestId('tracking-dispatch-btn').click()
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-banner"]')?.textContent ?? '').includes('PRODUCTION')
    )
    staleDispatchDry.resolve({ status: 200, json: dryOverview })
    await dialog.waitFor()
    assert.equal(requests.filter(r => r.path === '/admin/tracking/dispatch').length, 0)
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(requests.filter(r => r.path === '/admin/tracking/dispatch').length, 0)

    // Reset back to dry_run
    defaultOverviewResp = dryOverview
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-banner"]')?.textContent ?? '').includes('DRY RUN')
    )

    // 2) Row Replay B (slow dry_run) + Row Replay A (fast production) -> A confirms, B queues behind A with 0 POSTs!
    const staleRowBDry = deferred<{ status: number; json: unknown }>()
    overviewQueue.push(() => staleRowBDry.promise)
    overviewQueue.push(async () => ({ status: 200, json: prodOverview }))

    await page.getByTestId('tracking-event-replay-evt_B').click()
    await page.getByTestId('tracking-event-replay-evt_A').click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /std_pay_A/)

    // Release delayed dry_run for B -> must NOT auto-POST B; must queue B behind A!
    staleRowBDry.resolve({ status: 200, json: dryOverview })
    await page.waitForTimeout(100)
    assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 0)
    assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_A/replay').length, 0)

    // Cancel A -> B's production confirmation dialog appears automatically!
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-prod-confirm-dialog"]')?.textContent ?? '').includes('cst_pay_B')
    )
    assert.match(await dialog.innerText(), /skipped_dry_run/)
    assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 0)
    await page.getByTestId('tracking-prod-cancel-btn').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)

    // Reset back to dry_run
    defaultOverviewResp = dryOverview
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-banner"]')?.textContent ?? '').includes('DRY RUN')
    )

    // 3) Drawer Replay B (slow dry_run) -> close drawer -> Refresh brings production -> release stale dry_run -> confirm sends 1 POST
    await page.getByTestId('tracking-event-inspect-evt_B').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.getByTestId('tracking-drawer-replay-btn').waitFor()

    const staleDrawerBDry = deferred<{ status: number; json: unknown }>()
    overviewQueue.push(() => staleDrawerBDry.promise)
    overviewQueue.push(async () => ({ status: 200, json: prodOverview }))

    await drawer.getByTestId('tracking-drawer-replay-btn').click()
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-mode-banner"]')?.textContent ?? '').includes('PRODUCTION')
    )
    staleDrawerBDry.resolve({ status: 200, json: dryOverview })
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /cst_pay_B/)
    assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)

    // Explicitly confirm B -> sends exactly 1 POST
    defaultOverviewResp = prodOverview
    await page.getByTestId('tracking-prod-confirm-btn').click()
    await dialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.body.innerText.includes('安全重放事件 cst_pay_B'))
    assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 1)
    assert.deepEqual(pageErrors, [])
  })

  test('R4 P2: unmounting workbench via /me 403 aborts delayed overview verifications with 0 subsequent POSTs', async t => {
    for (const action of ['dispatch', 'replay'] as const) {
      const page = await browser.newPage()
      t.after(() => page.close())

      const dryOverview: AdminTrackingOverviewResponse = {
        mode: 'dry_run',
        enabled_adapters: ['zernio'],
        counts: { pending: 2, sent: 18, partial_failed: 1, failed: 3, skipped_dry_run: 5 },
        test_code_configured: true,
        success_rate_24h: 0.947,
        warnings: ['Dry run only. No network delivery.'],
      }
      let holdNextOverview = false
      const delayedVerify = deferred<{ status: number; json: unknown }>()

      const { requests, pageErrors, harness } = await mountCustom(page, {
        overviewHandler: async () => {
          if (holdNextOverview) {
            holdNextOverview = false
            return delayedVerify.promise
          }
          return { status: 200, json: dryOverview }
        },
      })

      await page.getByTestId('tracking-mode-banner').waitFor()
      await page.getByTestId('tracking-event-row-evt_B').waitFor()

      holdNextOverview = true
      if (action === 'dispatch') {
        await page.getByTestId('tracking-dispatch-btn').click()
      } else {
        await page.getByTestId('tracking-event-replay-evt_B').click()
      }

      // Simulate StaffBoundary focus recheck returning 403 -> unmounts TrackingWorkbench
      harness.staffMeStatus = 403
      harness.staffMeBody = { code: 'FORBIDDEN' }
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.getByTestId('staff-boundary-forbidden').waitFor()
      assert.equal(await page.getByTestId('tracking-workbench').count(), 0)

      // Release delayed dry_run overview -> must send 0 write POSTs after unmount!
      delayedVerify.resolve({ status: 200, json: dryOverview })
      await page.waitForTimeout(150)
      assert.equal(requests.filter(r => r.path === '/admin/tracking/dispatch').length, 0)
      assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)
      assert.deepEqual(pageErrors, [])
    }
  })

  test('R4 P2: overlapping production confirmations queue in FIFO order across both resolution orders without silent drops or target mix-ups', async t => {
    const prodOverview: AdminTrackingOverviewResponse = {
      mode: 'production',
      enabled_adapters: ['zernio'],
      counts: { pending: 2, sent: 18, partial_failed: 1, failed: 3, skipped_dry_run: 5 },
      test_code_configured: true,
      success_rate_24h: 0.947,
      warnings: ['Production mode can send real conversions.'],
    }

    // Order 1: click B then click A; B resolves first while A is pending -> cancel B -> A appears -> confirm A
    {
      const page = await browser.newPage()
      t.after(() => page.close())

      const verifyB = deferred<{ status: number; json: unknown }>()
      const verifyA = deferred<{ status: number; json: unknown }>()
      let callIndex = 0

      const { requests, pageErrors } = await mountCustom(page, {
        overviewHandler: async () => {
          callIndex += 1
          if (callIndex === 2) return verifyB.promise
          if (callIndex === 3) return verifyA.promise
          return { status: 200, json: prodOverview }
        },
      })

      const dialog = page.getByTestId('tracking-prod-confirm-dialog')
      await page.getByTestId('tracking-mode-banner').waitFor()
      await page.getByTestId('tracking-event-replay-evt_B').click()
      await page.getByTestId('tracking-event-replay-evt_A').click()

      // Release B FIRST while A is still pending -> B dialog appears immediately
      verifyB.resolve({ status: 200, json: prodOverview })
      await dialog.waitFor()
      assert.match(await dialog.innerText(), /cst_pay_B/)

      // Release A -> A queues behind B (does not drop, does not auto-POST)
      verifyA.resolve({ status: 200, json: prodOverview })
      await page.waitForTimeout(80)
      assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)

      // Cancel B -> A dialog appears automatically!
      await page.getByTestId('tracking-prod-cancel-btn').click()
      await page.waitForFunction(() =>
        (document.querySelector('[data-testid="tracking-prod-confirm-dialog"]')?.textContent ?? '').includes('std_pay_A')
      )
      assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 0)

      // Confirm A -> sends exactly 1 POST for A and 0 for B
      await page.getByTestId('tracking-prod-confirm-btn').click()
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.body.innerText.includes('安全重放事件 std_pay_A'))
      assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_A/replay').length, 1)
      assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 0)
      assert.deepEqual(pageErrors, [])
    }

    // Order 2: click B then click A; A resolves first -> B resolves second -> confirm A -> B appears -> cancel B
    {
      const page = await browser.newPage()
      t.after(() => page.close())

      const verifyB = deferred<{ status: number; json: unknown }>()
      const verifyA = deferred<{ status: number; json: unknown }>()
      let callIndex = 0

      const { requests, pageErrors } = await mountCustom(page, {
        overviewHandler: async () => {
          callIndex += 1
          if (callIndex === 2) return verifyB.promise
          if (callIndex === 3) return verifyA.promise
          return { status: 200, json: prodOverview }
        },
      })

      const dialog = page.getByTestId('tracking-prod-confirm-dialog')
      await page.getByTestId('tracking-mode-banner').waitFor()
      await page.getByTestId('tracking-event-replay-evt_B').click()
      await page.getByTestId('tracking-event-replay-evt_A').click()

      // Release A FIRST -> A dialog appears
      verifyA.resolve({ status: 200, json: prodOverview })
      await dialog.waitFor()
      assert.match(await dialog.innerText(), /std_pay_A/)

      // Release B SECOND -> B queues behind A
      verifyB.resolve({ status: 200, json: prodOverview })
      await page.waitForTimeout(80)
      assert.equal(requests.filter(r => r.path.endsWith('/replay')).length, 0)

      // Confirm A -> A executes, AND B dialog immediately appears next (not lost during A's refresh)!
      await page.getByTestId('tracking-prod-confirm-btn').click()
      await page.waitForFunction(() =>
        (document.querySelector('[data-testid="tracking-prod-confirm-dialog"]')?.textContent ?? '').includes('cst_pay_B')
      )
      await page.waitForFunction(() => document.body.innerText.includes('安全重放事件 std_pay_A'))
      assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_A/replay').length, 1)
      assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 0)

      // Cancel B -> 0 POSTs for B
      await page.getByTestId('tracking-prod-cancel-btn').click()
      await dialog.waitFor({ state: 'detached' })
      assert.equal(requests.filter(r => r.path === '/admin/tracking/events/evt_B/replay').length, 0)
      assert.deepEqual(pageErrors, [])
    }
  })

  test('P2-2: event detail drawer renders context for touch-only, visitor-only, and hides empty section', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    const touchOnly = makeEvent({
      id: 'ev_touch',
      event_id: 'touch_only_1',
      payload_json: {
        event_id: 'touch_only_1',
        event_name: 'purchase',
        event_time: '2026-12-15T10:00:00.000Z',
        source: 'server',
        order_type: 'standard',
        payment_stage: 'standard_full',
        currency: 'USD',
        value_cents: 1000,
        items: [],
        attribution: {
          first_touch: { utm_source: 'instagram' },
          last_touch: { utm_source: 'google' },
        },
        metadata: {},
      },
    })
    const visitorOnly = makeEvent({
      id: 'ev_visitor',
      event_id: 'visitor_only_2',
      payload_json: {
        ...touchOnly.payload_json,
        event_id: 'visitor_only_2',
        attribution: { zernio_visitor_id: 'zvis_solo_77' },
        metadata: {},
      },
    })
    const emptyCtx = makeEvent({
      id: 'ev_empty',
      event_id: 'empty_ctx_3',
      payload_json: {
        ...touchOnly.payload_json,
        event_id: 'empty_ctx_3',
        attribution: {},
        metadata: {},
      },
    })
    const all = [touchOnly, visitorOnly, emptyCtx]

    const { pageErrors } = await mountCustom(page, {
      eventsHandler: () => ({ status: 200, json: { events: all, count: all.length, limit: 25, offset: 0 } }),
      eventDetailHandler: id => ({
        status: 200,
        json: { event: all.find(e => e.id === id)!, deliveries: [] },
      }),
    })

    // Touch-only renders both first_touch and last_touch values
    await page.getByTestId('tracking-event-inspect-ev_touch').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.getByTestId('tracking-drawer-first-touch').waitFor()
    assert.match(await drawer.getByTestId('tracking-drawer-first-touch').innerText(), /instagram/)
    assert.match(await drawer.getByTestId('tracking-drawer-last-touch').innerText(), /google/)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Visitor-only renders zernio_visitor_id cleanly
    await page.getByTestId('tracking-event-inspect-ev_visitor').click()
    await drawer.getByTestId('tracking-drawer-identity-metadata').waitFor()
    assert.match(await drawer.getByTestId('tracking-drawer-identity-metadata').innerText(), /zvis_solo_77/)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Empty context hides entire context section (no blank heading)
    await page.getByTestId('tracking-event-inspect-ev_empty').click()
    await drawer.getByText('empty_ctx_3').waitFor()
    assert.equal(await drawer.getByTestId('tracking-drawer-context-section').count(), 0)
    assert.deepEqual(pageErrors, [])
  })

  test('P2-3, P2-4, P2-5, P2-6, P2-7, P2-8: stale row gate, 409 sync, pagination shrink, unready banner, copy cleanup, and malformed 200 resilience', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())

    let eventsMode: 'normal' | 'page2_shrink_25' | 'page2_shrink_0' | 'malformed' | 'pending_filter' = 'normal'
    let pendingFilterGate = deferred<{ status: number; json: unknown }>()
    let evtAStatus: 'failed' | 'sent' = 'failed'

    const page1Events = Array.from({ length: 25 }, (_, i) =>
      makeEvent({
        id: i === 0 ? 'evt_A' : `evt_${i + 1}`,
        event_id: i === 0 ? 'std_pay_A' : `std_pay_${i + 1}`,
        status: i === 0 ? evtAStatus : 'sent',
      })
    )
    const page2Event = makeEvent({ id: 'evt_26', event_id: 'std_pay_26', status: 'failed' })

    const { pageErrors } = await mountCustom(page, {
      overviewHandler: () => ({
        status: 200,
        json: {
          mode: 'test',
          enabled_adapters: [],
          counts: { pending: 1, sent: 24, partial_failed: 0, failed: 1, skipped_dry_run: 0 },
          test_code_configured: false,
          success_rate_24h: null,
          warnings: ['Missing ANALYTICS_ZERNIO_TEST_CODE', 'ANALYTICS_ZERNIO_ENABLED must be true'],
        },
      }),
      eventsHandler: async url => {
        const offset = Number(url.searchParams.get('offset') ?? 0)
        if (eventsMode === 'malformed') {
          return { status: 200, json: {} }
        }
        if (eventsMode === 'pending_filter') {
          return pendingFilterGate.promise
        }
        const rows = [
          makeEvent({ id: 'evt_A', event_id: 'std_pay_A', status: evtAStatus }),
          ...page1Events.slice(1),
        ]
        if (eventsMode === 'normal') {
          const all = [...rows, page2Event]
          return {
            status: 200,
            json: { events: all.slice(offset, offset + 25), count: 26, limit: 25, offset },
          }
        }
        if (eventsMode === 'page2_shrink_25') {
          return {
            status: 200,
            json: { events: rows.slice(offset, offset + 25), count: 25, limit: 25, offset },
          }
        }
        return { status: 200, json: { events: [], count: 0, limit: 25, offset } }
      },
      eventDetailHandler: () => ({
        status: 200,
        json: {
          event: makeEvent({ id: 'evt_A', event_id: 'std_pay_A', status: evtAStatus }),
          deliveries: [],
        },
      }),
      dispatchHandler: () => ({ status: 200, json: { processed: 0 } }),
      replayHandler: () => {
        // Server transitioned evt_A to sent -> returns 409
        evtAStatus = 'sent'
        return { status: 409, json: { code: 'EVENT_NOT_REPLAYABLE' } }
      },
    })

    // P2-5 & P2-6: test mode without adapters/testCode shows Not Ready badge & localized warnings
    await page.getByTestId('tracking-channel-not-ready-badge').waitFor()
    const warningsText = await page.getByTestId('tracking-warnings-alert').innerText()
    assert.match(warningsText, /配置异常：test 模式缺少 ANALYTICS_ZERNIO_TEST_CODE/)
    assert.match(warningsText, /配置异常：非 dry_run 模式必须开启/)

    // P2-5: dispatch returning processed=0 shows truthful toast (NOT "no due events")
    await page.getByTestId('tracking-dispatch-btn').click()
    await page.getByText(/本次处理 0 条事件/).waitFor()

    // P2-3: 409 replay in drawer shows 409 message AND re-syncs drawer so replay button disappears
    await page.getByTestId('tracking-event-inspect-evt_A').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.getByTestId('tracking-drawer-replay-btn').click()
    await page.getByText(/HTTP 409/).waitFor()
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="tracking-drawer-replay-btn"]')
    )
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // P2-4: Go to page 2 (26–26 of 26), then shrink count to 25 -> auto-clamps to page 1 (1–25 of 25), never 26–25!
    await page.getByTestId('tracking-events-next-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-events-range"]')?.textContent ?? '').includes('26–26')
    )
    eventsMode = 'page2_shrink_25'
    await page.getByTestId('tracking-refresh-btn').click()
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="tracking-events-range"]')?.textContent ?? '').includes('1–25')
    )
    assert.doesNotMatch(await page.getByTestId('tracking-events-range').innerText(), /26–25/)

    // Shrink to 0 -> shows 0–0
    eventsMode = 'page2_shrink_0'
    await page.getByTestId('tracking-refresh-btn').click()
    await page.getByTestId('tracking-events-empty').waitFor()
    assert.match(await page.getByTestId('tracking-events-range').innerText(), /0–0/)

    // P2-3: While filter request is pending, old rows cannot be replayed
    eventsMode = 'normal'
    evtAStatus = 'failed'
    await page.getByTestId('tracking-refresh-btn').click()
    await page.getByTestId('tracking-event-replay-evt_A').waitFor()
    eventsMode = 'pending_filter'
    await page.getByTestId('tracking-kpi-sent').click()
    assert.equal(await page.getByTestId('tracking-event-replay-evt_A').isDisabled(), true)
    pendingFilterGate.resolve({ status: 200, json: { events: [], count: 0, limit: 25, offset: 0 } })
    await page.getByTestId('tracking-events-empty').waitFor()

    // P2-7: Copy fallback throwing leaves 0 textarea nodes and shows bilingual failure toast
    eventsMode = 'normal'
    await page.getByTestId('tracking-events-reset-btn').click()
    await page.getByTestId('tracking-event-row-evt_A').waitFor()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('denied')) },
      })
      document.execCommand = () => {
        throw new Error('execCommand blocked')
      }
    })
    await page.getByLabel('复制事件 ID').first().click()
    await page.getByText(/复制失败/).waitFor()
    assert.equal(await page.locator('textarea').count(), 0)

    // P2-8: Malformed 200 {} shows retryable error alert without crashing/unmounting workbench
    eventsMode = 'malformed'
    await page.getByTestId('tracking-refresh-btn').click()
    await page.getByTestId('tracking-events-error').waitFor()
    assert.equal(await page.getByTestId('tracking-workbench').count(), 1)
    assert.deepEqual(pageErrors, [])
  })

  test('read-only tracking staff sees overview and tabs without Dispatch or Replay controls, and zero language/session bars', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { pageErrors } = await mountCustom(page, {
      staffMeBody: makeStaffMe({ superAdmin: false, pages: ['tracking'] }),
    })

    await page.getByTestId('tracking-role-readonly').waitFor()
    await page.getByTestId('tracking-readonly-notice').waitFor()
    await page.getByTestId('tracking-event-row-evt_A').waitFor()

    assert.equal(await page.getByTestId('admin-lang-en').count(), 0)
    assert.equal(await page.getByTestId('admin-lang-zhCN').count(), 0)
    assert.equal(await page.getByTestId('staff-session-bar').count(), 0)
    assert.equal(await page.getByTestId('tracking-dispatch-btn').count(), 0)
    assert.equal(await page.getByTestId('tracking-event-replay-evt_A').count(), 0)

    await page.getByTestId('tracking-event-inspect-evt_A').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.waitFor()
    assert.equal(await drawer.getByTestId('tracking-drawer-replay-btn').count(), 0)
    assert.deepEqual(pageErrors, [])
  })

  test('StaffBoundary enforces 401 redirect, 403 forbidden, page-denied, and 503 unavailable on /app/tracking', async t => {
    const pageDenied = await browser.newPage()
    t.after(() => pageDenied.close())
    await mountCustom(pageDenied, {
      staffMeBody: makeStaffMe({ superAdmin: false, pages: ['orders'] }),
    })
    await pageDenied.getByTestId('staff-boundary-page-denied').waitFor()
    assert.equal(await pageDenied.getByTestId('tracking-workbench').count(), 0)

    const page403 = await browser.newPage()
    t.after(() => page403.close())
    await mountCustom(page403, { staffMeStatus: 403, staffMeBody: { code: 'FORBIDDEN' } })
    await page403.getByTestId('staff-boundary-forbidden').waitFor()

    const page503 = await browser.newPage()
    t.after(() => page503.close())
    await mountCustom(page503, {
      staffMeStatus: 503,
      staffMeBody: { code: 'IAM_UNAVAILABLE' },
    })
    await page503.getByTestId('staff-boundary-unavailable').waitFor()

    const page401 = await browser.newPage()
    t.after(() => page401.close())
    await mountCustom(page401, { staffMeStatus: 401, staffMeBody: { code: 'AUTH_REQUIRED' } })
    await page401.waitForURL(url => url.pathname === '/app/login')
    assert.equal(new URL(page401.url()).searchParams.get('returnTo'), '/app/tracking')
  })
})
