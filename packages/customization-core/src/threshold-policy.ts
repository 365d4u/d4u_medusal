import {
  BUILTIN_THRESHOLD_POLICIES,
  ContractErrorCode,
  ContractValidationError,
  POLICY_B_DEFAULT,
  assertNonNegativeCents,
  assertThresholdPolicyTemplate,
  roundRatioCents,
  type BuiltinThresholdPolicyId,
  type Cents,
  type ComputedStageThresholds,
  type ThresholdPolicyTemplate,
} from '../../contracts/src/index'

/**
 * Resolves a built-in policy ID or custom ThresholdPolicyTemplate to a validated template.
 */
export function resolveThresholdPolicy(
  policyOrId?: ThresholdPolicyTemplate | BuiltinThresholdPolicyId
): ThresholdPolicyTemplate {
  if (policyOrId === undefined) {
    return POLICY_B_DEFAULT
  }
  if (typeof policyOrId === 'string') {
    const builtin = BUILTIN_THRESHOLD_POLICIES[policyOrId]
    if (!builtin) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_THRESHOLD_POLICY,
        `Unknown built-in threshold policy id: ${policyOrId}`,
        { policy_id: policyOrId }
      )
    }
    return builtin
  }
  return assertThresholdPolicyTemplate(policyOrId)
}

/**
 * Pure integer-cent stage threshold calculator.
 *
 * Rules:
 * - Percentage ratios are ALWAYS computed strictly on `productTotalCents` (excluding shipping).
 * - Policy B (`deposit_plus_ratio`, default):
 *     Stage 1: min(product_total, fixed_deposit)
 *     Stage 2: min(product_total, fixed_deposit + round(product_total * stage_2_ratio_bps / 10000))
 *     Stage 3: min(product_total, fixed_deposit + round(product_total * stage_3_ratio_bps / 10000))
 *     Stage 4: product_total + shipping_fee (100% full settlement)
 * - Policy A (`cumulative_ratio`):
 *     Stage 1: min(product_total, fixed_deposit)
 *     Stage 2: min(product_total, max(fixed_deposit, round(product_total * stage_2_ratio_bps / 10000)))
 *     Stage 3: min(product_total, max(stage_2, round(product_total * stage_3_ratio_bps / 10000)))
 *     Stage 4: product_total + shipping_fee (100% full settlement)
 * - Custom overrides (`custom_stage_thresholds_cents`):
 *     Applies per-order manual overrides while enforcing monotonicity and grand-total ceiling.
 */
export function computeStageThresholds(
  productTotalCents: Cents,
  shippingFeeCents: Cents = 0,
  policyOrId?: ThresholdPolicyTemplate | BuiltinThresholdPolicyId
): ComputedStageThresholds {
  const productTotal = assertNonNegativeCents(productTotalCents, 'productTotalCents')
  const shippingFee = assertNonNegativeCents(shippingFeeCents, 'shippingFeeCents')
  const grandTotal = productTotal + shippingFee
  const policy = resolveThresholdPolicy(policyOrId)

  let s1: Cents
  let s2: Cents
  let s3: Cents
  let s4: Cents = grandTotal

  if (policy.mode === 'deposit_plus_ratio') {
    const ratio2 = roundRatioCents(productTotal, policy.stage_2_ratio_bps)
    const ratio3 = roundRatioCents(productTotal, policy.stage_3_ratio_bps)
    s1 = Math.min(productTotal, policy.fixed_deposit_cents)
    s2 = Math.min(productTotal, policy.fixed_deposit_cents + ratio2)
    s3 = Math.min(productTotal, policy.fixed_deposit_cents + ratio3)
  } else if (policy.mode === 'cumulative_ratio') {
    const ratio2 = roundRatioCents(productTotal, policy.stage_2_ratio_bps)
    const ratio3 = roundRatioCents(productTotal, policy.stage_3_ratio_bps)
    s1 = Math.min(productTotal, policy.fixed_deposit_cents)
    s2 = Math.min(productTotal, Math.max(s1, ratio2))
    s3 = Math.min(productTotal, Math.max(s2, ratio3))
  } else {
    // mode === 'custom' (validated by assertThresholdPolicyTemplate to contain stages 1..3)
    const overrides = policy.custom_stage_thresholds_cents!
    s1 = overrides.stage_1_cents!
    s2 = overrides.stage_2_cents!
    s3 = overrides.stage_3_cents!
  }

  // Apply per-order custom_stage_thresholds_cents overrides if provided on any policy mode
  const overrides = policy.custom_stage_thresholds_cents
  if (overrides) {
    if (overrides.stage_1_cents !== undefined) s1 = overrides.stage_1_cents
    if (overrides.stage_2_cents !== undefined) s2 = overrides.stage_2_cents
    if (overrides.stage_3_cents !== undefined) s3 = overrides.stage_3_cents
    if (overrides.stage_4_cents !== undefined) {
      if (overrides.stage_4_cents > grandTotal) {
        throw new ContractValidationError(
          ContractErrorCode.THRESHOLD_EXCEEDS_GRAND_TOTAL,
          'stage_4_cents override cannot exceed grand_total_cents',
          { stage_4_cents: overrides.stage_4_cents, grand_total_cents: grandTotal }
        )
      }
      if (policy.stage_4_requires_full_settlement && overrides.stage_4_cents !== grandTotal) {
        throw new ContractValidationError(
          ContractErrorCode.INVALID_THRESHOLD_POLICY,
          'stage_4_cents must equal 100% of grand_total_cents (product_total + shipping_fee)',
          { stage_4_cents: overrides.stage_4_cents, grand_total_cents: grandTotal }
        )
      }
      s4 = overrides.stage_4_cents
    }
  }

  // Validate ceiling: no threshold may exceed grandTotal
  const stagesArray: Cents[] = [s1, s2, s3, s4]
  for (let i = 0; i < stagesArray.length; i++) {
    if (stagesArray[i] > grandTotal) {
      throw new ContractValidationError(
        ContractErrorCode.THRESHOLD_EXCEEDS_GRAND_TOTAL,
        `Stage ${i + 1} threshold (${stagesArray[i]}) exceeds grand_total_cents (${grandTotal})`,
        { stage_no: i + 1, threshold_cents: stagesArray[i], grand_total_cents: grandTotal }
      )
    }
  }

  // Validate non-decreasing monotonicity: 0 <= s1 <= s2 <= s3 <= s4
  if (s1 > s2 || s2 > s3 || s3 > s4) {
    throw new ContractValidationError(
      ContractErrorCode.THRESHOLD_NON_MONOTONIC,
      `Stage thresholds must be monotonically non-decreasing: [${s1}, ${s2}, ${s3}, ${s4}]`,
      { stages: { 1: s1, 2: s2, 3: s3, 4: s4 } }
    )
  }

  return {
    policy_id: policy.policy_id,
    policy_version: policy.policy_version,
    mode: policy.mode,
    product_total_cents: productTotal,
    shipping_fee_cents: shippingFee,
    grand_total_cents: grandTotal,
    stages: {
      1: s1,
      2: s2,
      3: s3,
      4: s4,
    },
  }
}
