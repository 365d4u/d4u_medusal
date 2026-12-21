import { metaPixelId, metaPixelScriptUrl } from './meta-pixel.ts'

// The parent is always a payment page. Never copy its URL, tokens or identity.
// Enforce the same sandbox even when the document is requested independently.
export function paymentPixelDocument() {
  const id = metaPixelId()
  if (!id) return new Response(null, { status: 404 })
  return new Response(`<!doctype html><meta name="referrer" content="no-referrer">
<script>
if (parent !== window) {
  window.addEventListener('message', function (e) {
    if (e.source !== parent || e.origin !== location.origin) return
    const { name, id, params } = e.data || {}
    if (name === 'Purchase') {
      if (!/^(?:std|inv|cst)_pay_[\\w-]{1,160}$/.test(id) || !Array.isArray(params?.content_ids)) return
    } else if (name !== 'AddPaymentInfo' || !/^web_[\\w-]{1,196}$/.test(id)) return
    if (!params || !/^[A-Z]{3}$/.test(params.currency) || !Number.isFinite(params.value) || params.value < 0) return
    if (!window.fbq) {
      const q = window.fbq = window._fbq = function () {
        q.callMethod ? q.callMethod.apply(q, arguments) : q.queue.push(arguments)
      }
      q.push = q; q.loaded = true; q.version = '2.0'; q.queue = []
      q('set', 'autoConfig', false, 'PIXEL_ID')
      q('init', 'PIXEL_ID')
      const script = document.createElement('script')
      script.async = true
      script.src = 'SDK_URL'
      document.head.appendChild(script)
    }
    const data = { currency: params.currency, value: params.value }
    if (name === 'Purchase') {
      data.content_ids = params.content_ids
      data.content_type = 'product'
    }
    fbq('track', name, data, {eventID:id})
  })
}
</script>`.replaceAll('PIXEL_ID', id).replace('SDK_URL', metaPixelScriptUrl()), { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "sandbox allow-scripts; frame-ancestors 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex',
  } })
}
