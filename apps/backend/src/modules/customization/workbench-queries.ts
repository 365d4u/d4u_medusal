import type { Command } from '../../workflows/customization/orders'
import { protectedCardSQL } from '../payment-shared/custom-protection'
import { publicCard } from './queries'
import { cardSharePath, resolveCustomStorefrontUrl } from './payment-urls'
import { readRecordPage } from './pagination'
import { CustomizationError, requireFinance, staff, type CustomizationRuntime, type PaymentCard, type Row } from './store'

export function adminCard(card: PaymentCard, origin: string | null, snapshotStatus?: PaymentCard['status']) {
  const view = publicCard(card, snapshotStatus)
  if (snapshotStatus==='processing') view.status=view.effective_status='processing'
  const sharePath = view.effective_status === 'open' ? cardSharePath(card.access_token) : null
  return {
    ...view, id: card.id, customer_id: card.customer_id, customer_email: card.customer_email,
    crm_contact_id: card.crm_contact_id, crm_channel: card.crm_channel, crm_conversation_id: card.crm_conversation_id,
    crm_agent_id: card.crm_agent_id, source: card.source, ocean_exempt_by_staff_id: card.ocean_exempt_by_staff_id,
    allow_item_deselect: view.items.some(item => item.allow_customer_deselect),
    allow_amount_edit: false,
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
  filters: string[], statuses: string[], statusColumn = 'status',bindings:string[]=[]) {
  const limit = pageInteger(query.limit, 20), offset = pageInteger(query.offset, 0)
  if (limit < 1 || limit > 100) throw new CustomizationError(400, 'INVALID_PAGE', 'Expected limit between 1 and 100')
  const values: Record<string, string> = {}
  for (const key of filters) {
    const value = query[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || (key === 'status' && !statuses.includes(value))) {
      throw new CustomizationError(400, 'INVALID_FILTER', 'Invalid ' + key)
    }
    values[key === 'status' ? statusColumn : key] = key === 'customer_email' ? value.trim().toLowerCase() : value
  }
  return readRecordPage<T>(rt, source, columns, values, limit, offset,bindings)
}

export async function listPaymentCards(rt: CustomizationRuntime, { actor, body }: Command) {
  staff(actor)
  // Filter and count at the transaction timestamp. The projection checks expiry again before sharing.
  const {sql,params}=await protectedCardSQL(rt.reader)
  const cards = `(SELECT c.*, CASE WHEN status<>'paid' AND ${sql} THEN 'processing'
    WHEN status IN ('open','processing') AND expires_at <= now()
    THEN 'expired' ELSE status END AS effective_status FROM d4u_custom_payment_card c) AS cards`
  const { rows, ...page } = await readPage<PaymentCard & { effective_status: PaymentCard['status'] }>(rt, body, cards,
    `id,card_no,customer_id,customer_email,status,effective_status,currency_code,total_amount_cents,ocean_over_limit,
    provider,crm_contact_id,crm_conversation_id,crm_channel,crm_agent_id,source,ocean_exempt_by_staff_id,items_json,receipt_json,expires_at,paid_at,created_at,
    CASE WHEN effective_status='open' THEN access_token END AS access_token`,
    ['customer_id', 'crm_contact_id', 'customer_email', 'status'], ['open', 'paid', 'cancelled', 'expired', 'processing'], 'effective_status',params)
  const origin = resolveCustomStorefrontUrl()
  return { payment_cards: rows.map(card => adminCard(card, origin, card.effective_status)), ...page }
}

type RefundRow = Row & { status: string; provider_refund_id: string | null; created_at: Date | string }

export async function listRefunds(rt: CustomizationRuntime, { actor, body }: Command) {
  requireFinance(actor)
  const { rows, ...page } = await readPage<RefundRow>(rt, body, 'd4u_custom_refund',
    `id,refund_no,custom_order_id,tranche_id,payment_intent_id,amount_cents,currency_code,
    coalesce(metadata_json->>'payment_method',provider) AS provider,provider_family,
    provider_refund_id,status,reason,actor_staff_id,failure_reason,completed_at,created_at,
    metadata_json->>'shipping_fee_bill_id' AS shipping_fee_bill_id,metadata_json->>'closed_by' AS closed_by,metadata_json->>'closed_at' AS closed_at,
    metadata_json->>'closure_reason' AS closure_reason`,
    ['status', 'custom_order_id', 'payment_intent_id'], ['pending', 'succeeded', 'failed'])
  const refunds = rows.map(({ shipping_fee_bill_id, ...row }) => ({
    ...row, ...(shipping_fee_bill_id && { shipping_fee_bill_id }),
    amount_cents: Number(row.amount_cents), can_admin_close: false,
  }))
  return { refunds, ...page }
}
