// Only forward the opaque reference and verification inputs. Ignore gateway
// form bodies, browser success flags and client-supplied redirect destinations.
export function unifiedReturnLocation(query: URLSearchParams) {
  const rt = query.get('rt') ?? query.get('return_token') ?? ''
  const id = query.get('intent_id') ?? query.get('ref') ?? ''
  if (query.get('target') !== 'unified' && !rt.startsWith('urt_') && !id.startsWith('upi_')) return null
  const out = new URLSearchParams({ target: 'unified' })
  if (/^urt_[\w-]{43}$/.test(rt)) out.set('rt', rt)
  if (/^upi_[\w-]{1,150}$/.test(id)) out.set('intent_id', id)
  const order = query.get('token') ?? ''
  if (/^[\w-]{1,160}$/.test(order)) out.set('token', order)
  if (query.get('cancelled') === '1') out.set('cancelled', '1')
  return '/pay/return?' + out
}
