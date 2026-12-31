import type {
  CardPaymentAddress,
  CardPaymentChannel,
  CardPaymentSubmittedContact,
  FlowTransitionCapabilities,
  PaymentBillAddress,
} from '@d4u/contracts'
import type {
  CustomerSearchItem,
  CustomerSearchQuery,
  CustomerSearchResponse,
  PreviewCustomerSummary,
  StorefrontPreviewCodeRequest,
  StorefrontPreviewCodeResponse,
} from '@d4u/contracts/customer-tools'
import type { OrderKind } from '@d4u/contracts/order-center'

export type {
  CardPaymentAddress,
  CardPaymentChannel,
  CardPaymentSubmittedContact,
  CustomerSearchItem,
  CustomerSearchQuery,
  CustomerSearchResponse,
  FlowTransitionCapabilities,
  OrderKind,
  PaymentBillAddress,
  PreviewCustomerSummary,
  StorefrontPreviewCodeRequest,
  StorefrontPreviewCodeResponse,
}

export type StaffRole = 'staff' | 'supervisor' | 'finance' | 'admin'

export interface StaffGrant {
  enabled: boolean
  super_admin: boolean
  pages: string[]
  create_invoices: boolean
  manage_payment_limit: boolean
  can_supervise?: boolean
  custom_order_role?: StaffRole
  updated_by?: string
  updated_at?: string
}

export interface StaffIamProfile {
  subject: string
  display_name: string
  email: string | null
  avatar_url: string | null
}

export interface StaffPageDefinition {
  id: string
  label: string
  paths?: string[]
}

export type StaffAuthMode = 'staff_iam' | 'password_emergency'

export interface StaffApplicationEntry {
  id?: string
  key?: string
  name?: string
  url?: string
  [key: string]: unknown
}

export interface StaffSession {
  authenticated: boolean
  pending_access?: boolean
  auth_mode?: StaffAuthMode | null
  grant: StaffGrant | null
  auth_provider: string | null
  iam_profile: StaffIamProfile | null
  applications?: StaffApplicationEntry[]
  user?: {
    id?: string
    email?: string | null
    first_name?: string | null
    last_name?: string | null
  } | null
  pages: StaffPageDefinition[]
  transition_capabilities?: FlowTransitionCapabilities | null
  public_config?: {
    medusa_admin_url: string | null
    storefront_url: string | null
    enable_payment_cards_workbench?: boolean
  }
}

export interface StaffIamPublicConfig {
  enabled: boolean
  console_iam_enabled: boolean
  password_login_enabled: boolean
  legacy_feishu_enabled: boolean
  start_path: string
  logout_path: string
  config_unavailable?: boolean
  medusa_admin_url?: string | null
  storefront_url?: string | null
}

export interface StaffLogoutResponse {
  ok: boolean
  auth_mode?: StaffAuthMode | 'none' | null
  mode?: string
  upstream_session_revoked?: boolean
  end_session_url?: string | null
}

export type FulfillmentStageNo = 1 | 2 | 3 | 4
export type CustomOrderDbStatus = 'draft' | 'active' | 'shipped' | 'completed' | 'cancelled'
export type ArtifactKind =
  | 'concept_sketch'
  | 'cad_3d_render'
  | 'wax_model'
  | 'production_qc_photo'
  | 'production_qc_video'
  | 'packaging_photo'
  | 'other'
export type ArtifactReviewDecision = 'approved' | 'revision_requested'
export type ArtifactReviewStatus = 'pending_review' | ArtifactReviewDecision
export type PaymentCardEffectiveStatus = 'open' | 'processing' | 'paid' | 'cancelled' | 'expired'
export type PaymentCardItemKind =
  | 'new_draft_deposit'
  | 'active_order_installment'
  | 'active_order_balance'
  | 'shipping_fee_bill'

export type ShippingFeeBillSourceOrderType = 'native_order' | 'custom_order' | 'legacy_order'
export type ShippingFeeBillStatus = 'unpaid' | 'paid' | 'cancelled' | 'refunded'

