import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import {
  MOBILE_TABBAR_ORDERS_TOOLTIP_DELAY_MS,
  MOBILE_TABBAR_ORDERS_TOOLTIP_DURATION_MS,
  MOBILE_TABBAR_ORDERS_TOOLTIP_SCROLL_THRESHOLD_PX,
  MOBILE_TABBAR_ORDERS_TOOLTIP_STORAGE_KEY,
  hasPreviewOrdersTooltipParam,
  hasSeenOrdersTabTooltip,
  markOrdersTabTooltipSeen,
  shouldShowOrdersTabTooltip,
} from '../src/lib/mobile-tabbar.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.resolve(WEB_ROOT, 'src')

describe('Item 578 Unit: Mobile Tab Bar Orders "Find your order" Tooltip Helpers & Guards', () => {
  it('enforces exact timing, scroll threshold, and storage constants', () => {
    assert.equal(MOBILE_TABBAR_ORDERS_TOOLTIP_STORAGE_KEY, 'd4u_orders_tab_tooltip_seen')
    assert.equal(MOBILE_TABBAR_ORDERS_TOOLTIP_DELAY_MS, 800)
    assert.equal(MOBILE_TABBAR_ORDERS_TOOLTIP_DURATION_MS, 5000)
    assert.equal(MOBILE_TABBAR_ORDERS_TOOLTIP_SCROLL_THRESHOLD_PX, 40)
  })

  it('triggers only on eligible mobile Tab Bar routes and suppresses /account/products and /account/orders (and subroutes)', () => {
    for (const eligible of [
      '/',
      '/shop',
      '/product/moissanite-cuban-chain',
      '/cart',
      '/about',
      '/account',
      '/account/chat-history',
      '/account/wishlist',
    ]) {
      assert.equal(
        shouldShowOrdersTabTooltip(eligible),
        true,
        `Expected Orders tooltip eligible on ${eligible}`
      )
    }

    for (const suppressed of [
      '/account/products',
      '/account/products/',
      '/account/products/extra',
      '/account/orders',
      '/account/orders/',
      '/account/orders/ord_123',
      '/checkout',
      '/pay/tok_abc',
      '/payit/1/secret',
      '/preview/landing/drf_1',
      '/account/login',
      '',
      null,
      undefined,
    ]) {
      assert.equal(
        shouldShowOrdersTabTooltip(suppressed),
        false,
        `Expected Orders tooltip suppressed on ${String(suppressed)}`
      )
    }
  })

  it('reads/writes sessionStorage safely and degrades gracefully when storage throws', () => {
    const store = new Map<string, string>()
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
    }
    assert.equal(hasSeenOrdersTabTooltip(mockStorage), false)
    markOrdersTabTooltipSeen(mockStorage)
    assert.equal(hasSeenOrdersTabTooltip(mockStorage), true)
    assert.equal(store.get(MOBILE_TABBAR_ORDERS_TOOLTIP_STORAGE_KEY), '1')

    const brokenStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    assert.equal(hasSeenOrdersTabTooltip(brokenStorage), false)
    assert.doesNotThrow(() => markOrdersTabTooltipSeen(brokenStorage))
  })

  it('recognizes ?preview_orders_tip=1 strictly for local preview re-triggering', () => {
    assert.equal(hasPreviewOrdersTooltipParam('?preview_orders_tip=1'), true)
    assert.equal(hasPreviewOrdersTooltipParam('?foo=bar&preview_orders_tip=1'), true)
    assert.equal(hasPreviewOrdersTooltipParam('?preview_orders_tip=0'), false)
    assert.equal(hasPreviewOrdersTooltipParam(''), false)
    assert.equal(hasPreviewOrdersTooltipParam(null), false)
  })

  it('enforces obsidian luxury callout copy with zero blur on tooltip and scoped frosted-glass pill dock in MobileBottomTabBar.tsx', () => {
    const src = readFileSync(
      path.join(SRC_ROOT, 'components/layout/MobileBottomTabBar.tsx'),
      'utf8'
    )
    assert.ok(src.includes('Find My Order'))
    assert.ok(src.includes('Track orders, CAD &amp; shipping'))
    assert.ok(src.includes('mobile-tab-orders-tooltip'))
    assert.ok(src.includes('mobile-tab-orders-tooltip-progress'))
    // Tooltip itself must remain strictly solid #0B0B0B with zero backdrop-blur
    const tooltipMatch = src.match(/data-testid="mobile-tab-orders-tooltip"[\s\S]*?<\/button>/)
    assert.ok(tooltipMatch, 'Orders tooltip button markup must exist')
    assert.equal(/backdrop-blur|backdrop-filter/i.test(tooltipMatch[0]), false)
  })
})

