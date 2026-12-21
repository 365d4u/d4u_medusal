import { isSensitiveTrackingValue, sanitizeFreeTextValue } from './attribution.ts'
import { hasSensitiveQueryParams, hasSensitiveReferrer, isSensitivePrivacyRoute } from './clarity.ts'
import { purchaseSignals, trackingMetadataValue, type DispatchedWebEvent, type WebTrackingAdapter } from './types.ts'

type Pixel = ((...args: unknown[]) => void) & {
  queue?: unknown[][]
  callMethod?: (...args: unknown[]) => void
  push?: Pixel
  loaded?: boolean
  version?: string
}
type PixelWindow = Window & { fbq?: Pixel; _fbq?: Pixel; d4uPixel?: string }
type Params = Record<string, string | number | string[]>
type Message = { name: string; params: Params; id: string }

export function metaPixelId() {
  const id = typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() : undefined
  return id && /^\d{10,20}$/.test(id) ? id : undefined
}

export function metaPixelScriptUrl() {
  return process.env.NEXT_PUBLIC_META_PIXEL_ID ? 'https://connect.facebook.net/en_US/fbevents.js' : ''
}

function publicPixel(win: PixelWindow, id: string): Pixel {
  if (!win.fbq) {
    const queue: Pixel = (...args) => {
      if (queue.callMethod) queue.callMethod(...args)
      else queue.queue!.push(args)
    }
    Object.assign(queue, { queue: [], push: queue, loaded: true, version: '2.0' })
    win.fbq = win._fbq = queue
    const script = document.createElement('script')
    script.async = true
    script.referrerPolicy = 'no-referrer'
    script.src = metaPixelScriptUrl()
    document.head.appendChild(script)
  }
  if (win.d4uPixel !== id) {
    win.fbq('set', 'autoConfig', false, id)
    win.fbq('init', id)
    win.d4uPixel = id
  }
  return win.fbq
}

// Never install third-party JS in the token-bearing parent. An opaque-origin
// document receives only the bounded event payload, with no URL or cookies.
let paymentFrame: HTMLIFrameElement | undefined
let frameReady = false
function isolatedPayment(message: Message) {
  if (!paymentFrame?.isConnected) {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.sandbox.add('allow-scripts')
    frame.referrerPolicy = 'no-referrer'
    frame.src = '/tracking/meta-payment'
    frameReady = false
    frame.onload = () => { frameReady = true }
    document.body.appendChild(frame)
    paymentFrame = frame
  }
  const frame = paymentFrame
  const send = () => frame.contentWindow?.postMessage(message, '*')
  if (frameReady) send()
  else frame.addEventListener('load', send, { once: true })
}

function safeField(key: string, raw: unknown) {
  try { return trackingMetadataValue(key, raw) } catch { return undefined }
}
function mapEvent(event: DispatchedWebEvent): Message | undefined {
  const { event_id: id, metadata, items } = event
  const productId = safeField('product_id', metadata.product_id)
  const ids = items.flatMap(item => {
    const value = safeField('product_id', item.sku) ?? safeField('product_id', item.item_id)
    return value ? [value] : []
  })
  const product = { content_ids: ids.length ? ids : productId ? [productId] : [], content_type: 'product' }
  const money: Params = {}
  if (event.currency && /^[A-Z]{3}$/.test(event.currency)) {
    money.currency = event.currency
    if (event.value_cents != null && Number.isSafeInteger(event.value_cents) && event.value_cents >= 0)
      money.value = event.value_cents / 100
  }
  const text = (raw: unknown) => typeof raw === 'string' && !isSensitiveTrackingValue(raw) &&
    !/^[\w-]{43}$/.test(raw) ? sanitizeFreeTextValue(raw, 128) : undefined
  switch (event.event_name) {
    case 'page_view': return { name: 'PageView', id, params: {} }
    case 'view_item': {
      const title = text(event.properties.title)
      return { name: 'ViewContent', id, params: { ...product, ...money, ...(title && { content_name: title }) } }
    }
    case 'search': {
      const term = text(metadata.search_term)
      if (term) return { name: 'Search', id, params: { search_string: term } }
      return
    }
    case 'add_to_wishlist': return { name: 'AddToWishlist', id, params: { ...product, ...money } }
    case 'add_to_cart': return { name: 'AddToCart', id, params: { ...product, ...money } }
    case 'begin_checkout': return { name: 'InitiateCheckout', id, params: {
      ...product, ...money, num_items: items.reduce((total, item) => total + item.quantity, 0),
    } }
    case 'add_payment_info': return { name: 'AddPaymentInfo', id, params: money }
    case 'contact':
    case 'lead': {
      const contact = event.event_name === 'contact'
      const channel = safeField('channel', metadata.channel)
      const placement = safeField('placement', metadata.placement)
      const category = contact ? channel : safeField('lead_type', metadata.lead_type)
      if (!category || (contact && !placement) || ['newsletter','contact_channel'].includes(category)) return
      return { name: contact ? 'Contact' : 'Lead', id, params: {
        content_category: category,
        ...(channel && { channel }),
        ...(placement && { placement, content_name: placement }),
        ...(productId && { content_ids: [productId], product_id: productId }),
      } }
    }
  }
}