export interface ShippingBillOverrideAudit {
  action: 'ship' | 'fulfill'
  action_id: string
  staff_id: string
  reason: string
  at: string
}

export interface CreateShippingFeeBillInput {
  source_order_type: ShippingFeeBillSourceOrderType
  source_order_id?: string | null
  source_order_no: string
  customer_email: string
  customer_id?: string | null
  currency_code?: 'usd'
  original_shipping_method?: string | null
  requested_shipping_method: string
  amount_cents: number
  shipping_address_json?: Record<string, unknown> | null
  note?: string | null
}

export interface ShippingFeeBillDTO {
  id: string
  bill_no: string
  status: ShippingFeeBillStatus
  source_order_type: ShippingFeeBillSourceOrderType
  source_order_id: string | null
  source_order_no: string
  customer_email: string
  customer_id: string | null
  currency_code: 'usd' | string
  original_shipping_method: string | null
  requested_shipping_method: string
  amount_cents: number
  shipping_address_json: Record<string, unknown> | null
  note: string | null
  paid_total_cents: number
  refunded_total_cents: number
  paid_payment_card_id: string | null
  provider: string | null
  provider_payment_id: string | null
  paid_at: string | null
  cancelled_at: string | null
  cancelled_by_staff_id: string | null
  cancel_reason: string | null
  override_ship_audit_json: ShippingBillOverrideAudit[] | null
  created_by_staff_id: string
  version: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface UnpaidShippingBillSummary {
  id: string
  bill_no: string
  status: 'unpaid' | ShippingFeeBillStatus
  amount_cents: number
  currency_code: string
  source_order_type: ShippingFeeBillSourceOrderType
  source_order_id: string | null
  source_order_no: string
  original_shipping_method: string | null
  requested_shipping_method: string
}

export interface UnpaidShippingBillWarning {
  code: 'UNPAID_SHIPPING_BILL_WARNING'
  message: string
  unpaid_shipping_bills: UnpaidShippingBillSummary[]
}

export interface ShippingFeeBillRefundDTO {
  id: string
  refund_no: string
  shipping_fee_bill_id: string | null
  custom_order_id: string | null
  tranche_id: string | null
  payment_intent_id: string | null
  amount_cents: number
  currency_code: string
  provider: string
  provider_refund_id: string | null
  status: RefundStatus
  failure_reason: string | null
  completed_at: string | null
}
export type OutboxDeliveryChannel = 'webhook' | 'amqp' | 'customer_email'
export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'dead_letter' | 'suppressed'
export type RefundStatus = 'pending' | 'succeeded' | 'failed'

export interface CombinedPaymentConflict {
  custom_order_id?: string
  reason: string
  message?: string
}

export interface WorkbenchActor {
  staff_id: string
  role: StaffRole
  is_superadmin: boolean
  can_override_stage_1_to_3: boolean
  can_override_stage_4: boolean
  can_exempt_ocean: boolean
  can_finance: boolean
  can_admin: boolean
}

export interface WorkbenchContext {
  actor: WorkbenchActor
  ocean_policy: {
    enabled: boolean
    limit_cents: number
    currency_code: string
  }
  policies: Array<{
    code: string
    name: string
    mode: string
    stages_json: Record<string, unknown>
    lock_final_shipment_full_payment: boolean
    is_default: boolean
  }>
  default_sku: string
  storefront_origin: string | null
}

export interface CustomOrderSpecs {
  metal_type?: string | null
  ring_size_or_dimension?: string | null
  main_stone?: string | null
  side_stones?: string | null
  engraving_text?: string | null
  craftsmanship_notes?: string | null
  reference_product_id?: string | null
  reference_variant_id?: string | null
  reference_image_urls?: string[] | null
  custom_attributes?: Record<string, string | number | boolean | null> | null
  note?: string | null
}

export interface CustomOrderShippingAddress {
  first_name?: string | null
  last_name?: string | null
  company?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  province?: string | null
  postal_code?: string | null
  country_code?: string | null
  phone?: string | null
}

export interface CustomOrderRecord {
  id: string
  order_no: string
  bundle_group_no: string | null
  medusa_order_id: string | null
  customer_id: string
  customer_email: string
  title: string
  status: CustomOrderDbStatus
  current_stage: FulfillmentStageNo
  stage_started: boolean
  product_id: string
  variant_id: string
  sku: string
  product_classification: string
  requires_shipping: boolean
  is_billable_digital_good: boolean
  currency_code: string
  product_total_cents: number
  shipping_fee_cents: number
  paid_total_cents: number
  refunded_total_cents: number
  threshold_policy_code: string
  spec_json: CustomOrderSpecs | null
  staff_id: string
  version: number
  promoted_at: string | null
  cancelled_at: string | null
  shipping_address?: CustomOrderShippingAddress | null
  shipping_carrier?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  shipped_at?: string | null
  shipping_note?: string | null
  completed_at?: string | null
  completion_note?: string | null
  created_at: string
  updated_at: string
}

export interface StageGateStatus {
  stage_no: FulfillmentStageNo
  stage_code: string
  label: string
  unlock_threshold_cents: number
  is_already_unlocked: boolean
  is_threshold_met: boolean
  is_underfunded_after_repricing: boolean
  shortfall_cents: number
  previous_stage_artifact_approved: boolean
  has_supervisor_override: boolean
  can_auto_unlock: boolean
  blocking_reasons: string[]
  shortfall_message: string | null
}

export interface OrderProgressPolicySnapshot {
  policy_id?: string
  allow_stage_override_for_stages?: number[]
  lock_final_shipment_full_payment?: boolean
}

export interface OrderProgressEvaluation {
  custom_order_id: string
  policy?: OrderProgressPolicySnapshot
  total_paid_cents: number
  grand_total_cents: number
  remaining_balance_cents: number
  overpaid_cents: number
  paid_ratio_bps: number
  paid_percentage: number
  is_fully_paid: boolean
  is_promoted_from_draft: boolean
  current_unlocked_stage: 0 | FulfillmentStageNo
  next_stage_no: FulfillmentStageNo | null
  next_stage_shortfall_cents: number
  can_auto_unlock_next_stage: boolean
  highest_threshold_met_stage_no: 0 | FulfillmentStageNo
  can_ship?: boolean
  ship_blocked_reason?: string | null
  stages: StageGateStatus[]
}

export interface CustomOrderArtifactRecord {
  id: string
  custom_order_id: string
  stage: FulfillmentStageNo
  kind: ArtifactKind | string
  url: string
  title: string
  media_urls: string[]
  uploaded_by_staff_id: string
  customer_confirmed_at: string | null
  review_status?: ArtifactReviewStatus
  review_channel?: string | null
  reviewed_by?: string | null
  reviewed_at?: string | null
  review_note?: string | null
  review_json?: {
    decision?: string
    evidence_note?: string
    crm_message_ref?: string
  } | null
  notes: string | null
  created_at: string
}

export interface CustomOrderQuoteRevisionRecord {
  id: string
  custom_order_id: string
  revision_no: number
  prev_product_total_cents: number
  new_product_total_cents: number
  prev_shipping_fee_cents: number
  new_shipping_fee_cents: number
  delta_cents: number
  reason: string
  customer_agreed: boolean
  agreed_at: string | null
  actor_staff_id: string
  snapshot_json?: {
    voided_at?: string | null
    crm_message_ref?: string | null
  } | null
  created_at: string
}

export interface CustomOrderStageOverrideRecord {
  id: string
  custom_order_id: string
  target_stage: FulfillmentStageNo | null
  override_type: string
  reason: string
  approval_ref: string | null
  actor_staff_id: string
  actor_role: string
  created_at: string
}

export interface CustomOrderPaymentTrancheRecord {
  id: string
  custom_order_id: string
  payment_card_id: string | null
  amount_cents: number
  refunded_cents?: number
  pending_refund_cents?: number
  refundable_cents?: number
  effective_refundable_cents?: number
  currency_code: string
  provider: string
  payment_method: string
  provider_payment_id: string | null
  status: string
  paid_at: string
  created_at: string
  /** Staff-only frozen contact projection for captured card payments (omitted for CRM/non-captured). */
  submitted_contact?: CardPaymentSubmittedContact | null
}

export interface CustomOrderDetailResponse {
  can_ship?: boolean
  ship_blocked_reason?: string | null
  order_refundable_cents?: number
  order: CustomOrderRecord
  progress: OrderProgressEvaluation
  artifacts: CustomOrderArtifactRecord[]
  quote_revisions: CustomOrderQuoteRevisionRecord[]
  stage_overrides: CustomOrderStageOverrideRecord[]
  payments: CustomOrderPaymentTrancheRecord[]
}

export interface AdminPaymentCardItem {
  item_type?: 'custom_order' | 'shipping_fee_bill'
  target_type?: string
  custom_order_id?: string
  custom_order_no?: string
  shipping_fee_bill_id?: string
  bill_no?: string
  source_order_type?: ShippingFeeBillSourceOrderType
  source_order_id?: string | null
  source_order_no?: string
  original_shipping_method?: string | null
  requested_shipping_method?: string
  item_kind?: PaymentCardItemKind
  label?: string
  amount_cents: number
  suggested_amount_cents: number
  allow_amount_edit: false
  allow_customer_deselect: boolean
}

export interface AdminPaymentCardSettledItem {
  item_type?: 'custom_order' | 'shipping_fee_bill'
  custom_order_id?: string
  custom_order_no?: string
  shipping_fee_bill_id?: string
  bill_no?: string
  source_order_type?: ShippingFeeBillSourceOrderType
  source_order_id?: string | null
  source_order_no?: string
  original_shipping_method?: string | null
  requested_shipping_method?: string
  allocated_amount_cents: number
}

export interface AdminPaymentCard {
  id: string
  card_no: string
  customer_id: string
  customer_email: string
  status: PaymentCardEffectiveStatus
  effective_status: PaymentCardEffectiveStatus
  currency_code: string
  total_amount_cents: number
  settled_total_cents: number | null
  settled_items?: AdminPaymentCardSettledItem[] | null
  deselected_order_ids?: string[] | null
  ocean_over_limit: boolean
  ocean_exempt?: boolean
  allow_item_deselect: boolean
  items: AdminPaymentCardItem[]
  expires_at: string | null
  paid_at: string | null
  created_at: string
  access_token?: string
  share_path?: string
  payment_url?: string
}

export interface OrderAmounts {
  total_minor: number
  captured_minor: number
  refunded_minor: number
  net_minor: number
  due_minor: number
  overpaid_minor: number
}

export interface OrderTotalBucket extends OrderAmounts {
  currency_code: string
  minor_digits: number
  count: number
}

export interface OrderCenterSummary {
  order_id: string
  order_no: string
  order_kind: 'standard' | 'custom' | 'invoice'
  source: string
  order_status: 'active' | 'cancelled' | 'completed' | 'review' | string
  payment_status: 'unpaid' | 'partial' | 'settled' | 'overpaid' | 'review' | string
  refund_status: 'none' | 'pending' | 'partial' | 'full' | 'review' | string
  fulfillment_status: string
  risk_status: 'clear' | 'review' | string
  currency_code: string
  minor_digits: number | null
  amounts: OrderAmounts | null
  custom_stage: 0 | 1 | 2 | 3 | 4 | null
  allowed_actions?: string[]
  blocked_actions?: Record<string, string>
  version: string
  created_at: string
  updated_at: string
}

export interface OrderCenterDetail extends OrderCenterSummary {
  custom: {
    custom_order_id: string
    version: number
    quote_revision: number
    pending_quote?: {
      revision: number
      product_minor: number
      shipping_minor: number
    }
    product_minor: number
    shipping_minor: number
    stages: Array<{ stage: 1 | 2 | 3 | 4; threshold_minor: number; previous_approved: boolean }>
    artifacts: Array<{ id: string; stage: 1 | 2 | 3 | 4; kind: string; review_status: string }>
  } | null
  aliases: Array<{ source: string; value: string }>
  review_reasons: string[]
  allowed_actions: string[]
  blocked_actions: Record<string, string>
}

export interface OrderCenterListResponse {
  totals_deferred?: true
  orders: OrderCenterSummary[]
  count: number
  limit: number
  offset: number
  totals?: OrderTotalBucket[]
  unpriced_count?: number
}

export interface NativeMedusaOrderRecord {
  id: string
  display_id?: number
  status?: string
  email?: string | null
  currency_code?: string
  total?: number
  created_at?: string
  customer?: {
    id?: string
    email?: string | null
    first_name?: string | null
    last_name?: string | null
  } | null
  items?: Array<{
    id: string
    title: string
    quantity: number
    unit_price: number
    variant_sku?: string | null
    thumbnail?: string | null
  }>
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    address_1?: string | null
    address_2?: string | null
    city?: string | null
    province?: string | null
    postal_code?: string | null
    country_code?: string | null
    phone?: string | null
  } | null
}

