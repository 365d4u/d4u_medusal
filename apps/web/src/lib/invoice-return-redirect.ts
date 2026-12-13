import { isUnifiedInvoiceToken } from '../../../../packages/contracts/src/invoice-token.ts'

export const INVOICE_PRIVACY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
}

/**
 * Validates that a Medusa-returned `invoice.payment_path` is strictly a safe
 * same-origin `/pay/<unified_invoice_token>` path (never protocol-relative,
 * external URL, query-injected, or malformed).
 */
export function isSafeInvoicePaymentPath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (!value.startsWith('/pay/')) return false
  if (/[?#\\\s\x00-\x1f\x7f]/.test(value)) return false
  const segment = value.slice('/pay/'.length)
  if (!segment || segment.includes('/')) return false
  return isUnifiedInvoiceToken(segment)
}

/**
 * Accepts the 4 legacy/unified invoice keys supported by Medusa Store Invoices:
 * - `mo_<7 lowercase base36>`
 * - `wc_order_<32 lowercase hex>`
 * - 64-char lowercase hex raw secret
 * - unified token `inv_<base36>.<24 base64url>`
 */
export function isValidLegacyInvoiceKey(key: unknown): key is string {
  if (typeof key !== 'string' || !key) return false
  if (isUnifiedInvoiceToken(key)) return true
  if (/^mo_[a-z0-9]{7}$/.test(key)) return true
  if (/^wc_order_[a-f0-9]{32}$/.test(key)) return true
  if (/^[a-f0-9]{64}$/.test(key)) return true
  return false
}

/**
 * Edge-safe handler for browser gateway POST returns directly targeting
 * `/pay/inv_<b36>.<24-b64url>` (e.g., OceanPayment 3DS/card return).
 * Converts POST into a `303 See Other` GET to `/pay/<token>?payment_return=1`
 * without trusting any POST body fields.
 * Returns `null` for non-invoice paths or Next.js Server Action requests.
 */
export function buildUnifiedInvoicePostReturnResponse(
  pathname: string,
  options: { hasNextActionHeader?: boolean; baseUrl?: string } = {}
): Response | null {
  if (options.hasNextActionHeader) return null
  const match = /^\/pay\/([^/]+)\/?$/.exec(pathname)
  if (!match) return null

  let token = match[1] ?? ''
  try {
    token = decodeURIComponent(token)
  } catch {
    return null
  }

  if (!isUnifiedInvoiceToken(token)) return null

  const relativeLocation = `/pay/${encodeURIComponent(token)}?payment_return=1`
  const location = options.baseUrl
    ? new URL(relativeLocation, options.baseUrl).toString()
    : relativeLocation

  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      ...INVOICE_PRIVACY_HEADERS,
    },
  })
}
