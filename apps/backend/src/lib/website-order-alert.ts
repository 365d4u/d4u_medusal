import type { Row } from '../modules/customization/store'
import { orderSource } from './woocommerce-contract'

const initialStages = new Set(['deposit', 'first-deposit', 'full-payment', 'pay-in-full', 'full', 'j1', '1', '首付', '定金', '全款'])
const nonCheckout = ['is_invoice', 'is_crm_order', 'is_respond_order', '_crm', '_respond',
  '_cus365d_fee_id', '_cus365d_fee_key', '_payment_link_token', 'woo_compat',
  'invoice_created_by', 'woo_mobile_staff_id', 'woo_mobile_draft_id', 'woo_mobile_fees']

function firstPayment(meta: Row | null | undefined) {
  return ['pa_payment-type', 'payment-type', '_payment_stage', 'payment_stage'].every(key => {
    const stage = String(meta?.[key] ?? '').trim().toLowerCase().replace(/[ _]/g, '-')
    return !stage || initialStages.has(stage)
  })
}

// receiptContact binds the captured session to this order's cart, currency, owner and amount.
// A source_type alone cannot prove a storefront checkout.
export function checkoutProducts(order: Row, targetType: unknown) {
  const meta = order.metadata ?? {}
  if (targetType !== 'cart' || nonCheckout.some(key => meta[key]) || !firstPayment(meta) ||
      !['typein', 'organic', 'referral', 'utm', 'unknown'].includes(orderSource(meta, 'unknown').trim().toLowerCase()))
    return
  const products: string[] = []
  const thumbnails: (string | null)[] = []
  for (const line of order.items ?? []) {
    if (!line?.product_id || !(Number(line.quantity) > 0) || !firstPayment(line.metadata)) continue
    const name = String(line.product_title || line.title || '').replace(/<[^>]*>|[\x00-\x1f]/g, ' ').trim()
      .slice(0, 200).replace(/[\uD800-\uDBFF]$/, '')
    if (!name) continue
    products.push(name)
    const image = line.thumbnail
    thumbnails.push(typeof image === 'string' && image.length <= 1024 &&
      /^https:\/\/img\.3654u\.top\/c365\/(?:[a-z0-9_~-][a-z0-9._~-]*\/)*[a-z0-9_~-][a-z0-9._~-]*\.(?:jpe?g|png|webp|avif|gif)$/i.test(image) ? image : null)
    if (products.length === 50) break
  }
  if (products.length) return { checkout: 'cart' as const, products, ...(thumbnails.some(Boolean) && { thumbnails }) }
}

// Recheck the live ledger at dispatch, including after a delayed retry. Suppress
// only the optional bell data when the original payment is no longer eligible.
export function verifiedPaidEvent(payload: Row, row: Row) {
  const { website_order, ...payment } = payload
  const eligible = website_order?.checkout === 'cart' && payload.crm_payment_evidence &&
    row.order_kind === 'standard' && ['active', 'completed'].includes(row.order_status) &&
    row.priced && row.payment_status === 'settled' && row.refund_status === 'none' &&
    !row.busy_id && !row.reasons.length && row.display_id === payload.order_no &&
    String(row.currency_code).toUpperCase() === payload.crm_payment_evidence.row?.currency &&
    Number(row.total) === Math.round(payload.amount * 10 ** Number(row.minor_digits))
  return { ...payment, order_kind: row.order_kind, ...(eligible && { website_order }) }
}