export interface PaymentAnomalyRecord {
  kind: 'capture' | 'refund' | 'checkout' | string
  gateway_family: string | null
  psp_transaction_id: string | null
  target_type: string | null
  target_ref: string | null
  session_id: string | null
  gateway_order_no?: string | null
  intent_no?: string | null
  amount_minor: number | string | null
  currency_code: string | null
  status: string | null
  note: string | null
  psp_refund_id: string | null
  updated_at: string | null
}

export interface CustomRefundReceipt {
  id: string
  refund_no: string
  custom_order_id: string | null
  tranche_id: string | null
  payment_intent_id: string | null
  amount_cents: number
  currency_code: string
  provider: string
  provider_refund_id: string | null
  status: RefundStatus
  failure_reason: string | null
  completed_at: string | null
}

export interface CustomRefundRecord {
  id: string
  refund_no: string
  custom_order_id: string | null
  tranche_id: string | null
  payment_intent_id: string | null
  amount_cents: number
  currency_code: string
  provider: string
  provider_family: string
  provider_refund_id: string | null
  status: RefundStatus
  reason: string
  actor_staff_id: string
  failure_reason: string | null
  completed_at: string | null
  created_at: string
  can_admin_close: boolean
  closed_by: string | null
  closed_at: string | null
  closure_reason: string | null
}

