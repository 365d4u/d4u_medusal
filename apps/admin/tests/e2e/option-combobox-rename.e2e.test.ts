import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { normalizeOptionValueKey } from '../../../../packages/contracts/src/product-options.ts'

const ADMIN_ROOT = path.resolve(import.meta.dirname, '../..')

async function getFreePort(): Promise<number> {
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
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.status < 500) return
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

function createItem909MockMedusa() {
  let seq = 500
  const capturedSuggestionQueries: string[] = []
  const capturedOptionSyncs: Array<{
    productId: string
    optionId: string
    body: Record<string, unknown>
  }> = []
  const capturedOptionBatches: Array<{ productId: string; body: Record<string, unknown> }> = []

  const storeSuggestionsByTitle: Record<
    string,
    Array<{ canonical: string; count: number; normalizedKey: string; variants: string[] }>
  > = {
    material: [
      {
        canonical: 'Brass Moissanite',
        count: 12,
        normalizedKey: 'brassmoissanite',
        variants: ['Brass Moissanite', 'brass-moissanite', 'brass_moissanite'],
      },
      {
        canonical: '14K Gold',
        count: 28,
        normalizedKey: '14kgold',
        variants: ['14K Gold', '14k-gold'],
      },
      {
        canonical: 'Sterling Silver',
        count: 9,
        normalizedKey: 'sterlingsilver',
        variants: ['Sterling Silver'],
      },
    ],
    finish: [
      {
        canonical: 'High Polish',
        count: 18,
        normalizedKey: 'highpolish',
        variants: ['High Polish', 'high-polish'],
      },
      {
        canonical: 'Brushed Matte',
        count: 7,
        normalizedKey: 'brushedmatte',
        variants: ['Brushed Matte'],
      },
    ],
  }

  const product: Record<string, unknown> = {
    id: 'prod_iced_chain',
    title: 'Iced Moissanite Cuban Chain',
    subtitle: 'Handset VVS Moissanite',
    handle: 'iced-moissanite-cuban-chain',
    status: 'published',
    description: 'Luxury iced Cuban chain',
    thumbnail: null,
    images: [],
    metadata: {},
    categories: [],
    tags: [],
    sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false }],
    options: [
      {
        id: 'opt_material',
        title: 'Material',
        is_exclusive: true,
        values: [
          { id: 'optval_bm_old', value: 'brassmoissanites' },
          { id: 'optval_silver_unused', value: 'Silver' },
        ],
      },
      {
        id: 'opt_length',
        title: 'Length',
        is_exclusive: true,
        values: [
          { id: 'optval_16', value: '16 inch' },
          { id: 'optval_18', value: '18 inch' },
          { id: 'optval_20', value: '20 inch' },
          { id: 'optval_22', value: '22 inch' },
          { id: 'optval_24', value: '24 inch' },
          { id: 'optval_26', value: '26 inch' },
        ],
      },
    ],
    variants: [16, 18, 20, 22, 24, 26].map(inch => ({
      id: `var_cuban_${inch}`,
      title: `brassmoissanites / ${inch} inch`,
      sku: `CUBAN-BM-${inch}`,
      manage_inventory: false,
      allow_backorder: false,
      options: [
        {
          id: 'optval_bm_old',
          value: 'brassmoissanites',
          option_id: 'opt_material',
          option: { id: 'opt_material', title: 'Material' },
        },
        {
          id: `optval_${inch}`,
          value: `${inch} inch`,
          option_id: 'opt_length',
          option: { id: 'opt_length', title: 'Length' },
        },
      ],
      prices: [{ id: `price_${inch}`, currency_code: 'usd', amount: 399 + inch, rules: {} }],
      inventory_items: [],
    })),
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }

    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: true,
        console_iam_enabled: true,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }
    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      return sendJson(200, { token: 'item909-jwt-token' })
    }
    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, { user: { id: 'usr_909', email: 'ops@365d4u.com', first_name: 'Ops' } })
    }
    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: true,
          pages: ['products', 'products-publish', 'inventory'],
          create_invoices: true,
          manage_payment_limit: true,
        },
      })
    }
    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, {
        stores: [
          {
            id: 'store_365d',
            name: '365D4U',
            default_sales_channel_id: 'sc_365d_storefront',
            default_location_id: 'sloc_wh',
          },
        ],
        count: 1,
      })
    }
    if (pathname === '/admin/sales-channels' && method === 'GET') {
      return sendJson(200, {
        sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false }],
        count: 1,
      })
    }
    if (pathname === '/admin/stock-locations' && method === 'GET') {
      return sendJson(200, { stock_locations: [{ id: 'sloc_wh', name: 'Main Warehouse' }], count: 1 })
    }
    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, { product_categories: [], count: 0 })
    }
    if (pathname === '/admin/product-tags' && method === 'GET') {
      return sendJson(200, { product_tags: [], count: 0 })
    }
    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      return sendJson(200, { specs: [] })
    }
    if (pathname.startsWith('/admin/custom-orders/product-specs/') && method === 'GET') {
      return sendJson(200, {
        product_id: product.id,
        source: 'default_standard',
        spec: null,
        resolved_pricing: { mode: 'standard' },
      })
    }
    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      return sendJson(200, { product_id: product.id, attributes: {} })
    }

    // Store-wide option suggestions endpoint
    if (pathname === '/admin/products/option-suggestions' && method === 'GET') {
      const title = (url.searchParams.get('title') || '').trim()
      capturedSuggestionQueries.push(title)
      return sendJson(200, {
        title,
        suggestions: storeSuggestionsByTitle[title.toLowerCase()] || [],
      })
    }

    // Products list & detail
    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products: [product], count: 1 })
    }
    if (pathname === `/admin/products/${product.id}` && method === 'GET') {
      return sendJson(200, { product })
    }
    if (pathname === `/admin/products/${product.id}/variants` && method === 'GET') {
      const vars = product.variants as Array<Record<string, unknown>>
      return sendJson(200, { variants: vars, count: vars.length })
    }

    // Atomic option + variant sync endpoint
    const syncMatch = /^\/admin\/products\/([^/]+)\/options\/([^/]+)\/sync$/.exec(pathname)
    if (syncMatch && method === 'POST') {
      const [, prodId, optId] = syncMatch
      const body = await readJsonBody(req)
      capturedOptionSyncs.push({ productId: prodId, optionId: optId, body })

      const values = Array.isArray(body.values) ? (body.values as string[]) : []
      const seenKeys = new Set<string>()
      for (const v of values) {
        const k = normalizeOptionValueKey(v)
        if (seenKeys.has(k)) {
          return sendJson(400, {
            code: 'DUPLICATE_NORMALIZED_OPTION_VALUE',
            message: `选项值「${v}」归一化后重复`,
          })
        }
        seenKeys.add(k)
      }

      const renames = Array.isArray(body.renames)
        ? (body.renames as Array<{ from: string; to: string }>)
        : []
      const renameMap = new Map(renames.map(r => [r.from, r.to]))
      const opts = product.options as Array<{
        id: string
        title: string
        is_exclusive: boolean
        values: Array<{ id: string; value: string }>
      }>
      const targetOpt = opts.find(o => o.id === optId)
      if (!targetOpt) return sendJson(404, { code: 'OPTION_NOT_FOUND', message: '规格不存在' })

      const existingByVal = new Map(targetOpt.values.map(v => [v.value, v]))
      targetOpt.title = String(body.title || targetOpt.title)
      targetOpt.values = values.map(v => existingByVal.get(v) || { id: `optval_${seq++}`, value: v })

      let updatedCount = 0
      const vars = product.variants as Array<{
        id: string
        title: string
        options: Array<{ id: string; value: string; option_id: string; option: { id: string; title: string } }>
      }>
      for (const v of vars) {
        for (const ov of v.options) {
          if (ov.option_id === optId && renameMap.has(ov.value)) {
            ov.value = renameMap.get(ov.value)!
            ov.option.title = targetOpt.title
            updatedCount += 1
          }
        }
      }

      return sendJson(200, {
        product,
        updated_variant_count: updatedCount,
        applied_renames: renames,
      })
    }

    // Batch create option
    const batchMatch = /^\/admin\/products\/([^/]+)\/options\/batch$/.exec(pathname)
    if (batchMatch && method === 'POST') {
      const body = await readJsonBody(req)
      capturedOptionBatches.push({ productId: batchMatch[1], body })
      const opts = product.options as Array<{
        id: string
        title: string
        is_exclusive: boolean
        values: Array<{ id: string; value: string }>
      }>
      if (Array.isArray(body.add)) {
        for (const item of body.add as Array<{ title: string; values: string[]; is_exclusive?: boolean }>) {
          opts.push({
            id: `opt_${seq++}`,
            title: item.title,
            is_exclusive: item.is_exclusive ?? true,
            values: item.values.map(v => ({ id: `optval_${seq++}`, value: v })),
          })
        }
      }
      return sendJson(200, { product })
    }

    return sendJson(404, { message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return {
    server,
    capturedSuggestionQueries,
    capturedOptionSyncs,
    capturedOptionBatches,
  }
}

test('Item 909 E2E: Combobox Multi-Select Pill dedup, store reuse, plural hint, anti-delete, and in-place rename atomic variant sync', async t => {
  const mock = createItem909MockMedusa()
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()

  await new Promise<void>(resolve => mock.server.listen(mockPort, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => mock.server.close(() => resolve())))

  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  const nextProc: ChildProcess = spawn(
    process.execPath,
    [nextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)],
    {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
        STAFF_CONSOLE_BFF_SECRET: 'item909-e2e-bff-secret-0123456789',
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: 'pipe',
    }
  )

  t.after(() => {
    nextProc.kill('SIGTERM')
  })

  await waitForHttp(`http://127.0.0.1:${adminPort}/login`, 30_000)

  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)

  // Sign in via real BFF login
  await page.goto(`http://127.0.0.1:${adminPort}/login`, { waitUntil: 'networkidle' })
  await page.waitForSelector(
    '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
  )
  const toggle = page.locator('[data-testid="login-emergency-password-toggle"]')
  if ((await toggle.count()) > 0 && (await page.locator('#login-email').count()) === 0) {
    await toggle.click()
  }
  await page.waitForSelector('#login-email')
  await page.fill('#login-email', 'ops@365d4u.com')
  await page.fill('#login-password', 'secret-pass')
  await page.click('[data-testid="login-submit"]')
  await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 15_000 })

  // Navigate to Products & open editor drawer -> Variants tab
  await page.goto(`http://127.0.0.1:${adminPort}/products`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid="edit-product-btn-prod_iced_chain"]')
  await page.click('[data-testid="edit-product-btn-prod_iced_chain"]')
  await page.waitForSelector('[data-testid="product-editor-sheet"]')
  await page.click('[data-testid="product-sheet-tab-variants"]')
  await page.waitForSelector('[data-testid="edit-option-btn-opt_material"]')

  // 1. Open Edit Option dialog for Material
  await page.click('[data-testid="edit-option-btn-opt_material"]')
  await page.waitForSelector('[data-testid="option-values-combobox"]')

  // Legacy comma-separated input MUST be gone; 0 backdrop-blur on combobox & dialog
  assert.equal(await page.locator('[data-testid="option-form-values-input"]').count(), 0)
  const blurCheck = await page.locator('[data-testid="option-combobox-container"]').evaluate(el => {
    return window.getComputedStyle(el).backdropFilter
  })
  assert.ok(blurCheck === 'none' || blurCheck === '', `Expected 0 backdrop-blur, got ${blurCheck}`)

  // Usage badges visible in edit mode: brassmoissanites · 6, Silver · 0
  await page.waitForSelector('[data-testid="option-pill-usage-brassmoissanites"]')
  assert.match(
    (await page.locator('[data-testid="option-pill-usage-brassmoissanites"]').textContent()) || '',
    /6/
  )
  assert.equal(
    await page.locator('[data-testid="option-pill-remove-locked-brassmoissanites"]').isDisabled(),
    true,
    'In-use pill delete button MUST be disabled'
  )

  // Remove 0-usage Silver pill via X button
  await page.click('[data-testid="option-pill-remove-Silver"]')
  assert.equal(await page.locator('[data-testid="option-pill-Silver"]').count(), 0)

  // Backspace on empty input MUST NOT delete the in-use brassmoissanites pill!
  await page.click('[data-testid="option-combobox-input"]')
  await page.keyboard.press('Backspace')
  assert.equal(await page.locator('[data-testid="option-pill-brassmoissanites"]').count(), 1)

  // 2. Normalized store suggestion reuse: typing `14k-gold` highlights `14K Gold` at top
  await page.fill('[data-testid="option-combobox-input"]', '14k-gold')
  await page.waitForSelector('[data-testid="option-combobox-item-exact-match"]')
  assert.match(
    (await page.locator('[data-testid="option-combobox-item-exact-match"]').textContent()) || '',
    /14K Gold/
  )
  assert.equal(await page.locator('[data-testid="option-combobox-item-create"]').count(), 0)
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="option-pill-14K Gold"]')

  // 3. Normalized duplicate of already-selected pill (`14k_gold`): greyed out & blocks duplicate!
  await page.fill('[data-testid="option-combobox-input"]', '14k_gold')
  await page.waitForSelector('[data-testid="option-combobox-item-selected-14K Gold"]')
  assert.equal(await page.locator('[data-testid="option-combobox-item-create"]').count(), 0)
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('[data-pill-value="14K Gold"]').count(), 1)
  assert.equal(await page.locator('[data-pill-value="14k_gold"]').count(), 0)

  // 4. Gentle plural similarity hint: typing `sterlingsilvers` recommends `Sterling Silver`
  await page.fill('[data-testid="option-combobox-input"]', 'sterlingsilvers')
  await page.waitForSelector('[data-testid="option-combobox-similar-hint"]')
  assert.match(
    (await page.locator('[data-testid="option-combobox-similar-hint"]').textContent()) || '',
    /Sterling Silver/
  )
  // Clear input & create brand-new value via + Create
  await page.fill('[data-testid="option-combobox-input"]', 'Titanium')
  await page.waitForSelector('[data-testid="option-combobox-item-create"]')
  await page.click('[data-testid="option-combobox-item-create"]')
  await page.waitForSelector('[data-testid="option-pill-Titanium"]')

  // 5. Click existing pill `brassmoissanites` to rename in place -> select `Brass Moissanite`!
  await page.click('[data-testid="option-pill-edit-brassmoissanites"]')
  await page.waitForSelector('[data-testid="option-pill-inline-input"]')
  await page.fill('[data-testid="option-pill-inline-input"]', 'brass-moissanite')
  await page.waitForSelector('[data-testid="option-combobox-item-exact-match"]')
  await page.click('[data-testid="option-combobox-item-exact-match"]')

  // Pill now shows `Brass Moissanite` with `将同步 6 个变体` / `Syncs 6 variants` badge + summary!
  await page.waitForSelector('[data-testid="option-pill-Brass Moissanite"]')
  await page.waitForSelector('[data-testid="option-pill-rename-badge-Brass Moissanite"]')
  await page.waitForSelector('[data-testid="option-combobox-rename-summary"]')
  assert.match(
    (await page.locator('[data-testid="option-pill-rename-badge-Brass Moissanite"]').textContent()) ||
      '',
    /6/
  )

  // Save Option -> triggers single atomic POST /admin/products/:id/options/:optionId/sync!
  await page.click('[data-testid="option-form-submit-btn"]')
  await page.waitForSelector('[data-testid="option-form-dialog"]', { state: 'detached' })

  assert.equal(mock.capturedOptionSyncs.length, 1)
  assert.equal(mock.capturedOptionSyncs[0].productId, 'prod_iced_chain')
  assert.equal(mock.capturedOptionSyncs[0].optionId, 'opt_material')
  assert.deepEqual(mock.capturedOptionSyncs[0].body, {
    title: 'Material',
    values: ['Brass Moissanite', '14K Gold', 'Titanium'],
    renames: [{ from: 'brassmoissanites', to: 'Brass Moissanite' }],
  })

  // Drawer refreshes immediately showing updated option value on variants!
  await page.waitForSelector('[data-testid="variant-inventory-card-var_cuban_18"]')
  const variantCardText =
    (await page.locator('[data-testid="variant-inventory-card-var_cuban_18"]').textContent()) || ''
  assert.match(variantCardText, /Material:\s*Brass Moissanite/)

  // 6. Add Option dialog: no usage badges, supports store suggestion + brand new pill
  await page.click('[data-testid="add-option-btn"]')
  await page.waitForSelector('[data-testid="option-values-combobox"]')
  await page.fill('[data-testid="option-form-title-input"]', 'Finish')
  await page.waitForTimeout(300) // debounce suggestion fetch

  await page.click('[data-testid="option-combobox-input"]')
  await page.fill('[data-testid="option-combobox-input"]', 'high-polish')
  await page.waitForSelector('[data-testid="option-combobox-item-exact-match"]')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="option-pill-High Polish"]')
  // Create mode has NO usage badge
  assert.equal(await page.locator('[data-testid="option-pill-usage-High Polish"]').count(), 0)

  await page.fill('[data-testid="option-combobox-input"]', 'Satin')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="option-pill-Satin"]')

  await page.click('[data-testid="option-form-submit-btn"]')
  await page.waitForSelector('[data-testid="option-form-dialog"]', { state: 'detached' })

  assert.equal(mock.capturedOptionBatches.length, 1)
  assert.deepEqual(mock.capturedOptionBatches[0].body, {
    add: [{ title: 'Finish', values: ['High Polish', 'Satin'], is_exclusive: true }],
  })
})