function deliver(id: string, message: Message, isolated = false) {
  const { pathname, search, hash } = window.location
  // A settled receipt may render on /pay/return. Only the opaque, token-free
  // child receives it. No SDK or browser interaction event on the return page.
  if (isolated && message.name === 'Purchase' && /^\/pay\/return\/?$/.test(pathname)) {
    isolatedPayment(message)
    return true
  }
  if (/^\/(?:pay|checkout)\/(?:callback|return)(?:\/|$)|^\/reset-password(?:\/|$)/i.test(pathname)) return false
  if (isolated || /^\/(?:pay|payit)(?:\/|$)/i.test(pathname)) {
    if (!['AddPaymentInfo', 'Purchase'].includes(message.name)) return false
    isolatedPayment(message)
  } else {
    if ((isSensitivePrivacyRoute(pathname) && !/^\/checkout(?:\/success)?\/?$/.test(pathname)) ||
        hasSensitiveQueryParams(search) || hasSensitiveReferrer(document.referrer) ||
        isSensitiveTrackingValue(hash) || (isSensitiveTrackingValue(pathname) && !pathname.startsWith('/checkout'))) return false
    publicPixel(window, id)('track', message.name, message.params, { eventID: message.id })
  }
  return true
}

export function createMetaPixelAdapter(): WebTrackingAdapter {
  return {
    name: 'meta_pixel',
    isEnabled: () => !!metaPixelId() && typeof window !== 'undefined' && typeof document !== 'undefined',
    track(event) {
      try {
        const id = metaPixelId()
        if (!id || typeof window === 'undefined' || typeof document === 'undefined') return
        const isolated = event.metadata.page_type?.startsWith('payment_card')
        if (isolated && event.event_name !== 'add_payment_info') return
        if (event.event_name === 'page_view' && typeof event.properties.path === 'string' &&
            isSensitivePrivacyRoute(event.properties.path) && event.properties.path !== '/checkout') return
        const message = mapEvent(event)
        if (message) deliver(id, message, isolated)
      } catch { /* Ad blockers and SDK errors must never affect shopping. */ }
    },
  }
}

// Separate from the Store dispatcher: only confirmed, backend-issued receipt IDs.
// A shared link can be opened on another device. Never replay historical receipts.
const submitted = new Set<string>()
export function trackConfirmedPurchases(raw: unknown, isolated = false) {
  try {
    const id = metaPixelId()
    if (!id || typeof window === 'undefined') return
    for (const signal of purchaseSignals(raw)) {
      const key = 'd4u.purchase.' + signal.event_id
      if (submitted.has(key)) continue
      let storage: Storage | undefined
      try { storage = window.localStorage; if (storage.getItem(key)) continue } catch {
        try { storage = window.sessionStorage; if (storage.getItem(key)) continue } catch { storage = undefined }
      }
      if (!deliver(id, { name: 'Purchase', id: signal.event_id, params: {
        currency: signal.currency, value: signal.value_cents / 100,
        content_ids: signal.content_ids, content_type: 'product',
      } }, isolated)) continue
      submitted.add(key)
      try { storage?.setItem(key, '1') } catch { /* In-memory dedup remains available. */ }
    }
  } catch { /* Receipt rendering never depends on tracking. */ }
}