export interface CustomOutboxEventRecord {
  id: string
  delivery_channel?: OutboxDeliveryChannel | string
  event_key: string
  aggregate_type: string
  aggregate_id: string
  event_type: string
  schema_version: string
  status: OutboxStatus
  attempts: number
  max_attempts: number
  next_retry_at: string
  last_error: string | null
  delivered_at: string | null
  locked_at: string | null
  created_at: string
}

export interface LegacyWpAddressRaw {
  address_type?: string
  first_name?: string | null
  last_name?: string | null
  company?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  state?: string | null
  postcode?: string | null
  country?: string | null
  email?: string | null
  phone?: string | null
}

export interface LegacyWpItemRaw {
  id?: number | string
  name?: string
  title?: string
  type?: string
  quantity?: number
  total?: string | number
  metadata?: Record<string, string | number | undefined>
}

export interface LegacyWpOrderRaw {
  id: number | string
  number?: string
  status?: string
  currency?: string
  total_amount?: string | number | null
  total?: string | number | null
  tax_amount?: string | number | null
  billing_email?: string | null
  date_created_gmt?: string | null
  date_created?: string | null
  payment_method?: string | null
  transaction_id?: string | null
  customer_note?: string | null
  addresses?: LegacyWpAddressRaw[]
  items?: LegacyWpItemRaw[]
  billing?: LegacyWpAddressRaw
  shipping?: LegacyWpAddressRaw
  line_items?: LegacyWpItemRaw[]
}

