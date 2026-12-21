import { referenceSku } from '../../lib/deposit-bill'
import { validInvoiceEmail } from '../../lib/invoice-note'
import { selfServeIssuer } from '../../modules/customization/crm'
import { getProductSpecByProductId } from '../../modules/customization/product-specs'
import { hasCardExpired } from '../../modules/customization/queries'
import { conflict, CustomizationError, notFound, type CustomizationRuntime, type PaymentCard } from '../../modules/customization/store'
import { assertCreateCustomOrderDraftRequest, assertSelfServeDepositRequest, ContractValidationError,
  SELF_SERVE_DEPOSIT_BRIEF_FIELDS, type SelfServeDepositResponse } from '../../shared/contracts'
import { issueDepositCard } from './cards'
import { insertCustomDraft, type Command } from './orders'
import { requestFingerprint } from './payment-allocation'

// The immutable single-item snapshot preserves the initial estimate and title
// across retries, including after a quote revision or successful settlement.
function checkout(card: PaymentCard, product_id: string, reused: boolean): SelfServeDepositResponse {
  const [item] = card.items_json
  if (card.deleted_at || card.status === 'cancelled' || card.source !== selfServeIssuer.audit.source || !card.expires_at ||
      card.items_json.length !== 1 || item.item_kind !== 'new_draft_deposit' || !item.expected_remaining_balance_cents)
    conflict('Deposit checkout unavailable')
  if (card.status === 'expired' || (card.status === 'open' && hasCardExpired(card.expires_at)))
    throw new CustomizationError(409, 'CARD_EXPIRED', 'Payment card has expired')
  return {
    draft_id: item.custom_order_id, draft_number: item.custom_order_no,
    card_id: card.id, card_no: card.card_no, card_token: card.access_token, pay_path: `/pay/${card.access_token}`,
    product_id, product_title: item.label, deposit_cents: item.suggested_amount_cents,
    estimated_total_cents: item.expected_remaining_balance_cents, currency_code: card.currency_code,
    expires_at: new Date(card.expires_at).toISOString(), reused,
  }
}

export async function startSelfServeDeposit(rt: CustomizationRuntime, { actor, body, idempotencyKey, salesChannelIds }: Command) {
  if (actor.type !== 'customer' || !actor.id) throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
  const { product_id, idempotency_key, ...brief } = assertSelfServeDepositRequest(body, idempotencyKey)
  const customer_id = actor.id
  // Scope issuance to the card primary key. The random bearer token is independent,
  // and payment_card.idempotency_key remains reserved for the later settlement.
  const cardId = 'cc_ss_' + requestFingerprint({ customer_id, product_id, idempotency_key })
  const policy = await rt.oceanPolicy?.()
  return rt.transaction(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [cardId])
    const [customer] = (await tx.query('SELECT email FROM customer WHERE id=$1 AND deleted_at IS NULL', [customer_id])).rows
    if (!customer) throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
    if (typeof customer.email !== 'string' || !validInvoiceEmail(customer.email.trim()))
      throw new ContractValidationError('INVALID_CUSTOMER_EMAIL', 'Your account needs a valid email address')

    const [existing] = (await tx.query<PaymentCard>(`SELECT * FROM d4u_custom_payment_card
      WHERE id=$1 AND customer_id=$2 FOR SHARE`, [cardId, customer_id])).rows
    let replay: SelfServeDepositResponse | undefined
    if (existing) {
      replay = checkout(existing, product_id, true)
      const [order] = (await tx.query(`SELECT status, spec_json FROM d4u_custom_order
        WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL FOR SHARE`, [replay.draft_id, customer_id])).rows
      if (!order || (existing.status !== 'paid' && order.status === 'cancelled')) conflict('Deposit checkout unavailable')
      if (SELF_SERVE_DEPOSIT_BRIEF_FIELDS.some(field => order.spec_json?.[field] !== brief[field]))
        conflict('Idempotency key already used with a different customization brief')
      // A paid receipt belongs to the buyer even if the design is no longer offered.
      if (existing.status === 'paid') return replay
    }

    // HTTP always supplies the key's channels (possibly empty). Only direct calls can omit the scope.
    const channelFilter = salesChannelIds === undefined ? '' : `AND EXISTS (
      SELECT 1 FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
      WHERE sc.product_id=p.id AND sc.deleted_at IS NULL AND c.id=ANY($2::text[])
        AND c.deleted_at IS NULL AND NOT c.is_disabled)`
    const [product] = (await tx.query(`SELECT p.title, p.handle, p.thumbnail, ${referenceSku('p.id')} AS sku FROM product p
      WHERE p.id=$1 AND p.deleted_at IS NULL AND p.status='published' ${channelFilter}`,
      salesChannelIds === undefined ? [product_id] : [product_id, salesChannelIds])).rows
    if (!product) notFound()
    // Serialize the snapshot with staff price changes and opt-outs.
    const spec = await getProductSpecByProductId(tx, product_id, true)
    if (spec?.pricing_mode !== 'custom_quote')
      throw new ContractValidationError('NOT_CUSTOM_QUOTE_PRODUCT', 'Product does not use custom quotes')
    const deposit = spec.deposit_cents
    if (deposit === null || deposit <= 0)
      throw new ContractValidationError('DEPOSIT_NOT_CONFIGURED', 'No deposit is configured')
    if (spec.self_serve_deposit_enabled !== true)
      throw new ContractValidationError('SELF_SERVE_DEPOSIT_DISABLED', 'Self-serve deposits are disabled')

    if (replay) return replay

    // Keep the design as a reference and use the same shippable generic
    // jewelry SKU as a staff Draft without a selected variant.
    const anchor = await rt.acl.resolvePhysicalAnchorSku({})
    const estimate = Math.max(deposit, spec.estimated_total_min_cents ?? spec.estimated_total_max_cents ?? deposit)
    const draft = assertCreateCustomOrderDraftRequest({
      origin_channel: 'storefront_self', customer_id, customer_email: customer.email,
      title: product.title, physical_anchor: anchor, currency_code: spec.currency_code,
      estimated_product_total_cents: estimate, intended_deposit_cents: deposit, shipping_fee_cents: 0,
      specs: { reference_product_id: product_id, metal_type: brief.metal_preference, ring_size_or_dimension: brief.size_note },
      note: brief.notes,
    })
    const order = await insertCustomDraft(tx, draft, { ...selfServeIssuer, reference: {
      source: selfServeIssuer.audit.source, product_handle: product.handle, product_title: product.title,
      thumbnail: product.thumbnail, product_sku: product.sku, ...brief,
    } })
    return checkout(await issueDepositCard(tx, rt, policy, cardId, order, deposit), product_id, false)
  })
}
