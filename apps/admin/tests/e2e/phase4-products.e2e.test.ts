import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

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

function createPhase4MockMedusa() {
  const state = {
    failNextVariantsInventory503: false,
    capturedProductCreates: [] as Array<Record<string, unknown>>,
    capturedProductUpdates: [] as Array<{ id: string; body: Record<string, unknown> }>,
    capturedOptionBatches: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedOptionRenames: [] as Array<{ optionId: string; body: Record<string, unknown> }>,
    capturedVariantCreates: [] as Array<{ productId: string; body: Record<string, unknown> }>,
    capturedVariantUpdates: [] as Array<{
      productId: string
      variantId: string
      body: Record<string, unknown>
    }>,
    capturedVariantDeletes: [] as Array<{ productId: string; variantId: string }>,
    capturedInventoryLevelCreates: [] as Array<{
      inventoryItemId: string
      body: Record<string, unknown>
    }>,
    capturedInventoryLevelUpdates: [] as Array<{
      inventoryItemId: string
      locationId: string
      body: Record<string, unknown>
    }>,
    capturedTagCreates: [] as Array<Record<string, unknown>>,
    capturedTagDeletes: [] as string[],
    forbiddenHits: [] as Array<{ method: string; path: string }>,
  }

  let seq = 100

  const stores = [
    {
      id: 'store_365d',
      name: '365D4U Jewelry',
      default_sales_channel_id: 'sc_365d_storefront',
      default_location_id: 'sloc_365d_wh',
    },
  ]

  const salesChannels = [
    { id: 'sc_default_empty', name: 'Default Sales Channel', is_disabled: false },
    { id: 'sc_365d_storefront', name: '365D4U Storefront', is_disabled: false },
  ]

  const stockLocations = [
    { id: 'sloc_secondary', name: 'Secondary Depot' },
    { id: 'sloc_365d_wh', name: '365D4U Warehouse' },
  ]

  const categories = [
    {
      id: 'pcat_chains',
      name: 'Chains',
      handle: 'chains',
      is_active: true,
      is_internal: false,
      rank: 0,
      parent_category_id: null,
      products: [{ id: 'prod_tennis' }],
    },
  ]

  const tags: Array<{ id: string; value: string }> = [
    { id: 'ptag_best', value: 'best-seller' },
  ]

  const inventoryItems: Record<
    string,
    {
      id: string
      sku: string
      title: string
      location_levels: Array<{
        id: string
        inventory_item_id: string
        location_id: string
        stocked_quantity: number
        reserved_quantity: number
        available_quantity: number
      }>
    }
  > = {
    iitem_tennis_18: {
      id: 'iitem_tennis_18',
      sku: 'TENNIS-18',
      title: '18 inch',
      location_levels: [
        {
          id: 'ilev_wh_1',
          inventory_item_id: 'iitem_tennis_18',
          location_id: 'sloc_365d_wh',
          stocked_quantity: 12,
          reserved_quantity: 2,
          available_quantity: 10,
        },
      ],
    },
  }

  const products: Array<Record<string, unknown>> = [
    {
      id: 'prod_tennis',
      title: 'Moissanite Tennis Chain',
      subtitle: 'S925 D-Color VVS1',
      handle: 'moissanite-tennis-chain',
      status: 'published',
      description: 'Ready-to-ship moissanite tennis chain.',
      thumbnail: null,
      images: [],
      categories: [{ id: 'pcat_chains', name: 'Chains', handle: 'chains' }],
      tags: [{ id: 'ptag_best', value: 'best-seller' }],
      sales_channels: [{ id: 'sc_365d_storefront', name: '365D4U Storefront' }],
      options: [
        {
          id: 'opt_len',
          title: 'Length',
          values: [
            { id: 'optval_18', value: '18 inch' },
            { id: 'optval_20', value: '20 inch' },
          ],
        },
      ],
      variants: [
        {
          id: 'var_tennis_18',
          title: '18 inch',
          sku: 'TENNIS-18',
          manage_inventory: true,
          allow_backorder: false,
          options: [{ id: 'optval_18', value: '18 inch', option_id: 'opt_len', option: { id: 'opt_len', title: 'Length' } }],
          prices: [
            { id: 'pr_usd_base', currency_code: 'usd', amount: 280 },
            { id: 'pr_eur_base', currency_code: 'eur', amount: 260 },
            {
              id: 'pr_usd_reg',
              currency_code: 'usd',
              amount: 270,
              rules: { region_id: 'reg_us' },
            },
          ],
          inventory_items: [
            {
              id: 'pv_inv_1',
              variant_id: 'var_tennis_18',
              inventory_item_id: 'iitem_tennis_18',
              required_quantity: 1,
            },
          ],
        },
      ],
      metadata: { is_ready_to_ship: true },
    },
  ]

  function parseActor(req: http.IncomingMessage): { role: 'superadmin' | 'staff' | null; email: string } {
    const auth = req.headers.authorization || ''
    if (auth.includes('token-superadmin')) return { role: 'superadmin', email: 'wilson@365d4u.com' }
    if (auth.includes('token-staff')) return { role: 'staff', email: 'ada@365d4u.com' }
    return { role: null, email: '' }
  }

  function strippedProductResponse(prod: Record<string, unknown>): Record<string, unknown> {
    const copy = { ...prod }
    delete copy.categories
    delete copy.tags
    delete copy.sales_channels
    return copy
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }

    // Auth endpoints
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
      const body = await readJsonBody(req)
      const email = String(body.email || '').toLowerCase()
      if (email === 'wilson@365d4u.com') return sendJson(200, { token: 'token-superadmin' })
      if (email === 'ada@365d4u.com') return sendJson(200, { token: 'token-staff' })
      return sendJson(401, { message: 'Invalid credentials' })
    }

    const actor = parseActor(req)
    if (!actor.role) return sendJson(401, { code: 'UNAUTHORIZED', message: 'Auth required' })

    const isSuper = actor.role === 'superadmin'

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        authenticated: true,
        grant: {
          enabled: true,
          super_admin: isSuper,
          pages: isSuper
            ? ['products', 'inventory', 'orders', 'custom-orders']
            : ['products'],
          create_invoices: false,
          manage_payment_limit: false,
          custom_order_role: isSuper ? 'admin' : 'staff',
        },
        auth_provider: 'password_emergency',
        iam_profile: {
          subject: actor.email,
          display_name: isSuper ? 'Wilson' : 'Ada',
          email: actor.email,
          avatar_url: null,
        },
        user: { id: isSuper ? 'usr_super' : 'usr_staff', email: actor.email },
        pages: [{ id: 'products', label: 'Products' }],
      })
    }

    // Stores & Sales Channels (allowed for all enabled staff per staff-access.ts:114)
    if (pathname === '/admin/stores' && method === 'GET') {
      return sendJson(200, { stores, count: stores.length })
    }
    if (pathname === '/admin/sales-channels' && method === 'GET') {
      return sendJson(200, { sales_channels: salesChannels, count: salesChannels.length })
    }

    // Stock Locations (requires super_admin or inventory page grant!)
    if (pathname === '/admin/stock-locations' && method === 'GET') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN', message: 'Inventory page access required' })
      }
      return sendJson(200, { stock_locations: stockLocations, count: stockLocations.length })
    }

    // Categories
    if (pathname === '/admin/product-categories' && method === 'GET') {
      return sendJson(200, { product_categories: categories, count: categories.length })
    }

    // Product Tags CRUD
    if (pathname === '/admin/product-tags' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = q ? tags.filter(tg => tg.value.toLowerCase().includes(q)) : tags
      return sendJson(200, { product_tags: filtered, count: filtered.length })
    }
    if (pathname === '/admin/product-tags' && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      if (typeof body.value !== 'string' || !body.value.trim()) {
        return sendJson(400, { message: 'value is required' })
      }
      state.capturedTagCreates.push(body)
      const created = { id: `ptag_${seq++}`, value: body.value.trim() }
      tags.unshift(created)
      return sendJson(200, { product_tag: created })
    }
    const tagDelMatch = /^\/admin\/product-tags\/([^/]+)$/.exec(pathname)
    if (tagDelMatch && method === 'DELETE') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const id = tagDelMatch[1]
      state.capturedTagDeletes.push(id)
      const idx = tags.findIndex(tg => tg.id === id)
      if (idx >= 0) tags.splice(idx, 1)
      return sendJson(200, { id, object: 'product_tag', deleted: true })
    }

    // Products list & create
    if (pathname === '/admin/products' && method === 'GET') {
      return sendJson(200, { products, count: products.length, limit: 20, offset: 0 })
    }
    if (pathname === '/admin/products' && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      if (!Array.isArray(body.options) || body.options.length === 0) {
        return sendJson(400, { message: 'Product options are required' })
      }
      state.capturedProductCreates.push(body)
      const scIds = Array.isArray(body.sales_channels)
        ? (body.sales_channels as Array<{ id: string }>).map(s => s.id)
        : []
      const createdOptions = (body.options as Array<{ title: string; values: string[] }>).map(o => {
        const oid = `opt_${seq++}`
        return {
          id: oid,
          title: o.title,
          values: o.values.map(val => ({ id: `optval_${seq++}`, value: val, option_id: oid })),
        }
      })
      const createdVariants = (Array.isArray(body.variants) ? body.variants : []).map(
        (v: Record<string, unknown>) => {
          const vid = `var_${seq++}`
          const iid = `iitem_${seq++}`
          inventoryItems[iid] = {
            id: iid,
            sku: String(v.sku || ''),
            title: String(v.title || ''),
            location_levels: [],
          }
          return {
            id: vid,
            title: String(v.title || ''),
            sku: v.sku ?? null,
            manage_inventory: v.manage_inventory !== false,
            allow_backorder: Boolean(v.allow_backorder),
            prices: Array.isArray(v.prices) ? v.prices : [],
            options: Object.entries((v.options as Record<string, string>) || {}).map(
              ([optTitle, val]) => {
                const matchedOpt = createdOptions.find(co => co.title === optTitle)
                return {
                  id: `optval_${seq++}`,
                  value: val,
                  option_id: matchedOpt?.id,
                  option: matchedOpt ? { id: matchedOpt.id, title: matchedOpt.title } : undefined,
                }
              }
            ),
            inventory_items: [{ variant_id: vid, inventory_item_id: iid, required_quantity: 1 }],
          }
        }
      )

      const created = {
        id: `prod_${seq++}`,
        title: String(body.title || ''),
        subtitle: body.subtitle ?? null,
        handle: String(body.handle || 'new-product'),
        status: String(body.status || 'draft'),
        description: body.description ?? null,
        thumbnail: null,
        images: [],
        categories: [],
        tags: [],
        sales_channels: salesChannels.filter(sc => scIds.includes(sc.id)),
        options: createdOptions,
        variants: createdVariants,
        metadata: {},
      }
      products.unshift(created)
      return sendJson(200, { product: created })
    }

    // Product detail & update
    const prodMatch = /^\/admin\/products\/([^/]+)$/.exec(pathname)
    if (prodMatch && method === 'GET') {
      const found = products.find(p => p.id === prodMatch[1])
      if (!found) return sendJson(404, { message: 'Product not found' })
      return sendJson(200, { product: found })
    }
    if (prodMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedProductUpdates.push({ id: prodMatch[1], body })
      const idx = products.findIndex(p => p.id === prodMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Not found' })
      const next = { ...products[idx], ...body }
      if (Array.isArray(body.sales_channels)) {
        const scIds = (body.sales_channels as Array<{ id: string }>).map(s => s.id)
        next.sales_channels = salesChannels.filter(sc => scIds.includes(sc.id))
      }
      products[idx] = next
      return sendJson(200, { product: next })
    }

    // Product options batch (Medusa 2.23.2 real endpoint!)
    const optBatchMatch = /^\/admin\/products\/([^/]+)\/options\/batch$/.exec(pathname)
    if (optBatchMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedOptionBatches.push({ productId: optBatchMatch[1], body })
      const idx = products.findIndex(p => p.id === optBatchMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      let opts = [
        ...((prod.options as Array<{ id: string; title: string; values: Array<{ id: string; value: string }> }>) || []),
      ]

      if (Array.isArray(body.add)) {
        for (const item of body.add as Array<{ title: string; values: string[] }>) {
          const oid = `opt_${seq++}`
          opts.push({
            id: oid,
            title: item.title,
            values: (item.values || []).map(v => ({ id: `optval_${seq++}`, value: v })),
          })
        }
      }
      if (Array.isArray(body.update)) {
        for (const upd of body.update as Array<{
          product_option_id: string
          add?: Array<{ value: string }>
          remove?: string[]
        }>) {
          opts = opts.map(o => {
            if (o.id !== upd.product_option_id) return o
            const removeSet = new Set(upd.remove || [])
            const remaining = o.values.filter(v => !removeSet.has(v.id))
            const added = (upd.add || []).map(a => ({ id: `optval_${seq++}`, value: a.value }))
            return { ...o, values: [...remaining, ...added] }
          })
        }
      }
      if (Array.isArray(body.remove)) {
        const rmSet = new Set(body.remove as string[])
        opts = opts.filter(o => !rmSet.has(o.id))
      }

      products[idx] = { ...prod, options: opts }
      return sendJson(200, { product: strippedProductResponse(products[idx]) })
    }

    // Rename product option (Medusa 2.23.2 /admin/product-options/:id)
    const optRenameMatch = /^\/admin\/product-options\/([^/]+)$/.exec(pathname)
    if (optRenameMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedOptionRenames.push({ optionId: optRenameMatch[1], body })
      let updatedOpt: Record<string, unknown> | null = null
      for (const prod of products) {
        const opts = (prod.options as Array<Record<string, unknown>>) || []
        for (const o of opts) {
          if (o.id === optRenameMatch[1]) {
            o.title = String(body.title || o.title)
            updatedOpt = o
          }
        }
      }
      return sendJson(200, { product_option: updatedOpt || { id: optRenameMatch[1], title: body.title } })
    }

    // Variants list with inventory_items.inventory.location_levels
    const variantsListMatch = /^\/admin\/products\/([^/]+)\/variants$/.exec(pathname)
    if (variantsListMatch && method === 'GET') {
      if (state.failNextVariantsInventory503) {
        state.failNextVariantsInventory503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Inventory service 503' })
      }
      const found = products.find(p => p.id === variantsListMatch[1])
      if (!found) return sendJson(404, { message: 'Product not found' })
      const enriched = ((found.variants as Array<Record<string, unknown>>) || []).map(v => {
        const links = ((v.inventory_items as Array<Record<string, unknown>>) || []).map(link => {
          const iid = String(link.inventory_item_id || '')
          return {
            ...link,
            inventory: inventoryItems[iid] ? { ...inventoryItems[iid] } : null,
          }
        })
        return { ...v, inventory_items: links }
      })
      return sendJson(200, { variants: enriched, count: enriched.length })
    }

    // Create variant
    if (variantsListMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedVariantCreates.push({ productId: variantsListMatch[1], body })
      const idx = products.findIndex(p => p.id === variantsListMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const vid = `var_${seq++}`
      const iid = `iitem_${seq++}`
      inventoryItems[iid] = {
        id: iid,
        sku: String(body.sku || ''),
        title: String(body.title || ''),
        location_levels: [],
      }
      const prodOpts = (prod.options as Array<{ id: string; title: string }>) || []
      const newVar = {
        id: vid,
        title: String(body.title || ''),
        sku: body.sku ?? null,
        manage_inventory: body.manage_inventory !== false,
        allow_backorder: Boolean(body.allow_backorder),
        prices: Array.isArray(body.prices)
          ? (body.prices as Array<Record<string, unknown>>).map(p => ({ id: `pr_${seq++}`, ...p }))
          : [],
        options: Object.entries((body.options as Record<string, string>) || {}).map(
          ([optTitle, val]) => {
            const matched = prodOpts.find(o => o.title === optTitle)
            return {
              id: `optval_${seq++}`,
              value: val,
              option_id: matched?.id,
              option: matched ? { id: matched.id, title: matched.title } : undefined,
            }
          }
        ),
        inventory_items: [{ variant_id: vid, inventory_item_id: iid, required_quantity: 1 }],
      }
      products[idx] = {
        ...prod,
        variants: [...((prod.variants as Array<Record<string, unknown>>) || []), newVar],
      }
      return sendJson(200, { product: strippedProductResponse(products[idx]) })
    }

    // Update & Delete variant
    const variantItemMatch = /^\/admin\/products\/([^/]+)\/variants\/([^/]+)$/.exec(pathname)
    if (variantItemMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      state.capturedVariantUpdates.push({
        productId: variantItemMatch[1],
        variantId: variantItemMatch[2],
        body,
      })
      const idx = products.findIndex(p => p.id === variantItemMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const nextVariants = ((prod.variants as Array<Record<string, unknown>>) || []).map(v => {
        if (v.id !== variantItemMatch[2]) return v
        let nextPrices = v.prices
        if (Array.isArray(body.prices)) {
          const prevPrices = (v.prices as Array<Record<string, unknown>>) || []
          const prevById = new Map(prevPrices.filter(p => p.id).map(p => [String(p.id), p]))
          nextPrices = (body.prices as Array<Record<string, unknown>>).map(p => {
            const existing = p.id ? prevById.get(String(p.id)) : undefined
            if (existing && !('rules' in p) && existing.rules !== undefined) {
              return { ...p, rules: existing.rules }
            }
            return p
          })
        }
        return {
          ...v,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.sku !== undefined ? { sku: body.sku } : {}),
          ...(body.manage_inventory !== undefined ? { manage_inventory: body.manage_inventory } : {}),
          ...(body.allow_backorder !== undefined ? { allow_backorder: body.allow_backorder } : {}),
          prices: nextPrices,
        }
      })
      products[idx] = { ...prod, variants: nextVariants }
      return sendJson(200, { product: strippedProductResponse(products[idx]) })
    }

    if (variantItemMatch && method === 'DELETE') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      state.capturedVariantDeletes.push({
        productId: variantItemMatch[1],
        variantId: variantItemMatch[2],
      })
      const idx = products.findIndex(p => p.id === variantItemMatch[1])
      if (idx < 0) return sendJson(404, { message: 'Product not found' })
      const prod = products[idx]
      const nextVariants = ((prod.variants as Array<Record<string, unknown>>) || []).filter(
        v => v.id !== variantItemMatch[2]
      )
      products[idx] = { ...prod, variants: nextVariants }
      return sendJson(200, {
        id: variantItemMatch[2],
        object: 'variant',
        deleted: true,
        parent: strippedProductResponse(products[idx]),
      })
    }

    // Inventory Item Location Levels (Create & Update)
    const invCreateMatch = /^\/admin\/inventory-items\/([^/]+)\/location-levels$/.exec(pathname)
    if (invCreateMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const itemId = invCreateMatch[1]
      const item = inventoryItems[itemId]
      if (!item) return sendJson(404, { message: 'Inventory item not found' })
      if (typeof body.location_id !== 'string' || typeof body.stocked_quantity !== 'number' || body.stocked_quantity < 0) {
        return sendJson(400, { message: 'Invalid location level payload' })
      }
      state.capturedInventoryLevelCreates.push({ inventoryItemId: itemId, body })
      item.location_levels.push({
        id: `ilev_${seq++}`,
        inventory_item_id: itemId,
        location_id: body.location_id,
        stocked_quantity: body.stocked_quantity,
        reserved_quantity: 0,
        available_quantity: body.stocked_quantity,
      })
      return sendJson(200, { inventory_item: item })
    }

    const invUpdateMatch = /^\/admin\/inventory-items\/([^/]+)\/location-levels\/([^/]+)$/.exec(pathname)
    if (invUpdateMatch && method === 'POST') {
      if (!isSuper) {
        state.forbiddenHits.push({ method, path: pathname })
        return sendJson(403, { code: 'FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const [, itemId, locationId] = invUpdateMatch
      const item = inventoryItems[itemId]
      if (!item) return sendJson(404, { message: 'Inventory item not found' })
      if (typeof body.stocked_quantity !== 'number' || body.stocked_quantity < 0) {
        return sendJson(400, { message: 'Invalid stocked_quantity' })
      }
      state.capturedInventoryLevelUpdates.push({ inventoryItemId: itemId, locationId, body })
      const lvl = item.location_levels.find(l => l.location_id === locationId)
      if (!lvl) return sendJson(404, { message: 'Location level not found' })
      lvl.stocked_quantity = body.stocked_quantity
      lvl.available_quantity = Math.max(0, body.stocked_quantity - lvl.reserved_quantity)
      return sendJson(200, { inventory_item: item })
    }

    // Pricing specs & attributes (minimal stubs required by ProductEditorSheet)
    if (pathname === '/admin/custom-orders/product-specs' && method === 'GET') {
      return sendJson(200, { specs: {} })
    }
    const specMatch = /^\/admin\/custom-orders\/product-specs\/([^/]+)$/.exec(pathname)
    if (specMatch && method === 'GET') {
      return sendJson(200, {
        product_id: specMatch[1],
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
        attributes: {
          specifications: '',
          short_description: '',
          personal_summary: '',
          checkout_summary: '',
          cd_no: '',
          is_semi: false,
          is_ready_to_ship: true,
          semi_deposit: false,
          full_payment_only: false,
          semi_full_payment_only: false,
          show_on_checkout: false,
          sort: 0,
          video: '',
        },
      })
    }

    return sendJson(404, { code: 'NOT_FOUND', message: `Unhandled ${method} ${pathname}` })
  })

  return { server, state, products, tags, inventoryItems }
}

test('Admin Console Phase 4B E2E: Sales Channels, Multi-Variants CRUD, Inventory Levels, Tags & RBAC', async t => {
  const mockPort = await getFreePort()
  const adminPort = await getFreePort()
  const { server: mockServer, state, products } = createPhase4MockMedusa()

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
        STAFF_CONSOLE_BFF_SECRET: 'test-bff-secret-phase4b',
        NEXT_PUBLIC_MEDUSA_ADMIN_URL: 'http://127.0.0.1:19000/app',
        NEXT_PUBLIC_STOREFRONT_URL: 'http://127.0.0.1:13001',
      },
      stdio: 'pipe',
    })

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const txt = msg.text()
        if (/status of 503/.test(txt)) return
        consoleErrors.push(txt)
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    const loginWithPassword = async (p: typeof page, email: string) => {
      await p.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
      await p.waitForSelector(
        '[data-testid="login-emergency-password-toggle"], [data-testid="login-form"]'
      )
      const toggle = p.locator('[data-testid="login-emergency-password-toggle"]')
      if ((await toggle.count()) > 0 && (await p.locator('#login-email').count()) === 0) {
        await toggle.click()
      }
      await p.waitForSelector('#login-email')
      await p.fill('#login-email', email)
      await p.fill('#login-password', 'secret123')
      await p.click('[data-testid="login-submit"]')
      await p.waitForURL(u => !u.pathname.includes('/login'))
    }

    await loginWithPassword(page, 'wilson@365d4u.com')
    await page.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="product-row-prod_tennis"]')

    // 1. Default Store Sales Channel auto-selected + multi-value create generates N variants
    await t.test('1. Create product auto-selects 365D4U Storefront and generates multiple variants from comma-separated values', async () => {
      await page.click('[data-testid="new-product-btn"]')
      await page.waitForSelector('[data-testid="product-sales-channels-section"]')

      // Store default_sales_channel_id (365D4U Storefront) MUST be auto-checked; empty Default Sales Channel MUST NOT!
      await page.waitForSelector('[data-testid="sales-channel-default-badge-sc_365d_storefront"]')
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_365d_storefront"]').getAttribute('data-state'),
        'checked'
      )
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_default_empty"]').getAttribute('data-state'),
        'unchecked'
      )

      await page.fill('[data-testid="product-title-input"]', 'Cuban Curb Chain')
      await page.fill('[data-testid="create-option-title-input"]', 'Length')
      await page.fill('[data-testid="create-option-values-input"]', '16 inch, 18 inch, 20 inch')
      await page.fill('[data-testid="create-variant-sku-input"]', 'CUBAN-14K')
      await page.fill('[data-testid="create-variant-price-input"]', '349')

      const previewText = await page.locator('[data-testid="create-variants-preview"]').innerText()
      assert.ok(previewText.includes('3'), `Expected 3 variants preview, got: ${previewText}`)
      assert.ok(previewText.includes('CUBAN-14K-16-INCH'))
      assert.ok(previewText.includes('CUBAN-14K-20-INCH'))

      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(300)

      assert.equal(state.capturedProductCreates.length, 1)
      const createdBody = state.capturedProductCreates[0]
      assert.deepEqual(createdBody.sales_channels, [{ id: 'sc_365d_storefront' }])
      assert.deepEqual(createdBody.options, [
        { title: 'Length', values: ['16 inch', '18 inch', '20 inch'] },
      ])
      const createdVars = createdBody.variants as Array<Record<string, unknown>>
      assert.equal(createdVars.length, 3)
      assert.equal(createdVars[0].sku, 'CUBAN-14K-16-INCH')
      assert.equal(createdVars[1].sku, 'CUBAN-14K-18-INCH')
      assert.equal(createdVars[2].sku, 'CUBAN-14K-20-INCH')

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 2. Edit sales channels (dirty-only preservation), options & variants CRUD (lossless P0-1 & P0-5)
    await t.test('2. Options & Variants CRUD preserves multi-currency/rule prices and never clears categories/tags/sales_channels', async () => {
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')

      // Verify existing product's sales_channels loaded via *sales_channels
      assert.equal(
        await page.locator('[data-testid="sales-channel-checkbox-sc_365d_storefront"]').getAttribute('data-state'),
        'checked'
      )

      // Edit ONLY title -> MUST NOT send sales_channels, categories, or tags!
      await page.fill('[data-testid="product-title-input"]', 'Moissanite Tennis Chain V2')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(250)
      const titleOnlyUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      assert.equal(titleOnlyUpd.body.sales_channels, undefined, 'Untouched sales_channels must be omitted')
      assert.equal(titleOnlyUpd.body.categories, undefined)
      assert.equal(titleOnlyUpd.body.tags, undefined)

      // Toggle second sales channel and save -> MUST send updated sales_channels
      await page.click('[data-testid="sales-channel-checkbox-sc_default_empty"]')
      await page.click('[data-testid="save-product-basic-btn"]')
      await page.waitForTimeout(250)
      const scUpd = state.capturedProductUpdates[state.capturedProductUpdates.length - 1]
      assert.deepEqual(scUpd.body.sales_channels, [
        { id: 'sc_365d_storefront' },
        { id: 'sc_default_empty' },
      ])

      // Switch to Variants & Stock tab
      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="variant-inventory-card-var_tennis_18"]')

      // Add option via POST /options/batch
      await page.click('[data-testid="add-option-btn"]')
      await page.fill('[data-testid="option-form-title-input"]', 'Finish')
      await page.fill('[data-testid="option-form-values-input"]', '14K Yellow, 14K White')
      await page.click('[data-testid="option-form-submit-btn"]')
      await page.waitForTimeout(250)
      assert.equal(state.capturedOptionBatches.length, 1)
      assert.deepEqual(state.capturedOptionBatches[0].body, {
        add: [{ title: 'Finish', values: ['14K Yellow', '14K White'] }],
      })

      // Edit newly added option (rename + add value)
      const addedOptRow = page.locator('[data-testid^="product-option-row-opt_"]').last()
      const addedOptId = (await addedOptRow.getAttribute('data-testid'))!.replace('product-option-row-', '')
      await page.click(`[data-testid="edit-option-btn-${addedOptId}"]`)
      await page.fill('[data-testid="option-form-title-input"]', 'Metal Finish')
      await page.fill('[data-testid="option-form-values-input"]', '14K Yellow, 14K White, 18K Rose')
      await page.click('[data-testid="option-form-submit-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedOptionRenames.length, 1)
      assert.equal(state.capturedOptionRenames[0].body.title, 'Metal Finish')

      // Delete that option with two-step confirm
      await page.click(`[data-testid="delete-option-btn-${addedOptId}"]`)
      await page.click(`[data-testid="confirm-delete-option-btn-${addedOptId}"]`)
      await page.waitForSelector(`[data-testid="product-option-row-${addedOptId}"]`, { state: 'detached' })

      // Create new variant "20 inch"
      await page.click('[data-testid="add-variant-btn"]')
      await page.fill('[data-testid="variant-form-title-input"]', '20 inch')
      await page.fill('[data-testid="variant-form-sku-input"]', 'TENNIS-20')
      await page.click('[data-testid="variant-form-option-Length"]')
      await page.getByRole('option', { name: '20 inch' }).click()
      await page.fill('[data-testid="variant-form-usd-input"]', '399')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedVariantCreates.length, 1)
      assert.equal(state.capturedVariantCreates[0].body.sku, 'TENNIS-20')

      // Edit multi-currency variant var_tennis_18 -> updates USD 280->310 WITHOUT losing EUR 260 or regional USD 270!
      await page.click('[data-testid="edit-variant-btn-var_tennis_18"]')
      await page.fill('[data-testid="variant-form-title-input"]', '18 inch Standard')
      await page.fill('[data-testid="variant-form-usd-input"]', '310')
      await page.click('[data-testid="variant-form-submit-btn"]')
      await page.waitForTimeout(300)
      assert.equal(state.capturedVariantUpdates.length, 1)
      const sentPrices = state.capturedVariantUpdates[0].body.prices as Array<Record<string, unknown>>
      assert.equal(sentPrices.length, 3)
      assert.equal(sentPrices[0].id, 'pr_usd_base')
      assert.equal(sentPrices[0].amount, 310)
      assert.equal(sentPrices[1].id, 'pr_eur_base')
      assert.equal(sentPrices[2].id, 'pr_usd_reg')
      assert.equal('rules' in sentPrices[2], false)

      // Delete the newly created variant with two-step confirm
      const newVarCard = page.locator('[data-testid^="variant-inventory-card-var_"]').last()
      const newVarId = (await newVarCard.getAttribute('data-testid'))!.replace('variant-inventory-card-', '')
      await page.click(`[data-testid="delete-variant-btn-${newVarId}"]`)
      await page.click(`[data-testid="confirm-delete-variant-btn-${newVarId}"]`)
      await page.waitForSelector(`[data-testid="variant-inventory-card-${newVarId}"]`, { state: 'detached' })
      assert.equal(state.capturedVariantDeletes.length, 1)

      // Verify server product STILL has categories, tags, and sales_channels intact after all stripped variant/option responses!
      const serverProd = products.find(p => p.id === 'prod_tennis')!
      assert.equal((serverProd.categories as unknown[]).length, 1)
      assert.equal((serverProd.tags as unknown[]).length, 1)
      assert.equal((serverProd.sales_channels as unknown[]).length, 2)
    })

    // 3. Inventory Location Levels: 503 hard-lock, non-negative integer check, update & create level
    await t.test('3. Inventory 503 hard-locks stock edits, validates non-negative integers, updates existing & creates missing levels', async () => {
      // Trigger 503 on refresh -> MUST lock stock edits and NEVER render fake 0
      state.failNextVariantsInventory503 = true
      await page.click('[data-testid="variant-inventory-refresh-btn"]')
      await page.waitForSelector('[data-testid="variant-inventory-load-error"]')
      await page.waitForSelector('[data-testid="variant-stock-locked-var_tennis_18"]')
      assert.equal(await page.locator('[data-testid="stock-qty-input-var_tennis_18-sloc_365d_wh"]').count(), 0)

      // Retry succeeds -> real 12 / 2 / 10 displayed
      await page.click('[data-testid="variant-inventory-retry-btn"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
      const statsText = await page
        .locator('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
        .innerText()
      assert.ok(statsText.includes('12') && statsText.includes('2') && statsText.includes('10'))

      // Negative & decimal inputs rejected client-side (zero POST)
      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_365d_wh"]', '-3')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_365d_wh"]')
      await page.waitForSelector('[data-testid="stock-qty-error-var_tennis_18-sloc_365d_wh"]')
      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_365d_wh"]', '4.5')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_365d_wh"]')
      await page.waitForSelector('[data-testid="stock-qty-error-var_tennis_18-sloc_365d_wh"]')
      assert.equal(state.capturedInventoryLevelUpdates.length, 0)

      // Update existing warehouse level 12 -> 25
      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_365d_wh"]', '25')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_365d_wh"]')
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
        return Boolean(el && el.textContent?.includes('25') && el.textContent?.includes('23'))
      })
      assert.equal(state.capturedInventoryLevelUpdates.length, 1)
      assert.deepEqual(state.capturedInventoryLevelUpdates[0].body, { stocked_quantity: 25 })

      // Initialize missing location level at Secondary Depot -> POST /location-levels
      await page.waitForSelector('[data-testid="stock-level-uninitialized-var_tennis_18-sloc_secondary"]')
      await page.fill('[data-testid="stock-qty-input-var_tennis_18-sloc_secondary"]', '8')
      await page.click('[data-testid="stock-qty-save-var_tennis_18-sloc_secondary"]')
      await page.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_secondary"]')
      assert.equal(state.capturedInventoryLevelCreates.length, 1)
      assert.deepEqual(state.capturedInventoryLevelCreates[0].body, {
        location_id: 'sloc_secondary',
        stocked_quantity: 8,
      })

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 4. Tag Manager Dialog (Create & Two-Step Confirm Delete)
    await t.test('4. TagManagerDialog creates and deletes product tags with two-step confirmation', async () => {
      await page.click('[data-testid="manage-tags-btn"]')
      await page.waitForSelector('[data-testid="tag-manager-dialog"]')

      await page.fill('[data-testid="tag-manager-create-input"]', 'ready-to-ship')
      await page.click('[data-testid="tag-manager-create-btn"]')
      await page.waitForFunction(() =>
        Boolean(document.querySelector('[data-testid="tag-manager-dialog"]')?.textContent?.includes('ready-to-ship'))
      )
      assert.equal(state.capturedTagCreates.length, 1)
      assert.deepEqual(state.capturedTagCreates[0], { value: 'ready-to-ship' })

      // Find created tag row & delete with two-step confirm
      const createdRow = page.locator('[data-testid^="tag-manager-row-ptag_"]').first()
      const createdTagId = (await createdRow.getAttribute('data-testid'))!.replace('tag-manager-row-', '')
      await page.click(`[data-testid="tag-manager-delete-${createdTagId}"]`)
      await page.click(`[data-testid="tag-manager-confirm-delete-${createdTagId}"]`)
      await page.waitForSelector(`[data-testid="tag-manager-row-${createdTagId}"]`, { state: 'detached' })
      assert.deepEqual(state.capturedTagDeletes, [createdTagId])

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="tag-manager-dialog"]', { state: 'detached' })
    })

    // 5. Zero backdrop-blur & zero horizontal overflow check
    await t.test('5. Zero backdrop-blur and zero horizontal overflow across /products and drawers', async () => {
      await page.click('[data-testid="edit-product-btn-prod_tennis"]')
      await page.waitForSelector('[data-testid="product-editor-sheet"]')
      await page.click('[data-testid="product-sheet-tab-variants"]')
      await page.waitForSelector('[data-testid="variant-inventory-panel"]')

      const check = await page.evaluate(() => {
        let blurCount = 0
        for (const el of document.querySelectorAll('*')) {
          const st = getComputedStyle(el)
          const bf = st.backdropFilter || (st as unknown as Record<string, string>).webkitBackdropFilter
          if (bf && bf !== 'none') blurCount++
        }
        return {
          blurCount,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        }
      })
      assert.equal(check.blurCount, 0, 'Forbidden backdrop-blur / backdrop-filter detected')
      assert.equal(check.overflow, false, 'Horizontal overflow detected')

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="product-editor-sheet"]', { state: 'detached' })
    })

    // 6. Non-superadmin staff read-only enforcement (zero 403 writes or doomed stock-locations GET!)
    await t.test('6. Non-superadmin staff sees read-only options/variants/stock/tags with zero doomed 403 requests', async () => {
      const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const staffPage = await staffCtx.newPage()
      staffPage.setDefaultTimeout(12_000)

      await loginWithPassword(staffPage, 'ada@365d4u.com')
      await staffPage.goto(`${baseUrl}/products`, { waitUntil: 'networkidle' })
      await staffPage.waitForSelector('[data-testid="products-readonly-badge"]')

      // Tag manager is read-only for non-superadmin
      await staffPage.click('[data-testid="manage-tags-btn"]')
      await staffPage.waitForSelector('[data-testid="tag-manager-readonly-alert"]')
      assert.equal(await staffPage.locator('[data-testid="tag-manager-create-btn"]').count(), 0)
      assert.equal(await staffPage.locator('[data-testid^="tag-manager-delete-"]').count(), 0)
      await staffPage.keyboard.press('Escape')
      await staffPage.waitForSelector('[data-testid="tag-manager-dialog"]', { state: 'detached' })

      // Variants & stock tab is strictly read-only with zero 403 calls
      await staffPage.click('[data-testid="edit-product-btn-prod_tennis"]')
      await staffPage.waitForSelector('[data-testid="product-editor-sheet"]')
      await staffPage.click('[data-testid="product-sheet-tab-variants"]')
      await staffPage.waitForSelector('[data-testid="variants-readonly-alert"]')
      await staffPage.waitForSelector('[data-testid="stock-level-stats-var_tennis_18-sloc_365d_wh"]')
      assert.equal(await staffPage.locator('[data-testid="add-option-btn"]').count(), 0)
      assert.equal(await staffPage.locator('[data-testid="add-variant-btn"]').count(), 0)
      assert.equal(await staffPage.locator('[data-testid^="stock-qty-input-"]').count(), 0)
      assert.deepEqual(state.forbiddenHits, [], 'Non-superadmin must not fire doomed 403 requests')

      await staffCtx.close()
    })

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
