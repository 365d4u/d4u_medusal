// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/// <reference lib="es2022.object" />
import { ContractErrorCode, ContractValidationError, assertNonEmptyString } from './errors'
import {
  DEFAULT_FIXED_DEPOSIT_CENTS,
  assertNonNegativeCents,
  type BasisPoints,
  type Cents,
} from './money'

/**
 * Configurable Milestone Threshold Policy Contract.
 * Permanently deprecates "per-stage payment attribution" in favor of:
 *   Order Cumulative Payment Pool  vs.  Fulfillment Stage Release Thresholds.
 */

export const FULFILLMENT_STAGE_NUMBERS = [1, 2, 3, 4] as const
export type FulfillmentStageNo = (typeof FULFILLMENT_STAGE_NUMBERS)[number]

export type FulfillmentStageCode =
  | 'CONCEPT_DESIGN'
  | 'DESIGN_3D'
  | 'PRODUCTION'
  | 'FINAL_SHIPMENT'

export interface FulfillmentStageMeta {
  stage_no: FulfillmentStageNo
  code: FulfillmentStageCode
  label: string
  label_en: string
  requires_previous_artifact_approval: boolean
}

export const FULFILLMENT_STAGES: Record<FulfillmentStageNo, FulfillmentStageMeta> = {
  1: {
    stage_no: 1,
    code: 'CONCEPT_DESIGN',
    label: '平面概念设计',
    label_en: 'Concept Design',
    requires_previous_artifact_approval: false,
  },
  2: {
    stage_no: 2,
    code: 'DESIGN_3D',
    label: '3D 设计',
    label_en: '3D Design',
    requires_previous_artifact_approval: true,
  },
  3: {
    stage_no: 3,
    code: 'PRODUCTION',
    label: '工厂生产与成品 QC',
    label_en: 'Production & QC',
    requires_previous_artifact_approval: true,
  },
  4: {
    stage_no: 4,
    code: 'FINAL_SHIPMENT',
    label: '成品发货交付',
    label_en: 'Final Shipment',
    requires_previous_artifact_approval: true,
  },
}

export const THRESHOLD_POLICY_MODES = [
  'deposit_plus_ratio',
  'cumulative_ratio',
  'custom',
] as const

export type ThresholdPolicyMode = (typeof THRESHOLD_POLICY_MODES)[number]

export interface StageThresholdOverrides {
  stage_1_cents?: Cents
  stage_2_cents?: Cents
  stage_3_cents?: Cents
  stage_4_cents?: Cents
}

export interface ThresholdPolicyTemplate {
  policy_id: string
  policy_version: string
  name: string
  mode: ThresholdPolicyMode
  /** Fixed deposit baseline in cents (default 10_000 = $100.00). */
  fixed_deposit_cents: Cents
  /** Stage 2 ratio in basis points on product_total_cents ONLY (2000 = 20%). */
  stage_2_ratio_bps: BasisPoints
  /** Stage 3 ratio in basis points on product_total_cents ONLY (5000 = 50%). */
  stage_3_ratio_bps: BasisPoints
  /** Stage 4 always targets 100% of (product_total_cents + shipping_fee_cents). */
  stage_4_requires_full_settlement: true
  /** Explicitly locks ratio calculation base to product total only (excluding shipping). */
  ratio_base: 'product_total_only'
  /** Stages eligible for regular supervisor override (default [1, 2, 3]). */
  allow_stage_override_for_stages: readonly FulfillmentStageNo[]
  /** Default true: Stage 4 requires 100% full settlement unless explicit superadmin privilege flag. */
  lock_final_shipment_full_payment: boolean
  /** Optional per-order manual overrides in integer cents. */
  custom_stage_thresholds_cents?: StageThresholdOverrides
}

/**
 * Built-in default template: Policy B (Deposit + Ratio on product_total_cents).
 * - Stage 1: min(product_total, fixed_deposit)
 * - Stage 2: min(product_total, fixed_deposit + round(product_total * 20%))
 * - Stage 3: min(product_total, fixed_deposit + round(product_total * 50%))
 * - Stage 4: product_total + shipping_fee (100% full settlement)
 */
