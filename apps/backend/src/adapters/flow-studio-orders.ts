import { studioTimeout } from '../modules/customer-account/flow-products-config'
import { AccountError } from '../modules/customer-account/errors'
import { studioOrderNumber, studioStages, type StudioMedia, type StudioOrder, type StudioOrderDetail, type StudioStage } from '../shared/contracts/studio-order'

const unavailable = () => new AccountError(503, 'STUDIO_ORDERS_UNAVAILABLE')
const conflict = () => new AccountError(409, 'STUDIO_ORDER_OWNER_CONFLICT')

function plainText(value: unknown, max: number) {
  return typeof value === 'string'
    ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : ''
}

// The storefront compatibility API reports USD in major units.
function cents(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const amount = String(value).trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) return null
  const result = Math.round(Number(amount) * 100)
  return Number.isSafeInteger(result) ? result : null
}

function mediaItems(media: unknown, previewOnly = false) {
  const items: StudioMedia[] = []
  const seen = new Set<string>()
  for (const entry of Array.isArray(media) ? media : [media]) {
    const raw = typeof entry === 'string' ? entry : entry?.url
    if (typeof raw !== 'string' || raw.length > 2048 || !/^https:\/\//i.test(raw)) continue
    try {
      const url = new URL(raw)
      if (url.origin !== 'https://img.365d4u.cn' || url.username || url.password) continue
      url.hash = ''
      if (seen.has(url.href)) continue
      const video = /\.(?:mp4|mov|webm|m4v)$/i.test(url.pathname)
      if (previewOnly && (video || /^video/i.test(entry?.type))) continue
      // Existing preview links may be extensionless. Stage files must identify a supported format.
      if (!previewOnly && !video && !/\.(?:png|jpe?g|webp|gif|avif)$/i.test(url.pathname)) continue
      items.push({ type: video ? 'video' : 'image', url: url.href })
      seen.add(url.href)
      if (previewOnly || items.length === 24) break
    } catch { /* A missing attachment must not hide an order. */ }
  }
  return items
}

function project(product: Record<string, unknown>, order_no: string): StudioOrder {
  return {
    order_no,
    title: plainText(product['PRODUCT NAME'], 160),
    status: plainText(product.STATU_TS, 100),
    preview_url: mediaItems(product['PRODUCT PIC'], true)[0]?.url ?? mediaItems(product['REFERENCE PIC'], true)[0]?.url ?? null,
    total_cents: cents(product['TOTAL PRICE']),
    paid_cents: cents(product['ALREADY PAID']),
  }
}

export function orderKey(value: string) {
  return value.trim().replace(/^#\s*/, '').toUpperCase()
}

function parseOrders(data: unknown) {
  if (!data || typeof data !== 'object' || ('success' in data && data.success !== true) ||
      !('products' in data) || !Array.isArray(data.products)) throw unavailable()
  const rows: { product: Record<string, unknown> & { ID: string }, key: string, customer: string }[] = []
  let owner: string | undefined
  for (const product of data.products) {
    if (!product || typeof product !== 'object' || typeof product.ID !== 'string') throw unavailable()
    // The legacy endpoint aggregates every customer with this mailbox.
    // Never publish a partial list when ownership is ambiguous.
    const id = product['Customer ID'] || product['CUSTOMER ID']
    if (typeof id !== 'string' || !/^CUS\d+$/i.test(id.trim())) throw conflict()
    const customer = id.trim().toUpperCase()
    if (owner && owner !== customer) throw conflict()
    if (product['Customer ID'] && product['CUSTOMER ID'] &&
        String(product['CUSTOMER ID']).trim().toUpperCase() !== customer) throw conflict()
    owner = customer
    const key = orderKey(product.ID)
    if (!studioOrderNumber.test(key)) throw unavailable()
    rows.push({ product, key, customer })
  }
  return rows
}

// Preserve every raw ID for staging. Only the legacy read API collapses display numbers.
export async function loadFlowProducts(email: string, request: typeof fetch = fetch) {
  const url = new URL('https://flow.365d4u.cn/en_products')
  url.searchParams.set('email', email)
  try {
    const response = await request(url, {
      method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store',
      redirect: 'error', signal: AbortSignal.timeout(studioTimeout()),
    })
    const reader = response.body?.getReader()
    if (!reader) throw unavailable()
    const chunks: Buffer[] = []
    let size = 0
    try {
      if (!response.ok) throw unavailable()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 2 * 1024 * 1024) throw unavailable()
        chunks.push(Buffer.from(value))
      }
    } finally { await reader.cancel(); reader.releaseLock() }
    return parseOrders(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  } catch (error) {
    // Neither the request URL (mailbox) nor upstream error bodies are public.
    if (error instanceof AccountError) throw error
    throw unavailable()
  }
}

async function loadProducts(email: string, request: typeof fetch) {
  const orders = new Map<string, Record<string, unknown>>()
  for (const { key, product } of await loadFlowProducts(email, request)) {
    if (!orders.has(key)) orders.set(key, product)
  }
  return orders
}

export async function flowStudioOrders(email: string, request: typeof fetch = fetch) {
  const products = await loadProducts(email, request)
  return Array.from(products, ([id, product]) => project(product, id))
}

function currentStage(status: string, phase: unknown): StudioStage | null {
  // A snapshot of the current phase does not imply a history of approvals or dates.
  if (/^flat design\b/i.test(status)) return 'sketch'
  if (/^3d\b/i.test(status)) return 'cad'
  if (/^(?:in production|production preparation|making (?:wax|casting) mold|quality check)$/i.test(status)) return 'production'
  if (/^ready for shipment$/i.test(status)) return 'ready'
  if (/^shipping in progress$/i.test(status)) return 'shipping'
  if (/^delivered$/i.test(status)) return 'delivered'
  if (status) return null
  switch (phase) {
    case '首稿阶段': return 'sketch'
    case '3D阶段': return 'cad'
    case '生产阶段': return 'production'
    case '库存阶段': return 'ready'
    case '物流阶段': return 'shipping'
    default: return null
  }
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null
  const day = new Date(value.slice(0, 10))
  if (!Number.isFinite(Date.parse(value)) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) return null
  return value
}

const galleryFields = [
  ['sketch', 'flat_design'], ['cad', '3d_design'], ['wax', 'wax_mold'],
  ['casting', 'silver_mold'], ['polish', 'polish_mold'], ['finished', 'finished_image'],
  ['additional', 'extra_shot'],
] as const

export async function flowStudioOrderDetail(email: string, orderNo: string, request: typeof fetch = fetch): Promise<StudioOrderDetail | null> {
  // Select only after checking ownership across the entire mailbox response.
  const product = (await loadProducts(email, request)).get(orderNo)
  if (!product) return null
  const order = project(product, orderNo)
  const galleries = galleryFields.map(([kind, key]) => ({ kind, media: mediaItems(product[key]) }))
    .filter(group => group.media.length)

  // Optional customer-facing extension. Never forward raw Flow rows or internal notes.
  const extra = fields(product.storefront_detail)
  const updates = fields(extra.stage_updates)
  const stage_updates: StudioOrderDetail['stage_updates'] = {}
  for (const stage of studioStages) {
    const at = date(updates[stage])
    if (at) stage_updates[stage] = at
  }
  const payments: StudioOrderDetail['payments'] = []
  if (Array.isArray(extra.payments)) {
    for (const entry of extra.payments) {
      const payment = fields(entry)
      const paid_at = date(payment.paid_at)
      const amount_cents = cents(payment.amount)
      if (paid_at && amount_cents !== null && amount_cents > 0) payments.push({ paid_at, amount_cents })
    }
  }
  const delivery = fields(extra.shipment)
  const shipment = {
    carrier: plainText(delivery.carrier, 60) || null,
    tracking_number: plainText(delivery.tracking_number, 100) || null,
    shipped_at: date(delivery.shipped_at),
    estimated_delivery: date(delivery.estimated_delivery),
  }
  return {
    ...order,
    current_stage: currentStage(order.status, product['Product Stage']),
    stage_updates, galleries, payments,
    balance_cents: order.total_cents !== null && order.total_cents > 0 && order.paid_cents !== null
      ? Math.max(0, order.total_cents - order.paid_cents) : null,
    shipment: Object.values(shipment).some(Boolean) ? shipment : null,
  }
}