export interface ManualInvoiceItem {
  title: string
  quantity: number
  unit_price: number
  thumbnail?: string
}

export interface LegacyInvoiceRecord {
  id: string
  display_id: number | string
  created_at: string
  paid_at?: string | null
  amount: number
  currency_code: string
  status: 'paid' | 'approved' | 'unpaid' | 'failed' | 'on_hold' | 'refunded' | 'canceled' | 'cancelled'
  payment_reason?: 'echeck'
  email: string
  invoice_email?: string
  note?: string
  customer_note?: string
  contact_version?: number
  payment_path?: string
  payment_url?: string
  target_order_id?: string | null
  created_by?: string
  creator_name?: string
  no_ocean_limit?: boolean
  order_status?: string
  shipping_address?: Record<string, string | null | undefined> | null
  billing_address?: Record<string, string | null | undefined> | null
  items?: ManualInvoiceItem[]
}

export interface ManualInvoiceSummary {
  date: string
  time_zone: string
  currency_code: string
  paid_count: number
  total: number
}

export interface ManualInvoiceListResponse {
  invoices: LegacyInvoiceRecord[]
  count: number
  limit: number
  offset: number
  summary?: ManualInvoiceSummary
}

export interface ManualInvoicePaymentRecord {
  id: string
  provider_id?: string | null
  amount?: number | string | null
  currency_code?: string | null
  status?: string | null
  created_at?: string | null
  authorized_at?: string | null
  captured_at?: string | null
  canceled_at?: string | null
  payment_session_id?: string | null
  transaction_id?: string | null
  provider_order_id?: string | null
  refund_id?: string | null
  captures?: Array<{ id: string; amount: number; created_at: string }>
  receipt?: {
    payment_id?: string | null
    order_number?: string | null
    payment_status?: string | null
    details?: string | number | null
    card_last_four?: string | null
  } | null
}