export const POLICY_B_DEFAULT: ThresholdPolicyTemplate = Object.freeze<ThresholdPolicyTemplate>({
  policy_id: 'policy_b_default',
  policy_version: '1.0.0',
  name: '口径 B：定金叠加比例（默认）',
  mode: 'deposit_plus_ratio',
  fixed_deposit_cents: DEFAULT_FIXED_DEPOSIT_CENTS,
  stage_2_ratio_bps: 2_000,
  stage_3_ratio_bps: 5_000,
  stage_4_requires_full_settlement: true,
  ratio_base: 'product_total_only',
  allow_stage_override_for_stages: Object.freeze([1, 2, 3] as const),
  lock_final_shipment_full_payment: true,
})

/**
 * Built-in optional template: Policy A (Cumulative Ratio with fixed deposit floor).
 * - Stage 1: min(product_total, fixed_deposit)
 * - Stage 2: min(product_total, max(fixed_deposit, round(product_total * 20%)))
 * - Stage 3: min(product_total, max(stage2, round(product_total * 50%)))
 * - Stage 4: product_total + shipping_fee (100% full settlement)
 */
export const POLICY_A_CUMULATIVE: ThresholdPolicyTemplate = Object.freeze<ThresholdPolicyTemplate>({
  policy_id: 'policy_a_cumulative',
  policy_version: '1.0.0',
  name: '口径 A：累计占比（含首付保底）',
  mode: 'cumulative_ratio',
  fixed_deposit_cents: DEFAULT_FIXED_DEPOSIT_CENTS,
  stage_2_ratio_bps: 2_000,
  stage_3_ratio_bps: 5_000,
  stage_4_requires_full_settlement: true,
  ratio_base: 'product_total_only',
  allow_stage_override_for_stages: Object.freeze([1, 2, 3] as const),
  lock_final_shipment_full_payment: true,
})

export const BUILTIN_THRESHOLD_POLICIES = Object.freeze({
  policy_b_default: POLICY_B_DEFAULT,
  policy_a_cumulative: POLICY_A_CUMULATIVE,
} as const)

export type BuiltinThresholdPolicyId = keyof typeof BUILTIN_THRESHOLD_POLICIES

export interface ComputedStageThresholds {
  policy_id: string
  policy_version: string
  mode: ThresholdPolicyMode
  product_total_cents: Cents
  shipping_fee_cents: Cents
  grand_total_cents: Cents
  stages: Record<FulfillmentStageNo, Cents>
}

export function isFulfillmentStageNo(value: unknown): value is FulfillmentStageNo {
  return value === 1 || value === 2 || value === 3 || value === 4
}

export function assertStageThresholdOverrides(input: unknown): StageThresholdOverrides {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY, 'custom_stage_thresholds_cents must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const overrides: StageThresholdOverrides = {}
  for (const key of ['stage_1_cents', 'stage_2_cents', 'stage_3_cents', 'stage_4_cents'] as const) {
    if (raw[key] !== undefined) {
      overrides[key] = assertNonNegativeCents(raw[key], `custom_stage_thresholds_cents.${key}`)
    }
  }
  return overrides
}

