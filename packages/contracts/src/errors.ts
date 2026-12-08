/**
 * Canonical error codes shared across Storefront, App, CRM, Admin, and Backend.
 * Pure TypeScript (zero framework dependencies).
 */
export const ContractErrorCode = {
  // iOS 3.1.3(e) Physical Jewelry Compliance
  PHYSICAL_ANCHOR_REQUIRED: 'PHYSICAL_ANCHOR_REQUIRED',
  PHYSICAL_ANCHOR_SHIPPING_REQUIRED: 'PHYSICAL_ANCHOR_SHIPPING_REQUIRED',
  DIGITAL_GOOD_FORBIDDEN: 'DIGITAL_GOOD_FORBIDDEN',
  INVALID_PRODUCT_CLASSIFICATION: 'INVALID_PRODUCT_CLASSIFICATION',

  // Money & Threshold Policy
  INVALID_AMOUNT_CENTS: 'INVALID_AMOUNT_CENTS',
  INVALID_CURRENCY_CODE: 'INVALID_CURRENCY_CODE',
  INVALID_THRESHOLD_POLICY: 'INVALID_THRESHOLD_POLICY',
  THRESHOLD_NON_MONOTONIC: 'THRESHOLD_NON_MONOTONIC',
  THRESHOLD_EXCEEDS_GRAND_TOTAL: 'THRESHOLD_EXCEEDS_GRAND_TOTAL',

  // Custom Order Lifecycle & Operations
  INVALID_ORDER_STATUS: 'INVALID_ORDER_STATUS',
  INVALID_ORDER_TRANSITION: 'INVALID_ORDER_TRANSITION',
  INVALID_DRAFT_REQUEST: 'INVALID_DRAFT_REQUEST',
  INVALID_SPECS_REQUEST: 'INVALID_SPECS_REQUEST',
  INVALID_QUOTE_REVISION: 'INVALID_QUOTE_REVISION',
  INVALID_ARTIFACT_REQUEST: 'INVALID_ARTIFACT_REQUEST',
  STAFF_PROXY_AUDIT_REQUIRED: 'STAFF_PROXY_AUDIT_REQUIRED',
  STAGE_GATE_NOT_MET: 'STAGE_GATE_NOT_MET',
  PREVIOUS_STAGE_NOT_APPROVED: 'PREVIOUS_STAGE_NOT_APPROVED',
  OVERRIDE_AUDIT_REQUIRED: 'OVERRIDE_AUDIT_REQUIRED',
  FINAL_SHIPMENT_OVERRIDE_LOCKED: 'FINAL_SHIPMENT_OVERRIDE_LOCKED',
  INVALID_PAYMENT_TRANCHE: 'INVALID_PAYMENT_TRANCHE',
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  INVALID_CANCELLATION_REQUEST: 'INVALID_CANCELLATION_REQUEST',
  INVALID_REFUND_AMOUNT: 'INVALID_REFUND_AMOUNT',

  // Combined Payment Card (Plan B)
  COMBINED_PAYMENT_CONFLICT: 'COMBINED_PAYMENT_CONFLICT',
  COMBINED_CARD_EMPTY: 'COMBINED_CARD_EMPTY',
  COMBINED_CARD_ITEM_INVALID: 'COMBINED_CARD_ITEM_INVALID',
  COMBINED_CARD_EXPIRED: 'COMBINED_CARD_EXPIRED',

  // Mixed Checkout
  MIXED_CHECKOUT_EMPTY: 'MIXED_CHECKOUT_EMPTY',
  MIXED_CHECKOUT_ITEM_INVALID: 'MIXED_CHECKOUT_ITEM_INVALID',

  // Downstream Events
  INVALID_EVENT_PAYLOAD: 'INVALID_EVENT_PAYLOAD',
} as const

export type ContractErrorCode =
  (typeof ContractErrorCode)[keyof typeof ContractErrorCode]

export const CONTRACT_ERROR_HTTP_STATUS: Record<ContractErrorCode, number> = {
  PHYSICAL_ANCHOR_REQUIRED: 422,
  PHYSICAL_ANCHOR_SHIPPING_REQUIRED: 422,
  DIGITAL_GOOD_FORBIDDEN: 422,
  INVALID_PRODUCT_CLASSIFICATION: 422,

  INVALID_AMOUNT_CENTS: 400,
  INVALID_CURRENCY_CODE: 400,
  INVALID_THRESHOLD_POLICY: 400,
  THRESHOLD_NON_MONOTONIC: 400,
  THRESHOLD_EXCEEDS_GRAND_TOTAL: 400,

  INVALID_ORDER_STATUS: 400,
  INVALID_ORDER_TRANSITION: 409,
  INVALID_DRAFT_REQUEST: 400,
  INVALID_SPECS_REQUEST: 400,
  INVALID_QUOTE_REVISION: 400,
  INVALID_ARTIFACT_REQUEST: 400,
  STAFF_PROXY_AUDIT_REQUIRED: 422,
  STAGE_GATE_NOT_MET: 409,
  PREVIOUS_STAGE_NOT_APPROVED: 409,
  OVERRIDE_AUDIT_REQUIRED: 422,
  FINAL_SHIPMENT_OVERRIDE_LOCKED: 403,
  INVALID_PAYMENT_TRANCHE: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  INVALID_CANCELLATION_REQUEST: 400,
  INVALID_REFUND_AMOUNT: 400,

  COMBINED_PAYMENT_CONFLICT: 409,
  COMBINED_CARD_EMPTY: 400,
  COMBINED_CARD_ITEM_INVALID: 400,
  COMBINED_CARD_EXPIRED: 410,

  MIXED_CHECKOUT_EMPTY: 400,
  MIXED_CHECKOUT_ITEM_INVALID: 400,

  INVALID_EVENT_PAYLOAD: 400,
}

export class ContractValidationError extends Error {
  public readonly code: ContractErrorCode
  public readonly httpStatus: number
  public readonly details?: Record<string, unknown>

  constructor(
    code: ContractErrorCode,
    message: string,
    details?: Record<string, unknown>,
    httpStatus?: number
  ) {
    super(message)
    this.name = 'ContractValidationError'
    this.code = code
    this.httpStatus = httpStatus ?? CONTRACT_ERROR_HTTP_STATUS[code]
    this.details = details
  }

  public toJSON(): {
    code: ContractErrorCode
    http_status: number
    message: string
    details?: Record<string, unknown>
  } {
    return {
      code: this.code,
      http_status: this.httpStatus,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    }
  }
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function assertNonEmptyString(
  value: unknown,
  fieldName: string,
  errorCode: ContractErrorCode = ContractErrorCode.INVALID_DRAFT_REQUEST
): string {
  if (!isNonEmptyString(value)) {
    throw new ContractValidationError(
      errorCode,
      `${fieldName} must be a non-empty string`,
      { field: fieldName }
    )
  }
  return value.trim()
}