export interface ManualInvoiceRefundRecord {
  id: string
  amount: number
  created_at: string
  note?: string | null
  payment_id?: string | null
}

export interface ManualInvoiceNotificationRecord {
  type?: string | null
  channel?: string | null
  recipient?: string | null
  state?: string | null
  sent_at?: string | null
  attempts?: string | number | null
  last_error?: string | null
}

export interface ManualInvoiceHistoryEvent {
  id?: string | number
  operation?: string
  actor?: string | null
  actor_name?: string | null
  occurred_at?: string | null
  summary?: string | null
  [key: string]: unknown
}

export interface ManualInvoiceDetailResponse {
  invoice: LegacyInvoiceRecord
  payments: ManualInvoicePaymentRecord[]
  attempts: ManualInvoicePaymentRecord[]
  captured_amount: number
  refunded_amount: number
  refunds: ManualInvoiceRefundRecord[]
  notifications: ManualInvoiceNotificationRecord[]
  history?: {
    events: ManualInvoiceHistoryEvent[]
    next_cursor: string | number | null
  }
  time_zone?: string
}

export interface AdminCustomerAddress {
  id: string
  address_name?: string | null
  first_name?: string | null
  last_name?: string | null
  company?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  province?: string | null
  postal_code?: string | null
  country_code?: string | null
  phone?: string | null
  is_default_shipping?: boolean
  is_default_billing?: boolean
}

export interface AdminCustomerSummary {
  id: string
  email: string
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  company_name?: string | null
  has_account?: boolean
  addresses?: AdminCustomerAddress[]
  created_at?: string
  updated_at?: string
}

export interface AdminProductImage {
  width?: number | null
  height?: number | null
  id?: string
  url: string
}

export interface AdminProductVariantPrice {
  id?: string
  amount: number
  currency_code: string
  min_quantity?: number | null
  max_quantity?: number | null
  price_list_id?: string | null
  rules?: Record<string, unknown> | null
}

export interface AdminProductVariant {
  id: string
  title: string
  sku?: string | null
  prices?: AdminProductVariantPrice[]
}

