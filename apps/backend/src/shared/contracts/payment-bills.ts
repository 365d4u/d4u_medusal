// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
// Staff read model. All monetary values are integer cents. Timestamps are ISO 8601.
export const PAYMENT_BILL_SOURCES = ['medusa_invoice', 'woo_legacy', 'self_serve_deposit', 'standard_checkout'] as const
export const PAYMENT_BILL_ORIGINS = ['manual', 'crm', 'woo_migrated', 'woo_legacy', 'woo_mobile', 'self_serve_deposit', 'standard_checkout'] as const
export const PAYMENT_BILL_STATUSES = [
  'paid', 'approved', 'unpaid', 'partially_refunded', 'refunded', 'failed', 'on_hold', 'canceled', 'pending_review',
] as const
export const PAYMENT_BILL_SORTS = ['paid_desc', 'created_desc', 'amount_desc', 'number_desc'] as const
export const PAYMENT_BILL_DATES = ['all', 'today_shanghai', 'last_7d', 'custom'] as const
export const PAYMENT_BILL_PDF_LIMIT = 20
export type PaymentBillSource = typeof PAYMENT_BILL_SOURCES[number]
export type PaymentBillOrigin = typeof PAYMENT_BILL_ORIGINS[number]
export type PaymentBillStatus = typeof PAYMENT_BILL_STATUSES[number]
export type PaymentBillRiskStatus = 'clear' | 'review'
export type PaymentBillTimeBasis = 'capture_settled_at' | 'payment_captured_at' | 'receipt_received_at' |
  'legacy_payment_date' | 'missing_review' | 'unpaid'

export interface PaymentBillsQuery {
  q?: string
  status?: PaymentBillStatus
  risk?: PaymentBillRiskStatus
  source?: PaymentBillSource | 'woo_receipt'
  origin?: PaymentBillOrigin
  gateway?: string
  date_preset?: typeof PAYMENT_BILL_DATES[number]
  paid_from?: string
  paid_to?: string
  sort?: typeof PAYMENT_BILL_SORTS[number]
  limit?: number
  offset?: number
}

export interface PaymentBillCapabilities {
  can_copy_payment_url: boolean
  can_edit_contact: boolean
  can_resend: boolean
  can_void: boolean
  can_manage_payment_limit: boolean
  can_export_pdf: boolean
}

export interface PaymentBillRef {
  source: PaymentBillSource
  /** Opaque URL segment. Always use the ref returned by the list. */
  ref: string
}

/** Reference design and the customer's request. No physical fulfillment SKU or checkout token. */
export interface SelfServeDepositFields {
  custom_order_id: string
  custom_order_no: string
  reference_product_id: string | null
  reference_product_title: string
  reference_product_sku: string | null
  reference_product_handle: string | null
  reference_product_thumbnail_url: string | null
  customer_email: string
  customer_phone: string | null
  customization_notes: string | null
  preferred_contact: string | null
  metal_preference: string | null
  size_note: string | null
  payment_method_label: string
}

export const SELF_SERVE_PDF_ERROR = 'PDF_NOT_AVAILABLE_FOR_SELF_SERVE_DEPOSIT'

/** POST /admin/invoices. Prices here are in USD major units. */
export interface AdminInvoiceCreateRequest {
  items: {title:string, quantity:number, unit_price:string|number, thumbnail?:string}[]
  email?: string
  note?: string
  currency_code?: 'usd'
  /** Internal order id. Missing, null or blank leaves the payment unallocated. */
  target_order_id?: string | null
}

/** Shared fields of POST /admin/invoices and GET /admin/invoices/:number. */
export interface AdminInvoiceResponse {
  invoice: {
    id: string
    display_id: number | string
    target_order_id: string | null
    payment_url: string
  }
}

export interface PaymentBillListItem extends PaymentBillRef {
  customer_no?: string | null
  target_order_id?: string | null
  payment_links?: import("./order-master").OrderPaymentLink[]
  claimable_cents?: string
  pdf_available: boolean
  self_serve_deposit: SelfServeDepositFields | null
  bill_key: string
  origin: PaymentBillOrigin
  display_number: string
  title: string
  currency_code: string
  gross_cents: number
  captured_cents: number
  refunded_cents: number
  net_cents: number
  payment_status: PaymentBillStatus
  risk_status: PaymentBillRiskStatus
  risk_reasons: string[]
  gateway: string | null
  gateway_order_no?: string | null
  intent_no?: string | null
  transaction_id: string | null
  paypal_order_id: string | null
  recipient_email: string | null
  payer_email: string | null
  customer_name: string | null
  created_at: string | null
  paid_at: string | null
  time_basis: PaymentBillTimeBasis
  created_by: string | null
  medusa_order_id: string | null
  woo_order_number: string | null
  capabilities: PaymentBillCapabilities
}

