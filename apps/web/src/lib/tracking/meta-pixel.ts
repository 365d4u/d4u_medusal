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

const PAYMENT_READY_TYPE = 'd4u.meta-payment.ready'
const PAYMENT_ACK_TYPE = 'd4u.meta-payment.ack'
export const ISOLATED_PURCHASE_ACK_TIMEOUT_MS = 5_000

interface DeliveryCallbacks {
  onAck: () => void
  onFail: () => void
  timeoutMs?: number
}

interface PendingAck {
  frame: HTMLIFrameElement
  id: string
  name: string
  timer: ReturnType<typeof setTimeout>
  onAck: () => void
  onFail: () => void
}

interface QueuedPayment {
  frame: HTMLIFrameElement
  message: Message
  ackId?: string
  callbacks?: DeliveryCallbacks
}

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
let frameConfirmedReady = false
let ackSeq = 0
let listenerWindow: Window | undefined
const queuedPayments: QueuedPayment[] = []
const pendingAcks = new Map<string, PendingAck>()

function unrefTimer(timer: ReturnType<typeof setTimeout>) {
  if (typeof timer === 'object' && timer && 'unref' in timer && typeof (timer as { unref?: () => void }).unref === 'function') {
    ;(timer as { unref: () => void }).unref()
  }
}

function nextAckId() {
  ackSeq += 1
  return 'ack_' + ackSeq + '_' + Math.random().toString(36).slice(2, 10)
}

function dispatchToFrame(entry: QueuedPayment) {
  const { frame, message, ackId, callbacks } = entry
  const target = frame.contentWindow
  if (!target || typeof target.postMessage !== 'function') {
    if (ackId) {
      const pending = pendingAcks.get(ackId)
      if (pending) {
        clearTimeout(pending.timer)
        pendingAcks.delete(ackId)
      }
    }
    callbacks?.onFail()
    return
  }
  try {
    target.postMessage(ackId ? { ...message, ackId } : message, '*')
  } catch {
    if (ackId) {
      const pending = pendingAcks.get(ackId)
      if (pending) {
        clearTimeout(pending.timer)
        pendingAcks.delete(ackId)
      }
    }
    callbacks?.onFail()
  }
}

function flushQueuedPayments(frame: HTMLIFrameElement) {
  for (let i = 0; i < queuedPayments.length; ) {
    if (queuedPayments[i].frame !== frame) {
      i += 1
      continue
    }
    const [entry] = queuedPayments.splice(i, 1)
    dispatchToFrame(entry)
  }
}

function teardownPaymentFrame(frame: HTMLIFrameElement) {
  for (let i = queuedPayments.length - 1; i >= 0; i -= 1) {
    if (queuedPayments[i].frame === frame) {
      const [removed] = queuedPayments.splice(i, 1)
      if (!removed.ackId) removed.callbacks?.onFail()
    }
  }
  for (const [ackId, pending] of [...pendingAcks.entries()]) {
    if (pending.frame !== frame) continue
    clearTimeout(pending.timer)
    pendingAcks.delete(ackId)
    pending.onFail()
  }
  if (paymentFrame === frame) {
    paymentFrame = undefined
    frameReady = false
    frameConfirmedReady = false
    try { frame.remove?.() } catch { /* Ignore detached/mocked nodes. */ }
  }
}

function onPaymentFrameMessage(event: MessageEvent) {
  const data = event?.data as Record<string, unknown> | null
  if (!data || typeof data !== 'object') return
  const origin = event.origin
  if (typeof origin === 'string' && origin !== 'null' && window.location?.origin && origin !== window.location.origin) {
    return
  }
  if (data.type === PAYMENT_READY_TYPE) {
    if (!paymentFrame || !paymentFrame.contentWindow || event.source !== paymentFrame.contentWindow) return
    frameReady = true
    frameConfirmedReady = true
    flushQueuedPayments(paymentFrame)
    return
  }
  if (data.type === PAYMENT_ACK_TYPE) {
    const ackId = typeof data.ackId === 'string' ? data.ackId : ''
    if (!ackId) return
    const pending = pendingAcks.get(ackId)
    if (!pending) return
    if (!pending.frame.contentWindow || event.source !== pending.frame.contentWindow) return
    if (data.id !== pending.id || data.name !== pending.name) return
    clearTimeout(pending.timer)
    pendingAcks.delete(ackId)
    if (paymentFrame === pending.frame) frameConfirmedReady = true
    pending.onAck()
  }
}

function ensurePaymentMessageListener() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  if (listenerWindow === window) return
  if (listenerWindow && typeof listenerWindow.removeEventListener === 'function') {
    try { listenerWindow.removeEventListener('message', onPaymentFrameMessage) } catch { /* Ignore */ }
  }
  window.addEventListener('message', onPaymentFrameMessage)
  listenerWindow = window
}

