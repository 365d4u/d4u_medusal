import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import type {
  CatalogFeedAuditReport,
  CatalogFeedPlatform,
  CatalogFeedPlatformStatus,
  CatalogFeedSampleItem,
} from '../../../../packages/contracts/src/catalog-feeds.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.status > 0) return
    } catch {
      // Wait for server bind
    }
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        resolve({})
      }
    })
  })
}

function createCatalogFeedsMockMedusa() {
  let generatedAt = '2026-12-28T03:00:00.000Z'
  let refreshCount = 0
  const recordedQueries: string[] = []

  const makePlatformStatus = (platform: CatalogFeedPlatform): CatalogFeedPlatformStatus => ({
    platform,
    feed_path: `/feeds/${platform}.xml`,
    feed_url: `https://www.365d4u.com/feeds/${platform}.xml`,
    item_count: 142 + refreshCount,
    product_count: 48,
    excluded_count: 7,
    exclusion_breakdown: {
      missing_valid_image: 3,
      missing_usd_price: 2,
      custom_quote_excluded: 2,
    },
    content_id_strategy:
      'Standard g:id = variant.id (one item per variant), custom_quote g:id = product.id (one per PDP), g:item_group_id = product.id.',
    include_custom_default: false,
    cached: refreshCount === 0,
    generated_at: generatedAt,
    cache_ttl_seconds: 900,
    etag: `"etag_${platform}_${refreshCount}"`,
  })

  const standardSampleItems: CatalogFeedSampleItem[] = [
    {
      id: 'variant_01J_CUBAN_18',
      item_group_id: 'prod_01J_CUBAN',
      title: '12mm Iced Cuban Link Chain - 18 inch',
      description: 'Hand-set VVS moissanite Cuban link chain.',
      link: 'https://www.365d4u.com/product/12mm-iced-cuban-link-chain',
      image_link:
        'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" fill="%23e5e5e5"/></svg>',
      additional_image_links: [],
      availability: 'in_stock',
      price: '499.00 USD',
      sale_price: '399.00 USD',
      brand: '365D4U',
      condition: 'new',
      identifier_exists: 'no',
      google_product_category: 'Apparel & Accessories > Jewelry > Necklaces',
      product_type: 'Ready To Ship > Chains',
      color: 'White Gold',
      size: '18 in',
      shipping: { country: 'US', price: '0.00 USD' },
      custom_label_0: 'ready_to_ship',
      custom_label_1: 'chains',
      custom_label_2: '300_to_1000',
      custom_label_3: 'on_sale',
      custom_label_4: 'featured',
    },
    {
      id: 'variant_01J_RING_9',
      item_group_id: 'prod_01J_RING',
      title: 'Championship Signet Ring - Size 9',
      description: 'Heavyweight sterling silver signet ring.',
      link: 'https://www.365d4u.com/product/championship-signet-ring',
      image_link:
        'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" fill="%23d4d4d4"/></svg>',
      additional_image_links: [],
      availability: 'out_of_stock',
      price: '249.00 USD',
      brand: '365D4U',
      condition: 'new',
      identifier_exists: 'no',
      google_product_category: 'Apparel & Accessories > Jewelry > Rings',
      product_type: 'Ready To Ship > Rings',
      size: '9',
      shipping: { country: 'US', price: '35.00 USD' },
      custom_label_0: 'ready_to_ship',
      custom_label_1: 'rings',
      custom_label_2: 'under_300',
      custom_label_3: 'regular',
      custom_label_4: 'standard',
    },
  ]

  const customSampleItem: CatalogFeedSampleItem = {
    id: 'prod_01J_CUSTOM_PENDANT',
    item_group_id: 'prod_01J_CUSTOM_PENDANT',
    title: 'Custom Logo Diamond Pendant (Estimated)',
    description: 'Bespoke custom jewelry piece crafted to order.',
    link: 'https://www.365d4u.com/product/custom-logo-diamond-pendant',
    image_link:
      'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" fill="%23cccccc"/></svg>',
    additional_image_links: [],
    availability: 'in_stock',
    price: '1680.00 USD',
    brand: '365D4U',
    condition: 'new',
    identifier_exists: 'no',
    google_product_category: 'Apparel & Accessories > Jewelry > Charms & Pendants',
    product_type: 'Custom > Pendants',
    shipping: { country: 'US', price: '0.00 USD' },
    custom_label_0: 'custom_jewelry',
    custom_label_1: 'pendants',
    custom_label_2: 'over_1000',
    custom_label_3: 'regular',
    custom_label_4: 'featured',
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = reqUrl.pathname
    const method = (req.method || 'GET').toUpperCase()
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.email === 'manager@365d4u.com') return sendJson(200, { token: 'tok_manager' })
      if (body.email === 'viewer@365d4u.com') return sendJson(200, { token: 'tok_viewer' })
      return sendJson(401, { message: 'Invalid credentials' })
    }

    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return sendJson(401, { code: 'UNAUTHORIZED' })
    const isManager = token === 'tok_manager'

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: false,
          pages: isManager ? ['tracking', 'tracking-manage'] : ['tracking'],
          create_invoices: false,
          manage_payment_limit: false,
          custom_order_role: 'staff',
        },
        auth_provider: 'feishu',
        iam_profile: {
          subject: isManager ? 'sub_mgr' : 'sub_view',
          display_name: isManager ? 'Feed Manager' : 'Feed Viewer',
          email: isManager ? 'manager@365d4u.com' : 'viewer@365d4u.com',
          avatar_url: null,
        },
        pages: [],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: {
          id: isManager ? 'usr_mgr' : 'usr_view',
          email: isManager ? 'manager@365d4u.com' : 'viewer@365d4u.com',
          first_name: isManager ? 'Feed' : 'Readonly',
          last_name: 'Staff',
        },
      })
    }

    if (pathname === '/admin/tracking/overview' && method === 'GET') {
      return sendJson(200, {
        mode: 'test',
        enabled_adapters: ['ga4_mp'],
        counts: { pending: 0, sent: 10, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
        test_code_configured: true,
        success_rate_24h: 1,
        warnings: [],
      })
    }

    if (pathname === '/admin/tracking/events' && method === 'GET') {
      return sendJson(200, { events: [], count: 0, limit: 25, offset: 0 })
    }

    if (pathname === '/admin/tracking/attributions' && method === 'GET') {
      return sendJson(200, { attributions: [], count: 0, limit: 25, offset: 0 })
    }

    if (pathname === '/admin/tracking/feeds/status' && method === 'GET') {
      return sendJson(200, {
        platforms: [
          makePlatformStatus('google'),
          makePlatformStatus('meta'),
          makePlatformStatus('pinterest'),
        ],
      })
    }

    if (pathname === '/admin/tracking/feeds/audit' && method === 'GET') {
      recordedQueries.push(`${pathname}${reqUrl.search}`)
      const platform = (reqUrl.searchParams.get('platform') || 'google') as CatalogFeedPlatform
      const includeCustom = platform !== 'google' && reqUrl.searchParams.get('include_custom') === '1'
      const status = makePlatformStatus(platform)
      const excluded = includeCustom
        ? [
            {
              product_id: 'prod_no_img',
              handle: 'gold-tennis-bracelet-draft',
              title: 'Gold Tennis Bracelet',
              reason: 'missing_valid_image' as const,
              detail: 'Product has no public CDN raster image.',
            },
          ]
        : [
            {
              product_id: 'prod_no_img',
              handle: 'gold-tennis-bracelet-draft',
              title: 'Gold Tennis Bracelet',
              reason: 'missing_valid_image' as const,
              detail: 'Product has no public CDN raster image.',
            },
            {
              product_id: 'prod_custom_only',
              handle: 'custom-logo-diamond-pendant',
              title: 'Custom Logo Diamond Pendant',
              reason: 'custom_quote_excluded' as const,
              detail: 'Custom quote product excluded from standard ready-to-ship feed.',
            },
          ]
      const report: CatalogFeedAuditReport = {
        ...status,
        include_custom: includeCustom,
        excluded_count: excluded.length,
        health: {
          image_rate: 1,
          multi_image_rate: 0.75,
          sale_count: 14,
          category_coverage: 0.94,
        },
        excluded,
        limit: Number(reqUrl.searchParams.get('limit') || '50'),
      }
      return sendJson(200, report)
    }

    if (pathname === '/admin/tracking/feeds/sample' && method === 'GET') {
      recordedQueries.push(`${pathname}${reqUrl.search}`)
      const platform = (reqUrl.searchParams.get('platform') || 'google') as CatalogFeedPlatform
      const includeCustom = platform !== 'google' && reqUrl.searchParams.get('include_custom') === '1'
      const items = includeCustom
        ? [...standardSampleItems, customSampleItem]
        : standardSampleItems
      return sendJson(200, {
        platform,
        include_custom: includeCustom,
        item_count: includeCustom ? 155 : 142 + refreshCount,
        items,
      })
    }

    if (pathname === '/admin/tracking/feeds/refresh' && method === 'POST') {
      if (!isManager) return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      assert.deepEqual(body, {})
      refreshCount += 1
      generatedAt = '2026-12-28T03:15:00.000Z'
      return sendJson(200, {
        platforms: [
          makePlatformStatus('google'),
          makePlatformStatus('meta'),
          makePlatformStatus('pinterest'),
        ],
        revalidation: { status: 'succeeded', elapsed_ms: 42 },
      })
    }

    return sendJson(404, { message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return {
    server,
    getRefreshCount: () => refreshCount,
    recordedQueries,
  }
}

test('Catalog Feeds admin workbench E2E: cards, copy, audit/sample switching, refresh, bilingual, read-only, and 390px mobile layout', async () => {
  const mock = createCatalogFeedsMockMedusa()
  const mockPort = await getFreePort()
  await new Promise<void>(resolve => mock.server.listen(mockPort, '127.0.0.1', resolve))

  const adminPort = await getFreePort()
  const adminBaseUrl = `http://127.0.0.1:${adminPort}`
  let nextProc: ChildProcess | null = null

  try {
    nextProc = spawn(
      process.execPath,
      [
        path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next'),
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        String(adminPort),
      ],
      {
        cwd: ADMIN_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
          ADMIN_EMERGENCY_PASSWORD_LOGIN: '1',
        },
        stdio: 'ignore',
      }
    )

    await waitForHttp(`${adminBaseUrl}/login`)

    const browser = await chromium.launch({ headless: true })
    try {
      // =========================================================================
      // 1. Manager flow (desktop 1440px + bilingual + 390px mobile overflow check)
      // =========================================================================
      const mgrContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        permissions: ['clipboard-read', 'clipboard-write'],
      })
      const page = await mgrContext.newPage()
      const consoleErrors: string[] = []
      const pageErrors: string[] = []
      page.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      page.on('pageerror', err => pageErrors.push(err.message))

      const mgrLogin = await page.request.post(`${adminBaseUrl}/api/auth/login`, {
        data: { email: 'manager@365d4u.com', password: 'demo' },
        headers: { Origin: adminBaseUrl },
      })
      assert.equal(mgrLogin.status(), 200)

      await page.goto(`${adminBaseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })
      await page.getByTestId('tracking-tab-feeds').click()
      await page.getByTestId('catalog-feeds-cards-grid').waitFor({ state: 'visible' })

      // Verify all 3 platform cards render with correct URLs and custom copy items
      assert.equal(
        await page.getByTestId('catalog-feed-url-google').textContent(),
        'https://www.365d4u.com/feeds/google.xml'
      )
      assert.equal(await page.getByTestId('catalog-feed-copy-custom-google').count(), 0)
      assert.equal(
        await page.getByTestId('catalog-feed-custom-url-meta').textContent(),
        'https://www.365d4u.com/feeds/meta.xml?include_custom=1'
      )
      assert.equal(
        await page.getByTestId('catalog-feed-custom-url-pinterest').textContent(),
        'https://www.365d4u.com/feeds/pinterest.xml?include_custom=1'
      )

      // One-click copy link works
      await page.getByTestId('catalog-feed-copy-google').click()
      await page.getByTestId('catalog-feed-copy-google').getByText('已复制').waitFor({ state: 'visible' })

      // Excluded products & sample items tables render
      await page.getByTestId('catalog-excluded-table').waitFor({ state: 'visible' })
      await page.getByTestId('catalog-sample-table').waitFor({ state: 'visible' })
      assert.equal(await page.getByTestId('catalog-excluded-row-prod_no_img').isVisible(), true)
      assert.equal(await page.getByTestId('catalog-sample-row-variant_01J_CUBAN_18').isVisible(), true)

      // Google disables include_custom toggle
      assert.equal(await page.getByTestId('catalog-audit-include-custom').isDisabled(), true)

      // Switch to Meta and enable include_custom=1
      await page.getByTestId('catalog-audit-platform-meta').click()
      assert.equal(await page.getByTestId('catalog-audit-include-custom').isDisabled(), false)
      await page.getByTestId('catalog-audit-include-custom').click()
      await page.getByTestId('catalog-sample-row-prod_01J_CUSTOM_PENDANT').waitFor({ state: 'visible' })
      assert.ok(
        mock.recordedQueries.some(q => q.includes('platform=meta') && q.includes('include_custom=1')),
        'Expected Meta include_custom=1 audit/sample fetch'
      )

      // Refresh feeds button triggers POST /refresh and updates item count
      await page.getByTestId('catalog-feeds-refresh-btn').click()
      await page.waitForFunction(
        () => document.querySelector('[data-testid="catalog-feed-items-google"]')?.textContent?.trim() === '143',
        undefined,
        { timeout: 10_000 }
      )
      assert.equal(mock.getRefreshCount(), 1)

      // Desktop layout: zero horizontal page overflow
      const desktopOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
      assert.equal(desktopOverflow, false, 'Desktop layout must have zero horizontal overflow')

      // Switch to English via locale cookie & verify bilingual labels + 390px mobile layout
      await mgrContext.addCookies([
        { name: 'd4u_admin_locale', value: 'en', url: adminBaseUrl },
      ])
      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload({ waitUntil: 'networkidle' })
      await page.getByTestId('tracking-tab-feeds').click()
      await page.getByTestId('catalog-feeds-cards-grid').waitFor({ state: 'visible' })

      assert.match((await page.getByTestId('tracking-tab-feeds').textContent()) ?? '', /Catalog Feeds/)
      await page.getByText('Catalog Feed Subscriptions').waitFor({ state: 'visible' })
      await page.getByText('Excluded Products Audit').waitFor({ state: 'visible' })
      await page.getByText('Sample Feed Items').waitFor({ state: 'visible' })
      await page.getByText('Refresh Feeds').waitFor({ state: 'visible' })

      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
      assert.equal(mobileOverflow, false, '390px mobile layout must have zero horizontal overflow')

      assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
      await mgrContext.close()

      // =========================================================================
      // 2. Read-only viewer flow (can view & copy, Refresh Feeds disabled)
      // =========================================================================
      const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      const viewerPage = await viewerContext.newPage()
      const viewerConsoleErrors: string[] = []
      viewerPage.on('console', msg => {
        if (msg.type() === 'error') viewerConsoleErrors.push(msg.text())
      })

      const viewerLogin = await viewerPage.request.post(`${adminBaseUrl}/api/auth/login`, {
        data: { email: 'viewer@365d4u.com', password: 'demo' },
        headers: { Origin: adminBaseUrl },
      })
      assert.equal(viewerLogin.status(), 200)

      await viewerPage.goto(`${adminBaseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })
      await viewerPage.getByTestId('tracking-tab-feeds').click()
      await viewerPage.getByTestId('catalog-feeds-cards-grid').waitFor({ state: 'visible' })

      assert.equal(await viewerPage.getByTestId('catalog-feeds-readonly-badge').isVisible(), true)
      assert.equal(await viewerPage.getByTestId('catalog-feeds-refresh-btn').isDisabled(), true)
      assert.equal(mock.getRefreshCount(), 1)
      assert.deepEqual(viewerConsoleErrors, [])
      await viewerContext.close()
    } finally {
      await browser.close()
    }
  } finally {
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mock.server.close(() => resolve()))
  }
})
