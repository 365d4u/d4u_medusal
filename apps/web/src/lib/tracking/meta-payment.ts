import { metaPixelId, metaPixelScriptUrl } from './meta-pixel.ts'

// The parent is always a payment page. Never copy its URL, tokens or identity.
// Enforce the same sandbox even when the document is requested independently.
export function paymentPixelDocument(pixelIdOverride?: string) {
  const id = pixelIdOverride ?? metaPixelId()
  if (!id || !/^\d{4,24}$/.test(id)) return new Response(null, { status: 404 })
  return new Response(`<!doctype html><meta name="referrer" content="no-referrer">
<script>
if (parent !== window) {
  const parentOrigin = location.origin && location.origin !== 'null' ? location.origin : ''
  let sdkReady
  window.addEventListener('message', async function (e) {
    if (e.source !== parent || !parentOrigin || e.origin !== parentOrigin) return
    const { name, id, params, ackId } = e.data || {}
    if (name === 'Purchase') {
      if (!/^(?:std|inv|cst)_pay_[\\w-]{1,160}$/.test(id) || !Array.isArray(params?.content_ids) ||
          !params.content_ids.every(function (v) { return typeof v === 'string' && v.length > 0 && v.length <= 128 })) return
    } else if (name !== 'AddPaymentInfo' || !/^web_[\\w-]{1,196}$/.test(id)) return
    if (!params || !/^[A-Z]{3}$/.test(params.currency) || !Number.isFinite(params.value) ||
        (name === 'Purchase' ? params.value <= 0 : params.value < 0)) return
    if (ackId !== undefined && (typeof ackId !== 'string' || !/^[\\w-]{1,128}$/.test(ackId))) return
    if (!window.fbq) {
      const q = window.fbq = window._fbq = function () {
        q.callMethod ? q.callMethod.apply(q, arguments) : q.queue.push(arguments)
      }
      q.push = q; q.loaded = true; q.version = '2.0'; q.queue = []
      q('set', 'autoConfig', false, 'PIXEL_ID')
      q('init', 'PIXEL_ID')
      const script = document.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = 'SDK_URL'
      sdkReady = new Promise(function (resolve) {
        script.onload = function () { resolve(typeof q.callMethod === 'function') }
        script.onerror = function () { resolve(false) }
      })
      document.head.appendChild(script)
    }
    const data = { currency: params.currency, value: params.value }
    if (name === 'Purchase') {
      data.content_ids = params.content_ids
      data.content_type = 'product'
    }
    // A blocked SDK leaves only the bootstrap queue. Never acknowledge it.
    if (name === 'Purchase' && !(await sdkReady)) return
    try { fbq('track', name, data, {eventID:id}) } catch { return }
    if (ackId) {
      const ack = { type: 'd4u.meta-payment.ack', ackId: ackId, id: id, name: name }
      if (e.ports && e.ports[0]) {
        e.ports[0].postMessage(ack)
        e.ports[0].close()
      } else {
        parent.postMessage(ack, e.origin)
      }
    }
  })
  if (parentOrigin) {
    try { parent.postMessage({ type: 'd4u.meta-payment.ready' }, parentOrigin) } catch {}
  }
}
</script>`.replaceAll('PIXEL_ID', id).replace('SDK_URL', metaPixelScriptUrl(id)), { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "sandbox allow-scripts; frame-ancestors 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex',
  } })
}