export interface PaymentBillSummary {
  shanghai_date: string
  today_paid_count: number
  today_paid_gross_cents: number
  today_by_source: Record<PaymentBillSource, { count: number; gross_cents: number }>
  filtered_count: number
  filtered_paid_count: number
  filtered_paid_gross_cents: number
  filtered_refunded_cents: number
  filtered_review_count: number
}

export interface PaymentBillsListResponse {
  items: PaymentBillListItem[]
  total: number
  limit: number
  offset: number
  visible_sources: PaymentBillSource[]
  summary: PaymentBillSummary
}

export interface PaymentBillAddress {
  first_name?: string
  last_name?: string
  company?: string
  address_1?: string
  address_2?: string
  city?: string
  province?: string
  postal_code?: string
  country_code?: string
  phone?: string
  email?: string
}

export interface PaymentBillOceanReceipt {
  payment_id: string | null
  order_number: string | null
  order_currency: string | null
  order_amount: string | null
  payment_status: string | null
  payment_authType: string | null
  details: string | null
  risk: string | null
  card_last_four: string | null
}

export interface PaymentBillAttempt {
  id: string
  provider_id: string
  payment_session_id: string | null
  amount_cents: number
  currency_code: string
  status: string | null
  created_at: string | null
  authorized_at: string | null
  captured_at: string | null
  canceled_at: string | null
  deleted_at: string | null
  transaction_id: string | null
  gateway_order_no?: string | null
  intent_no?: string | null
  paypal_order_id: string | null
  refund_id: string | null
  receipt: PaymentBillOceanReceipt | null
}

export interface PaymentBillReceiptEvent {
  state: 'captured' | 'pending' | 'declined' | 'refunded'
  method: string
  transaction_id: string
  amount_cents: number
  created_at: string | null
  time_basis: PaymentBillTimeBasis
}

export type PaymentBillAuditValue = Record<string, string | number | boolean | null |
  Array<{ title: string; quantity: number; unit_price: number }>>

export interface PaymentBillDetail extends PaymentBillListItem {
  /** Authorized self-serve deposit detail only. Current shipping_address remains separate. */
  submitted_contact?: import('./card-payment-contact').CardPaymentSubmittedContact
  note: string | null
  creator_name: string | null
  order_status: string | null
  /** Legacy archives may omit line prices even when the bill total is known. */
  items: Array<{ title: string; quantity: number; unit_price_cents: number | null; total_cents: number | null }>
  billing_address: PaymentBillAddress | null
  shipping_address: PaymentBillAddress | null
  payment_url: string | null
  contact_version: number | null
  no_ocean_limit: boolean | null
  attempts: PaymentBillAttempt[]
  payments: PaymentBillAttempt[]
  captures: Array<{ id: string; payment_id: string; amount_cents: number; created_at: string | null }>
  refunds: Array<{ id: string; payment_id: string; amount_cents: number; created_at: string | null;
    status: string; note: string | null; provider_refund_id: string | null }>
  ocean_verified_receipt: PaymentBillOceanReceipt | null
  notifications: Array<{ type: string; channel: string | null; recipient: string | null; state: string | null;
    attempts: number; sent_at: string | null; last_error: string | null }>
  receipt_events: PaymentBillReceiptEvent[]
  legacy_receipt_review: boolean
  audit_history: Array<{ id: string; occurred_at: string; source: string; operation: string; actor: string | null;
    actor_name: string | null; provenance: string | null; before_value: PaymentBillAuditValue | null;
    after_value: PaymentBillAuditValue | null }>
  audit_next_cursor: string | null
}

export interface PaymentBillsPdfRequest {
  /** Between 1 and PAYMENT_BILL_PDF_LIMIT entries, in document order. */
  items: PaymentBillRef[]
}
