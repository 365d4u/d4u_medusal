import type { Command } from '../../workflows/customization/orders'
import { publicCard } from './queries'
import { eligibleForRefundClosure } from './refund-eligibility'
import { CustomizationError, requireFinance, staff, type CustomizationRuntime, type PaymentCard, type Row } from './store'

export function storefrontOrigin() {
  const value = process.env.STOREFRONT_URL
  if (!value || !URL.canParse(value)) return null
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) ? url.origin : null
}

export function adminCard(card: PaymentCard, origin: string | null, effectiveStatus?: PaymentCard['status']) {
  const view = publicCard(card, effectiveStatus)
  const sharePath = view.effective_status === 'open' ? '/custom-payment-cards/' + encodeURIComponent(card.access_token) : null
  return {
    ...view, id: card.id, customer_id: card.customer_id, customer_email: card.customer_email,
    ocean_exempt_by_staff_id: card.ocean_exempt_by_staff_id,
    allow_item_deselect: view.items.some(item => item.allow_customer_deselect),
    allow_amount_edit: view.items.some(item => item.allow_amount_edit),
    settled_total_cents: view.settled_total_cents ?? null, settled_items: view.settled_items ?? [],
    deselected_order_ids: view.deselected_order_ids ?? [], paid_at: card.paid_at, created_at: card.created_at,
    ...(sharePath && { share_path: sharePath, ...(origin && { payment_url: origin + sharePath }) }),
  }
}

function pageInteger(value: unknown, fallback: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new CustomizationError(400, 'INVALID_PAGE', 'Expected a non-negative integer')
  }
  return Number(value)
}

// The SQL source, columns and filter names are constants supplied by the two handlers.
async function readPage<T extends Row>(rt: CustomizationRuntime, query: Row, source: string, columns: string,
  filters: string[], statuses: string[], statusColumn = 'status') {
  const limit = pageInteger(query.limit, 20), offset = pageInteger(query.offset, 0)
  if (limit < 1 || limit > 100) throw new CustomizationError(400, 'INVALID_PAGE', 'Expected limit between 1 and 100')
  const params: string[] = []
  const where = ['deleted_at IS NULL']
  for (const key of filters) {
    const value = query[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || (key === 'status' && !statuses.includes(value))) {
      throw new CustomizationError(400, 'INVALID_FILTER', 'Invalid ' + key)
    }
    params.push(key === 'customer_email' ? value.trim().toLowerCase() : value)
    where.push((key === 'status' ? statusColumn : key) + '=$' + params.length)
  }
  const from = ' FROM ' + source + ' WHERE ' + where.join(' AND ')
  return rt.reader.snapshot(async db => {
    const count = Number((await db.query('SELECT count(*) AS count' + from, params)).rows[0].count)
    const { rows } = await db.query<T>('SELECT ' + columns + from + ` ORDER BY created_at DESC,id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset])
    return { rows, count, limit, offset }
  })
}

export async function listPaymentCards(rt: CustomizationRuntime, { actor, body }: Command) {
  staff(actor)
  // now() is the transaction timestamp for both queries, including cards expiring during pagination.
  const cards = `(SELECT *, CASE WHEN status IN ('open','processing') AND expires_at <= now()
    THEN 'expired' ELSE status END AS effective_status FROM d4u_custom_payment_card) AS cards`
  const { rows, ...page } = await readPage<PaymentCard & { effective_status: PaymentCard['status'] }>(rt, body, cards,
    `id,card_no,customer_id,customer_email,status,effective_status,currency_code,total_amount_cents,ocean_over_limit,
    ocean_exempt_by_staff_id,items_json,receipt_json,expires_at,paid_at,created_at,
    CASE WHEN effective_status='open' THEN access_token END AS access_token`,
    ['customer_id', 'customer_email', 'status'], ['open', 'paid', 'cancelled', 'expired'], 'effective_status')
  const origin = storefrontOrigin()
  return { payment_cards: rows.map(card => adminCard(card, origin, card.effective_status)), ...page }
}

type RefundRow = Row & { status: string; provider_refund_id: string | null; created_at: Date | string }

export async function listRefunds(rt: CustomizationRuntime, { actor, body }: Command) {
  requireFinance(actor)
  const { rows, ...page } = await readPage<RefundRow>(rt, body, 'd4u_custom_refund',
    `id,refund_no,custom_order_id,tranche_id,payment_intent_id,amount_cents,currency_code,provider,provider_family,
    provider_refund_id,status,reason,actor_staff_id,failure_reason,completed_at,created_at,
    metadata_json->>'closed_by' AS closed_by,metadata_json->>'closed_at' AS closed_at,
    metadata_json->>'closure_reason' AS closure_reason,metadata_json->>'lease_until' AS lease_until`,
    ['status', 'custom_order_id', 'payment_intent_id'], ['pending', 'succeeded', 'failed'])
  const refunds = rows.map(({ lease_until, ...row }) => ({
    ...row, amount_cents: Number(row.amount_cents), can_admin_close: eligibleForRefundClosure(row, lease_until),
  }))
  return { refunds, ...page }
}
