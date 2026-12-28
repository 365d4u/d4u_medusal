import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import {
  inspectOptionTitleSensitivity,
  normalizeOptionTitleKey,
  normalizeOptionValueKey,
  replaceVariantTitleOptionSegments,
  type ProductOptionLibraryDocument,
} from '../../../../packages/contracts/src/product-options.ts'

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

function createItem927MockMedusa() {
  let revisionSeq = 1
  const currentRevision = () => `rev_option_lib_${revisionSeq}`

  let library: ProductOptionLibraryDocument = {
    schema_version: 1,
    groups: [
      {
        title: 'Material',
        normalized_title: 'material',
        sort_order: 0,
        values: [
          {
            value: 'Brass Moissanite',
            normalized_key: 'brassmoissanite',
            sort_order: 0,
            status: 'active',
            aliases: [],
          },
        ],
      },
    ],
  }

  let mergedApplied = false
  const capturedLibrarySaves: Array<Record<string, unknown>> = []
  const capturedMergePreviews: Array<Record<string, unknown>> = []
  const capturedMergeApplies: Array<Record<string, unknown>> = []

  const productCuban: Record<string, unknown> = {
    id: 'prod_cuban_927',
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
    sales_channels: [{ id: 'sc_store', name: '365D4U Storefront', is_disabled: false }],
    options: [
      {
        id: 'opt_mat_927',
        title: 'Material',
        is_exclusive: true,
        values: [
          { id: 'ov_old_1', value: 'brassmoissanites' },
          { id: 'ov_old_2', value: 'brass-moissanite' },
        ],
      },
      {
        id: 'opt_len_927',
        title: 'Length',
        is_exclusive: true,
        values: [
          { id: 'ov_18', value: '18 inch' },
          { id: 'ov_20', value: '20 inch' },
        ],
      },
    ],
    variants: [
      {
        id: 'var_927_18',
        title: 'brassmoissanites / 18 inch',
        sku: 'CUBAN-BM-18',
        manage_inventory: false,
        allow_backorder: false,
        options: [
          { value: 'brassmoissanites', option_id: 'opt_mat_927', option: { id: 'opt_mat_927', title: 'Material' } },
          { value: '18 inch', option_id: 'opt_len_927', option: { id: 'opt_len_927', title: 'Length' } },
        ],
        prices: [{ id: 'pr_18', currency_code: 'usd', amount: 399, rules: {} }],
        inventory_items: [],
      },
      {
        id: 'var_927_20',
        title: 'brass-moissanite / 20 inch',
        sku: 'CUBAN-BM-20',
        manage_inventory: false,
        allow_backorder: false,
        options: [
          { value: 'brass-moissanite', option_id: 'opt_mat_927', option: { id: 'opt_mat_927', title: 'Material' } },
          { value: '20 inch', option_id: 'opt_len_927', option: { id: 'opt_len_927', title: 'Length' } },
        ],
        prices: [{ id: 'pr_20', currency_code: 'usd', amount: 429, rules: {} }],
        inventory_items: [],
      },
    ],
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  }

  function buildGovernanceOverview() {
    const matLib = library.groups.find(g => g.normalized_title === 'material')
    const extraGroups = library.groups.filter(g => g.normalized_title !== 'material')

    const matValues = []
    for (const lv of matLib?.values ?? []) {
      const isBm = lv.normalized_key === 'brassmoissanite'
      matValues.push({
        value: lv.value,
        normalized_key: lv.normalized_key,
        product_count: isBm ? (mergedApplied ? 5 : 4) : 0,
        variant_count: isBm ? (mergedApplied ? 10 : 8) : 0,
        is_standard: lv.status === 'active',
        library_status: lv.status,
        sort_order: lv.sort_order,
        aliases: lv.aliases,
        cluster_key: lv.normalized_key,
        cluster_size: isBm && !mergedApplied ? 3 : 1,
        cluster_canonical: lv.value,
        is_dirty_candidate: false,
        is_plural_similar: isBm && !mergedApplied,
        has_shared_option_usage: false,
      })
    }

    if (!mergedApplied) {
      matValues.push(
        {
          value: 'brassmoissanites',
          normalized_key: 'brassmoissanites',
          product_count: 1,
          variant_count: 1,
          is_standard: false,
          library_status: null,
          sort_order: null,
          aliases: [],
          cluster_key: 'brassmoissanite',
          cluster_size: 3,
          cluster_canonical: 'Brass Moissanite',
          is_dirty_candidate: true,
          is_plural_similar: true,
          has_shared_option_usage: false,
        },
        {
          value: 'brass-moissanite',
          normalized_key: 'brassmoissanite',
          product_count: 1,
          variant_count: 1,
          is_standard: false,
          library_status: null,
          sort_order: null,
          aliases: [],
          cluster_key: 'brassmoissanite',
          cluster_size: 3,
          cluster_canonical: 'Brass Moissanite',
          is_dirty_candidate: true,
          is_plural_similar: false,
          has_shared_option_usage: false,
        }
      )
    }

    const matSens = inspectOptionTitleSensitivity('Material')
    const paySens = inspectOptionTitleSensitivity('Payment Type')

    const groups = [
      {
        title: 'Material',
        normalized_title: 'material',
        sort_order: 0,
        in_library: true,
        system_sensitive: matSens.system_sensitive,
        system_sensitivity_kind: matSens.kind,
        system_sensitivity_note: matSens.note,
        product_count: 5,
        variant_count: 10,
        value_count: matValues.length,
        standard_value_count: matValues.filter(v => v.is_standard).length,
        dirty_cluster_count: mergedApplied ? 0 : 1,
        dirty_value_count: mergedApplied ? 0 : 2,
        values: matValues,
      },
      ...extraGroups.map(eg => {
        const sens = inspectOptionTitleSensitivity(eg.title)
        return {
          title: eg.title,
          normalized_title: eg.normalized_title,
          sort_order: eg.sort_order,
          in_library: true,
          system_sensitive: sens.system_sensitive,
          system_sensitivity_kind: sens.kind,
          system_sensitivity_note: sens.note,
          product_count: 0,
          variant_count: 0,
          value_count: eg.values.length,
          standard_value_count: eg.values.filter(v => v.status === 'active').length,
          dirty_cluster_count: 0,
          dirty_value_count: 0,
          values: eg.values.map(v => ({
            value: v.value,
            normalized_key: v.normalized_key,
            product_count: 0,
            variant_count: 0,
            is_standard: v.status === 'active',
            library_status: v.status,
            sort_order: v.sort_order,
            aliases: v.aliases,
            cluster_key: v.normalized_key,
            cluster_size: 1,
            cluster_canonical: v.value,
            is_dirty_candidate: false,
            is_plural_similar: false,
            has_shared_option_usage: false,
          })),
        }
      }),
      {
        title: 'Payment Type',
        normalized_title: 'payment type',
        sort_order: 10000,
        in_library: false,
        system_sensitive: paySens.system_sensitive,
        system_sensitivity_kind: paySens.kind,
        system_sensitivity_note: paySens.note,
        product_count: 3,
        variant_count: 3,
        value_count: 1,
        standard_value_count: 0,
        dirty_cluster_count: 0,
        dirty_value_count: 0,
        values: [
          {
            value: 'Full Payment',
            normalized_key: 'fullpayment',
            product_count: 3,
            variant_count: 3,
            is_standard: false,
            library_status: null,
            sort_order: null,
            aliases: [],
            cluster_key: 'fullpayment',
            cluster_size: 1,
            cluster_canonical: 'Full Payment',
            is_dirty_candidate: false,
            is_plural_similar: false,
            has_shared_option_usage: false,
          },
        ],
      },
    ]

    return {
      revision: currentRevision(),
      updated_at: '2026-12-28T00:00:00.000Z',
      library,
      summary: {
        group_count: groups.length,
        value_count: groups.reduce((s, g) => s + g.value_count, 0),
        standard_value_count: groups.reduce((s, g) => s + g.standard_value_count, 0),
        dirty_cluster_count: groups.reduce((s, g) => s + g.dirty_cluster_count, 0),
        dirty_value_count: groups.reduce((s, g) => s + g.dirty_value_count, 0),
        unstandardized_value_count: groups.reduce(
          (s, g) => s + g.values.filter(v => !v.is_standard && v.product_count > 0).length,
          0
        ),
      },
      groups,
    }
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
      return sendJson(200, { token: 'item927-products-staff-jwt' })
    }
    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, { user: { id: 'usr_927_staff', email: 'merch@365d4u.com', first_name: 'Merch' } })
    }
    // CRITICAL: Non-superadmin account with ONLY 'products' permission!
    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: false,
          pages: ['products'],
          create_invoices: false,
          manage_payment_limit: false,
        },
      })
    }

    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, {
        stores: [{ id: 'store_1', name: '365D4U', default_sales_channel_id: 'sc_store', default_location_id: 'loc_1' }],
      })
    }
    if (pathname === '/admin/sales-channels' && method === 'GET') {
      return sendJson(200, {
        sales_channels: [{ id: 'sc_store', name: '365D4U Storefront', is_disabled: false }],
        count: 1,
      })
    }
    if (pathname === '/admin/stock-locations' && method === 'GET') {
      return sendJson(200, { stock_locations: [{ id: 'loc_1', name: 'Main Warehouse' }], count: 1 })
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
    if (pathname === `/admin/custom-orders/product-specs/${productCuban.id}` && method === 'GET') {
      return sendJson(200, {
        product_id: productCuban.id,
        spec: { pricing_mode: 'standard', self_serve_deposit_enabled: false },
      })
    }
    if (pathname === '/admin/store-management/product-attributes' && method === 'GET') {
      return sendJson(200, { product: productCuban, attributes: { is_ready_to_ship: true } })
    }

    // Item 927 Governance Endpoints
    if (pathname === '/admin/products/option-governance' && method === 'GET') {
      return sendJson(200, buildGovernanceOverview())
    }
    if (pathname === '/admin/products/option-governance/products' && method === 'GET') {
      return sendJson(200, {
        title: url.searchParams.get('title') || 'Material',
        value: url.searchParams.get('value') || '',
        total_count: 1,
        products: [
          {
            id: productCuban.id,
            title: productCuban.title,
            handle: productCuban.handle,
            status: productCuban.status,
            variant_count: 2,
            option_id: 'opt_mat_927',
            is_exclusive: true,
          },
        ],
      })
    }
    if (pathname === '/admin/products/option-governance/library' && method === 'PUT') {
      const body = await readJsonBody(req)
      capturedLibrarySaves.push(body)
      if (body.expected_revision !== currentRevision()) {
        return sendJson(409, { code: 'OPTION_LIBRARY_CONFLICT', message: '版本已过期，请刷新' })
      }
      const nextLib = body.library as ProductOptionLibraryDocument
      library = {
        schema_version: 1,
        groups: nextLib.groups.map((g, gi) => ({
          title: g.title.trim(),
          normalized_title: normalizeOptionTitleKey(g.title),
          sort_order: gi,
          values: g.values.map((v, vi) => ({
            value: v.value.trim(),
            normalized_key: normalizeOptionValueKey(v.value),
            sort_order: vi,
            status: v.status,
            aliases: v.aliases ?? [],
          })),
        })),
      }
      revisionSeq += 1
      return sendJson(200, {
        revision: currentRevision(),
        updated_at: new Date().toISOString(),
        library,
      })
    }
    if (pathname === '/admin/products/option-governance/merge/preview' && method === 'POST') {
      const body = await readJsonBody(req)
      capturedMergePreviews.push(body)
      const fromValues = (body.from_values as string[]) || []
      const toValue = String(body.to_value || 'Brass Moissanite')
      const syncTitles = body.sync_variant_titles !== false
      const t1 = syncTitles
        ? replaceVariantTitleOptionSegments('brassmoissanites / 18 inch', fromValues, toValue)
        : { title: 'brassmoissanites / 18 inch', changed: false }
      const t2 = syncTitles
        ? replaceVariantTitleOptionSegments('brass-moissanite / 20 inch', fromValues, toValue)
        : { title: 'brass-moissanite / 20 inch', changed: false }
      return sendJson(200, {
        title: String(body.title || 'Material'),
        from_values: fromValues,
        to_value: toValue,
        sync_variant_titles: syncTitles,
        add_to_library: body.add_to_library !== false,
        preview_token: 'preview_token_item927_valid_0001',
        affected_product_count: 1,
        affected_variant_count: 2,
        variant_title_change_count: (t1.changed ? 1 : 0) + (t2.changed ? 1 : 0),
        skipped_product_count: 1,
        will_add_to_library: false,
        sample_changes: [
          {
            product_id: productCuban.id,
            product_title: productCuban.title,
            product_handle: productCuban.handle,
            variant_id: 'var_927_18',
            before_value: 'brassmoissanites',
            after_value: toValue,
            before_variant_title: 'brassmoissanites / 18 inch',
            after_variant_title: t1.title,
            variant_title_changed: t1.changed,
          },
          {
            product_id: productCuban.id,
            product_title: productCuban.title,
            product_handle: productCuban.handle,
            variant_id: 'var_927_20',
            before_value: 'brass-moissanite',
            after_value: toValue,
            before_variant_title: 'brass-moissanite / 20 inch',
            after_variant_title: t2.title,
            variant_title_changed: t2.changed,
          },
        ],
        skipped_products: [
          {
            product_id: 'prod_conflict_ring',
            product_title: 'Conflict Signet Ring',
            product_handle: 'conflict-signet-ring',
            reason_code: 'VARIANT_OPTION_COMBINATION_CONFLICT',
            message: '合并后将导致变体「brassmoissanites / US 8」与「Brass Moissanite / US 8」的完整规格组合重复，已自动跳过以保护现有变体。',
          },
        ],
        eligible_products: [
          {
            product_id: productCuban.id,
            product_title: productCuban.title,
            product_handle: productCuban.handle,
            option_id: 'opt_mat_927',
            matched_from_values: fromValues,
            variant_count: 2,
            variant_title_change_count: 2,
          },
        ],
      })
    }
    if (pathname === '/admin/products/option-governance/merge/apply' && method === 'POST') {
      const body = await readJsonBody(req)
      capturedMergeApplies.push(body)
      if (body.preview_token !== 'preview_token_item927_valid_0001') {
        return sendJson(409, { code: 'MERGE_PREVIEW_STALE', message: '请重新预览' })
      }
      mergedApplied = true
      const toValue = String(body.to_value || 'Brass Moissanite')
      ;(productCuban.options as any[])[0].values = [{ id: 'ov_std_bm', value: toValue }]
      for (const v of productCuban.variants as any[]) {
        v.title = replaceVariantTitleOptionSegments(v.title, body.from_values as string[], toValue).title
        for (const ov of v.options) {
          if (ov.option_id === 'opt_mat_927') ov.value = toValue
        }
      }
      return sendJson(200, {
        title: String(body.title || 'Material'),
        from_values: body.from_values,
        to_value: toValue,
        updated_product_count: 1,
        updated_variant_count: 2,
        updated_variant_title_count: 2,
        skipped_product_count: 1,
        failed_product_count: 0,
        library_updated: true,
        library_revision: currentRevision(),
        results: [
          {
            product_id: productCuban.id,
            product_title: productCuban.title,
            product_handle: productCuban.handle,
            status: 'updated',
            updated_variant_count: 2,
            updated_variant_title_count: 2,
          },
          {
            product_id: 'prod_conflict_ring',
            product_title: 'Conflict Signet Ring',
            product_handle: 'conflict-signet-ring',
            status: 'skipped',
            updated_variant_count: 0,
            updated_variant_title_count: 0,
            reason_code: 'VARIANT_OPTION_COMBINATION_CONFLICT',
            message: '存在变体组合冲突，已自动跳过。',
          },
        ],
      })
    }

    // Item 909 option-suggestions with standard presets
    if (pathname === '/admin/products/option-suggestions' && method === 'GET') {
      const matLib = library.groups.find(g => g.normalized_title === 'material')
      const suggestions = (matLib?.values ?? [])
        .filter(v => v.status === 'active')
        .map(v => ({
          canonical: v.value,
          count: v.normalized_key === 'brassmoissanite' ? 5 : 0,
          normalizedKey: v.normalized_key,
          variants: [v.value],
          is_standard: true,
          library_status: 'active',
        }))
      return sendJson(200, { title: url.searchParams.get('title') || 'Material', suggestions })
    }

    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products: [productCuban], count: 1 })
    }
    if (pathname === `/admin/products/${productCuban.id}` && method === 'GET') {
      return sendJson(200, { product: productCuban })
    }
    if (pathname === `/admin/products/${productCuban.id}/variants` && method === 'GET') {
      return sendJson(200, { variants: productCuban.variants, count: (productCuban.variants as unknown[]).length })
    }

    return sendJson(404, { message: `Unhandled mock route: ${method} ${pathname}` })
  })

  return {
    server,
    capturedLibrarySaves,
    capturedMergePreviews,
    capturedMergeApplies,
  }
}

