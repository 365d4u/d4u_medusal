import { isSensitiveTrackingValue, sanitizeFreeTextValue } from './attribution.ts'
import { hasSensitiveQueryParams, hasSensitiveReferrer, isSensitivePrivacyRoute } from './clarity.ts'
import {
  getRuntimeTrackingConfig,
  isContactWidgetMetadata,
  metaProductContentId,
  purchaseSignals,
  trackingMetadataValue,
  type DispatchedWebEvent,
  type StoreTrackingPublicConfig,
  type WebTrackingAdapter,
} from './types.ts'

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
  port?: MessagePort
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

export function metaPixelId(runtimeConfig?: StoreTrackingPublicConfig | null) {
  const cfg = runtimeConfig !== undefined ? runtimeConfig : getRuntimeTrackingConfig()
  const runtimeMeta = cfg?.channels.meta
  if (runtimeMeta) {
    const dbId = typeof runtimeMeta.pixel_id === 'string' ? runtimeMeta.pixel_id.trim() : ''
    if (runtimeMeta.enabled) {
      return /^\d{4,24}$/.test(dbId) ? dbId : undefined
    }
    if (dbId) {
      return undefined
    }
  }
  const id = typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() : undefined
  return id && /^\d{10,20}$/.test(id) ? id : undefined
}

export function metaPixelScriptUrl(pixelId?: string) {
  return (pixelId ?? metaPixelId()) ? 'https://connect.facebook.net/en_US/fbevents.js' : ''
}

// The bootstrap sets loaded=true before the SDK is available. Only a real
// dispatcher can accept a Purchase. Keep pending receipts out of the stub.
const loading = new WeakMap<Pixel, Set<() => void>>()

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
    script.src = metaPixelScriptUrl(id)
    const waiting = new Set<() => void>()
    loading.set(queue, waiting)
    const finish = () => {
      loading.delete(queue)
      if (win.fbq === queue && !queue.callMethod) {
        delete win.fbq
        delete win._fbq
        delete win.d4uPixel
      }
      for (const resume of waiting) resume()
      waiting.clear()
    }
    script.onload = script.onerror = finish
    try { document.head.appendChild(script) } catch (error) { finish(); throw error }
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
let readyTimer: ReturnType<typeof setTimeout> | undefined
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

function settleAck(ackId: string, success: boolean) {
  const pending = pendingAcks.get(ackId)
  if (!pending) return
  pendingAcks.delete(ackId)
  clearTimeout(pending.timer)
  pending.port?.close()
  if (success) pending.onAck()
  else pending.onFail()
}

function acceptAck(ackId: string, data: Record<string, unknown> | null) {
  const pending = pendingAcks.get(ackId)
  if (!pending || data?.type !== PAYMENT_ACK_TYPE || data.ackId !== ackId ||
      data.id !== pending.id || data.name !== pending.name) return
  settleAck(ackId, true)
}

function dispatchToFrame({ frame, message, ackId }: QueuedPayment) {
  const target = frame.contentWindow
  if (!target) return teardownPaymentFrame(frame)
  try {
    const pending = ackId && pendingAcks.get(ackId)
    if (ackId && pending && typeof window.MessageChannel === 'function') {
      const channel = new window.MessageChannel()
      pending.port = channel.port1
      channel.port1.onmessage = event => acceptAck(ackId, event.data)
      target.postMessage({ ...message, ackId }, '*', [channel.port2])
    } else {
      target.postMessage(ackId ? { ...message, ackId } : message, '*')
    }
  } catch {
    teardownPaymentFrame(frame)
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
    settleAck(ackId, false)
  }
  if (paymentFrame === frame) {
    clearTimeout(readyTimer)
    paymentFrame = undefined
    frameReady = false
    try { frame.remove?.() } catch { /* Ignore detached/mocked nodes. */ }
  }
}

