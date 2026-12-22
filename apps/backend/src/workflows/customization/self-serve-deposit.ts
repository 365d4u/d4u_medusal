import { referenceSku } from '../../lib/deposit-bill'
import { validInvoiceEmail } from '../../lib/invoice-note'
import { selfServeIssuer } from '../../modules/customization/crm'
import { getProductSpecByProductId } from '../../modules/customization/product-specs'
import { hasCardExpired } from '../../modules/customization/queries'
import { guestDepositCardPrefix, conflict, CustomizationError, notFound, type CustomizationRuntime, type PaymentCard } from '../../modules/customization/store'
import { AccountError } from '../../modules/customer-account/errors'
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
  return issueSelfServeDeposit(rt, assertSelfServeDepositRequest(body, idempotencyKey), { customer_id: actor.id }, salesChannelIds)
}

type DepositOwner = { customer_id: string } | { email: string; session: string }

export async function issueSelfServeDeposit(rt: CustomizationRuntime,
  { product_id, idempotency_key, ...brief }: ReturnType<typeof assertSelfServeDepositRequest>,
  owner: DepositOwner, salesChannelIds: string[] | undefined) {
  const guest = 'email' in owner ? owner : undefined
  const guestRequest = guest && requestFingerprint({ product_id, email: guest.email, ...brief })

  // Scope issuance to the card primary key. The random bearer token is independent,
  // and payment_card.idempotency_key remains reserved for the later settlement.
  const cardId = 'customer_id' in owner
    ? 'cc_ss_' + requestFingerprint({ customer_id: owner.customer_id, product_id, idempotency_key })
    : guestDepositCardPrefix + requestFingerprint({ session: owner.session, idempotency_key })
  const policy = await rt.oceanPolicy?.()
  return rt.transaction(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [cardId])
    // Match the account module's email lock through resolution, quota check and commit.
    if (guest) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['d4u-account:email:' + guest.email])
    const [existing] = (await tx.query<PaymentCard>('SELECT * FROM d4u_custom_payment_card WHERE id=$1 FOR SHARE', [cardId])).rows
    let replay: SelfServeDepositResponse | undefined
    if (existing) {
      if (guest && (existing.status !== 'open' || existing.customer_email !== guest.email))
        conflict('Deposit checkout unavailable')
      replay = checkout(existing, product_id, true)
      const [order] = (await tx.query(`SELECT status, spec_json FROM d4u_custom_order
        WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL FOR SHARE`, [replay.draft_id, existing.customer_id])).rows
      if (!order || (existing.status !== 'paid' && order.status === 'cancelled')) conflict('Deposit checkout unavailable')
      if (guest && (order.status !== 'draft' || order.spec_json?.origin !== 'guest_self_serve' ||
          order.spec_json.guest_request !== guestRequest || order.spec_json.guest_card_id !== cardId))
        conflict('Deposit checkout unavailable')
      if (SELF_SERVE_DEPOSIT_BRIEF_FIELDS.some(field => order.spec_json?.[field] !== brief[field]))
        conflict('Idempotency key already used with a different customization brief')
    }

    async function resolveOwner() {
      if ('customer_id' in owner) return owner.customer_id
      // Replay must never create a customer, even if the original was deleted.
      if (existing) return existing.customer_id
      const [limit] = (await tx.query(`SELECT count(*) AS drafts FROM d4u_custom_order
        WHERE status='draft' AND deleted_at IS NULL AND source='storefront_self_serve'
          AND spec_json->>'origin'='guest_self_serve' AND customer_email=$1`, [owner.email])).rows
      if (Number(limit.drafts) >= 5) throw new AccountError(429, 'RATE_LIMITED', 3600)
      return (await rt.acl.resolveOrEnsureCustomer({ customer_email: owner.email })).id
    }

    async function verifiedCustomer(customer_id: string) {
      const [customer] = (await tx.query('SELECT email FROM customer WHERE id=$1 AND deleted_at IS NULL FOR SHARE', [customer_id])).rows
      if (!customer) throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
      if (typeof customer.email !== 'string' || !validInvoiceEmail(customer.email.trim()))
        throw new ContractValidationError('INVALID_CUSTOMER_EMAIL', 'Your account needs a valid email address')
      if ((existing && existing.customer_id !== customer_id) || (guest && customer.email.trim().toLowerCase() !== guest.email))
        conflict('Deposit checkout unavailable')
      return { customer_id, customer_email: guest?.email ?? customer.email }
    }
    // Members retain access to paid receipts even when the design is no longer offered.
    const member = 'customer_id' in owner ? await verifiedCustomer(owner.customer_id) : undefined
    if (member && existing?.status === 'paid') return replay!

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

    const customer = member ?? await verifiedCustomer(await resolveOwner())
    if (replay) return replay

    // Keep the design as a reference and use the same shippable generic
    // jewelry SKU as a staff Draft without a selected variant.
    const anchor = await rt.acl.resolvePhysicalAnchorSku({})
    const estimate = Math.max(deposit, spec.estimated_total_min_cents ?? spec.estimated_total_max_cents ?? deposit)
    const draft = assertCreateCustomOrderDraftRequest({
      origin_channel: 'storefront_self', ...customer,
      title: product.title, physical_anchor: anchor, currency_code: spec.currency_code,
      estimated_product_total_cents: estimate, intended_deposit_cents: deposit, shipping_fee_cents: 0,
      specs: { reference_product_id: product_id, metal_type: brief.metal_preference, ring_size_or_dimension: brief.size_note },
      note: brief.notes,
    })
    const order = await insertCustomDraft(tx, draft, { ...selfServeIssuer, reference: {
      ...(guest && { origin: 'guest_self_serve', guest_card_id: cardId, guest_request: guestRequest }),
      source: selfServeIssuer.audit.source, product_handle: product.handle, product_title: product.title,
      thumbnail: product.thumbnail, product_sku: product.sku, ...brief,
    } })
    return checkout(await issueDepositCard(tx, rt, policy, cardId, order, deposit), product_id, false)
  })
}
