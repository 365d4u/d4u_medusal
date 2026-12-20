import { AccountError } from '../modules/customer-account/errors'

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

function preview(media: unknown) {
  for (const entry of Array.isArray(media) ? media : [media]) {
    const raw = typeof entry === 'string' ? entry : entry?.url
    if (typeof raw !== 'string' || raw.length > 2048 || /^video/i.test(entry?.type)) continue
    try {
      const url = new URL(raw)
      if (url.origin === 'https://img.365d4u.cn' && !url.username && !url.password &&
          !/\.(?:mp4|mov|webm|m4v)$/i.test(url.pathname)) return url.href
    } catch { /* A missing preview must not hide an order. */ }
  }
  return null
}

function project(product: Record<string, unknown>, order_no: string) {
  return {
    order_no,
    title: plainText(product['PRODUCT NAME'], 160),
    status: plainText(product.STATU_TS, 100),
    preview_url: preview(product['PRODUCT PIC']) ?? preview(product['REFERENCE PIC']),
    total_cents: cents(product['TOTAL PRICE']),
    paid_cents: cents(product['ALREADY PAID']),
  }
}

export function orderKey(value: string) {
  return value.trim().replace(/^#\s*/, '').toUpperCase()
}

function parseOrders(data: unknown) {
  if (!data || typeof data !== 'object' || !('products' in data) || !Array.isArray(data.products)) throw unavailable()
  const orders = new Map<string, ReturnType<typeof project>>()
  let owner: string | undefined
  for (const product of data.products) {
    if (!product || typeof product !== 'object' || typeof product.ID !== 'string') throw unavailable()
    // The legacy endpoint aggregates every customer with this mailbox.
    // Never publish a partial list when ownership is ambiguous.
    const id = product['Customer ID'] || product['CUSTOMER ID']
    if (typeof id !== 'string' || !/^CUS\d+$/i.test(id.trim())) throw conflict()
    const customer = id.trim().toUpperCase()
    if (owner && owner !== customer) throw conflict()
    owner = customer
    const key = orderKey(product.ID)
    if (!/^[A-Z0-9][A-Z0-9 _/-]{0,79}$/.test(key)) throw unavailable()
    if (!orders.has(key)) orders.set(key, project(product, key))
  }
  return [...orders.values()]
}

export async function flowStudioOrders(email: string, request: typeof fetch = fetch) {
  const url = new URL('https://flow.365d4u.cn/en_products')
  url.searchParams.set('email', email)
  try {
    const response = await request(url, {
      method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store',
      redirect: 'error', signal: AbortSignal.timeout(5000),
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