function onPaymentFrameMessage(event: MessageEvent) {
  const data = event?.data as Record<string, unknown> | null
  if (!data || typeof data !== 'object') return
  if (!paymentFrame?.contentWindow || event.source !== paymentFrame.contentWindow ||
      (event.origin !== 'null' && event.origin !== window.location.origin)) return
  if (data.type === PAYMENT_READY_TYPE) {
    clearTimeout(readyTimer)
    frameReady = true
    flushQueuedPayments(paymentFrame)
  } else if (data.type === PAYMENT_ACK_TYPE && typeof data.ackId === 'string') {
    const pending = pendingAcks.get(data.ackId)
    if (pending?.frame === paymentFrame && !pending.port) acceptAck(data.ackId, data)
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
    paymentFrame = frame
    // A load event also fires for failed navigations. Wait for the child's
    // verified ready message regardless of load/ready ordering.
    readyTimer = setTimeout(() => {
      if (paymentFrame === frame && !frameReady) teardownPaymentFrame(frame)
    }, ISOLATED_PURCHASE_ACK_TIMEOUT_MS)
    unrefTimer(readyTimer)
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
      settleAck(ackId, false)
      for (let i = queuedPayments.length - 1; i >= 0; i -= 1) {
        if (queuedPayments[i].ackId === ackId) queuedPayments.splice(i, 1)
      }
      if (paymentFrame === frame && !pendingAcks.size) {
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
    const value = metaProductContentId(item.item_id, item.sku)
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
    case 'open_contact_widget':
      if (!isContactWidgetMetadata(metadata)) return
      return { name: 'OpenContactWidget', id, params: {
        placement: metadata.placement, action: metadata.action,
        ...(productId && { content_ids: [productId], product_id: productId }),
      } }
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
    const pixel = publicPixel(window, id)
    const send = () => {
      try {
        pixel(message.name === 'OpenContactWidget' ? 'trackCustom' : 'track', message.name, message.params, { eventID: message.id })
        callbacks?.onAck()
      } catch { callbacks?.onFail() }
    }
    if (callbacks && pixel.queue && !pixel.callMethod) {
      const waiting = loading.get(pixel)
      if (!waiting) return false
      const url = window.location.href
      const resume = () => {
        clearTimeout(timer)
        if (window.location.href !== url || (window as PixelWindow).fbq !== pixel || !pixel.callMethod) callbacks.onFail()
        else send()
      }
      const timer = setTimeout(() => {
        waiting.delete(resume)
        callbacks.onFail()
      }, callbacks.timeoutMs ?? ISOLATED_PURCHASE_ACK_TIMEOUT_MS)
      unrefTimer(timer)
      waiting.add(resume)
    } else send()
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

export function dispatchMetaRuleEvent(input: {
  eventName: string
  customEvent?: boolean
  eventId: string
  params?: Record<string, string | number | boolean>
  value?: number
  currency?: string
}): boolean {
  try {
    const id = metaPixelId()
    if (!id || typeof window === 'undefined' || typeof document === 'undefined') return false
    const { pathname, search, hash } = window.location
    if (
      isSensitivePrivacyRoute(pathname) ||
      hasSensitiveQueryParams(search) ||
      hasSensitiveReferrer(document.referrer) ||
      isSensitiveTrackingValue(hash) ||
      isSensitiveTrackingValue(pathname)
    ) {
      return false
    }
    const pixel = publicPixel(window as PixelWindow, id)
    const payload: Record<string, string | number | boolean> = {
      ...(input.params ?? {}),
      ...(input.value !== undefined
        ? { value: input.value, currency: input.currency ?? 'USD' }
        : {}),
    }
    pixel(
      input.customEvent === false ? 'track' : 'trackCustom',
      input.eventName,
      payload,
      { eventID: input.eventId }
    )
    return true
  } catch {
    return false
  }
}

export function resetMetaPixelStateForTests(): void {
  for (const ackId of pendingAcks.keys()) settleAck(ackId, false)
  queuedPayments.length = 0
  submitted.clear()
  inFlight.clear()
  if (paymentFrame) {
    try { paymentFrame.remove?.() } catch { /* Ignore */ }
  }
  clearTimeout(readyTimer)
  paymentFrame = undefined
  frameReady = false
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
