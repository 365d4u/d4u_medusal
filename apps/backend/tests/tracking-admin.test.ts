import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'
import {
  TrackingApiError,
  buildTrackingAttributionsQuery,
  buildTrackingEventsQuery,
  canPerformTrackingWrite,
  collectClickIds,
  formatDurationMs,
  formatSuccessRate,
  formatTrackingAmount,
  isAuthoritativeEvent,
  isEventReplayable,
  mapTrackingErrorMessage,
  trackingApi,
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

function makeStaffMe(options: {
  superAdmin?: unknown
  pages?: string[]
  enabled?: boolean
} = {}) {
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

describe('tracking-api pure helpers & HTTP client', () => {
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

  test('isEventReplayable and isAuthoritativeEvent classify events accurately', () => {
    assert.equal(isEventReplayable('failed'), true)
    assert.equal(isEventReplayable('partial_failed'), true)
    assert.equal(isEventReplayable('skipped_dry_run'), true)
    assert.equal(isEventReplayable('pending'), false)
    assert.equal(isEventReplayable('sent'), false)

    assert.equal(isAuthoritativeEvent('purchase', 'server'), true)
    assert.equal(isAuthoritativeEvent('custom_payment_received', 'server'), true)
    assert.equal(isAuthoritativeEvent('add_to_cart', 'web'), false)
    assert.equal(isAuthoritativeEvent('lead', 'app'), false)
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

    assert.match(
      mapTrackingErrorMessage(new TrackingApiError('Conflict', 409, 'EVENT_NOT_REPLAYABLE'), 'fallback', 'en'),
      /409/
    )
    assert.match(
      mapTrackingErrorMessage(new TrackingApiError('Forbidden', 403, 'FORBIDDEN'), 'fallback', 'zhCN'),
      /403/
    )
  })

  test('trackingApi handles JSON success and structured HTTP errors', async t => {
    const originalFetch = globalThis.fetch
    t.after(() => {
      globalThis.fetch = originalFetch
    })

    const calls: Array<{ url: string; method: string; body?: string }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : undefined })
      if (url === '/admin/tracking/dispatch') {
        return new Response(JSON.stringify({ processed: 3 }), {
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

    const dispatchRes = await trackingApi.dispatch(25)
    assert.equal(dispatchRes.processed, 3)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].body, JSON.stringify({ limit: 25 }))

    await assert.rejects(
      () => trackingApi.replayEvent('ev_conflict'),
      (err: unknown) =>
        err instanceof TrackingApiError && err.status === 409 && err.code === 'EVENT_NOT_REPLAYABLE'
    )
  })
})

describe('/app/tracking Admin UI browser verification', () => {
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

  async function mountTrackingPage(
    page: Page,
    options: {
      staffMeStatus?: number
      staffMeBody?: unknown
      overview?: AdminTrackingOverviewResponse
      events?: TrackingOutboxEvent[]
      eventDetail?: AdminTrackingEventResponse
      attributions?: TrackingAttributionRecord[]
      replayStatus?: number
    } = {}
  ) {
    const requests: Array<{ method: string; path: string; search: string; body?: unknown }> = []
    const pageErrors: Error[] = []
    page.on('pageerror', err => pageErrors.push(err))

    const overviewData: AdminTrackingOverviewResponse = options.overview ?? {
      mode: 'dry_run',
      enabled_adapters: ['zernio'],
      counts: {
        pending: 2,
        sent: 18,
        partial_failed: 1,
        failed: 3,
        skipped_dry_run: 5,
      },
      test_code_configured: true,
      success_rate_24h: 0.947,
      warnings: ['Dry run only. No network delivery.'],
    }
    const eventsData = options.events ?? [
      makeEvent({ id: 'outbox_failed_1', event_id: 'std_pay_pay_fail_01', status: 'failed' }),
      makeEvent({
        id: 'outbox_dry_2',
        event_id: 'cst_pay_tranche_02',
        event_name: 'custom_payment_received',
        order_type: 'custom',
        payment_stage: 'custom_deposit',
        value_cents: 50000,
        status: 'skipped_dry_run',
        last_error: null,
      }),
      makeEvent({
        id: 'outbox_sent_3',
        event_id: 'web_add_to_cart_03',
        event_name: 'add_to_cart',
        source: 'web',
        order_type: null,
        payment_stage: null,
        value_cents: null,
        status: 'sent',
        last_error: null,
      }),
    ]
    const detailData: AdminTrackingEventResponse = options.eventDetail ?? {
      event: eventsData[0],
      deliveries: [
        {
          id: 'deliv_01',
          outbox_event_id: eventsData[0].id,
          event_id: eventsData[0].event_id,
          adapter: 'zernio',
          mode: 'dry_run',
          status: 'partial_failed',
          http_status: 207,
          request_summary_json: {
            method: 'POST',
            path: '/v2/tracking/events',
            idempotencyKey: eventsData[0].event_id,
            body: {
              events: [{ eventName: 'Purchase', user: { email: 'sha256_hashed_demo' } }],
            },
          },
          response_summary_json: {
            failures: ['meta_capi Invalid fbc parameter'],
          },
          error_message: 'meta_capi Invalid fbc parameter',
          duration_ms: 148,
          created_at: '2026-12-15T10:05:00.000Z',
        },
      ],
    }
    const attributionsData = options.attributions ?? [makeAttribution()]

    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      const method = route.request().method()
      if (url.pathname === '/app/tracking' || url.pathname === '/app/login') {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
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
        return route.fulfill({
          status: options.staffMeStatus ?? 200,
          json: options.staffMeBody ?? makeStaffMe({ superAdmin: true }),
        })
      }
      if (url.pathname === '/admin/tracking/overview') {
        return route.fulfill({ status: 200, json: overviewData })
      }
      if (url.pathname === '/admin/tracking/events' && method === 'GET') {
        const statusParam = url.searchParams.get('status')
        const filtered = statusParam
          ? eventsData.filter(ev => ev.status === statusParam)
          : eventsData
        const res: AdminTrackingEventsResponse = {
          events: filtered,
          count: filtered.length,
          limit: 25,
          offset: 0,
        }
        return route.fulfill({ status: 200, json: res })
      }
      if (url.pathname === '/admin/tracking/dispatch' && method === 'POST') {
        return route.fulfill({ status: 200, json: { processed: 2 } })
      }
      if (/^\/admin\/tracking\/events\/[^/]+\/replay$/.test(url.pathname) && method === 'POST') {
        if (options.replayStatus && options.replayStatus !== 200) {
          return route.fulfill({
            status: options.replayStatus,
            json: { code: 'EVENT_NOT_REPLAYABLE' },
          })
        }
        return route.fulfill({
          status: 200,
          json: { event_id: eventsData[0].event_id, processed: 1 },
        })
      }
      if (/^\/admin\/tracking\/events\/[^/]+$/.test(url.pathname) && method === 'GET') {
        return route.fulfill({ status: 200, json: detailData })
      }
      if (url.pathname === '/admin/tracking/attributions' && method === 'GET') {
        const res: AdminTrackingAttributionsResponse = {
          attributions: attributionsData,
          count: attributionsData.length,
          limit: 25,
          offset: 0,
        }
        return route.fulfill({ status: 200, json: res })
      }
      return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } })
    })

    await page.goto('https://admin.invalid/app/tracking')
    await page.addScriptTag({ content: bundle, type: 'module' })
    return { requests, pageErrors }
  }

  test('super admin sees safety posture, KPI filter, dispatch, drawer logs, safe replay, attributions, and bilingual i18n without language bar', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { requests, pageErrors } = await mountTrackingPage(page)

    await page.getByTestId('tracking-mode-banner').waitFor()
    const bodyText = await page.locator('body').innerText()
    assert.match(bodyText, /DRY RUN/)
    assert.match(bodyText, /本地空跑模式/)
    assert.match(bodyText, /Dry run only\. No network delivery\./)
    assert.match(bodyText, /94\.7%/)

    // Never renders duplicate language switch or StaffSessionBar
    assert.equal(await page.getByTestId('admin-lang-en').count(), 0)
    assert.equal(await page.getByTestId('admin-lang-zhCN').count(), 0)
    assert.equal(await page.getByTestId('staff-session-bar').count(), 0)

    // Super admin sees Dispatch and Replay on replayable rows only
    assert.equal(await page.getByTestId('tracking-dispatch-btn').count(), 1)
    assert.equal(await page.getByTestId('tracking-event-replay-outbox_failed_1').count(), 1)
    assert.equal(await page.getByTestId('tracking-event-replay-outbox_dry_2').count(), 1)
    assert.equal(await page.getByTestId('tracking-event-replay-outbox_sent_3').count(), 0)

    // Click KPI card to filter by failed status
    await page.getByTestId('tracking-kpi-failed').click()
    await page.waitForFunction(() => !document.body.innerText.includes('web_add_to_cart_03'))
    assert.ok(requests.some(r => r.path === '/admin/tracking/events' && r.search.includes('status=failed')))

    // Dispatch outbox
    await page.getByTestId('tracking-dispatch-btn').click()
    await page.getByText(/已成功消费 2 条到期 Outbox 事件/).waitFor()
    assert.ok(requests.some(r => r.path === '/admin/tracking/dispatch' && r.method === 'POST'))

    // Inspect event detail drawer & expand scrubbed Zernio JSON
    await page.getByTestId('tracking-event-inspect-outbox_failed_1').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.waitFor()
    await drawer.getByText(/meta_capi Invalid fbc parameter/).waitFor()
    await drawer.getByTestId('tracking-delivery-req-deliv_01').locator('button').first().click()
    await drawer.getByText(/sha256_hashed_demo/).waitFor()

    // Safe replay inside drawer
    await drawer.getByTestId('tracking-drawer-replay-btn').click()
    await page.getByText(/已沿用原 event_id 安全重放事件/).waitFor()
    assert.ok(
      requests.some(
        r => r.path === '/admin/tracking/events/outbox_failed_1/replay' && r.method === 'POST'
      )
    )
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })

    // Switch to Attributions tab and open attribution detail drawer
    await page.getByTestId('tracking-tab-attributions').click()
    await page.getByTestId('tracking-attr-row-attr_01').waitFor()
    assert.match(await page.getByTestId('tracking-attr-lock-attr_01').innerText(), /已锁定/)
    await page.getByTestId('tracking-attr-inspect-attr_01').click()
    const attrDrawer = page.getByTestId('tracking-attribution-drawer')
    await attrDrawer.waitFor()
    assert.match(await attrDrawer.innerText(), /crm_contact_42/)
    assert.match(await attrDrawer.innerText(), /\/custom-jewelry/)
    await page.keyboard.press('Escape')
    await attrDrawer.waitFor({ state: 'detached' })

    // Switch i18next locale to English and confirm automatic reactive translation
    await page.evaluate(() => (window as any).__setTrackingTestLocale('en'))
    await page.getByText('Tracking & First-Party Attribution').waitFor()
    assert.match(await page.getByTestId('tracking-mode-banner').innerText(), /Local Dry-Run Mode/)
    assert.equal(await page.getByTestId('admin-lang-en').count(), 0)
    assert.deepEqual(pageErrors, [])
  })

  test('read-only tracking staff sees overview and tabs without Dispatch or Replay controls', async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const { pageErrors } = await mountTrackingPage(page, {
      staffMeBody: makeStaffMe({ superAdmin: false, pages: ['tracking'] }),
    })

    await page.getByTestId('tracking-role-readonly').waitFor()
    await page.getByTestId('tracking-readonly-notice').waitFor()
    await page.getByTestId('tracking-event-row-outbox_failed_1').waitFor()

    assert.equal(await page.getByTestId('tracking-dispatch-btn').count(), 0)
    assert.equal(await page.getByTestId('tracking-event-replay-outbox_failed_1').count(), 0)

    await page.getByTestId('tracking-event-inspect-outbox_failed_1').click()
    const drawer = page.getByTestId('tracking-event-drawer')
    await drawer.waitFor()
    assert.equal(await drawer.getByTestId('tracking-drawer-replay-btn').count(), 0)
    assert.deepEqual(pageErrors, [])
  })

  test('StaffBoundary enforces 401 redirect, 403 forbidden, page-denied, and 503 unavailable on /app/tracking', async t => {
    // Missing tracking page grant -> page denied
    const pageDenied = await browser.newPage()
    t.after(() => pageDenied.close())
    await mountTrackingPage(pageDenied, {
      staffMeBody: makeStaffMe({ superAdmin: false, pages: ['orders'] }),
    })
    await pageDenied.getByTestId('staff-boundary-page-denied').waitFor()
    assert.equal(await pageDenied.getByTestId('tracking-workbench').count(), 0)

    // 403 forbidden
    const page403 = await browser.newPage()
    t.after(() => page403.close())
    await mountTrackingPage(page403, { staffMeStatus: 403, staffMeBody: { code: 'FORBIDDEN' } })
    await page403.getByTestId('staff-boundary-forbidden').waitFor()

    // 503 IAM unavailable
    const page503 = await browser.newPage()
    t.after(() => page503.close())
    await mountTrackingPage(page503, {
      staffMeStatus: 503,
      staffMeBody: { code: 'IAM_UNAVAILABLE' },
    })
    await page503.getByTestId('staff-boundary-unavailable').waitFor()

    // 401 unauthorized -> redirects to /app/login?returnTo=%2Fapp%2Ftracking
    const page401 = await browser.newPage()
    t.after(() => page401.close())
    await mountTrackingPage(page401, { staffMeStatus: 401, staffMeBody: { code: 'AUTH_REQUIRED' } })
    await page401.waitForURL(url => url.pathname === '/app/login')
    assert.equal(new URL(page401.url()).searchParams.get('returnTo'), '/app/tracking')
  })
})
