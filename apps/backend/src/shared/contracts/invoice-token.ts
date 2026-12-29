// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/** The dot separates invoice links from base64url-only payment card tokens. */
export const UNIFIED_INVOICE_TOKEN_PREFIX = 'inv_'

/** Routing hint only. The backend must verify the entire token against the invoice. */
export function parseUnifiedInvoiceDisplayId(token: unknown): number | null {
  if (typeof token !== 'string') return null
  const match = /^inv_([a-z0-9]{1,11})\.[A-Za-z0-9_-]{24}$/.exec(token) ??
    /^irt_([a-z0-9]{1,11})\.[0-9]{10}\.[A-Za-z0-9_-]{24}$/.exec(token)
  if (!match) return null
  const id = Number.parseInt(match[1], 36)
  return Number.isSafeInteger(id) && id > 0 && id.toString(36) === match[1] ? id : null
}

export function isUnifiedInvoiceToken(token: unknown): boolean {
  return parseUnifiedInvoiceDisplayId(token) !== null
}
