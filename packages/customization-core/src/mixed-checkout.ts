import {
  assertMixedCheckoutPreviewRequest,
  assertMixedCheckoutSplitRequest,
  formatCentsUsd,
  requiresOceanLimitWaiver,
  type Cents,
  type MixedCheckoutItemInput,
  type MixedCheckoutPreviewRequest,
  type MixedCheckoutPreviewResponse,
  type MixedCheckoutSemiCustomGroupPreview,
  type MixedCheckoutSplitRequest,
  type MixedCheckoutSplitResponse,
  type MixedCheckoutStandardGroupPreview,
} from '../../contracts/src/index'

/**
 * Evaluates a standard + semi-custom mixed checkout cart.
 *
 * Core Rules:
 * 1. Separates physical standard items (`standard_group`) from semi-custom pieces (`semi_custom_groups[]`).
 * 2. Under Plan B (1 piece = 1 independent custom order), each semi-custom piece produces its own group.
 * 3. The $300 (30,000 cents) international free-shipping threshold counts ONLY `standard_group.subtotal_cents`,
 *    strictly EXCLUDING all custom / semi-custom deposit or custom-order items.
 * 4. Evaluates Oceanpayment >= $1,000 limit on `combined_payable_now_cents`.
 */
export function evaluateMixedCheckoutPreview(
  request: MixedCheckoutPreviewRequest
): MixedCheckoutPreviewResponse {
  const validated = assertMixedCheckoutPreviewRequest(request)

  const standardItems: MixedCheckoutItemInput[] = []
  const semiCustomGroups: MixedCheckoutSemiCustomGroupPreview[] = []
  let standardSubtotalCents: Cents = 0
  let excludedFromFreeShippingCents: Cents = 0
  let semiCustomPayableNowTotalCents: Cents = 0

  for (const item of validated.items) {
    if (item.kind === 'standard') {
      standardItems.push(item)
      standardSubtotalCents += item.unit_price_cents * item.quantity
    } else {
      // Semi-custom deposit or semi-custom full: excluded from standard free-shipping threshold
      const estimatedFullPerPiece =
        item.estimated_full_product_price_cents ?? item.unit_price_cents
      for (let pieceIdx = 0; pieceIdx < item.quantity; pieceIdx++) {
        const groupKey =
          item.quantity === 1 ? item.line_id : `${item.line_id}#${pieceIdx + 1}`
        semiCustomGroups.push({
          group_key: groupKey,
          line_id: item.line_id,
          title: item.title,
          kind: item.kind,
          payable_now_cents: item.unit_price_cents,
          estimated_product_total_cents: estimatedFullPerPiece,
          counts_toward_free_shipping: false,
          physical_anchor: item.physical_anchor,
        })
        excludedFromFreeShippingCents += item.unit_price_cents
        semiCustomPayableNowTotalCents += item.unit_price_cents
      }
    }
  }

  let standardGroup: MixedCheckoutStandardGroupPreview | null = null
  if (standardItems.length > 0) {
    const qualifiesForFreeShipping =
      standardSubtotalCents >= validated.free_shipping_threshold_cents
    const amountToFreeShipping = qualifiesForFreeShipping
      ? 0
      : validated.free_shipping_threshold_cents - standardSubtotalCents
    const shippingFeeCents = qualifiesForFreeShipping
      ? 0
      : validated.standard_shipping_fee_cents

    standardGroup = {
      items: standardItems,
      subtotal_cents: standardSubtotalCents,
      qualifies_for_free_shipping: qualifiesForFreeShipping,
      free_shipping_threshold_cents: validated.free_shipping_threshold_cents,
      amount_to_free_shipping_cents: amountToFreeShipping,
      shipping_fee_cents: shippingFeeCents,
      total_cents: standardSubtotalCents + shippingFeeCents,
    }
  }

  const combinedPayableNowCents: Cents =
    (standardGroup ? standardGroup.total_cents : 0) + semiCustomPayableNowTotalCents

  const requiresWaiver = requiresOceanLimitWaiver(
    combinedPayableNowCents,
    validated.ocean_limit_cents
  )

  return {
    currency_code: validated.currency_code,
    is_mixed_cart: standardGroup !== null && semiCustomGroups.length > 0,
    standard_group: standardGroup,
    semi_custom_groups: semiCustomGroups,
    excluded_from_free_shipping_cents: excludedFromFreeShippingCents,
    combined_payable_now_cents: combinedPayableNowCents,
    requires_ocean_limit_waiver: requiresWaiver,
    ocean_limit_cents: validated.ocean_limit_cents,
    ...(requiresWaiver
      ? {
          ocean_limit_notice: `本次结账应付总额 ${formatCentsUsd(combinedPayableNowCents)} 达到或超过 ${formatCentsUsd(validated.ocean_limit_cents)}，Oceanpayment 信用卡/Apple Pay 将触发限额控制，建议使用 PayPal 或申请单单豁免`,
        }
      : {}),
  }
}

/**
 * Produces the deterministic order-splitting plan for a mixed checkout submission:
 * - At most 1 standard order for all standard physical items (with isolated free-shipping math).
 * - 1 independent custom order per semi-custom piece (Plan B).
 */
export function buildMixedCheckoutSplitPlan(
  request: MixedCheckoutSplitRequest,
  options?: { batch_payment_id?: string }
): MixedCheckoutSplitResponse {
  const validated = assertMixedCheckoutSplitRequest(request)
  const preview = evaluateMixedCheckoutPreview(validated.preview_request)
  const batchPaymentId =
    options?.batch_payment_id ?? `batch_${validated.checkout_session_id}`

  return {
    checkout_session_id: validated.checkout_session_id,
    batch_payment_id: batchPaymentId,
    currency_code: preview.currency_code,
    standard_order_plan: preview.standard_group
      ? {
          line_ids: preview.standard_group.items.map((i) => i.line_id),
          subtotal_cents: preview.standard_group.subtotal_cents,
          shipping_fee_cents: preview.standard_group.shipping_fee_cents,
          total_cents: preview.standard_group.total_cents,
        }
      : null,
    custom_order_plans: preview.semi_custom_groups.map((group) => ({
      group_key: group.group_key,
      line_id: group.line_id,
      title: group.title,
      kind: group.kind,
      payable_now_cents: group.payable_now_cents,
      estimated_product_total_cents: group.estimated_product_total_cents,
      physical_anchor: group.physical_anchor,
      tranche_idempotency_key: `${validated.idempotency_key}:${group.group_key}`,
    })),
    combined_payable_now_cents: preview.combined_payable_now_cents,
    requires_ocean_limit_waiver: preview.requires_ocean_limit_waiver,
    ...(preview.ocean_limit_notice
      ? { ocean_limit_notice: preview.ocean_limit_notice }
      : {}),
  }
}
