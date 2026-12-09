// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractErrorCode, ContractValidationError, isNonEmptyString } from './errors'

/**
 * iOS App Store Guideline 3.1.3(e) Compliance Defense:
 * Every billable order / payment tranche MUST anchor to a real shippable physical jewelry SKU.
 * Pure digital design services or bare invoices without a physical SKU are strictly rejected.
 */

export const DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU = 'CUSTOM-JEWELRY-GENERIC' as const

export const PRODUCT_CLASSIFICATIONS = [
  'physical_custom_jewelry',
  'physical_standard_jewelry',
] as const

export type ProductClassification = (typeof PRODUCT_CLASSIFICATIONS)[number]

export interface PhysicalJewelryAnchor {
  physical_product_id: string
  physical_variant_id: string
  physical_sku: string
  requires_shipping: true
  product_classification: ProductClassification
  is_billable_digital_good: false
  /** True when the order currently uses the default generic custom jewelry placeholder SKU. */
  is_generic_fallback?: boolean
}

export interface GenericCustomJewelryConvention {
  default_sku: typeof DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU
  requires_shipping: true
  product_classification: 'physical_custom_jewelry'
  is_billable_digital_good: false
  description: string
}

export const DEFAULT_GENERIC_CUSTOM_JEWELRY_CONVENTION: GenericCustomJewelryConvention = {
  default_sku: DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
  requires_shipping: true,
  product_classification: 'physical_custom_jewelry',
  is_billable_digital_good: false,
  description:
    'Default physical shippable custom jewelry SKU automatically attached when a custom draft is created without a specific base reference SKU yet.',
}

export function createDefaultGenericJewelryAnchor(ids: {
  physical_product_id: string
  physical_variant_id: string
  physical_sku?: string
}): PhysicalJewelryAnchor {
  return assertPhysicalJewelryAnchor({
    physical_product_id: ids.physical_product_id,
    physical_variant_id: ids.physical_variant_id,
    physical_sku: ids.physical_sku ?? DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
    requires_shipping: true,
    product_classification: 'physical_custom_jewelry',
    is_billable_digital_good: false,
    is_generic_fallback: true,
  })
}

export function validatePhysicalJewelryAnchor(
  input: unknown,
  context = 'physical_anchor'
): { ok: true; value: PhysicalJewelryAnchor } | { ok: false; error: ContractValidationError } {
  try {
    const value = assertPhysicalJewelryAnchor(input, context)
    return { ok: true, value }
  } catch (err) {
    if (err instanceof ContractValidationError) {
      return { ok: false, error: err }
    }
    throw err
  }
}

/**
 * Hard compliance assertion blocking any bare invoice without a physical SKU or any digital good.
 */
export function assertPhysicalJewelryAnchor(
  input: unknown,
  context = 'physical_anchor'
): PhysicalJewelryAnchor {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED,
      `${context}: physical jewelry anchor object is required (App Store Guideline 3.1.3(e))`,
      { context }
    )
  }

  const candidate = input as Record<string, unknown>

  if (!isNonEmptyString(candidate.physical_product_id)) {
    throw new ContractValidationError(
      ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED,
      `${context}.physical_product_id must be a non-empty string`,
      { context, field: 'physical_product_id' }
    )
  }

  if (!isNonEmptyString(candidate.physical_variant_id)) {
    throw new ContractValidationError(
      ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED,
      `${context}.physical_variant_id must be a non-empty string`,
      { context, field: 'physical_variant_id' }
    )
  }

  if (!isNonEmptyString(candidate.physical_sku)) {
    throw new ContractValidationError(
      ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED,
      `${context}.physical_sku must be a non-empty string`,
      { context, field: 'physical_sku' }
    )
  }

  if (candidate.requires_shipping !== true) {
    throw new ContractValidationError(
      ContractErrorCode.PHYSICAL_ANCHOR_SHIPPING_REQUIRED,
      `${context}.requires_shipping must be strictly true for physical jewelry orders`,
      { context, field: 'requires_shipping', received: candidate.requires_shipping }
    )
  }

  if (candidate.is_billable_digital_good !== false) {
    throw new ContractValidationError(
      ContractErrorCode.DIGITAL_GOOD_FORBIDDEN,
      `${context}.is_billable_digital_good must be strictly false; billable digital goods are forbidden`,
      { context, field: 'is_billable_digital_good', received: candidate.is_billable_digital_good }
    )
  }

  if (
    candidate.product_classification !== 'physical_custom_jewelry' &&
    candidate.product_classification !== 'physical_standard_jewelry'
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_PRODUCT_CLASSIFICATION,
      `${context}.product_classification must be 'physical_custom_jewelry' or 'physical_standard_jewelry'`,
      {
        context,
        field: 'product_classification',
        received: candidate.product_classification,
      }
    )
  }

  if (candidate.is_generic_fallback !== undefined && typeof candidate.is_generic_fallback !== 'boolean') {
    throw new ContractValidationError(
      ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED,
      'is_generic_fallback must be a boolean'
    )
  }

  return {
    physical_product_id: candidate.physical_product_id.trim(),
    physical_variant_id: candidate.physical_variant_id.trim(),
    physical_sku: candidate.physical_sku.trim(),
    requires_shipping: true,
    product_classification: candidate.product_classification,
    is_billable_digital_good: false,
    ...(candidate.is_generic_fallback !== undefined
      ? { is_generic_fallback: candidate.is_generic_fallback as boolean }
      : {}),
  }
}