export function assertThresholdPolicyTemplate(input: unknown): ThresholdPolicyTemplate {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy must be an object'
    )
  }

  const raw = input as Record<string, unknown>
  const policy_id = assertNonEmptyString(
    raw.policy_id,
    'policy_id',
    ContractErrorCode.INVALID_THRESHOLD_POLICY
  )
  if (Object.hasOwn(BUILTIN_THRESHOLD_POLICIES, policy_id)) {
    const builtin = BUILTIN_THRESHOLD_POLICIES[policy_id as BuiltinThresholdPolicyId]
    const fields = Object.keys(builtin) as (keyof ThresholdPolicyTemplate)[]
    const stages = raw.allow_stage_override_for_stages
    const matches = fields.every(key => key === 'allow_stage_override_for_stages'
      ? Array.isArray(stages) && stages.length === builtin[key].length && builtin[key].every((stage, i) => stage === stages[i])
      : raw[key] === builtin[key])
    if (!matches || Object.keys(raw).length !== fields.length) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_THRESHOLD_POLICY, `Reserved policy_id '${policy_id}' must match its built-in template`
      )
    }
    return builtin
  }

  const policy_version = assertNonEmptyString(
    raw.policy_version,
    'policy_version',
    ContractErrorCode.INVALID_THRESHOLD_POLICY
  )
  const name = assertNonEmptyString(
    raw.name,
    'name',
    ContractErrorCode.INVALID_THRESHOLD_POLICY
  )

  if (
    raw.mode !== 'deposit_plus_ratio' &&
    raw.mode !== 'cumulative_ratio' &&
    raw.mode !== 'custom'
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      `threshold_policy.mode must be one of ${THRESHOLD_POLICY_MODES.join(', ')}`,
      { received: raw.mode }
    )
  }

  const fixed_deposit_cents = assertNonNegativeCents(
    raw.fixed_deposit_cents,
    'threshold_policy.fixed_deposit_cents'
  )

  if (
    typeof raw.stage_2_ratio_bps !== 'number' ||
    !Number.isSafeInteger(raw.stage_2_ratio_bps) ||
    raw.stage_2_ratio_bps < 0 ||
    raw.stage_2_ratio_bps > 10_000
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy.stage_2_ratio_bps must be an integer between 0 and 10000',
      { received: raw.stage_2_ratio_bps }
    )
  }

  if (
    typeof raw.stage_3_ratio_bps !== 'number' ||
    !Number.isSafeInteger(raw.stage_3_ratio_bps) ||
    raw.stage_3_ratio_bps < 0 ||
    raw.stage_3_ratio_bps > 10_000
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy.stage_3_ratio_bps must be an integer between 0 and 10000',
      { received: raw.stage_3_ratio_bps }
    )
  }

  if (raw.stage_3_ratio_bps < raw.stage_2_ratio_bps) {
    throw new ContractValidationError(
      ContractErrorCode.THRESHOLD_NON_MONOTONIC,
      'threshold_policy.stage_3_ratio_bps cannot be lower than stage_2_ratio_bps',
      {
        stage_2_ratio_bps: raw.stage_2_ratio_bps,
        stage_3_ratio_bps: raw.stage_3_ratio_bps,
      }
    )
  }

  if (raw.stage_4_requires_full_settlement !== true) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy.stage_4_requires_full_settlement must be true'
    )
  }

  if (raw.ratio_base !== 'product_total_only') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy.ratio_base must be "product_total_only"'
    )
  }

  if (!Array.isArray(raw.allow_stage_override_for_stages)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy.allow_stage_override_for_stages must be an array of stage numbers'
    )
  }
  const allowStages: FulfillmentStageNo[] = []
  for (const stage of raw.allow_stage_override_for_stages) {
    if (!isFulfillmentStageNo(stage)) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_THRESHOLD_POLICY,
        'allow_stage_override_for_stages contains invalid stage number',
        { received: stage }
      )
    }
    allowStages.push(stage)
  }

  if (typeof raw.lock_final_shipment_full_payment !== 'boolean') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'threshold_policy.lock_final_shipment_full_payment must be a boolean'
    )
  }

  const customOverrides = raw.custom_stage_thresholds_cents === undefined
    ? undefined
    : assertStageThresholdOverrides(raw.custom_stage_thresholds_cents)

  if (raw.mode === 'custom') {
    if (
      !customOverrides ||
      customOverrides.stage_1_cents === undefined ||
      customOverrides.stage_2_cents === undefined ||
      customOverrides.stage_3_cents === undefined
    ) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_THRESHOLD_POLICY,
        'custom threshold policy requires stage_1_cents, stage_2_cents, and stage_3_cents in custom_stage_thresholds_cents'
      )
    }
  }

  return {
    policy_id,
    policy_version,
    name,
    mode: raw.mode,
    fixed_deposit_cents,
    stage_2_ratio_bps: raw.stage_2_ratio_bps,
    stage_3_ratio_bps: raw.stage_3_ratio_bps,
    stage_4_requires_full_settlement: true,
    ratio_base: 'product_total_only',
    allow_stage_override_for_stages: allowStages,
    lock_final_shipment_full_payment: raw.lock_final_shipment_full_payment,
    ...(customOverrides ? { custom_stage_thresholds_cents: customOverrides } : {}),
  }
}