test('Item 927 E2E: /products?tab=options direct link, standard library CRUD, two-step cross-product merge, and combobox Standard badge as non-superadmin products staff', async t => {
  const mock = createItem927MockMedusa()
  const mockPort = await getFreePort()
  await new Promise<void>(resolve => mock.server.listen(mockPort, '127.0.0.1', resolve))
  t.after(() => mock.server.close())

  const adminPort = await getFreePort()
  const nextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
  const adminProc: ChildProcess = spawn(
    process.execPath,
    [nextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)],
    {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        STAFF_CONSOLE_ORIGIN: `http://127.0.0.1:${adminPort}`,
        STAFF_CONSOLE_BFF_SECRET: 'item927-e2e-bff-secret-0123456789',
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
        NEXT_PUBLIC_BASE_PATH: '',
      },
      stdio: 'pipe',
    }
  )
  t.after(() => {
    adminProc.kill('SIGTERM')
  })

  const baseUrl = `http://127.0.0.1:${adminPort}`
  await waitForHttp(`${baseUrl}/login`)

  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())

  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
  const page = await context.newPage()

  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const forbiddenResponses: string[] = []
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', err => pageErrors.push(err.message))
  page.on('response', res => {
    if (res.status() === 403 && res.url().includes('/api/admin/products/option-governance')) {
      forbiddenResponses.push(`${res.status()} ${res.url()}`)
    }
  })

  // 1. Login as non-superadmin products-only staff
  await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
  await page.waitForSelector(
    '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
  )
  const toggle = page.locator('[data-testid="login-emergency-password-toggle"]')
  if ((await toggle.count()) > 0 && (await page.locator('#login-email').count()) === 0) {
    await toggle.click()
  }
  await page.waitForSelector('#login-email')
  await page.fill('#login-email', 'merch@365d4u.com')
  await page.fill('#login-password', 'password123')
  await page.click('[data-testid="login-submit"]')
  await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 15_000 })

  // 2. Direct deep-link to /products?tab=options
  await page.goto(`${baseUrl}/products?tab=options`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid="option-governance-tab"]', { timeout: 15_000 })
  assert.equal(await page.getAttribute('[data-testid="tab-options"]', 'data-state'), 'active')
  assert.equal(await page.textContent('[data-testid="option-governance-stat-dirty"]'), '2')

  // 3. Click Payment Type group and verify system rule notice
  await page.click('[data-testid="option-group-item-Payment Type"]')
  await page.waitForSelector('[data-testid="option-group-sensitive-note"]')
  const payNote = await page.textContent('[data-testid="option-group-sensitive-note"]')
  assert.ok(payNote && payNote.includes('自动隐藏'))

  // 4. Switch back to Material and add a new unused standard value "18K Solid Gold"
  await page.click('[data-testid="option-group-item-Material"]')
  await page.fill('[data-testid="option-new-standard-value-input"]', '18K Solid Gold')
  await page.click('[data-testid="option-add-standard-value-btn"]')
  await page.waitForSelector('[data-testid="option-value-row-18K Solid Gold"]', { timeout: 10_000 })
  assert.equal(mock.capturedLibrarySaves.length, 1)
  assert.equal(mock.capturedLibrarySaves[0].expected_revision, 'rev_option_lib_1')
  assert.equal(
    (await page.textContent('[data-testid="option-status-badge-18K Solid Gold"]'))?.trim(),
    '标准'
  )

  // 5. Add a new standard group "Clasp Style"
  await page.click('[data-testid="option-add-group-btn"]')
  await page.waitForSelector('[data-testid="option-add-group-dialog"]')
  await page.fill('[data-testid="option-new-group-title-input"]', 'Clasp Style')
  await page.fill('[data-testid="option-new-group-values-textarea"]', 'Box Clasp\nLobster Clasp')
  await page.click('[data-testid="option-new-group-submit-btn"]')
  await page.waitForSelector('[data-testid="option-group-item-Clasp Style"]', { timeout: 10_000 })
  await page.waitForSelector('[data-testid="option-value-row-Box Clasp"]', { timeout: 10_000 })

  // 6. Filter Material by dirty candidates, multi-select both dirty spellings, preview & apply merge
  await page.click('[data-testid="option-group-item-Material"]')
  await page.click('[data-testid="option-filter-dirty-btn"]')
  await page.waitForSelector('[data-testid="option-value-row-brassmoissanites"]')
  await page.waitForSelector('[data-testid="option-value-row-brass-moissanite"]')
  assert.equal(await page.locator('[data-testid="option-value-row-18K Solid Gold"]').count(), 0)

  await page.click('[data-testid="option-value-checkbox-brassmoissanites"]')
  await page.click('[data-testid="option-value-checkbox-brass-moissanite"]')
  await page.click('[data-testid="option-batch-merge-btn"]')
  await page.waitForSelector('[data-testid="option-merge-dialog"]')

  // Target is pre-filled with canonical recommendation "Brass Moissanite"
  assert.equal(await page.inputValue('[data-testid="option-merge-target-input"]'), 'Brass Moissanite')

  // Step 1 -> Step 2 Preview
  await page.click('[data-testid="option-merge-preview-btn"]')
  await page.waitForSelector('[data-testid="option-merge-preview-panel"]', { timeout: 10_000 })
  assert.equal(mock.capturedMergePreviews.length, 1)
  assert.equal(await page.textContent('[data-testid="option-merge-preview-product-count"]'), '1')
  assert.equal(await page.textContent('[data-testid="option-merge-preview-variant-count"]'), '2')
  assert.equal(await page.textContent('[data-testid="option-merge-preview-title-count"]'), '2')
  assert.equal(await page.textContent('[data-testid="option-merge-preview-skipped-count"]'), '1')
  const sampleText = await page.textContent('[data-testid="option-merge-sample-var_927_18"]')
  assert.ok(sampleText && sampleText.includes('Brass Moissanite / 18 inch'))
  await page.waitForSelector('[data-testid="option-merge-skipped-prod_conflict_ring"]')

  // Step 2 -> Step 3 Confirm Apply
  await page.click('[data-testid="option-merge-confirm-btn"]')
  await page.waitForSelector('[data-testid="option-merge-result-panel"]', { timeout: 10_000 })
  assert.equal(mock.capturedMergeApplies.length, 1)
  assert.equal(mock.capturedMergeApplies[0].preview_token, 'preview_token_item927_valid_0001')

  await page.click('[data-testid="option-merge-done-btn"]')
  // Turn off dirty filter and confirm dirty stat is now 0
  await page.click('[data-testid="option-filter-dirty-btn"]')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="option-governance-stat-dirty"]')?.textContent?.trim() === '0',
    { timeout: 10_000 }
  )

  // 7. Click linked product count -> open product editor -> verify combobox shows Standard badge for 18K Solid Gold (count=0)
  await page.click('[data-testid="option-product-count-btn-Brass Moissanite"]')
  await page.waitForSelector('[data-testid="option-products-dialog"]')
  await page.click('[data-testid="option-linked-product-edit-prod_cuban_927"]')
  await page.waitForSelector('[data-testid="product-sheet-tab-variants"]', { timeout: 15_000 })
  await page.click('[data-testid="product-sheet-tab-variants"]')
  await page.waitForSelector('[data-testid="edit-option-btn-opt_mat_927"]', { timeout: 15_000 })
  await page.click('[data-testid="edit-option-btn-opt_mat_927"]')
  await page.fill('[data-testid="option-combobox-input"]', '18K')
  await page.waitForSelector('[data-testid="option-combobox-standard-badge-18K Solid Gold"]', {
    timeout: 10_000,
  })

  assert.deepEqual(forbiddenResponses, [], 'Non-superadmin products staff must never receive 403')
  assert.deepEqual(pageErrors, [], 'No uncaught page errors expected')
  assert.deepEqual(consoleErrors, [], 'No console errors expected')
})