export interface AdminProductCategoryRef {
  id: string
  name: string
  handle?: string | null
}

export interface AdminProductCategory {
  id: string
  name: string
  handle: string
  description?: string | null
  is_active?: boolean
  is_internal?: boolean
  rank?: number | null
  parent_category_id?: string | null
  parent_category?: AdminProductCategoryRef | null
  category_children?: AdminProductCategory[]
  products?: Array<{ id: string }>
  created_at?: string
  updated_at?: string
}

export interface AdminProductTag {
  id: string
  value: string
}

export interface AdminProductSummary {
  id: string
  title: string
  subtitle?: string | null
  handle?: string | null
  status?: string | null
  description?: string | null
  thumbnail?: string | null
  images?: AdminProductImage[]
  categories?: AdminProductCategoryRef[]
  tags?: AdminProductTag[]
  variants?: AdminProductVariant[]
  metadata?: Record<string, unknown> | null
  created_at?: string
  updated_at?: string
}

export type CustomProductPricingMode = 'standard' | 'custom_quote'
export type ProductPricingSpecSource = 'spec' | 'legacy_heuristic' | 'default_standard'

export interface StoreCustomProductPricing {
  pricing_mode: CustomProductPricingMode
  currency_code: string
  deposit_cents: number | null
  estimated_total_min_cents: number | null
  estimated_total_max_cents: number | null
  estimated_price_note: string | null
  self_serve_deposit_enabled?: boolean
}

export interface CustomProductPricingSpec extends StoreCustomProductPricing {
  product_id?: string
  updated_by?: string | null
  updated_at?: string | null
}

export interface CustomProductPricingDisplay {
  kind: 'range' | 'single' | 'deposit_only' | 'quote_only'
  primary_label: string
  range_label: string | null
  deposit_label: string | null
  deposit_amount_label: string | null
  deposit_credit_note: string | null
  card_secondary_label: string
}

export interface ProductPricingSpecResponse {
  product_id: string
  spec: CustomProductPricingSpec | null
  resolved_pricing: StoreCustomProductPricing
  display?: CustomProductPricingDisplay | null
  source: ProductPricingSpecSource
}

export interface ProductPricingSpecBatchResponse {
  specs: Record<string, CustomProductPricingSpec>
}

export interface ProductAttributesRecord {
  specifications: string
  short_description: string
  personal_summary: string
  checkout_summary: string
  cd_no: string
  is_semi: boolean
  is_ready_to_ship: boolean
  semi_deposit: boolean
  full_payment_only: boolean
  semi_full_payment_only: boolean
  show_on_checkout: boolean
  sort: number
  fresh_drops_weight: number
  cover_video_width?: number | null
  cover_video_height?: number | null
  coverSizeUrl?: string
  video_width?: number | null
  video_height?: number | null
  detailSizeUrl?: string
  catalog_cover_video: string
  video: string
  [key: string]: unknown
}

export type ReviewStatus = 'approved' | 'pending' | 'spam' | 'trash'
export type ReviewSection = 'reviews' | 'product-reviews'

export interface StoreReviewMedia {
  type: 'image' | 'video'
  url: string
}

export interface StoreReviewRecord {
  store_reply?: string
  id: string
  reviewer_name: string
  email?: string
  title?: string
  content: string
  rating: number | null
  status: ReviewStatus
  review_kind?: 'store-reviews' | 'product-comments'
  product_id?: string
  product_title?: string | null
  product_thumbnail?: string | null
  product_handle?: string | null
  parent_id?: string
  review_date: string
  media?: StoreReviewMedia[]
  helpful_count?: number
  is_official?: boolean
  author_role?: string | null
}

export interface ReviewListResponse {
  kind: 'store-reviews' | 'product-comments'
  reviews: StoreReviewRecord[]
  count: number
  revision: number
  limit: number
  offset: number
}

export interface ReviewModerationSettings {
  revision: number
  require_approval: boolean
  blocked_words: string[]
}
