import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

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
      // Wait for bind
    }
    await new Promise(r => setTimeout(r, 200))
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

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

function createMockMedusaForCoverVideo(mockPortRef: { port: number }) {
  const state = {
    uploadSeq: 0,
    uploadedPutCount: 0,
    savedAttrPayloads: [] as Array<Record<string, unknown>>,
    attrs: {
      specifications: '18K Solid Gold',
      short_description: 'Hand-set VVS Moissanite',
      personal_summary: '',
      checkout_summary: '',
      cd_no: 'CD-319',
      is_semi: false,
      is_ready_to_ship: true,
      semi_deposit: false,
      full_payment_only: false,
      semi_full_payment_only: false,
      show_on_checkout: false,
      sort: 5,
      catalog_cover_video: null as string | null,
      video: 'https://img.365d4u.com/existing-detail.mp4',
    },
  }

  const product = {
    id: 'prod_cover_319',
    title: 'Cuban Link Chain 14mm',
    subtitle: 'Signature VVS Collection',
    handle: 'cuban-link-chain-14mm',
    status: 'published',
    description: 'Handcrafted Cuban link chain.',
    thumbnail: 'https://img.365d4u.com/cuban-thumb.jpg',
    images: [{ id: 'img_1', url: 'https://img.365d4u.com/cuban-thumb.jpg' }],
    categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
    tags: [],
    sales_channels: [{ id: 'sc_default', name: 'Default Sales Channel' }],
    options: [{ id: 'opt_1', title: 'Length', values: [{ id: 'optv_1', value: '20in' }] }],
    variants: [
      {
        id: 'var_1',
        title: '20in',
        sku: 'CUBAN-20',
        prices: [{ id: 'pr_1', amount: 499, currency_code: 'usd' }],
      },
    ],
    metadata: {
      legacy: { video: 'https://img.365d4u.com/existing-detail.mp4' },
    },
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://127.0.0.1:${mockPortRef.port}`)
    const pathname = u.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, payload: unknown, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders })
      res.end(JSON.stringify(payload))
    }

    if (pathname === '/auth/staff/iam/config') {
      return sendJson(200, {
        enabled: true,
        console_iam_enabled: true,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }

    if (pathname === '/admin/staff-access/me') {
      return sendJson(200, {
        authenticated: true,
        auth_mode: 'staff_iam',
        auth_provider: '365d_iam',
        grant: {
          enabled: true,
          super_admin: true,
          pages: ['products', 'orders', 'customers', 'reviews', 'marketing'],
          create_invoices: true,
          manage_payment_limit: true,
          custom_order_role: 'admin',
        },
        iam_profile: {
          subject: 'staff_admin_319',
          display_name: 'Ops Admin',
          email: 'ops@365d4u.com',
          avatar_url: null,
        },
        pages: [{ id: 'products', label: 'Products' }],
        public_config: {
          medusa_admin_url: 'http://127.0.0.1:19000/app',
          storefront_url: 'http://127.0.0.1:13001',
        },
      })
    }

    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, {
        stores: [{ id: 'store_01', default_sales_channel_id: 'sc_default', default_location_id: 'sloc_01' }],
      })
    }

    if (pathname === '/admin/sales-channels' && method === 'GET') {
      return sendJson(200, {
        sales_channels: [{ id: 'sc_default', name: 'Default Sales Channel' }],
        count: 1,
      })
    }

    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, {
        product_categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains', is_active: true, is_internal: false }],
        count: 1,
      })
    }

    if (pathname === '/admin/product-tags' && method === 'GET') {
      return sendJson(200, { product_tags: [], count: 0 })
    }

    if (pathname === '/admin/stock-locations' && method === 'GET') {
      return sendJson(200, { stock_locations: [{ id: 'sloc_01', name: 'Main Warehouse' }], count: 1 })
    }

    if (pathname === '/admin/inventory-items' && method === 'GET') {
      return sendJson(200, { inventory_items: [], count: 0 })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products: [product], count: 1, limit: 25, offset: 0 })
    }

    if (pathname === `/admin/products/${product.id}` && method === 'GET') {
      return sendJson(200, { product })
    }

    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      return sendJson(200, { specs: {} })
    }

    if (pathname === '/admin/custom-orders/product-specs/batch' && method === 'POST') {
      return sendJson(200, { specs: {} })
    }

    if (pathname === `/admin/custom-orders/product-specs/${product.id}` && method === 'GET') {
      return sendJson(200, {
        product_id: product.id,
        spec: null,
        resolved_pricing: {
          pricing_mode: 'standard',
          currency_code: 'usd',
          deposit_cents: null,
          estimated_total_min_cents: null,
          estimated_total_max_cents: null,
          estimated_price_note: null,
          self_serve_deposit_enabled: false,
        },
        source: 'default_standard',
      })
    }

    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      return sendJson(200, {
        product,
        attributes: { ...state.attrs },
      })
    }

    if (pathname === '/admin/store-management/product-attributes' && method === 'POST') {
      const body = await readJsonBody(req)
      state.savedAttrPayloads.push(body)
      const nextAttrs = (body.attributes || {}) as Record<string, unknown>
      const normBaseline = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
      if (
        nextAttrs.expected_catalog_cover_video !== undefined &&
        normBaseline(nextAttrs.expected_catalog_cover_video) !== normBaseline(state.attrs.catalog_cover_video)
      ) {
        return sendJson(409, {
          code: 'PRODUCT_VIDEO_CONFLICT',
          message: 'Home & catalog cover video was updated by another session.',
        })
      }
      if (
        nextAttrs.expected_video !== undefined &&
        normBaseline(nextAttrs.expected_video) !== normBaseline(state.attrs.video)
      ) {
        return sendJson(409, {
          code: 'PRODUCT_VIDEO_CONFLICT',
          message: 'Product detail showcase video was updated by another session.',
        })
      }

      const nextCover =
        nextAttrs.catalog_cover_video === undefined
          ? state.attrs.catalog_cover_video
          : typeof nextAttrs.catalog_cover_video === 'string' && nextAttrs.catalog_cover_video.trim()
            ? nextAttrs.catalog_cover_video.trim()
            : null
      const nextDetail =
        nextAttrs.video === undefined
          ? state.attrs.video
          : typeof nextAttrs.video === 'string'
            ? nextAttrs.video.trim()
            : ''

      if (nextCover && nextDetail && nextCover.toLowerCase() === nextDetail.toLowerCase()) {
        return sendJson(400, {
          message: 'Home & catalog cover video and product detail showcase video cannot use the same video URL.',
        })
      }

      const {
        catalog_cover_video: _c,
        video: _v,
        expected_catalog_cover_video: _ec,
        expected_video: _ev,
        ...restAttrs
      } = nextAttrs

      state.attrs = {
        ...state.attrs,
        ...(restAttrs as Partial<typeof state.attrs>),
        catalog_cover_video: nextCover,
        video: nextDetail,
      }
      return sendJson(200, {
        product: {
          ...product,
          metadata: {
            ...(nextCover ? { catalog_cover_video: nextCover } : {}),
            legacy: { video: state.attrs.video },
          },
        },
      })
    }

    if (pathname === '/admin/r2-video-upload' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.action === 'prepare') {
        state.uploadSeq += 1
        return sendJson(200, {
          url: `http://127.0.0.1:${mockPortRef.port}/mock-video-put/${state.uploadSeq}`,
          headers: { 'content-type': 'video/mp4' },
          receipt: `receipt_${state.uploadSeq}`,
        })
      }
      if (body.action === 'complete') {
        const receipt = String(body.receipt || 'receipt_1')
        return sendJson(200, {
          url: `https://img.365d4u.com/uploaded-${receipt}.mp4`,
          type: 'video',
        })
      }
      return sendJson(400, { message: 'Invalid video upload action' })
    }

    if (pathname.startsWith('/mock-video-put/') && (method === 'PUT' || method === 'OPTIONS')) {
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'PUT, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        })
        res.end()
        return
      }
      await readRawBody(req)
      state.uploadedPutCount += 1
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*' })
      res.end()
      return
    }

    sendJson(404, { message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return { server, state }
}

test('Item 319 Admin Product Videos Card: static guard + independent cover/detail read/upload/save/clear + zero technical jargon', async t => {
  // Static check: no backdrop-blur/backdrop-filter and no user-facing R2 / Cloudflare / 直传 copy in product-editor-sheet
  const sheetSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/components/products/product-editor-sheet.tsx'),
    'utf8'
  )
  assert.equal(/backdrop-blur|backdrop-filter/i.test(sheetSrc), false, 'Must have zero backdrop-blur/filter')
  assert.equal(/Cloudflare R2|直传/.test(sheetSrc), false, 'Must not contain Cloudflare R2 or 直传 copy')

  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state } = createMockMedusaForCoverVideo({ port: mockPort })

  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', () => resolve()))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
  let nextProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    nextProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(adminPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
        STAFF_CONSOLE_BFF_SECRET: 'test-bff-secret-item319',
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: 'pipe',
    })

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addCookies([
      {
        name: 'd4u_console_iam_sid',
        value: 'iam_sid_admin_319',
        url: baseUrl,
      },
    ])
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    // Stub external CDN preview fetches cleanly so fake fixture URLs don't log 404 console errors
    await page.route('https://img.365d4u.com/**', route =>
      route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
    )
    await page.route('https://img.3654u.top/**', route =>
      route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
    )
    await page.route('**/favicon.ico', route => route.fulfill({ status: 204, body: '' }))

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        if (/status of 409/.test(msg.text())) return
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
    await page.click('[data-testid="edit-product-btn-prod_cover_319"]')
    await page.waitForSelector('[data-testid="product-editor-sheet"]')
    await page.click('[data-testid="product-sheet-tab-media"]')
    await page.waitForSelector('[data-testid="product-videos-card"]')

    await t.test('1. Independent Product Videos card has both slots, accurate descriptions, and zero R2/直传 copy', async () => {
      const videosCard = page.locator('[data-testid="product-videos-card"]')
      const attrsCard = page.locator('[data-testid="product-attrs-card"]')
      assert.equal(await videosCard.count(), 1)
      assert.equal(await attrsCard.count(), 1)

      const sheetText = await page.locator('[data-testid="product-editor-sheet"]').innerText()
      assert.equal(/Cloudflare|\bR2\b|直传/i.test(sheetText), false, `Unexpected technical term in sheet: ${sheetText}`)

      assert.ok(
        (await page.locator('[data-testid="cover-video-desc"]').innerText()).includes(
          '上传后，首页、目录瀑布流、收藏与分享商品卡片将仅展示此视频；商品详情页不展示'
        )
      )
      assert.ok(
        (await page.locator('[data-testid="detail-video-desc"]').innerText()).includes(
          '展示在商品详情页画廊；未上传封面视频时目录卡片沿用此视频'
        )
      )

      assert.equal(await page.inputValue('[data-testid="cover-video-url-input"]'), '')
      assert.equal(
        await page.inputValue('[data-testid="detail-video-url-input"]'),
        'https://img.365d4u.com/existing-detail.mp4'
      )
      assert.equal(await page.locator('[data-testid="cover-video-preview"]').count(), 0)
      assert.equal(await page.locator('[data-testid="detail-video-preview"]').count(), 1)
    })

    await t.test('2. Independent error state, upload to cover slot, paste in detail slot, save & clear', async () => {
      // Invalid file in cover slot shows error ONLY in cover slot
      await page.setInputFiles('[data-testid="cover-video-file-input"]', {
        name: 'not-a-video.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('not-a-video-payload-bytes'),
      })
      await page.waitForSelector('[data-testid="cover-video-error"]')
      assert.equal(await page.locator('[data-testid="detail-video-error"]').count(), 0)

      // Upload valid MP4 to cover slot -> updates ONLY catalog_cover_video, keeps detail video intact
      await page.setInputFiles('[data-testid="cover-video-file-input"]', {
        name: 'catalog-cover.mp4',
        mimeType: 'video/mp4',
        buffer: Buffer.from('00000018667479706d70343200000000mp42isom', 'utf8'),
      })
      await page.waitForSelector('[data-testid="cover-video-preview"]')
      assert.equal(state.uploadedPutCount, 1)
      assert.equal(
        await page.inputValue('[data-testid="cover-video-url-input"]'),
        'https://img.365d4u.com/uploaded-receipt_1.mp4'
      )
      assert.equal(
        await page.inputValue('[data-testid="detail-video-url-input"]'),
        'https://img.365d4u.com/existing-detail.mp4'
      )
      assert.equal(await page.locator('[data-testid="cover-video-error"]').count(), 0)

      // Update detail video link independently and save via Save Videos button
      await page.fill(
        '[data-testid="detail-video-url-input"]',
        'https://img.365d4u.com/new-detail-showcase.mp4'
      )
      await page.click('[data-testid="save-product-videos-btn"]')
      await page.waitForTimeout(300)

      assert.equal(state.savedAttrPayloads.length, 1)
      const firstSavedAttrs = state.savedAttrPayloads[0].attributes as Record<string, unknown>
      assert.equal(firstSavedAttrs.catalog_cover_video, 'https://img.365d4u.com/uploaded-receipt_1.mp4')
      assert.equal(firstSavedAttrs.video, 'https://img.365d4u.com/new-detail-showcase.mp4')
      assert.equal(firstSavedAttrs.cd_no, 'CD-319')

      // Clear cover video independently and save -> clears catalog_cover_video while omitting unchanged detail video
      await page.click('[data-testid="cover-video-clear-btn"]')
      assert.equal(await page.inputValue('[data-testid="cover-video-url-input"]'), '')
      assert.equal(await page.locator('[data-testid="cover-video-preview"]').count(), 0)
      await page.click('[data-testid="save-product-videos-btn"]')
      await page.waitForTimeout(300)

      assert.equal(state.savedAttrPayloads.length, 2)
      const secondSavedAttrs = state.savedAttrPayloads[1].attributes as Record<string, unknown>
      assert.equal(secondSavedAttrs.catalog_cover_video, '')
      assert.equal(secondSavedAttrs.expected_catalog_cover_video, 'https://img.365d4u.com/uploaded-receipt_1.mp4')
      assert.equal(Object.hasOwn(secondSavedAttrs, 'video'), false, 'Unchanged detail video must be omitted')
      assert.equal(state.attrs.video, 'https://img.365d4u.com/new-detail-showcase.mp4')
    })

    await t.test('3. Dual-tab concurrent save: Tab A saves cover, Tab B saves ONLY detail -> both preserved + same-slot 409 + same-URL guard', async () => {
      // Reset server product to blank video slots so both tabs load an identical empty baseline
      state.attrs.catalog_cover_video = null
      state.attrs.video = ''

      const tabA = await context.newPage()
      const tabB = await context.newPage()
      for (const tab of [tabA, tabB]) {
        tab.setDefaultTimeout(12_000)
        await tab.route('https://img.365d4u.com/**', route =>
          route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
        )
        await tab.route('https://img.3654u.top/**', route =>
          route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
        )
        await tab.route('**/favicon.ico', route => route.fulfill({ status: 204, body: '' }))
        await tab.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
        await tab.click('[data-testid="edit-product-btn-prod_cover_319"]')
        await tab.waitForSelector('[data-testid="product-editor-sheet"]')
        await tab.click('[data-testid="product-sheet-tab-media"]')
        await tab.waitForSelector('[data-testid="product-videos-card"]')
      }

      // Tab A sets ONLY cover video and saves
      const coverA = 'https://img.365d4u.com/tab-a-cover.mp4'
      const detailB = 'https://img.365d4u.com/tab-b-detail.mp4'
      const payloadCountBeforeA = state.savedAttrPayloads.length
      await tabA.fill('[data-testid="cover-video-url-input"]', coverA)
      await tabA.click('[data-testid="save-product-videos-btn"]')
      await tabA.waitForTimeout(300)
      assert.equal(state.savedAttrPayloads.length, payloadCountBeforeA + 1)
      const attrsA = state.savedAttrPayloads[payloadCountBeforeA].attributes as Record<string, unknown>
      assert.equal(attrsA.catalog_cover_video, coverA)
      assert.equal(attrsA.expected_catalog_cover_video, '')
      assert.equal(Object.hasOwn(attrsA, 'video'), false)
      assert.equal(state.attrs.catalog_cover_video, coverA)

      // Tab B (still open from empty baseline!) edits ONLY detail video and saves -> MUST NOT clear coverA!
      await tabB.fill('[data-testid="detail-video-url-input"]', detailB)
      await tabB.click('[data-testid="save-product-videos-btn"]')
      await tabB.waitForTimeout(300)
      assert.equal(state.savedAttrPayloads.length, payloadCountBeforeA + 2)
      const attrsB = state.savedAttrPayloads[payloadCountBeforeA + 1].attributes as Record<string, unknown>
      assert.equal(Object.hasOwn(attrsB, 'catalog_cover_video'), false, 'Tab B MUST NOT send stale catalog_cover_video')
      assert.equal(attrsB.video, detailB)
      assert.equal(attrsB.expected_video, '')
      assert.equal(state.attrs.catalog_cover_video, coverA, 'Cover A must survive Tab B detail-only save!')
      assert.equal(state.attrs.video, detailB)
      // Tab B immediately reflects Tab A's saved cover video from response
      assert.equal(await tabB.inputValue('[data-testid="cover-video-url-input"]'), coverA)

      // Same-slot concurrent conflict: Tab A (stale cover baseline = coverA) vs server mutated to coverServer
      const coverServer = 'https://img.365d4u.com/server-updated-cover.mp4'
      const coverDraft = 'https://img.365d4u.com/tab-a-conflict-draft.mp4'
      state.attrs.catalog_cover_video = coverServer
      await tabA.fill('[data-testid="cover-video-url-input"]', coverDraft)
      await tabA.click('[data-testid="save-product-videos-btn"]')
      await tabA.waitForSelector('[data-testid="videos-conflict-alert"]')
      // Draft preserved until user clicks Refresh Latest
      assert.equal(await tabA.inputValue('[data-testid="cover-video-url-input"]'), coverDraft)
      await tabA.click('[data-testid="videos-conflict-refresh-btn"]')
      await tabA.waitForTimeout(300)
      assert.equal(await tabA.inputValue('[data-testid="cover-video-url-input"]'), coverServer)
      assert.equal(await tabA.locator('[data-testid="videos-conflict-alert"]').count(), 0)

      // Same-URL frontend validation: entering identical URL in both slots shows warning & sends 0 requests
      const callsBeforeDup = state.savedAttrPayloads.length
      await tabA.fill('[data-testid="detail-video-url-input"]', coverServer.replace('img.365d4u.com', 'IMG.365D4U.COM'))
      await tabA.waitForSelector('[data-testid="videos-same-url-error"]')
      await tabA.click('[data-testid="save-product-videos-btn"]')
      await tabA.waitForTimeout(250)
      assert.equal(state.savedAttrPayloads.length, callsBeforeDup, 'Duplicate URL must be blocked client-side')

      await tabA.close()
      await tabB.close()
    })

    await context.close()
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
