import { validInvoiceEmail } from '../../lib/invoice-note'
import { selfServeIssuer } from '../../modules/customization/crm'
import { getProductSpecByProductId } from '../../modules/customization/product-specs'
import { conflict, CustomizationError, notFound, type CustomizationRuntime, type PaymentCard } from '../../modules/customization/store'
import { assertCreateCustomOrderDraftRequest, assertSelfServeDepositRequest, ContractValidationError,
  type SelfServeDepositResponse } from '../../shared/contracts'
import { issueDepositCard } from './cards'
import { insertCustomDraft, type Command } from './orders'
import { requestFingerprint } from './payment-allocation'

// The immutable single-item snapshot preserves the initial estimate and title
// across retries, including after a quote revision or successful settlement.
function checkout(card: PaymentCard, product_id: string, reused: boolean): SelfServeDepositResponse {
  const [item] = card.items_json
  if (card.deleted_at || card.source !== selfServeIssuer.audit.source || !card.expires_at ||
      card.items_json.length !== 1 || item.item_kind !== 'new_draft_deposit' || !item.expected_remaining_balance_cents)
    conflict('Deposit checkout unavailable')
  return {
    draft_id: item.custom_order_id, draft_number: item.custom_order_no,
    card_id: card.id, card_no: card.card_no, card_token: card.access_token, pay_path: `/pay/${card.access_token}`,
    product_id, product_title: item.label, deposit_cents: item.suggested_amount_cents,
    estimated_total_cents: item.expected_remaining_balance_cents, currency_code: card.currency_code,
    expires_at: new Date(card.expires_at).toISOString(), reused,
  }
}

export async function startSelfServeDeposit(rt: CustomizationRuntime, { actor, body, idempotencyKey }: Command) {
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
    const [product] = (await tx.query(`SELECT title, handle, thumbnail FROM product
      WHERE id=$1 AND deleted_at IS NULL AND status='published'`, [product_id])).rows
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

    const [existing] = (await tx.query<PaymentCard>('SELECT * FROM d4u_custom_payment_card WHERE id=$1 AND customer_id=$2',
      [cardId, customer_id])).rows
    if (existing) return checkout(existing, product_id, true)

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
      thumbnail: product.thumbnail, ...brief,
    } })
    return checkout(await issueDepositCard(tx, rt, policy, cardId, order, deposit), product_id, false)
  })
}