function isolatedPayment(message: Message, callbacks?: DeliveryCallbacks) {
  ensurePaymentMessageListener()
  if (paymentFrame && !paymentFrame.isConnected) {
    teardownPaymentFrame(paymentFrame)
  }
  if (!paymentFrame) {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.sandbox.add('allow-scripts')
    frame.referrerPolicy = 'no-referrer'
    frame.src = '/tracking/meta-payment'
    frameReady = false
    frameConfirmedReady = false
    paymentFrame = frame
    frame.onload = () => {
      if (paymentFrame !== frame) return
      frameReady = true
      flushQueuedPayments(frame)
    }
    frame.onerror = () => {
      teardownPaymentFrame(frame)
    }
    const mount = document.body ?? document.documentElement
    if (!mount || typeof mount.appendChild !== 'function') {
      teardownPaymentFrame(frame)
      callbacks?.onFail()
      return
    }
    try {
      mount.appendChild(frame)
    } catch {
      teardownPaymentFrame(frame)
      callbacks?.onFail()
      return
    }
  }
  const frame = paymentFrame
  const ackId = callbacks ? nextAckId() : undefined
  const entry: QueuedPayment = { frame, message, ackId, callbacks }
  if (ackId && callbacks) {
    const timeoutMs = Math.max(1, callbacks.timeoutMs ?? ISOLATED_PURCHASE_ACK_TIMEOUT_MS)
    const timer = setTimeout(() => {
      const pending = pendingAcks.get(ackId)
      if (!pending) return
      pendingAcks.delete(ackId)
      for (let i = queuedPayments.length - 1; i >= 0; i -= 1) {
        if (queuedPayments[i].ackId === ackId) queuedPayments.splice(i, 1)
      }
      pending.onFail()
      if (paymentFrame === frame && !frameConfirmedReady) {
        teardownPaymentFrame(frame)
      }
    }, timeoutMs)
    unrefTimer(timer)
    pendingAcks.set(ackId, {
      frame,
      id: message.id,
      name: message.name,
      timer,
      onAck: callbacks.onAck,
      onFail: callbacks.onFail,
    })
  }
  if (frameReady) dispatchToFrame(entry)
  else queuedPayments.push(entry)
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

function deliver(id: string, message: Message, isolated = false, callbacks?: DeliveryCallbacks) {
  const { pathname, search, hash } = window.location
  // A settled receipt may render on /pay/return. Only the opaque, token-free
  // child receives it. No SDK or browser interaction event on the return page.
  if (isolated && message.name === 'Purchase' && /^\/pay\/return\/?$/.test(pathname)) {
    isolatedPayment(message, callbacks)
    return true
  }
  if (/^\/(?:pay|checkout)\/(?:callback|return)(?:\/|$)|^\/reset-password(?:\/|$)/i.test(pathname)) return false
  if (isolated || /^\/(?:pay|payit)(?:\/|$)/i.test(pathname)) {
    if (!['AddPaymentInfo', 'Purchase'].includes(message.name)) return false
    isolatedPayment(message, callbacks)
  } else {
    if ((isSensitivePrivacyRoute(pathname) && !/^\/checkout(?:\/success)?\/?$/.test(pathname)) ||
        hasSensitiveQueryParams(search) || hasSensitiveReferrer(document.referrer) ||
        isSensitiveTrackingValue(hash) || (isSensitiveTrackingValue(pathname) && !pathname.startsWith('/checkout'))) return false
    try {
      const pixel = publicPixel(window, id)
      pixel('track', message.name, message.params, { eventID: message.id })
    } catch {
      callbacks?.onFail()
      return false
    }
    callbacks?.onAck()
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
const inFlight = new Map<string, number>()

function hasPersistedPurchase(key: string): boolean {
  try { if (window.localStorage?.getItem(key)) return true } catch { /* ignore */ }
  try { if (window.sessionStorage?.getItem(key)) return true } catch { /* ignore */ }
  return false
}

function persistPurchaseMarker(key: string): void {
  try {
    if (window.localStorage) {
      window.localStorage.setItem(key, '1')
      return
    }
  } catch { /* Fall back to sessionStorage. */ }
  try {
    window.sessionStorage?.setItem(key, '1')
  } catch { /* In-memory dedup remains available. */ }
}

export function resetMetaPixelStateForTests(): void {
  for (const pending of pendingAcks.values()) {
    clearTimeout(pending.timer)
  }
  pendingAcks.clear()
  queuedPayments.length = 0
  submitted.clear()
  inFlight.clear()
  if (paymentFrame) {
    try { paymentFrame.remove?.() } catch { /* Ignore */ }
  }
  paymentFrame = undefined
  frameReady = false
  frameConfirmedReady = false
  if (listenerWindow && typeof listenerWindow.removeEventListener === 'function') {
    try { listenerWindow.removeEventListener('message', onPaymentFrameMessage) } catch { /* Ignore */ }
  }
  listenerWindow = undefined
}

export function trackConfirmedPurchases(
  raw: unknown,
  isolated = false,
  options?: { ackTimeoutMs?: number }
) {
  try {
    const id = metaPixelId()
    if (!id || typeof window === 'undefined') return
    for (const signal of purchaseSignals(raw)) {
      const key = 'd4u.purchase.' + signal.event_id
      if (submitted.has(key) || inFlight.has(key)) continue
      if (hasPersistedPurchase(key)) {
        submitted.add(key)
        continue
      }
      const attemptToken = ++ackSeq
      inFlight.set(key, attemptToken)
      let settled = false
      const onAck = () => {
        if (settled) return
        settled = true
        if (inFlight.get(key) === attemptToken) inFlight.delete(key)
        submitted.add(key)
        persistPurchaseMarker(key)
      }
      const onFail = () => {
        if (settled) return
        settled = true
        if (inFlight.get(key) === attemptToken) inFlight.delete(key)
      }
      let started = false
      try {
        started = deliver(
          id,
          {
            name: 'Purchase',
            id: signal.event_id,
            params: {
              currency: signal.currency,
              value: signal.value_cents / 100,
              content_ids: signal.content_ids,
              content_type: 'product',
            },
          },
          isolated,
          { onAck, onFail, timeoutMs: options?.ackTimeoutMs }
        )
      } catch {
        started = false
      }
      if (!started) onFail()
    }
  } catch { /* Receipt rendering never depends on tracking. */ }
}
