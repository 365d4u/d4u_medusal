import { createHash } from 'node:crypto'

export type InvoiceShareLink = { display_id: number | string; token: string }

// Stable Woo-style share alias. Use a separate namespace from all previously issued keys.
const wooAlphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function invoiceCompatKey(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invoice not found or payment link is invalid.')
  let n = BigInt('0x' + createHash('sha256').update('woocommerce-payit-v2:' + token).digest('hex'))
  let suffix = ''
  for (let i = 0; i < 13; i++) {
    suffix += wooAlphabet[Number(n % 62n)]
    n /= 62n
  }
  return 'wc_order_' + suffix
}

export function invoiceSharePath(record: InvoiceShareLink) {
  if (!/^[1-9]\d*$/.test(String(record.display_id)) || !Number.isSafeInteger(Number(record.display_id))) {
    throw new Error('Invoice not found or payment link is invalid.')
  }
  return '/payit/' + record.display_id + '/' + invoiceCompatKey(record.token)
}