describe('Item 578 E2E: Mobile Tab Bar "Find your order" Tooltip Lifecycle & Interactions', () => {
  const host = '127.0.0.1'
  let medusa: http.Server
  let nextProc: ChildProcess | null = null
  let browser: Browser | null = null
  let origin = ''

  before(async () => {
    medusa = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ products: [], count: 0, items: [], reviews: [] }))
    })
    medusa.listen(0, host)
    await once(medusa, 'listening')
    const addr = medusa.address()
    assert.ok(addr && typeof addr !== 'string')
    const medusaUrl = `http://${host}:${addr.port}`

    const nextBin = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    nextProc = spawn(process.execPath, [nextBin, 'start', '-H', host, '-p', '0'], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        MEDUSA_BACKEND_URL: medusaUrl,
        MEDUSA_PUBLISHABLE_KEY: 'pk_item578_e2e',
      },
    })

    origin = await new Promise<string>((resolve, reject) => {
      let log = ''
      const fail = () => {
        clearTimeout(timeout)
        reject(new Error(`next start failed:\n${log}`))
      }
      const timeout = setTimeout(fail, 25_000)
      nextProc!.once('error', fail)
      nextProc!.once('exit', fail)
      nextProc!.stderr?.on('data', (chunk) => {
        log += chunk
      })
      nextProc!.stdout?.on('data', (chunk) => {
        log += chunk
        const match = log.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (match && log.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(match[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (
      nextProc?.pid &&
      nextProc.exitCode === null &&
      nextProc.signalCode === null
    ) {
      const stopped = once(nextProc, 'exit')
      nextProc.kill('SIGTERM')
      const force = setTimeout(() => nextProc?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
  })

  async function newMobilePage() {
    const context = await browser!.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    // Keep networkidle independent of external CDN and analytics availability.
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    )
    const page = await context.newPage()
    return { context, page }
  }

  it('appears after 800ms delay as an Obsidian Luxury Callout anchored above Orders, auto-hides after 5000ms, and enforces sessionStorage once-per-session cap (with ?preview_orders_tip=1 override)', async () => {
    const { context, page } = await newMobilePage()
    try {
      await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' })
      await page.getByTestId('mobile-bottom-tabbar').waitFor({ state: 'visible' })

      // Must NOT render immediately at mount (delayed 800ms)
      assert.equal(await page.getByTestId('mobile-tab-orders-tooltip').count(), 0)

      // Appears after ~800ms
      const tooltip = page.getByTestId('mobile-tab-orders-tooltip')
      await tooltip.waitFor({ state: 'visible', timeout: 2500 })
      const text = (await tooltip.innerText()).trim()
      assert.match(text, /Find My Order/)
      assert.match(text, /Track orders, CAD & shipping/)

      // Visual & alignment assertions: solid #0B0B0B, warm border #2C2720, zero blur, safe right margin, arrow centered above Orders tab
      // Playwright considers the card visible while its container is still sliding in.
      await page.waitForFunction(() => {
        const container = document.querySelector('[data-testid="mobile-tab-orders-tooltip-container"]')
        return container && getComputedStyle(container).opacity === '1'
      }, undefined, { timeout: 1500 })
      const geometry = await page.evaluate(() => {
        const tip = document.querySelector('[data-testid="mobile-tab-orders-tooltip"]')!
        const arrow = document.querySelector('[data-testid="mobile-tab-orders-tooltip-arrow"]')!
        const progress = document.querySelector('[data-testid="mobile-tab-orders-tooltip-progress"]')!
        const ordersTab = document.querySelector('[data-testid="mobile-tab-orders"]')!
        const dock = document.querySelector('[data-testid="mobile-bottom-tabbar-dock"]')!
        const tipRect = tip.getBoundingClientRect()
        const arrowRect = arrow.getBoundingClientRect()
        const ordersRect = ordersTab.getBoundingClientRect()
        const dockRect = dock.getBoundingClientRect()
        const style = getComputedStyle(tip)
        const progressStyle = getComputedStyle(progress)
        return {
          bg: style.backgroundColor,
          borderColor: style.borderTopColor,
          color: style.color,
          backdropFilter: style.backdropFilter || 'none',
          width: Math.round(tipRect.width),
          rightMargin: Math.round(window.innerWidth - tipRect.right),
          arrowCenterDelta: Math.abs(
            arrowRect.left + arrowRect.width / 2 - (ordersRect.left + ordersRect.width / 2)
          ),
          gapAboveDock: dockRect.top - tipRect.bottom,
          progressBg: progressStyle.backgroundColor,
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
          seenFlag: window.sessionStorage.getItem('d4u_orders_tab_tooltip_seen'),
        }
      })
      assert.equal(geometry.bg, 'rgb(11, 11, 11)')
      assert.equal(geometry.borderColor, 'rgb(44, 39, 32)')
      assert.equal(geometry.color, 'rgb(255, 255, 255)')
      assert.equal(geometry.backdropFilter, 'none')
      assert.equal(geometry.progressBg, 'rgb(197, 160, 89)')
      assert.ok(
        geometry.width >= 236 && geometry.width <= 252,
        `Callout card width must be 236–252px (got ${geometry.width}px)`
      )
      assert.ok(
        geometry.rightMargin >= 11 && geometry.rightMargin <= 14,
        `Callout card right margin must stay ~12px from viewport right edge (got ${geometry.rightMargin}px)`
      )
      assert.ok(
        geometry.arrowCenterDelta <= 4,
        `Tooltip arrow center must align with Orders tab center (delta=${geometry.arrowCenterDelta}px)`
      )
      assert.ok(
        geometry.gapAboveDock >= 10 && geometry.gapAboveDock <= 20,
        `Tooltip must sit cleanly above dock (gap=${geometry.gapAboveDock}px)`
      )
      assert.ok(geometry.overflowX <= 1)
      assert.equal(geometry.seenFlag, '1')

      // Auto-hides after 5000ms + exit transition and unmounts completely from DOM
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="mobile-tab-orders-tooltip"]'),
        undefined,
        { timeout: 7000 }
      )
      assert.equal(await tooltip.count(), 0)

      // Reloading in the same session must NOT re-trigger
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForTimeout(1100)
      assert.equal(await tooltip.count(), 0)

      // ?preview_orders_tip=1 allows local demo re-triggering
      await page.goto(`${origin}/?preview_orders_tip=1`, { waitUntil: 'domcontentloaded' })
      await tooltip.waitFor({ state: 'visible', timeout: 2500 })
      assert.match((await tooltip.innerText()).trim(), /Find My Order/)
    } finally {
      await context.close()
    }
  })

  it('dismisses early when scrolling > 40px and navigates to /account/orders when clicked', async () => {
    const { context, page } = await newMobilePage()
    try {
      await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
      const tooltip = page.getByTestId('mobile-tab-orders-tooltip')
      await tooltip.waitFor({ state: 'visible', timeout: 2500 })

      // Scroll > 40px dismisses tooltip early
      await page.evaluate(() => window.scrollTo({ top: 120, behavior: 'instant' }))
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="mobile-tab-orders-tooltip"]'),
        undefined,
        { timeout: 1500 }
      )
      assert.equal(
        await page.evaluate(() =>
          window.sessionStorage.getItem('d4u_orders_tab_tooltip_seen')
        ),
        '1'
      )

      // Clicking tooltip closes it and navigates directly to /account/orders
      await page.goto(`${origin}/?preview_orders_tip=1`, { waitUntil: 'networkidle' })
      await tooltip.waitFor({ state: 'visible', timeout: 2500 })
      await Promise.all([
        page.waitForURL('**/account/orders**', { timeout: 5000 }),
        tooltip.click(),
      ])
      assert.equal(await tooltip.count(), 0)
    } finally {
      await context.close()
    }
  })

  it('never triggers on /account/products or /account/orders', async () => {
    const { context, page } = await newMobilePage()
    try {
      // Mock authenticated session so /account/products & /account/orders stay mounted without redirecting to /account/login
      await page.route('**/account/api/auth/session', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            authenticated: true,
            customer: { id: 'cus_578', email: 'vip@365d4u.com', first_name: 'VIP' },
          }),
        })
      )
      await page.route('**/account/api/unified-orders**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ orders: [], count: 0, limit: 20, offset: 0 }),
        })
      )
      await page.route('**/account/api/studio-orders**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ orders: [], native_orders: [] }),
        })
      )
      await page.route('**/account/api/order-center/orders**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ orders: [], count: 0 }),
        })
      )

      for (const suppressedPath of ['/account/products', '/account/orders']) {
        await page.goto(`${origin}${suppressedPath}`, { waitUntil: 'domcontentloaded' })
        await page.getByTestId('mobile-bottom-tabbar').waitFor({ state: 'visible' })
        await page.waitForTimeout(1100)
        assert.equal(
          await page.getByTestId('mobile-tab-orders-tooltip').count(),
          0,
          `Tooltip must not appear on ${suppressedPath}`
        )
      }
    } finally {
      await context.close()
    }
  })
})
