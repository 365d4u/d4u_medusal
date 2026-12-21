import {
  assertCardPaymentAddress,
  assertCardPaymentContact,
  type CardPaymentAddress,
  type CardPaymentChannel,
  type CardPaymentContactInput,
  type CardPaymentContactV1,
} from '../../../../packages/contracts/src/card-payment-contact.ts'
import type {
  CardOceanMode,
  CardOceanSession,
  CardPaymentIntentRequest,
} from '../../../../packages/contracts/src/combined-payment.ts'
import { ContractValidationError } from '../../../../packages/contracts/src/errors.ts'
import { SITE_CONTACT_CONFIG } from '../content/pages/contact-config.ts'
import { toSafeHttpUrl } from './format.ts'

export {
  assertCardPaymentAddress,
  assertCardPaymentContact,
  toSafeHttpUrl,
  type CardOceanMode,
  type CardOceanSession,
  type CardPaymentAddress,
  type CardPaymentChannel,
  type CardPaymentContactInput,
  type CardPaymentContactV1,
  type CardPaymentIntentRequest,
}

export type PaymentCardChannel =
  | 'paypal_ppcp'
  | 'ocean_card'
  | 'ocean_applepay'
  | 'klarna'
  | 'afterpay'

export type CustomProvider =
  | PaymentCardChannel
  | 'paypal_pay_in_4'

export interface PaymentCardPolicy {
  methods: Record<PaymentCardChannel, { enabled: boolean }>
  /** Missing on older servers. Never preload an iframe without an explicit capability. */
  ocean_embedded?: {
    enabled: boolean
    applepay_enabled: boolean
    sandbox: boolean
  }
  applepay_hosted: boolean
  ocean_sandbox: boolean
  ocean: { enabled: boolean; threshold: number; currency: string }
  installment_currencies: string[]
  installment_countries: string[]
}

export interface CardEmbeddedCapabilities {
  cardEnabled: boolean
  applePayEnabled: boolean
  sandbox: boolean
}

export function resolveCardEmbeddedCapabilities(params: {
  policy?: PaymentCardPolicy | null
  oceanBlocked?: boolean
  applePaySupported?: boolean
}): CardEmbeddedCapabilities {
  const { policy, oceanBlocked = false, applePaySupported = false } = params
  const embedded = policy?.ocean_embedded
  const sandbox =
    typeof embedded?.sandbox === 'boolean'
      ? embedded.sandbox
      : policy?.ocean_sandbox !== false
  if (!policy || !embedded || oceanBlocked) {
    return { cardEnabled: false, applePayEnabled: false, sandbox }
  }
  return {
    cardEnabled:
      embedded.enabled === true && policy.methods?.ocean_card?.enabled === true,
    applePayEnabled:
      embedded.applepay_enabled === true &&
      policy.methods?.ocean_applepay?.enabled === true &&
      applePaySupported,
    sandbox,
  }
}

export interface ResolvedCardChannel {
  id: PaymentCardChannel
  blocked: boolean
}

export type PaymentMode = 'full' | 'partial' | 'installment'

export type CustomOrderDbStatus =
  | 'draft'
  | 'active'
  | 'shipped'
  | 'completed'
  | 'cancelled'

export type ArtifactReviewDecision = 'approved' | 'revision_requested'
export type ArtifactReviewStatus = 'pending_review' | ArtifactReviewDecision
export type ArtifactReviewChannel = 'customer_self' | 'staff_proxy'

export type PaymentCardEffectiveStatus =
  | 'open'
  | 'processing'
  | 'paid'
  | 'cancelled'
  | 'expired'

export type CombinedCardConflictReason =
  | 'ORDER_NOT_FOUND'
  | 'ORDER_ALREADY_PAID_IN_FULL'
  | 'ORDER_ALREADY_PROMOTED'
  | 'ORDER_SHIPPED'
  | 'ORDER_CANCELLED'
  | 'AMOUNT_EXCEEDS_REMAINING_BALANCE'
  | 'CURRENCY_MISMATCH'
  | 'CUSTOMER_MISMATCH'
  | 'CARD_NOT_PAYABLE'
  | 'REMAINING_BALANCE_CHANGED'
  | 'CARD_EXPIRED'
  | 'DUPLICATE_ORDER_IN_CARD'

export interface CombinedPaymentConflictItem {
  custom_order_id?: string
  reason: CombinedCardConflictReason | string
}

export type PaymentCardTargetType =
  | 'custom_draft'
  | 'custom_order'
  | 'shipping_fee_bill'
  | 'standard_draft'
  | 'standard_order'

export type ShippingFeeBillSourceOrderType =
  | 'native_order'
  | 'custom_order'
  | 'legacy_order'

/**
 * Strictly matches backend `billingKeys` in apps/backend/src/workflows/customization/intents.ts.
 * For combined payment cards (`ocean_card` / `ocean_applepay`), `email` collects the actual payer's
 * billing email so the order owner's email is never disclosed to a partner/gift payer.
 * For signed-in single-order checkout, `email` is derived server-side from the order owner.
 */
export interface BillingAddressInput {
  first_name: string
  last_name: string
  email?: string
  address_1: string
  address_2?: string
  phone: string
  country_code: string
  province?: string
  city?: string
  postal_code?: string
}

export interface PublicCustomOrder {
  id: string
  medusa_order_id?: string | null
  order_no: string
  bundle_group_no: string | null
  title: string
  status: CustomOrderDbStatus
  current_stage: 1 | 2 | 3 | 4
  stage_started: boolean
  sku: string
  currency_code: string
  product_total_cents: number
  shipping_fee_cents: number
  paid_total_cents: number
  refunded_total_cents: number
  version: number
  shipping_carrier?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  shipped_at?: string | null
  completed_at?: string | null
  can_ship?: boolean
  ship_blocked_reason?: string | null
}

export interface PublicOrderStage {
  stage_no: 1 | 2 | 3 | 4
  label: string
  unlock_threshold_cents: number
  is_already_unlocked: boolean
  is_threshold_met: boolean
  shortfall_cents: number
}

export interface PublicArtifact {
  id: string
  stage: 1 | 2 | 3 | 4
  kind: string
  title: string
  media_urls: string[]
  customer_confirmed_at: string | null
  review_status?: ArtifactReviewStatus
  review_channel?: ArtifactReviewChannel | null
  reviewed_at?: string | null
  review_note?: string | null
}

export interface ReviewStoreArtifactPayload {
  decision: ArtifactReviewDecision
  review_note?: string
}

export interface ReviewStoreArtifactResponse extends CustomerOrderDetailResponse {
  artifact: PublicArtifact
}

export interface CustomerOrderListResponse {
  orders: PublicCustomOrder[]
  count: number
  limit: number
  offset: number
}

/**
 * Strictly matches backend public Store projection (`queries.ts:publicOrderDetail`).
 */
export interface CustomerOrderDetailResponse {
  can_ship?: boolean
  ship_blocked_reason?: string | null
  order: PublicCustomOrder
  stages: PublicOrderStage[]
  remaining_balance_cents: number
  artifacts: PublicArtifact[]
}

export function shouldApplyOrderSnapshot(
  current: { id: string; version: number } | null,
  incoming: { id: string; version: number }
): boolean {
  if (!current) return true
  if (current.id !== incoming.id) return true
  return incoming.version >= current.version
}

export type StageTimelineBadgeVariant =
  | 'neutral'
  | 'dark'
  | 'success'
  | 'warning'
  | 'danger'

export function resolveTimelineStageState(
  stage: Pick<PublicOrderStage, 'stage_no' | 'is_already_unlocked' | 'is_threshold_met'>,
  options: {
    currentStage: number
    stageStarted: boolean
    orderStatus?: CustomOrderDbStatus
  }
): {
  isCurrentActive: boolean
  isCancelledOrder: boolean
  label: string
  variant: StageTimelineBadgeVariant
} {
  const { currentStage, stageStarted, orderStatus } = options
  const isCancelledOrder = orderStatus === 'cancelled'
  const isFinalDelivered = stage.stage_no === 4 && orderStatus === 'completed'
  const isFinalShipped = stage.stage_no === 4 && orderStatus === 'shipped'
  const isCurrentActive =
    orderStatus === 'active' &&
    stageStarted &&
    stage.stage_no === currentStage &&
    stage.is_already_unlocked

  if (isFinalDelivered) {
    return {
      isCurrentActive: false,
      isCancelledOrder: false,
      label: 'Delivered',
      variant: 'success',
    }
  }
  if (isFinalShipped) {
    return {
      isCurrentActive: false,
      isCancelledOrder: false,
      label: 'Shipped',
      variant: 'dark',
    }
  }
  if (isCancelledOrder) {
    if (stage.is_already_unlocked) {
      if (stageStarted && stage.stage_no === currentStage) {
        return {
          isCurrentActive: false,
          isCancelledOrder: true,
          label: 'Cancelled',
          variant: 'danger',
        }
      }
      return {
        isCurrentActive: false,
        isCancelledOrder: true,
        label: 'Unlocked',
        variant: 'neutral',
      }
    }
    return {
      isCurrentActive: false,
      isCancelledOrder: true,
      label: 'Cancelled',
      variant: 'neutral',
    }
  }
  if (stage.is_already_unlocked) {
    return {
      isCurrentActive,
      isCancelledOrder: false,
      label: isCurrentActive ? 'In Progress' : 'Unlocked',
      variant: 'success',
    }
  }
  if (stage.is_threshold_met) {
    return {
      isCurrentActive: false,
      isCancelledOrder: false,
      label: 'Milestone Funded',
      variant: 'dark',
    }
  }
  return {
    isCurrentActive: false,
    isCancelledOrder: false,
    label: 'Awaiting Milestone',
    variant: 'neutral',
  }
}

export interface PublicCustomOrderCardItem {
  item_type?: 'custom_order'
  target_type?: PaymentCardTargetType
  custom_order_no: string
  custom_order_id: string
  shipping_fee_bill_id?: never
  amount_cents: number
  suggested_amount_cents: number
  allow_customer_deselect: boolean
  allow_amount_edit?: false
  thumbnail?: string
  item_kind?: 'new_draft_deposit' | 'active_order_installment' | 'active_order_balance'
  label?: string
}

export interface ShippingFeeBillCardMetadata {
  item_type: 'shipping_fee_bill'
  shipping_fee_bill_id: string
  bill_no: string
  source_order_type: ShippingFeeBillSourceOrderType
  source_order_id: string | null
  source_order_no: string
  original_shipping_method: string | null
  requested_shipping_method: string
  custom_order_id?: never
  custom_order_no?: never
}

export interface PublicShippingFeeBillCardItem extends ShippingFeeBillCardMetadata {
  target_type: 'shipping_fee_bill'
  item_kind: 'shipping_fee_bill'
  amount_cents: number
  suggested_amount_cents: number
  allow_customer_deselect: boolean
  allow_amount_edit?: false
  label?: string
}

export type PublicPaymentCardItem =
  | PublicCustomOrderCardItem
  | PublicShippingFeeBillCardItem

export function isShippingFeeBillItem<T extends { item_type?: string }>(
  item: T
): item is Extract<T, { item_type: 'shipping_fee_bill' }> {
  return item.item_type === 'shipping_fee_bill'
}

export function paymentTargetId(
  item:
    | Pick<PublicCustomOrderCardItem, 'item_type' | 'custom_order_id'>
    | Pick<PublicShippingFeeBillCardItem, 'item_type' | 'shipping_fee_bill_id'>
): string {
  return item.item_type === 'shipping_fee_bill'
    ? item.shipping_fee_bill_id
    : item.custom_order_id
}

export function isShippingUpgrade(item: {
  original_shipping_method?: string | null
  requested_shipping_method?: string | null
}): boolean {
  const original = item.original_shipping_method?.trim() ?? ''
  const requested = item.requested_shipping_method?.trim() ?? ''
  return Boolean(
    original && requested && original.toLowerCase() !== requested.toLowerCase()
  )
}

export function formatShippingFeeBillBadge(item: {
  original_shipping_method?: string | null
  requested_shipping_method?: string | null
}): 'Logistics Upgrade' | 'Shipping Fee' {
  return isShippingUpgrade(item) ? 'Logistics Upgrade' : 'Shipping Fee'
}

export function formatShippingMethodTransition(item: {
  original_shipping_method?: string | null
  requested_shipping_method?: string | null
}): string {
  const original = item.original_shipping_method?.trim() ?? ''
  const requested = item.requested_shipping_method?.trim() ?? ''
  if (original && requested) {
    return `${original} → ${requested}`
  }
  return requested || original
}

export function resolvePaymentCardItemReference(
  item:
    | Pick<PublicCustomOrderCardItem, 'item_type' | 'custom_order_no'>
    | Pick<PublicShippingFeeBillCardItem, 'item_type' | 'bill_no'>
): string {
  return item.item_type === 'shipping_fee_bill'
    ? item.bill_no
    : item.custom_order_no
}

export function resolvePaymentCardItemTitle(
  item:
    | Pick<PublicCustomOrderCardItem, 'item_type' | 'label' | 'custom_order_no'>
    | Pick<
        PublicShippingFeeBillCardItem,
        | 'item_type'
        | 'label'
        | 'bill_no'
        | 'original_shipping_method'
        | 'requested_shipping_method'
      >
): string {
  const trimmedLabel = typeof item.label === 'string' ? item.label.trim() : ''
  if (trimmedLabel) return trimmedLabel
  if (item.item_type === 'shipping_fee_bill') {
    const badge = formatShippingFeeBillBadge(item)
    const method = item.requested_shipping_method?.trim()
    return method ? `${badge} · ${method}` : item.bill_no
  }
  return item.custom_order_no
}

export function isInternalCustomOrderNo(orderNo?: string | null): boolean {
  const trimmed = typeof orderNo === 'string' ? orderNo.trim() : ''
  if (!trimmed) return true
  return (
    /^CO[_-][0-9a-f-]{16,}$/i.test(trimmed) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      trimmed
    ) ||
    /^[0-9a-f]{32}$/i.test(trimmed)
  )
}

export function formatPaymentCardItemKind(
  kind?: PublicPaymentCardItem['item_kind'] | string
): string {
  switch (kind) {
    case 'shipping_fee_bill':
      return 'Shipping Fee'
    case 'new_draft_deposit':
    case 'draft_deposit':
      return 'Design Deposit'
    case 'active_order_installment':
      return 'Order Installment'
    case 'active_order_balance':
      return 'Final Balance'
    default:
      return 'Custom Commission'
  }
}

export type PublicSettledItem =
  | {
      item_type?: 'custom_order'
      custom_order_id: string
      custom_order_no: string
      allocated_amount_cents: number
    }
  | (ShippingFeeBillCardMetadata & {
      allocated_amount_cents: number
    })

export type PaymentCardReceiptItem =
  | {
      item_type?: 'custom_order'
      order_no: string
      title: string
      amount_cents: number
    }
  | (ShippingFeeBillCardMetadata & {
      order_no: string
      title: string
      amount_cents: number
    })

export interface PaymentCardReceipt {
  tracking_purchases?: import('./tracking/types.ts').PurchaseSignal[]
  amount_cents: number
  currency_code: string
  payment_method: string
  masked_customer_email: string
  paid_at: string
  items: PaymentCardReceiptItem[]
}

export interface PublicPaymentCard {
  payment_policy?: PaymentCardPolicy
  card_no: string
  status: PaymentCardEffectiveStatus
  effective_status: PaymentCardEffectiveStatus
  masked_customer_email?: string
  currency_code: string
  total_amount_cents: number
  suggested_total_cents: number
  expires_at: string | null
  ocean_over_limit: boolean
  ocean_exempt: boolean
  items: PublicPaymentCardItem[]
  receipt?: PaymentCardReceipt | null
  settled_total_cents?: number
  settled_items?: PublicSettledItem[]
  deselected_order_ids?: string[]
  executed_at?: string | null
  settled_ocean_over_limit?: boolean | null
}

export interface PaymentIntentSession {
  kind?: 'ocean_redirect' | string
  mode?: 'hosted' | 'embedded' | 'installment' | string
  action_url?: string
  order_id?: string
  approval_url?: string
  funding_source?: 'paypal' | 'paylater'
  fields?: Record<string, string>
  sandbox?: boolean
  method?: 'Credit Card' | 'ApplePay' | 'Klarna' | 'Afterpay' | string
}

export type PaymentIntentStatus =
  | 'created'
  | 'pending_gateway'
  | 'captured_pending_allocation'
  | 'settled'
  | 'unallocated_needs_refund'
  | 'failed'
  | 'cancelled'
  | 'expired'

export interface PaymentIntentResponse {
  id: string
  intent_no: string
  status: PaymentIntentStatus
  amount_cents: number
  currency_code: string
  payment_provider: CustomProvider
  expires_at: string
  return_ref?: string
  failure_code?: string | null
  failure_reason?: string | null
  session?: PaymentIntentSession
  ocean_session?: PaymentIntentSession
}

export function isCapturedNeedsReviewIntent(
  intent: Pick<PaymentIntentResponse, 'status' | 'failure_code'>
): boolean {
  if (intent.status === 'unallocated_needs_refund') return true
  if (
    intent.status === 'captured_pending_allocation' &&
    (intent.failure_code === 'UNALLOCATED_NEEDS_REFUND' ||
      intent.failure_code === 'SHIPPING_BILL_NOT_PAYABLE')
  ) {
    return true
  }
  return false
}

export type TrackingPurchaseSignal = import('./tracking/types.ts').PurchaseSignal

export interface SingleOrderCaptureReceipt {
  tranche_id: string
  order: PublicCustomOrder
  remaining_balance_cents: number
  is_fully_paid: boolean
  highest_threshold_met_stage_no: number
  tracking_purchases?: TrackingPurchaseSignal[]
}

export interface CombinedCardCaptureReceipt {
  card: PublicPaymentCard
  total_charged_cents: number
  receipts: SingleOrderCaptureReceipt[]
}

export interface CardCaptureReceiptResponse {
  status: 'settled'
  receipt: PaymentCardReceipt
}

export interface StatelessPaymentReturnRequest {
  return_ref: string
  provider_token?: string
  payer_id?: string
  cancelled?: true
}

export type StatelessPaymentReturnResult =
  | { status: 'settled'; receipt: PaymentCardReceipt }
  | {
      status: 'unallocated_needs_refund'
      failure_code?: string | null
      message?: string
    }
  | {
      status: 'pending' | 'cancelled' | 'failed'
      failure_code?: string | null
    }

export type CaptureIntentResponse =
  | SingleOrderCaptureReceipt
  | CombinedCardCaptureReceipt
  | CardCaptureReceiptResponse

export function isCombinedCardCaptureReceipt(
  receipt: CaptureIntentResponse
): receipt is CombinedCardCaptureReceipt {
  return 'card' in receipt && Array.isArray(receipt.receipts)
}

export function isSingleOrderCaptureReceipt(
  receipt: CaptureIntentResponse
): receipt is SingleOrderCaptureReceipt {
  return (
    !isCombinedCardCaptureReceipt(receipt) &&
    !isPaymentCardReceiptResponse(receipt) &&
    'tranche_id' in receipt &&
    typeof receipt.tranche_id === 'string'
  )
}

export function isPaymentCardReceiptResponse(
  receipt: CaptureIntentResponse
): receipt is CardCaptureReceiptResponse {
  return (
    'status' in receipt &&
    receipt.status === 'settled' &&
    'receipt' in receipt &&
    Boolean(receipt.receipt)
  )
}

export function formatPaymentMethodLabel(method?: string | null): string {
  switch ((method || '').trim().toLowerCase()) {
    case 'paypal_ppcp':
    case 'paypal':
      return 'PayPal'
    case 'paypal_pay_in_4':
      return 'PayPal Pay in 4'
    case 'credit_card':
      return 'Credit Card'
    case 'ocean_card':
    case 'credit card':
      return 'Credit / Debit Card'
    case 'ocean_applepay':
    case 'apple_pay':
    case 'applepay':
    case 'apple pay':
      return 'Apple Pay'
    case 'klarna':
      return 'Klarna'
    case 'afterpay':
      return 'Afterpay'
    case 'bank_wire':
      return 'Bank Wire'
    case 'manual_recorded':
    case 'cash':
      return 'Concierge Recorded Payment'
    default:
      return method?.trim() || 'Online Payment'
  }
}

export class StoreApiError extends Error {
  public readonly status: number
  public readonly code: string
  public readonly conflicts?: CombinedPaymentConflictItem[]
  public readonly retryAfterSeconds?: number
  public readonly cartMutated?: boolean

  constructor(
    status: number,
    code: string,
    message: string,
    conflicts?: CombinedPaymentConflictItem[],
    retryAfterSeconds?: number,
    cartMutated?: boolean
  ) {
    super(message)
    this.name = 'StoreApiError'
    this.status = status
    this.code = code
    this.conflicts = conflicts
    this.retryAfterSeconds = retryAfterSeconds
    this.cartMutated = cartMutated
  }
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface PendingPaymentContext {
  intent_id: string
  intent_no?: string
  ref: string
  attempt_ref?: string
  target: 'card' | 'order'
  card_token?: string
  card_no?: string
  order_id?: string
  order_no?: string
  amount_cents: number
  currency_code: string
  payment_provider: CustomProvider
  created_at: string
}

export const SESSION_CHANGE_EVENT = 'd4u-session-changed'
export const SESSION_SYNC_CHANNEL_NAME = 'd4u-auth-session-sync'
export const SESSION_SYNC_STORAGE_KEY = 'd4u_auth_session_signal_v1'

const LEGACY_CUSTOMER_TOKEN_KEY = 'd4u_custom_customer_jwt'
const LEGACY_CUSTOMER_EMAIL_KEY = 'd4u_custom_customer_email'
const PAYMENT_CTX_INTENT_PREFIX = 'd4u_pi_ctx:'
const PAYMENT_CTX_REF_PREFIX = 'd4u_pi_ref:'
const IDEMPOTENCY_PREFIX = 'd4u_idem:'
const CAPTURED_REVIEW_LOCK_PREFIX = 'd4u_captured_review:'
const SHIPPING_CONFLICT_LOCK_PREFIX = 'd4u_shipping_conflict:'
const STORAGE_PROBE_KEY = '__d4u_storage_probe__'

const ALLOWED_OCEAN_HOSTS = new Set([
  'secure.oceanpayment.com',
  'test-secure.oceanpayment.com',
])

const ALLOWED_PAYPAL_HOSTS = new Set([
  'www.paypal.com',
  'paypal.com',
  'www.sandbox.paypal.com',
  'sandbox.paypal.com',
])

const inFlightCardCaptures = new Map<string, Promise<CardCaptureReceiptResponse>>()
const inFlightStatelessReturns = new Map<
  string,
  Promise<StatelessPaymentReturnResult>
>()

function defaultSessionStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

const sessionTopic = {
  event: SESSION_CHANGE_EVENT, channel: SESSION_SYNC_CHANNEL_NAME, storage: SESSION_SYNC_STORAGE_KEY,
}
const cartTopic = {
  event: 'd4u-cart-synced', channel: 'd4u-cart-sync', storage: 'd4u_cart_signal_v1',
}
type ChangeTopic = typeof sessionTopic
type ChangeSignal = { senderId: string; eventId: string }
const senders = new WeakMap<Window, string>()

function signalId() {
  // randomUUID requires a secure context. getRandomValues also works over HTTP.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
}

function senderId(tab: Window) {
  const existing = senders.get(tab)
  if (existing) return existing
  const id = signalId()
  senders.set(tab, id)
  return id
}

function notifyChange(topic: ChangeTopic) {
  if (typeof window === 'undefined') return
  const signal: ChangeSignal = { senderId: senderId(window), eventId: signalId() }
  try {
    window.dispatchEvent(new CustomEvent(topic.event, { detail: signal }))
  } catch {
    // Ignore environments without CustomEvent support.
  }
  try {
    const channel = new BroadcastChannel(topic.channel)
    try { channel.postMessage(signal) } finally { channel.close() }
  } catch {
    // Storage remains available when BroadcastChannel is restricted.
  }
  try {
    window.localStorage?.setItem(topic.storage, JSON.stringify(signal))
  } catch {
    // Private browsing may block storage.
  }
}

function subscribeChange(topic: ChangeTopic, onChange: (local: boolean) => void) {
  if (typeof window === 'undefined') return () => {}
  const tab = window
  const ownId = senderId(tab)
  // Storage and BroadcastChannel can arrive in different orders. Remember all
  // deliveries for this subscription, including synchronous local dispatch.
  const delivered = new Set<string>()
  const deliver = (data: unknown, local: boolean) => {
    const signal = data as Partial<ChangeSignal> | null
    if (!signal || typeof signal.eventId !== 'string' || typeof signal.senderId !== 'string') return
    if (!local && signal.senderId === ownId) return
    if (delivered.has(signal.eventId)) return
    delivered.add(signal.eventId)
    onChange(local)
  }
  const handleLocal = (event: Event) => deliver((event as CustomEvent).detail, true)
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== topic.storage || !event.newValue) return
    let signal: unknown
    try { signal = JSON.parse(event.newValue) } catch { return }
    deliver(signal, false)
  }
  tab.addEventListener(topic.event, handleLocal)
  tab.addEventListener('storage', handleStorage)
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(topic.channel)
    channel.onmessage = event => deliver(event.data, false)
  } catch {
    // Storage events still work.
  }
  return () => {
    tab.removeEventListener(topic.event, handleLocal)
    tab.removeEventListener('storage', handleStorage)
    channel?.close()
  }
}

// Do not put credentials, account identifiers or cart contents on either bus.
export function notifySessionChanged(_reason?: string) {
  notifyChange(sessionTopic)
}

export function subscribeSessionChanges(onChange: () => void) {
  return subscribeChange(sessionTopic, onChange)
}

export function notifyCartSynced() {
  notifyChange(cartTopic)
}

export function subscribeCartSync(onChange: (local: boolean) => void) {
  return subscribeChange(cartTopic, onChange)
}

function getBackendBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL?.trim() || 'http://localhost:9000'
  return raw.replace(/\/+$/, '')
}

function getPublishableApiKey(): string {
  return process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY?.trim() || ''
}

export function isOceanInstallmentProvider(provider: CustomProvider): boolean {
  return provider === 'klarna' || provider === 'afterpay'
}

export function isOceanProvider(provider: CustomProvider): boolean {
  return (
    provider === 'ocean_card' ||
    provider === 'ocean_applepay' ||
    isOceanInstallmentProvider(provider)
  )
}

export function isPaymentCardOceanAllowed(params: {
  amountCents: number
  currencyCode: string
  oceanExempt?: boolean
  policy?: PaymentCardPolicy | null
}): boolean {
  const ocean = params.policy?.ocean
  if (!ocean || !ocean.enabled || params.oceanExempt) return true
  const thresholdCents = Math.round(ocean.threshold * 100)
  return (
    params.currencyCode.toLowerCase() === ocean.currency.toLowerCase() &&
    params.amountCents < thresholdCents
  )
}

export function resolvePaymentCardChannels(params: {
  policy?: PaymentCardPolicy | null
  currencyCode?: string
  billingCountry?: string
  oceanBlocked?: boolean
  applePaySupported?: boolean
}): ResolvedCardChannel[] {
  const {
    policy,
    currencyCode = 'usd',
    billingCountry = 'US',
    oceanBlocked = false,
    applePaySupported = false,
  } = params

  const normalizedCurrency = currencyCode.trim().toUpperCase()
  const normalizedCountry = (billingCountry.trim() || 'US').toUpperCase()
  const applePayHosted = policy ? policy.applepay_hosted : true

  const methodEnabled = (channel: PaymentCardChannel): boolean => {
    if (!policy) {
      return (
        channel === 'paypal_ppcp' ||
        channel === 'ocean_card' ||
        channel === 'ocean_applepay'
      )
    }
    return policy.methods?.[channel]?.enabled === true
  }

  const installmentEligible = (channel: 'klarna' | 'afterpay'): boolean => {
    if (!policy) return false
    if (!methodEnabled(channel)) return false
    if (policy.ocean_sandbox) return false
    if (oceanBlocked) return false
    const currencies = (policy.installment_currencies ?? []).map((c) =>
      c.trim().toUpperCase()
    )
    const countries = (policy.installment_countries ?? []).map((c) =>
      c.trim().toUpperCase()
    )
    return (
      currencies.includes(normalizedCurrency) &&
      countries.includes(normalizedCountry)
    )
  }

  const channels: ResolvedCardChannel[] = []

  if (methodEnabled('paypal_ppcp')) {
    channels.push({ id: 'paypal_ppcp', blocked: false })
  }
  if (methodEnabled('ocean_card')) {
    channels.push({ id: 'ocean_card', blocked: oceanBlocked })
  }
  if (
    methodEnabled('ocean_applepay') &&
    (applePayHosted || applePaySupported)
  ) {
    channels.push({ id: 'ocean_applepay', blocked: oceanBlocked })
  }
  if (installmentEligible('klarna')) {
    channels.push({ id: 'klarna', blocked: false })
  }
  if (installmentEligible('afterpay')) {
    channels.push({ id: 'afterpay', blocked: false })
  }

  return channels
}

export function resolveFallbackCardProvider(
  channels: ResolvedCardChannel[]
): PaymentCardChannel | null {
  const selectable = channels.filter((c) => !c.blocked)
  if (selectable.length === 0) return null
  return (
    selectable.find((c) => c.id === 'paypal_ppcp')?.id ?? selectable[0].id
  )
}

export function isAllowedOceanRedirectUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return (
      parsed.protocol === 'https:' &&
      parsed.origin === 'https://secure.oceanpayment.com' &&
      parsed.port === '' &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

export function resolveOceanCheckoutUrl(sandbox = false): string {
  return sandbox
    ? 'https://test-secure.oceanpayment.com/gateway/service/pay'
    : 'https://secure.oceanpayment.com/gateway/service/pay'
}

export function submitHostedApplePay(fields: Record<string, string>, sandbox: unknown): void {
  if (typeof sandbox !== 'boolean' || fields.methods !== 'ApplePay' ||
      !fields.signValue || !fields.order_number || !fields.backUrl) {
    throw new Error('Invalid Oceanpayment Apple Pay session')
  }
  submitOceanCheckoutForm(fields, { mode: 'hosted', actionUrl: resolveOceanCheckoutUrl(sandbox) })
}

export function isAllowedOceanEndpoint(rawUrl: string): boolean {
  const safe = toSafeHttpUrl(rawUrl)
  if (!safe) return false
  try {
    const parsed = new URL(safe)
    return (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      ALLOWED_OCEAN_HOSTS.has(parsed.hostname) &&
      parsed.pathname === '/gateway/service/pay'
    )
  } catch {
    return false
  }
}

export function isAllowedPaypalEndpoint(rawUrl: string): boolean {
  const safe = toSafeHttpUrl(rawUrl)
  if (!safe) return false
  try {
    const parsed = new URL(safe)
    return (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      ALLOWED_PAYPAL_HOSTS.has(parsed.hostname)
    )
  } catch {
    return false
  }
}

/**
 * Generates a short non-secret client return reference used to correlate
 * gateway redirects back to sessionStorage without placing sensitive tokens in URLs.
 */
export function createClientReturnRef(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ref_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
  }
  return `ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Builds a same-origin relative callback path guaranteed to exclude any private card token.
 * Points to `/pay/callback` (keeping `/payment/return/` free for the legacy storefront)
 * so cross-site POST form redirects (Oceanpayment) cleanly 303-redirect to `/pay/return`.
 * Note: the backend strips any client `ref` and appends the signed server `return_ref` (`rt_...`).
 */
export function buildSafeReturnPath(
  target: 'card' | 'order',
  ref?: string,
  options?: { cardToken?: string; orderId?: string }
): string {
  const params = new URLSearchParams()
  params.set('target', target)
  if (ref !== undefined) {
    const cleanRef = ref.replace(/[^A-Za-z0-9_-]/g, '')
    if (!cleanRef) {
      throw new Error('A valid return reference is required')
    }
    params.set('ref', cleanRef)
  }
  if (target === 'order' && options?.orderId) {
    params.set('order_id', options.orderId)
  }
  const path = `/pay/callback?${params.toString()}`
  if (options?.cardToken && path.includes(options.cardToken)) {
    throw new Error('Return path must never contain a payment card token')
  }
  if (!/^\/(?!\/)/.test(path) || /[\\\s\x00-\x1f\x7f]/.test(path)) {
    throw new Error('Invalid same-origin return path')
  }
  return path
}

const SAFE_CALLBACK_PARAM_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Normalizes gateway callback query parameters using a strict allowlist for `/pay/return`.
 * Forwards only safe correlation & PayPal confirmation params (`ref`, `target`, `order_id`,
 * `token`, `PayerID`, `cancelled`), discarding any untrusted or arbitrary query/body flags.
 */
export function buildCallbackRedirectLocation(
  searchParams: URLSearchParams
): string {
  const safeParams = new URLSearchParams()

  const rawRef = searchParams.get('ref')?.trim() ?? ''
  if (rawRef && SAFE_CALLBACK_PARAM_PATTERN.test(rawRef)) {
    safeParams.set('ref', rawRef)
  }

  const rawTarget = searchParams.get('target')
  if (rawTarget === 'card' || rawTarget === 'order') {
    safeParams.set('target', rawTarget)
  }

  const rawOrderId = searchParams.get('order_id')?.trim() ?? ''
  if (
    rawOrderId &&
    SAFE_CALLBACK_PARAM_PATTERN.test(rawOrderId) &&
    rawTarget !== 'card'
  ) {
    safeParams.set('order_id', rawOrderId)
  }

  const rawProviderToken = searchParams.get('token')?.trim() ?? ''
  if (rawProviderToken && SAFE_CALLBACK_PARAM_PATTERN.test(rawProviderToken)) {
    safeParams.set('token', rawProviderToken)
  }

  const rawPayerId = searchParams.get('PayerID')?.trim() ?? ''
  if (rawPayerId && SAFE_CALLBACK_PARAM_PATTERN.test(rawPayerId)) {
    safeParams.set('PayerID', rawPayerId)
  }

  const rawCancelled = searchParams.get('cancelled')?.trim().toLowerCase() ?? ''
  if (rawCancelled === '1' || rawCancelled === 'true') {
    safeParams.set('cancelled', '1')
  }

  const query = safeParams.toString()
  return query ? `/pay/return?${query}` : '/pay/return'
}

// --- Oceanpayment Hosted Billing Address Validation & Hashing ---

function cleanHostedText(value: string | undefined): string {
  return String(value ?? '').replace(/["'<>]/g, '').trim()
}

function codePointLength(value: string): number {
  return Array.from(value).length
}

function isSimpleEmailAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}

/**
 * Strips unknown fields and trims values to strictly match backend `billingKeys`.
 */
export function sanitizeBillingAddress(
  input: Partial<BillingAddressInput>,
  options: { includeEmail?: boolean } = {}
): BillingAddressInput {
  const { includeEmail = true } = options
  const allowedKeys: (keyof BillingAddressInput)[] = [
    'first_name',
    'last_name',
    ...(includeEmail ? (['email'] as const) : []),
    'address_1',
    'address_2',
    'phone',
    'country_code',
    'province',
    'city',
    'postal_code',
  ]
  const out: Record<string, string> = {}
  for (const key of allowedKeys) {
    const val = input[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed) {
        out[key] =
          key === 'country_code'
            ? trimmed.toUpperCase()
            : key === 'email'
              ? trimmed.toLowerCase()
              : trimmed
      }
    }
  }
  return {
    first_name: out.first_name ?? '',
    last_name: out.last_name ?? '',
    ...(out.email ? { email: out.email } : {}),
    address_1: out.address_1 ?? '',
    phone: out.phone ?? '',
    country_code: out.country_code ?? 'US',
    ...(out.address_2 ? { address_2: out.address_2 } : {}),
    ...(out.city ? { city: out.city } : {}),
    ...(out.province ? { province: out.province } : {}),
    ...(out.postal_code ? { postal_code: out.postal_code } : {}),
  }
}

export type BillingValidationErrors = Partial<
  Record<keyof BillingAddressInput, string>
>

/**
 * Validates billing details against backend Oceanpayment Hosted Page rules
 * (`apps/backend/src/modules/oceanpayment/session.ts:oceanHostedBillingFields`).
 */
export function validateBillingAddressFields(
  input: Partial<BillingAddressInput>,
  options: { requireEmail?: boolean; requireCityAndPostal?: boolean } = {}
): BillingValidationErrors {
  const { requireEmail = false, requireCityAndPostal = false } = options
  const clean = sanitizeBillingAddress(input, { includeEmail: true })
  const errors: BillingValidationErrors = {}

  const firstName = cleanHostedText(clean.first_name)
  const lastName = cleanHostedText(clean.last_name)
  const email = (clean.email ?? '').trim()
  const address1 = cleanHostedText(clean.address_1)
  const phone = cleanHostedText(clean.phone)
  const combinedAddress = [clean.address_1, clean.address_2]
    .filter(Boolean)
    .join(' ')

  if (!firstName) {
    errors.first_name = 'Enter the cardholder first name.'
  } else if (codePointLength(firstName) > 50) {
    errors.first_name = 'First name must be 50 characters or fewer.'
  }

  if (!lastName) {
    errors.last_name = 'Enter the cardholder last name.'
  } else if (codePointLength(lastName) > 50) {
    errors.last_name = 'Last name must be 50 characters or fewer.'
  }

  if (requireEmail && !email) {
    errors.email = 'Enter the payer email address for card verification.'
  } else if (email) {
    if (codePointLength(email) > 50) {
      errors.email = 'Billing email must be 50 characters or fewer.'
    } else if (!isSimpleEmailAddress(email)) {
      errors.email = 'Enter a valid billing email address.'
    }
  }

  if (!phone) {
    errors.phone = 'Enter a contact phone number for verification.'
  } else if (codePointLength(clean.phone) > 50) {
    errors.phone = 'Phone number must be 50 characters or fewer.'
  }

  if (!/^[A-Z]{2}$/.test(clean.country_code)) {
    errors.country_code = 'Select a valid 2-letter billing country.'
  }

  if (!address1) {
    errors.address_1 = 'Enter your billing street address.'
  } else if (codePointLength(combinedAddress) > 500) {
    errors.address_1 =
      'Combined street address lines must be 500 characters or fewer.'
  }

  if (
    (clean.country_code === 'US' || clean.country_code === 'CA') &&
    !(clean.province ?? '').trim()
  ) {
    errors.province =
      clean.country_code === 'US'
        ? 'State is required for United States billing addresses.'
        : 'Province is required for Canada billing addresses.'
  } else if (clean.province && codePointLength(clean.province) > 100) {
    errors.province = 'State / Province must be 100 characters or fewer.'
  }

  if (requireCityAndPostal && !(clean.city ?? '').trim()) {
    errors.city = 'Enter your billing city.'
  } else if (clean.city && codePointLength(clean.city) > 500) {
    errors.city = 'City must be 500 characters or fewer.'
  }

  if (requireCityAndPostal && !(clean.postal_code ?? '').trim()) {
    errors.postal_code = 'Enter your ZIP / postal code.'
  } else if (clean.postal_code && codePointLength(clean.postal_code) > 50) {
    errors.postal_code = 'ZIP / Postal code must be 50 characters or fewer.'
  }

  return errors
}

export function validateBillingAddress(
  input: Partial<BillingAddressInput>,
  options: { requireEmail?: boolean } = {}
): string | null {
  const fieldErrors = validateBillingAddressFields(input, options)
  const firstError = Object.values(fieldErrors)[0]
  return firstError ?? null
}

/**
 * Computes a deterministic, non-reversible hex digest of the canonicalized billing address
 * so idempotency fingerprints reflect billing edits (including payer email) without storing raw PII.
 */
export function hashBillingAddress(input: Partial<BillingAddressInput>): string {
  const sanitized = sanitizeBillingAddress(input, { includeEmail: true })
  const canonical = JSON.stringify({
    first_name: sanitized.first_name,
    last_name: sanitized.last_name,
    email: sanitized.email ?? '',
    address_1: sanitized.address_1,
    address_2: sanitized.address_2 ?? '',
    phone: sanitized.phone,
    country_code: sanitized.country_code,
    province: sanitized.province ?? '',
    city: sanitized.city ?? '',
    postal_code: sanitized.postal_code ?? '',
  })

  // Dual 32-bit FNV-1a digest (64-bit hex output), pure synchronous JS.
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}`
}

// --- Wave 1 Card Payment Contact v1 Validation & Non-PII Fingerprinting ---

export interface CardPaymentAddressFormState {
  first_name: string
  last_name: string
  address_1: string
  address_2: string
  city: string
  province: string
  postal_code: string
  country_code: string
  phone: string
}

export type CardPaymentAddressErrors = Partial<
  Record<keyof CardPaymentAddressFormState, string>
>

export const EMPTY_CARD_PAYMENT_ADDRESS: CardPaymentAddressFormState = {
  first_name: '',
  last_name: '',
  address_1: '',
  address_2: '',
  city: '',
  province: '',
  postal_code: '',
  country_code: 'US',
  phone: '',
}

const CARD_OCEAN_ADDRESS_LIMITS: Record<
  keyof CardPaymentAddressFormState,
  number
> = {
  first_name: 50,
  last_name: 50,
  address_1: 500,
  address_2: 250,
  city: 500,
  province: 100,
  postal_code: 50,
  country_code: 2,
  phone: 50,
}

const CARD_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const CARD_US_ZIP_RE = /^\d{5}(?:-?\d{4})?$/
const CARD_CA_POSTAL_RE = /^[a-z]\d[a-z][ -]?\d[a-z]\d$/i
const CARD_GENERAL_POSTAL_RE = /^[\p{L}\p{N}][\p{L}\p{N} -]*$/u

function hashDeterministicHex(canonical: string): string {
  // Four independent 32-bit FNV-1a/mix lanes (128-bit lowercase hex), synchronous, zero raw PII.
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  let h3 = 0x9e3779b9
  let h4 = 0x85ebca6b
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
    h3 ^= ch + ((i >>> 3) & 0xff)
    h3 = Math.imul(h3, 0xc2b2ae35)
    h4 ^= (ch << 1) ^ (i & 0x7f)
    h4 = Math.imul(h4, 0x27d4eb2f)
  }
  return [h1, h2, h3, h4]
    .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
    .join('')
}

/**
 * Strips unknown keys and returns the exact 9 whitelisted Wave 1 `CardPaymentAddress` keys
 * with trimmed text and lowercased 2-letter `country_code`.
 */
export function normalizeCardPaymentAddress(
  input: Partial<CardPaymentAddress>
): CardPaymentAddress {
  return {
    first_name: (input.first_name ?? '').trim(),
    last_name: (input.last_name ?? '').trim(),
    address_1: (input.address_1 ?? '').trim(),
    address_2: (input.address_2 ?? '').trim(),
    city: (input.city ?? '').trim(),
    province: (input.province ?? '').trim(),
    postal_code: (input.postal_code ?? '').trim(),
    country_code: (input.country_code ?? '').trim().toLowerCase(),
    phone: (input.phone ?? '').trim(),
  }
}

export function validateCardPaymentEmail(
  email: string,
  provider: CustomProvider
): string | null {
  if (CARD_CONTROL_CHAR_RE.test(email)) {
    return 'Enter a valid email address.'
  }
  const ocean = isOceanProvider(provider)
  const clean = email.trim().toLowerCase()
  if (!clean) {
    return 'Enter the payer email address.'
  }
  const maxLen = ocean ? 50 : 254
  if (codePointLength(clean) > maxLen) {
    return ocean
      ? 'Email address must be 50 characters or fewer for this payment method.'
      : 'Email address must be 254 characters or fewer.'
  }
  const [local, domain, extra] = clean.split('@')
  if (
    !domain ||
    extra !== undefined ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !domain.includes('.') ||
    domain
      .split('.')
      .some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  ) {
    return 'Enter a valid email address.'
  }
  if (ocean && local.includes("'")) {
    return 'Email address cannot include apostrophes for this payment method.'
  }
  return null
}

export function validateCardPaymentAddressFields(
  input: Partial<CardPaymentAddress>,
  provider: CustomProvider
): CardPaymentAddressErrors {
  const ocean = isOceanProvider(provider)
  const errors: CardPaymentAddressErrors = {}
  const rawRecord = input as Record<string, unknown>
  const limitFor = (key: keyof CardPaymentAddressFormState) =>
    ocean ? CARD_OCEAN_ADDRESS_LIMITS[key] : 200

  const allKeys: Array<keyof CardPaymentAddressFormState> = [
    'country_code',
    'first_name',
    'last_name',
    'address_1',
    'address_2',
    'city',
    'province',
    'postal_code',
    'phone',
  ]
  for (const key of allKeys) {
    const rawVal = rawRecord[key]
    if (typeof rawVal === 'string' && CARD_CONTROL_CHAR_RE.test(rawVal)) {
      errors[key] = 'Remove invalid characters.'
    }
  }

  const clean = normalizeCardPaymentAddress(input)
  const us = clean.country_code === 'us'
  const ca = clean.country_code === 'ca'

  if (!errors.country_code && !/^[a-z]{2}$/.test(clean.country_code)) {
    errors.country_code = 'Select a valid country or region.'
  }

  if (!errors.first_name) {
    if (!clean.first_name || (ocean && !cleanHostedText(clean.first_name))) {
      errors.first_name = 'Enter a first name.'
    } else if (codePointLength(clean.first_name) > limitFor('first_name')) {
      errors.first_name = `First name must be ${limitFor('first_name')} characters or fewer.`
    }
  }

  if (!errors.last_name) {
    if (!clean.last_name || (ocean && !cleanHostedText(clean.last_name))) {
      errors.last_name = 'Enter a last name.'
    } else if (codePointLength(clean.last_name) > limitFor('last_name')) {
      errors.last_name = `Last name must be ${limitFor('last_name')} characters or fewer.`
    }
  }

  if (!errors.address_2 && clean.address_2) {
    if (codePointLength(clean.address_2) > limitFor('address_2')) {
      errors.address_2 = `Apartment or suite must be ${limitFor('address_2')} characters or fewer.`
    }
  }

  if (!errors.address_1) {
    const joinedStreet = [clean.address_1, clean.address_2]
      .filter(Boolean)
      .join(' ')
    if (!clean.address_1 || (ocean && !cleanHostedText(clean.address_1))) {
      errors.address_1 = 'Enter a street address.'
    } else if (codePointLength(clean.address_1) > limitFor('address_1')) {
      errors.address_1 = `Street address must be ${limitFor('address_1')} characters or fewer.`
    } else if (ocean && codePointLength(joinedStreet) > 500) {
      errors.address_1 =
        'Combined street address lines must be 500 characters or fewer.'
    }
  }

  if (!errors.city) {
    if (!clean.city) {
      errors.city = 'Enter a city.'
    } else if (codePointLength(clean.city) > limitFor('city')) {
      errors.city = `City must be ${limitFor('city')} characters or fewer.`
    }
  }

  if (!errors.province) {
    if ((us || ca) && !clean.province) {
      errors.province = us ? 'Select a state.' : 'Select a province.'
    } else if (
      clean.province &&
      codePointLength(clean.province) > limitFor('province')
    ) {
      errors.province = `State / Province must be ${limitFor('province')} characters or fewer.`
    }
  }

  if (!errors.postal_code) {
    if ((ocean || us || ca) && !clean.postal_code) {
      errors.postal_code = us ? 'Enter a ZIP code.' : 'Enter a postal code.'
    } else if (clean.postal_code) {
      if (codePointLength(clean.postal_code) > limitFor('postal_code')) {
        errors.postal_code = `ZIP / Postal code must be ${limitFor('postal_code')} characters or fewer.`
      } else if (!CARD_GENERAL_POSTAL_RE.test(clean.postal_code)) {
        errors.postal_code = 'Enter a valid postal code.'
      } else if (us && !CARD_US_ZIP_RE.test(clean.postal_code)) {
        errors.postal_code = 'Enter a valid 5-digit or 9-digit US ZIP code.'
      } else if (ca && !CARD_CA_POSTAL_RE.test(clean.postal_code)) {
        errors.postal_code =
          'Enter a valid Canadian postal code (e.g. M5V 3L9).'
      }
    }
  }

  if (!errors.phone) {
    if (!clean.phone || (ocean && !cleanHostedText(clean.phone))) {
      errors.phone = 'Enter a phone number.'
    } else if (codePointLength(clean.phone) > limitFor('phone')) {
      errors.phone = `Phone number must be ${limitFor('phone')} characters or fewer.`
    }
  }

  return errors
}

export interface CardPaymentContactValidationResult {
  emailError: string | null
  shippingErrors: CardPaymentAddressErrors
  billingErrors: CardPaymentAddressErrors
  firstError: string | null
  normalized: CardPaymentContactV1 | null
}

/**
 * Validates card payment contact & address fields for the selected payment channel
 * and cross-checks directly against `@d4u/contracts#assertCardPaymentContact`.
 */
export function validateCardPaymentContact(
  input: {
    email: string
    same_address: boolean
    shipping_address: CardPaymentAddressFormState
    billing_address: CardPaymentAddressFormState
  },
  provider: CustomProvider
): CardPaymentContactValidationResult {
  let emailError = validateCardPaymentEmail(input.email, provider)
  const shippingErrors = validateCardPaymentAddressFields(
    input.shipping_address,
    provider
  )
  const billingErrors: CardPaymentAddressErrors = input.same_address
    ? {}
    : validateCardPaymentAddressFields(input.billing_address, provider)

  const effectiveBillingCountry = (
    input.same_address
      ? input.shipping_address.country_code
      : input.billing_address.country_code
  )
    .trim()
    .toLowerCase()

  if (
    isOceanInstallmentProvider(provider) &&
    effectiveBillingCountry !== 'us'
  ) {
    const msg = 'Klarna and Afterpay require a United States billing address.'
    if (input.same_address) {
      if (!shippingErrors.country_code) shippingErrors.country_code = msg
    } else if (!billingErrors.country_code) {
      billingErrors.country_code = msg
    }
  }

  let normalized: CardPaymentContactV1 | null = null
  const hasFieldError =
    Boolean(emailError) ||
    Object.keys(shippingErrors).length > 0 ||
    Object.keys(billingErrors).length > 0

  if (!hasFieldError) {
    try {
      const candidate: Record<string, unknown> = {
        contact_version: 1,
        email: input.email,
        same_address: input.same_address,
        shipping_address: normalizeCardPaymentAddress(input.shipping_address),
        ...(input.same_address
          ? {}
          : {
              billing_address: normalizeCardPaymentAddress(
                input.billing_address
              ),
            }),
      }
      normalized =
        assertCardPaymentContact(candidate, provider as CardPaymentChannel) ??
        null
    } catch (err) {
      if (err instanceof ContractValidationError) {
        const field =
          typeof err.details?.field === 'string' ? err.details.field : ''
        if (field === 'email') {
          emailError = 'Enter a valid email address.'
        } else if (field.startsWith('shipping_address.')) {
          const key = field.slice(
            'shipping_address.'.length
          ) as keyof CardPaymentAddressFormState
          shippingErrors[key] = 'Please check this field.'
        } else if (field.startsWith('billing_address.')) {
          const key = field.slice(
            'billing_address.'.length
          ) as keyof CardPaymentAddressFormState
          if (input.same_address) {
            shippingErrors[key] = 'Please check this field.'
          } else {
            billingErrors[key] = 'Please check this field.'
          }
        } else {
          emailError = 'Please review your contact and address details.'
        }
      } else {
        emailError = 'Please review your contact and address details.'
      }
    }
  }

  const firstShippingError = Object.values(shippingErrors)[0] ?? null
  const firstBillingError = Object.values(billingErrors)[0] ?? null
  const firstError = emailError || firstShippingError || firstBillingError

  return {
    emailError,
    shippingErrors,
    billingErrors,
    firstError,
    normalized,
  }
}

/**
 * Deterministic, non-reversible hex digest of canonicalized Wave 1 card payment contact
 * (version, email, same_address, shipping_address, effective billing_address) with zero raw PII.
 */
export function hashCardPaymentContact(contact: CardPaymentContactV1): string {
  const canonical = JSON.stringify({
    contact_version: contact.contact_version,
    email: contact.email.trim().toLowerCase(),
    same_address: contact.same_address,
    shipping_address: normalizeCardPaymentAddress(contact.shipping_address),
    billing_address: normalizeCardPaymentAddress(contact.billing_address),
  })
  return hashDeterministicHex(canonical)
}

/**
 * Builds the browser retry/idempotency fingerprint for a Wave 1 card payment attempt.
 * Includes hashed card token, card number, provider, sorted selections, and hashed
 * normalized contact (version, email, same_address, shipping, effective billing) with zero raw PII.
 */
export function buildCardPaymentAttemptFingerprint(params: {
  cardNo: string
  cardToken: string
  provider: CustomProvider
  oceanMode?: CardOceanMode
  selectedOrderIds: string[]
  contact: CardPaymentContactV1
}): string {
  return JSON.stringify({
    card_no: params.cardNo,
    card_token_hash: hashDeterministicHex(params.cardToken),
    provider: params.provider,
    ...(params.oceanMode === 'embedded' ? { ocean_mode: 'embedded' } : {}),
    selected: [...params.selectedOrderIds].sort(),
    contact_version: params.contact.contact_version,
    contact_hash: hashCardPaymentContact(params.contact),
  })
}

// --- SessionStorage Availability Preflight ---

export function assertSessionStorageAvailable(
  storage: StorageLike | null = defaultSessionStorage()
): StorageLike {
  if (!storage) {
    throw new StoreApiError(
      0,
      'STORAGE_UNAVAILABLE',
      'Browser session storage is required to verify your payment upon return. Please enable session storage in this browser tab and try again.'
    )
  }
  try {
    const probeVal = `ok_${Date.now()}`
    storage.setItem(STORAGE_PROBE_KEY, probeVal)
    const readBack = storage.getItem(STORAGE_PROBE_KEY)
    storage.removeItem(STORAGE_PROBE_KEY)
    if (readBack !== probeVal) {
      throw new Error('Probe mismatch')
    }
    return storage
  } catch {
    throw new StoreApiError(
      0,
      'STORAGE_UNAVAILABLE',
      'Browser session storage is blocked or full in this tab. Please allow session storage or exit private restrictions before continuing to checkout.'
    )
  }
}

// --- Legacy SessionStorage Cleanup (Customer Auth Lives Strictly in HttpOnly BFF Cookies) ---

/**
 * Purges any leftover legacy browser sessionStorage customer JWT keys without touching
 * pending payment return contexts (`d4u_pi_ctx:*`, `d4u_pi_ref:*`, `d4u_idem:*`).
 */
export function clearLegacyCustomerSessionStorage(
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  try {
    storage.removeItem(LEGACY_CUSTOMER_TOKEN_KEY)
    storage.removeItem(LEGACY_CUSTOMER_EMAIL_KEY)
  } catch {
    // Ignore storage removal errors.
  }
}

// --- SessionStorage: Pending Payment Context (Strict Matching, No Latest Fallback) ---

export function savePaymentContext(
  ctx: PendingPaymentContext,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  const targetStorage = assertSessionStorageAvailable(storage)
  const serialized = JSON.stringify(ctx)
  try {
    targetStorage.setItem(PAYMENT_CTX_INTENT_PREFIX + ctx.intent_id, serialized)
    if (ctx.ref) {
      targetStorage.setItem(PAYMENT_CTX_REF_PREFIX + ctx.ref, serialized)
    }
  } catch {
    throw new StoreApiError(
      0,
      'STORAGE_UNAVAILABLE',
      'Could not save your checkout verification reference in this browser tab. Please free browser storage and try again.'
    )
  }
}

function parseStoredContext(raw: string | null): PendingPaymentContext | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<PendingPaymentContext>
    if (
      !parsed ||
      typeof parsed.intent_id !== 'string' ||
      !parsed.intent_id ||
      (parsed.target !== 'card' && parsed.target !== 'order')
    ) {
      return null
    }
    return parsed as PendingPaymentContext
  } catch {
    return null
  }
}

/**
 * Strictly resolves a pending payment context by `intentId` and/or `ref`.
 * - Empty lookup (`!intentId && !ref`) ALWAYS returns `null` (never guesses the latest payment).
 * - When both `intentId` and `ref` are supplied, they MUST cross-match the exact same `intent_id`
 *   and `ref`, otherwise returns `null` to prevent cross-payment capture confusion.
 */
export function resolvePaymentContext(
  lookup: { intentId?: string | null; ref?: string | null },
  storage: StorageLike | null = defaultSessionStorage()
): PendingPaymentContext | null {
  if (!storage) return null

  const cleanIntentId = lookup.intentId?.trim() || null
  const cleanRef = lookup.ref?.trim() || null

  if (!cleanIntentId && !cleanRef) {
    return null
  }

  let byIntent: PendingPaymentContext | null = null
  let byRef: PendingPaymentContext | null = null

  try {
    if (cleanIntentId) {
      byIntent = parseStoredContext(
        storage.getItem(PAYMENT_CTX_INTENT_PREFIX + cleanIntentId)
      )
    }
    if (cleanRef) {
      byRef = parseStoredContext(
        storage.getItem(PAYMENT_CTX_REF_PREFIX + cleanRef)
      )
    }
  } catch {
    return null
  }

  if (cleanIntentId && cleanRef) {
    if (byIntent && byRef) {
      if (byIntent.intent_id !== byRef.intent_id) return null
      if (byIntent.ref && byIntent.ref !== cleanRef) return null
      if (byRef.intent_id !== cleanIntentId) return null
      return byIntent
    }
    if (byIntent) {
      return byIntent.ref === cleanRef ? byIntent : null
    }
    if (byRef) {
      return byRef.intent_id === cleanIntentId ? byRef : null
    }
    return null
  }

  if (cleanIntentId) {
    return byIntent && byIntent.intent_id === cleanIntentId ? byIntent : null
  }

  return byRef && byRef.ref === cleanRef ? byRef : null
}

export function clearPaymentContext(
  ctx: Pick<PendingPaymentContext, 'intent_id' | 'ref'>,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  try {
    const storedByIntent = parseStoredContext(
      storage.getItem(PAYMENT_CTX_INTENT_PREFIX + ctx.intent_id)
    )
    if (!storedByIntent || storedByIntent.intent_id === ctx.intent_id) {
      storage.removeItem(PAYMENT_CTX_INTENT_PREFIX + ctx.intent_id)
    }
    if (ctx.ref) {
      const storedByRef = parseStoredContext(
        storage.getItem(PAYMENT_CTX_REF_PREFIX + ctx.ref)
      )
      if (!storedByRef || storedByRef.intent_id === ctx.intent_id) {
        storage.removeItem(PAYMENT_CTX_REF_PREFIX + ctx.ref)
      }
    }
  } catch {
    // Ignore storage removal errors.
  }
}

export interface CardPaymentHandoff {
  ref: string
  intentId: string
  attemptRef: string
  /** The SDK may have submitted payment. Refresh must not request cancellation. */
  verificationOnly?: true
}

export function saveCardPaymentHandoff(
  cardToken: string,
  handoff: CardPaymentHandoff,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  try {
    storage?.setItem('d4u_card_handoff:' + cardToken, JSON.stringify(handoff))
  } catch {
    // The checkout page can still verify a return restored from the back-forward cache.
  }
}

export function readCardPaymentHandoff(
  cardToken: string,
  storage: StorageLike | null = defaultSessionStorage()
): CardPaymentHandoff | null {
  try {
    const saved = JSON.parse(storage?.getItem('d4u_card_handoff:' + cardToken) ?? 'null')
    return typeof saved?.ref === 'string' && typeof saved?.intentId === 'string' &&
      typeof saved?.attemptRef === 'string' ? saved : null
  } catch {
    return null
  }
}

export function clearCardPaymentHandoff(
  cardToken: string,
  intentId: string,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  try {
    if (readCardPaymentHandoff(cardToken, storage)?.intentId === intentId) {
      storage?.removeItem('d4u_card_handoff:' + cardToken)
    }
  } catch {
    // Ignore an unavailable browser store.
  }
}

// --- SessionStorage: Stable Idempotency Key Lifecycle ---

interface StoredIdempotencyRecord {
  fingerprint: string
  key: string
  return_ref: string
}

function generateIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`
  return `${prefix}_${rand}`.slice(0, 120)
}

function normalizeAttemptFingerprint(fingerprint: string): string {
  try {
    const parsed = JSON.parse(fingerprint) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fingerprint
    }
    const record = { ...(parsed as Record<string, unknown>) }
    const provider = record.provider
    const isPaypal =
      provider === 'paypal_ppcp' || provider === 'paypal_pay_in_4'
    if (
      isPaypal &&
      (record.billing_hash === '' || record.billing_hash === undefined)
    ) {
      delete record.billing_hash
    }
    if (
      record.overrides !== undefined &&
      record.overrides !== null &&
      typeof record.overrides === 'object' &&
      !Array.isArray(record.overrides) &&
      Object.keys(record.overrides as Record<string, unknown>).length === 0
    ) {
      delete record.overrides
    }
    return JSON.stringify(record)
  } catch {
    return fingerprint
  }
}

/**
 * Reuses the exact same idempotency_key + return_ref when retrying an identical
 * payment attempt (e.g., after an ambiguous network drop), while issuing a fresh
 * key whenever selection, amounts, provider, or billing digest changes.
 * For PayPal attempts, ignores legacy/empty `billing_hash` differences across upgrades.
 */
export function getOrCreatePaymentAttempt(
  scopeKey: string,
  fingerprint: string,
  storage: StorageLike | null = defaultSessionStorage()
): { idempotencyKey: string; returnRef: string } {
  const targetStorage = assertSessionStorageAvailable(storage)
  const storageKey = IDEMPOTENCY_PREFIX + scopeKey
  const normalizedIncoming = normalizeAttemptFingerprint(fingerprint)

  try {
    const raw = targetStorage.getItem(storageKey)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredIdempotencyRecord>
      if (
        typeof parsed.fingerprint === 'string' &&
        normalizeAttemptFingerprint(parsed.fingerprint) === normalizedIncoming &&
        typeof parsed.key === 'string' &&
        parsed.key.length > 0 &&
        typeof parsed.return_ref === 'string' &&
        parsed.return_ref.length > 0
      ) {
        return { idempotencyKey: parsed.key, returnRef: parsed.return_ref }
      }
    }
  } catch {
    // Ignore malformed storage entry and generate a new record.
  }

  const next: StoredIdempotencyRecord = {
    fingerprint: normalizedIncoming,
    key: generateIdempotencyKey('d4u_web'),
    return_ref: createClientReturnRef(),
  }
  try {
    targetStorage.setItem(storageKey, JSON.stringify(next))
  } catch {
    throw new StoreApiError(
      0,
      'STORAGE_UNAVAILABLE',
      'Could not persist checkout idempotency state in this browser tab. Please free browser storage and try again.'
    )
  }
  return { idempotencyKey: next.key, returnRef: next.return_ref }
}

/**
 * Clears the stored payment attempt for `scopeKey`.
 * When `match` is provided (`returnRef` or `key`), only removes the stored entry if it
 * matches that exact attempt so an earlier settled/expired return never wipes a newer attempt.
 */
export function clearPaymentAttempt(
  scopeKey: string,
  match?: { returnRef?: string; key?: string },
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  const storageKey = IDEMPOTENCY_PREFIX + scopeKey
  try {
    if (match && (match.returnRef || match.key)) {
      const raw = storage.getItem(storageKey)
      if (!raw) return
      const parsed = JSON.parse(raw) as Partial<StoredIdempotencyRecord>
      if (match.returnRef && parsed.return_ref !== match.returnRef) return
      if (match.key && parsed.key !== match.key) return
    }
    storage.removeItem(storageKey)
  } catch {
    // Ignore malformed/storage errors.
  }
}

export interface CapturedReviewLock {
  message: string
  reference: string
  intent_id?: string
  created_at: string
}

export function saveCapturedReviewLock(
  cardToken: string,
  lock: CapturedReviewLock,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  const cleanToken = cardToken.trim()
  if (!cleanToken || !storage) return
  try {
    storage.setItem(
      CAPTURED_REVIEW_LOCK_PREFIX + cleanToken,
      JSON.stringify(lock)
    )
  } catch {
    // Ignore restricted WebView / private storage failures; component state lock still applies.
  }
}

export function readCapturedReviewLock(
  cardToken: string,
  storage: StorageLike | null = defaultSessionStorage()
): CapturedReviewLock | null {
  const cleanToken = cardToken.trim()
  if (!cleanToken || !storage) return null
  try {
    const raw = storage.getItem(CAPTURED_REVIEW_LOCK_PREFIX + cleanToken)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CapturedReviewLock>
    if (
      !parsed ||
      typeof parsed.message !== 'string' ||
      !parsed.message.trim()
    ) {
      return null
    }
    return {
      message: parsed.message,
      reference: typeof parsed.reference === 'string' ? parsed.reference : '',
      ...(typeof parsed.intent_id === 'string' && parsed.intent_id.trim()
        ? { intent_id: parsed.intent_id.trim() }
        : {}),
      created_at:
        typeof parsed.created_at === 'string'
          ? parsed.created_at
          : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function clearCapturedReviewLock(
  cardToken: string,
  storage: StorageLike | null = defaultSessionStorage(),
  match?: { intentId?: string }
): void {
  const cleanToken = cardToken.trim()
  if (!cleanToken || !storage) return
  try {
    if (match?.intentId) {
      const existing = readCapturedReviewLock(cleanToken, storage)
      if (existing?.intent_id && existing.intent_id !== match.intentId) {
        return
      }
    }
    storage.removeItem(CAPTURED_REVIEW_LOCK_PREFIX + cleanToken)
  } catch {
    // Ignore storage removal errors.
  }
}

export interface ShippingConflictLock {
  conflictedShippingIds: string[]
  created_at: string
}

export function saveShippingConflictLock(
  cardToken: string,
  lock: ShippingConflictLock,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  const cleanToken = cardToken.trim()
  if (!cleanToken || !storage) return
  const cleanIds = Array.from(
    new Set(
      lock.conflictedShippingIds
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter(Boolean)
    )
  ).sort()
  if (cleanIds.length === 0) return
  try {
    storage.setItem(
      SHIPPING_CONFLICT_LOCK_PREFIX + cleanToken,
      JSON.stringify({
        conflictedShippingIds: cleanIds,
        created_at: lock.created_at || new Date().toISOString(),
      })
    )
  } catch {
    // Ignore restricted WebView / private storage failures; component state lock still applies.
  }
}

export function readShippingConflictLock(
  cardToken: string,
  storage: StorageLike | null = defaultSessionStorage()
): ShippingConflictLock | null {
  const cleanToken = cardToken.trim()
  if (!cleanToken || !storage) return null
  try {
    const raw = storage.getItem(SHIPPING_CONFLICT_LOCK_PREFIX + cleanToken)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ShippingConflictLock>
    if (!parsed || !Array.isArray(parsed.conflictedShippingIds)) return null
    const cleanIds = Array.from(
      new Set(
        parsed.conflictedShippingIds
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean)
      )
    ).sort()
    if (cleanIds.length === 0) return null
    return {
      conflictedShippingIds: cleanIds,
      created_at:
        typeof parsed.created_at === 'string'
          ? parsed.created_at
          : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function clearShippingConflictLock(
  cardToken: string,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  const cleanToken = cardToken.trim()
  if (!cleanToken || !storage) return
  try {
    storage.removeItem(SHIPPING_CONFLICT_LOCK_PREFIX + cleanToken)
  } catch {
    // Ignore storage removal errors.
  }
}

export interface MemoryPaymentAttempt {
  fingerprint: string
  idempotencyKey: string
  returnRef: string
}

/**
 * Resolves a stable payment attempt using sessionStorage when available, falling back
 * to an in-memory map when restricted in-app WebViews block sessionStorage.
 */
export function getOrCreateCardPaymentAttempt(
  scopeKey: string,
  fingerprint: string,
  inMemoryAttempts: Map<string, MemoryPaymentAttempt>,
  storage: StorageLike | null = defaultSessionStorage()
): { idempotencyKey: string; returnRef: string } {
  try {
    return getOrCreatePaymentAttempt(scopeKey, fingerprint, storage)
  } catch {
    const normalized = normalizeAttemptFingerprint(fingerprint)
    const existing = inMemoryAttempts.get(scopeKey)
    if (existing && existing.fingerprint === normalized) {
      return {
        idempotencyKey: existing.idempotencyKey,
        returnRef: existing.returnRef,
      }
    }
    const freshRef = createClientReturnRef()
    const freshKey = `d4u_web_${freshRef.replace(/^ref_/, '')}`
    inMemoryAttempts.set(scopeKey, {
      fingerprint: normalized,
      idempotencyKey: freshKey,
      returnRef: freshRef,
    })
    return { idempotencyKey: freshKey, returnRef: freshRef }
  }
}

/**
 * Clears both sessionStorage and matching in-memory payment attempt entries for `scopeKey`.
 */
export function clearCardPaymentAttempt(
  scopeKey: string,
  inMemoryAttempts: Map<string, MemoryPaymentAttempt>,
  match?: { returnRef?: string; key?: string },
  storage: StorageLike | null = defaultSessionStorage()
): void {
  clearPaymentAttempt(scopeKey, match, storage)
  const existing = inMemoryAttempts.get(scopeKey)
  if (!existing) return
  if (match?.returnRef && existing.returnRef !== match.returnRef) return
  if (match?.key && existing.idempotencyKey !== match.key) return
  inMemoryAttempts.delete(scopeKey)
}

/**
 * Returns true ONLY for explicit 409 card/intent conflict errors where the prior attempt
 * cannot proceed (expired/closed intent, combined card conflicts, etc.), while preserving
 * idempotency keys on network timeouts, 5xx, 429, or indeterminate states.
 */
export function shouldClearCardAttemptOnConflict(err: unknown): boolean {
  if (!(err instanceof StoreApiError) || err.status !== 409) {
    return false
  }
  return (
    err.code !== 'PAYMENT_PENDING' &&
    err.code !== 'SESSION_NOT_READY' &&
    err.code !== 'UNALLOCATED_NEEDS_REFUND' &&
    err.code !== 'CAPTURE_REFUNDED'
  )
}

// --- Error & Conflict Copy Mapping (365D4U Fine Jewelry Client Tone) ---

export function describeConflictReason(reason: string): string {
  switch (reason) {
    case 'ORDER_ALREADY_PAID_IN_FULL':
      return 'This bespoke piece has already been paid in full.'
    case 'ORDER_ALREADY_PROMOTED':
      return 'This custom design has already received its initial payment and moved into studio tracking.'
    case 'ORDER_SHIPPED':
      return 'This custom order has already shipped and is no longer payable. Please deselect it to continue.'
    case 'ORDER_CANCELLED':
      return 'This custom order has been cancelled and is no longer payable.'
    case 'AMOUNT_EXCEEDS_REMAINING_BALANCE':
      return 'The payment amount for this piece exceeds its latest remaining balance.'
    case 'REMAINING_BALANCE_CHANGED':
      return 'The remaining balance on this custom order changed after this payment card was issued.'
    case 'CARD_EXPIRED':
      return 'This concierge payment card has expired.'
    case 'CARD_NOT_PAYABLE':
      return 'This payment card is no longer open for payment.'
    case 'CURRENCY_MISMATCH':
      return 'The order currency does not match this payment card.'
    case 'CUSTOMER_MISMATCH':
      return 'Order ownership could not be matched to this payment card.'
    case 'ORDER_NOT_FOUND':
      return 'One of the bespoke pieces on this card could not be found.'
    case 'DUPLICATE_ORDER_IN_CARD':
      return 'A duplicate custom order appeared in the payment selection.'
    default:
      return 'Order details changed after this payment card was prepared. Adjust the affected item or contact your jewelry advisor for a fresh link.'
  }
}

export function describeStoreError(
  error: unknown,
  options: { phase?: 'checkout' | 'capture' } = {}
): string {
  const isCapture = options.phase === 'capture'

  if (error instanceof StoreApiError) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      const waitHint =
        typeof error.retryAfterSeconds === 'number' && error.retryAfterSeconds > 0
          ? ` Please wait ${error.retryAfterSeconds} second${error.retryAfterSeconds === 1 ? '' : 's'} and try again.`
          : ' Please wait a moment and try again.'
      return `Too many verification requests.${waitHint}`
    }
    switch (error.code) {
      case 'UNAUTHORIZED':
        return 'Your private client session has expired. Please sign in to continue.'
      case 'AUTH_REQUIRED':
        return 'Sign in with the order owner account to confirm this single-order payment.'
      case 'NOT_FOUND':
        return isCapture
          ? `This payment confirmation link is invalid or has expired. Please check your payment link or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
          : 'This payment link could not be found or is no longer active.'
      case 'INVALID_PAYMENT_REFERENCE':
        return `This payment return reference does not match the active PayPal checkout session. Please return to your payment link or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
      case 'STORAGE_UNAVAILABLE':
        return 'Please allow browser storage in this tab and try again so we can verify your payment.'
      case 'OCEAN_LIMIT_EXCEEDED':
        return 'This payment amount exceeds the single-transaction limit for Credit Card and Apple Pay. Please select PayPal or contact your jewelry advisor.'
      case 'COMBINED_PAYMENT_CONFLICT':
        return 'One or more pieces on this payment card have updated balances or statuses. Review the details below before retrying.'
      case 'SHIPPING_BILL_NOT_PAYABLE':
        return 'This shipping fee bill is no longer payable — it may have already been settled or updated.'
      case 'PAYMENT_FAILED':
        return 'Payment was declined. Please check your details or choose another payment method.'
      case 'PAYMENT_PENDING':
        return 'Your payment is still being confirmed by the payment provider. Please wait a moment and click Retry Verification below.'
      case 'SESSION_NOT_READY':
        return 'Your payment confirmation is still finalizing with the provider. Please try again in a few seconds.'
      case 'UNVERIFIED_PAYMENT':
        return `We could not verify the payment status with the provider yet. Please do not submit a second payment—check status below or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
      case 'UNALLOCATED_NEEDS_REFUND':
        return `Your payment was captured — please do not submit another payment. Our jewelry concierge and finance team have been automatically notified to prioritize your refund or adjustment. Please contact ${SITE_CONTACT_CONFIG.email.displayValue} with your payment reference.`
      case 'CAPTURE_REFUNDED':
        return 'This duplicate payment has already been refunded to your original payment method.'
      case 'PROVIDER_DISABLED':
        return 'This payment method is currently unavailable. Please choose another payment option.'
      case 'PAYMENT_CONFIG_UNAVAILABLE':
      case 'GATEWAY_UNAVAILABLE':
        return isCapture
          ? `We could not immediately confirm the status with your bank or payment provider. Please do not submit a second payment—use Retry Verification below or contact ${SITE_CONTACT_CONFIG.email.displayValue} to verify.`
          : 'We could not connect to the payment provider right now. Please wait a moment and try again.'
      case 'SESSION_FAILED':
        return 'We could not initialize a checkout session with the payment provider right now. Please try again in a moment.'
      case 'CARD_EXPIRED':
        return 'This concierge payment card has expired. Please contact your jewelry advisor for a fresh link.'
      case 'INVALID_INTENT':
        return 'Please review your payment details and billing address, then try again.'
      case 'COMBINED_CARD_ITEM_INVALID':
      case 'INVALID_PAYMENT_FIELD':
        return 'Please review your contact email and address details, then try again.'
      case 'SESSION_CONTACT_CONFLICT':
        return 'Your payment details changed since the previous attempt. Please review your details and try again.'
      case 'PAYMENT_CONFLICT':
      case 'CONFLICT':
        return 'This custom order balance or status was recently updated. Please refresh to load the latest balance before continuing.'
      case 'ORDER_NOT_REVIEWABLE':
        return 'This custom order is no longer open for design reviews. Please refresh to see the latest status.'
      case 'ARTIFACT_ALREADY_REVIEWED':
        return 'A decision has already been recorded for this deliverable. Please refresh to view the latest studio status.'
      case 'INVALID_ARTIFACT_REQUEST':
        return 'Please check your review selection and note (up to 1,000 characters), then try again.'
      default:
        if (isCapture) {
          return `We could not immediately verify settlement status with the payment provider. Please do not submit a second payment—retry verification below or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
        }
        return 'We could not complete your request right now. Please try again.'
    }
  }

  if (isCapture) {
    return `A connection issue interrupted payment verification, so we could not confirm the final status immediately. Please do not submit a second payment—click Retry Verification below or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
  }
  return 'A network error occurred. Please check your connection and try again.'
}

// --- Core Fetch Wrapper ---

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?: Record<string, unknown>
  includePublishableKey?: boolean
  fetchImpl?: typeof fetch
}

export function parseRetryAfterSeconds(
  rawHeader: string | null | undefined,
  nowMs = Date.now()
): number | undefined {
  if (!rawHeader) return undefined
  const trimmed = rawHeader.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
  }
  const parsedMs = Date.parse(trimmed)
  if (!Number.isFinite(parsedMs)) return undefined
  return Math.max(0, Math.ceil((parsedMs - nowMs) / 1000))
}

async function storeRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const {
    method = 'GET',
    body,
    includePublishableKey = true,
    fetchImpl = fetch,
  } = options

  const headers: Record<string, string> = {
    Accept: 'application/json',
  }

  if (includePublishableKey) {
    const publishableKey = getPublishableApiKey()
    if (publishableKey) {
      headers['x-publishable-api-key'] = publishableKey
    }
  }
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json'
  }

  const url = `${getBackendBaseUrl()}${path}`
  const response = await fetchImpl(url, {
    method,
    headers,
    credentials: 'omit',
    cache: 'no-store',
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  })

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      parsed = {}
    }
  }

  if (!response.ok) {
    const code =
      typeof parsed.code === 'string'
        ? parsed.code
        : response.status === 401
          ? 'UNAUTHORIZED'
          : response.status === 404
            ? 'NOT_FOUND'
            : response.status === 429
              ? 'RATE_LIMITED'
              : `HTTP_${response.status}`
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : `Request failed with status ${response.status}`
    const conflicts = Array.isArray(parsed.conflicts)
      ? (parsed.conflicts as CombinedPaymentConflictItem[])
      : undefined
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers?.get?.('Retry-After'))
        : undefined
    throw new StoreApiError(
      response.status,
      code,
      message,
      conflicts,
      retryAfterSeconds
    )
  }

  return parsed as T
}

// --- Public Anonymous Payment Card Endpoints (Zero Cookies, Zero Customer Session) ---

/**
 * Fetches a public payment card strictly by its path token + publishable key.
 * NEVER attaches any customer Bearer JWT so partner/gift payers stay isolated
 * from any signed-in browser session on the device.
 */
export async function fetchPaymentCard(
  token: string,
  fetchImpl?: typeof fetch
): Promise<PublicPaymentCard> {
  return storeRequest<PublicPaymentCard>(
    `/store/payment-cards/${encodeURIComponent(token)}`,
    {
      method: 'GET',
      fetchImpl,
    }
  )
}

export type CreateCardPaymentIntentPayload = {
  payment_provider: CustomProvider
  ocean_card_mode?: CardOceanMode
  ocean_applepay_mode?: CardOceanMode
  terms_accepted?: true
  payment_mode?: PaymentMode
  currency_code?: string
  selected_order_ids?: string[]
  idempotency_key: string
  return_path?: string
} & (
  | {
      contact_version: 1
      email: string
      same_address: boolean
      shipping_address: CardPaymentAddress
      billing_address?: CardPaymentAddress
    }
  | {
      contact_version?: undefined
      email?: undefined
      same_address?: undefined
      shipping_address?: undefined
      billing_address?: BillingAddressInput
    }
)

export async function createCardPaymentIntent(
  cardToken: string,
  payload: CreateCardPaymentIntentPayload,
  fetchImpl?: typeof fetch
): Promise<PaymentIntentResponse> {
  const effectiveReturnPath = payload.return_path ?? '/pay/callback?target=card'
  if (effectiveReturnPath.includes(cardToken)) {
    throw new StoreApiError(
      400,
      'INVALID_INTENT',
      'Return path must never contain a payment card token.'
    )
  }

  if (
    (payload.ocean_card_mode !== undefined &&
      payload.payment_provider !== 'ocean_card') ||
    (payload.ocean_applepay_mode !== undefined &&
      payload.payment_provider !== 'ocean_applepay')
  ) {
    throw new StoreApiError(
      400,
      'INVALID_INTENT',
      'Payment mode does not match the selected method.'
    )
  }

  const optedInOceanMode =
    payload.payment_provider === 'ocean_card'
      ? payload.ocean_card_mode
      : payload.payment_provider === 'ocean_applepay'
        ? payload.ocean_applepay_mode
        : undefined
  if (
    optedInOceanMode === 'embedded' &&
    (payload.contact_version !== 1 || payload.terms_accepted !== true)
  ) {
    throw new StoreApiError(
      400,
      'INVALID_INTENT',
      'Embedded Oceanpayment checkout requires verified contact details and accepted terms.'
    )
  }

  const body: Record<string, unknown> = {
    payment_provider: payload.payment_provider,
    idempotency_key: payload.idempotency_key,
    return_path: effectiveReturnPath,
  }
  if (payload.ocean_card_mode !== undefined) {
    body.ocean_card_mode = payload.ocean_card_mode
  }
  if (payload.ocean_applepay_mode !== undefined) {
    body.ocean_applepay_mode = payload.ocean_applepay_mode
  }
  if (payload.terms_accepted === true) {
    body.terms_accepted = true
  }
  if (payload.payment_mode !== undefined) {
    body.payment_mode = payload.payment_mode
  }
  if (payload.currency_code !== undefined) {
    body.currency_code = payload.currency_code
  }
  if (payload.selected_order_ids !== undefined) {
    body.selected_order_ids = payload.selected_order_ids
  }
  if (payload.contact_version === 1) {
    let contact: CardPaymentContactV1 | undefined
    try {
      const candidate: Record<string, unknown> = {
        contact_version: 1,
        email: payload.email,
        same_address: payload.same_address,
        shipping_address: normalizeCardPaymentAddress(payload.shipping_address),
        ...(payload.same_address === false && payload.billing_address
          ? {
              billing_address: normalizeCardPaymentAddress(
                payload.billing_address
              ),
            }
          : {}),
      }
      contact = assertCardPaymentContact(
        candidate,
        payload.payment_provider as CardPaymentChannel
      )
    } catch (err) {
      throw new StoreApiError(
        400,
        'INVALID_INTENT',
        err instanceof Error ? err.message : 'Invalid payment contact details.'
      )
    }
    if (!contact) {
      throw new StoreApiError(
        400,
        'INVALID_INTENT',
        'Invalid payment contact details.'
      )
    }
    body.contact_version = 1
    body.email = contact.email
    body.same_address = contact.same_address
    body.shipping_address = contact.shipping_address
    if (!contact.same_address) {
      body.billing_address = contact.billing_address
    }
  } else if (payload.billing_address && isOceanProvider(payload.payment_provider)) {
    body.billing_address = sanitizeBillingAddress(payload.billing_address, {
      includeEmail: true,
    })
  }

  return storeRequest<PaymentIntentResponse>(
    `/store/payment-cards/${encodeURIComponent(cardToken)}/payment-intents`,
    {
      method: 'POST',
      body,
      fetchImpl,
    }
  )
}

/**
 * Captures a card payment intent directly when still holding the card token (e.g. PayPal JS SDK).
 * Strictly sends `{}` and only `x-publishable-api-key` (never Bearer JWT), with StrictMode deduplication.
 */
export async function captureCardPaymentIntent(
  cardToken: string,
  intentId: string,
  fetchImpl?: typeof fetch
): Promise<CardCaptureReceiptResponse> {
  const dedupeKey = `${cardToken.trim()}:${intentId.trim()}`
  const existing = inFlightCardCaptures.get(dedupeKey)
  if (existing) {
    return existing
  }

  const requestPromise = storeRequest<CardCaptureReceiptResponse>(
    `/store/payment-cards/${encodeURIComponent(cardToken)}/payment-intents/${encodeURIComponent(intentId)}/capture`,
    {
      method: 'POST',
      body: {},
      fetchImpl,
    }
  ).finally(() => {
    if (inFlightCardCaptures.get(dedupeKey) === requestPromise) {
      inFlightCardCaptures.delete(dedupeKey)
    }
  })

  inFlightCardCaptures.set(dedupeKey, requestPromise)
  return requestPromise
}

/**
 * Stateless cross-WebView payment return confirmation (`POST /store/payment-cards/returns/confirm`).
 * Requires ONLY `x-publishable-api-key` and the server-issued `return_ref` (`rt_...`) —
 * zero `card_token`, zero customer Bearer JWT, zero `sessionStorage` dependency!
 * Allowlists the return fields and deduplicates concurrent StrictMode calls.
 */
export async function confirmStatelessPaymentReturn(
  payload: StatelessPaymentReturnRequest,
  fetchImpl?: typeof fetch
): Promise<StatelessPaymentReturnResult> {
  const returnRef =
    typeof payload.return_ref === 'string' ? payload.return_ref.trim() : ''
  const providerToken =
    typeof payload.provider_token === 'string'
      ? payload.provider_token.trim()
      : ''
  const payerId =
    typeof payload.payer_id === 'string' ? payload.payer_id.trim() : ''

  const cancelled = payload.cancelled === true
  const body: Record<string, unknown> = {
    return_ref: returnRef,
    ...(cancelled ? { cancelled: true } : {
      ...(providerToken ? { provider_token: providerToken } : {}),
      ...(payerId ? { payer_id: payerId } : {}),
    }),
  }

  const dedupeKey = cancelled ? `${returnRef}|cancelled` : `${returnRef}|${providerToken}|${payerId}`
  const existing = inFlightStatelessReturns.get(dedupeKey)
  if (existing) {
    return existing
  }

  const requestPromise = storeRequest<StatelessPaymentReturnResult>(
    '/store/payment-cards/returns/confirm',
    {
      method: 'POST',
      body,
      fetchImpl,
    }
  ).finally(() => {
    if (inFlightStatelessReturns.get(dedupeKey) === requestPromise) {
      inFlightStatelessReturns.delete(dedupeKey)
    }
  })

  inFlightStatelessReturns.set(dedupeKey, requestPromise)
  return requestPromise
}

export const CANCELLED_ORDER_RETURN_MESSAGE =
  "You returned before completing checkout. If you didn't approve the payment, you can return to your custom order to try again or check your latest order balance."

export const CANCELLED_NO_REF_RETURN_MESSAGE =
  "You returned before completing checkout. If you didn't approve the payment, you can return to your payment link to try again."

/**
 * Builds the allowlisted payload for `POST /store/payment-cards/returns/confirm`.
 * A cancellation return only sends the return reference and the cancellation request.
 */
export function buildStatelessReturnConfirmPayload(input: {
  returnRef: string
  providerToken?: string | null
  payerId?: string | null
  cancelled?: boolean
}): StatelessPaymentReturnRequest {
  const return_ref = input.returnRef.trim()
  if (input.cancelled) {
    return { return_ref, cancelled: true }
  }
  const providerToken = input.providerToken?.trim() || ''
  const payerId = input.payerId?.trim() || ''
  return {
    return_ref,
    ...(providerToken ? { provider_token: providerToken } : {}),
    ...(payerId ? { payer_id: payerId } : {}),
  }
}

export type StatelessReturnCheckOutcome =
  | { kind: 'settled'; receipt: PaymentCardReceipt; cleanupLocal: true }
  | { kind: 'pending'; message: string; cleanupLocal: false }
  | { kind: 'cancelled'; message: string; cleanupLocal: boolean }
  | { kind: 'failed'; message: string; cleanupLocal: false }
  | { kind: 'refunded'; message: string; cleanupLocal: true }
  | { kind: 'unallocated'; message: string; cleanupLocal: false }
  | { kind: 'auth_required'; error: StoreApiError }
  | { kind: 'error'; message: string; canRetry: boolean }

export async function runStatelessReturnCheck(
  input: {
    returnRef: string
    providerToken?: string | null
    payerId?: string | null
    isExplicitlyCancelled?: boolean
  },
  deps: {
    confirmFn?: typeof confirmStatelessPaymentReturn
    onRetryingChange?: (retrying: boolean) => void
  } = {}
): Promise<StatelessReturnCheckOutcome> {
  const confirmFn = deps.confirmFn ?? confirmStatelessPaymentReturn
  const cancelled = Boolean(input.isExplicitlyCancelled)
  deps.onRetryingChange?.(true)
  try {
    const payload = buildStatelessReturnConfirmPayload({
      returnRef: input.returnRef,
      providerToken: input.providerToken,
      payerId: input.payerId,
      cancelled,
    })
    const result = await confirmFn(payload)

    if (result.status === 'settled') {
      return { kind: 'settled', receipt: result.receipt, cleanupLocal: true }
    }

    if (
      result.status === 'unallocated_needs_refund' ||
      (result.status === 'failed' &&
        (result.failure_code === 'UNALLOCATED_NEEDS_REFUND' ||
          result.failure_code === 'SHIPPING_BILL_NOT_PAYABLE'))
    ) {
      return {
        kind: 'unallocated',
        message: describeStoreError(
          new StoreApiError(409, 'UNALLOCATED_NEEDS_REFUND', 'Unallocated'),
          { phase: 'capture' }
        ),
        cleanupLocal: false,
      }
    }

    if (result.status === 'pending') {
      return {
        kind: 'pending',
        message: cancelled
          ? 'Your previous payment is still being confirmed. Check its status before choosing another payment method.'
          : 'Your bank or payment provider is still confirming this payment. Wait a moment and click Check Status Again—no duplicate charge will be created.',
        cleanupLocal: false,
      }
    }

    if (result.status === 'cancelled') {
      return {
        kind: 'cancelled',
        message: 'This payment session has ended. Use your original payment link to choose a payment method.',
        cleanupLocal: true,
      }
    }

    return {
      kind: 'failed',
      message:
        `This payment could not be settled. Please do not submit another payment before checking with ${SITE_CONTACT_CONFIG.email.displayValue} — if funds were captured, our team will assist with refund review.`,
      cleanupLocal: false,
    }
  } catch (err) {
    if (
      err instanceof StoreApiError &&
      err.status === 401 &&
      err.code === 'AUTH_REQUIRED'
    ) {
      return { kind: 'auth_required', error: err }
    }

    if (
      err instanceof StoreApiError &&
      err.code === 'CAPTURE_REFUNDED'
    ) {
      return {
        kind: 'refunded',
        message: describeStoreError(err, { phase: 'capture' }),
        cleanupLocal: true,
      }
    }

    if (
      err instanceof StoreApiError &&
      err.code === 'UNALLOCATED_NEEDS_REFUND'
    ) {
      return {
        kind: 'unallocated',
        message: describeStoreError(err, { phase: 'capture' }),
        cleanupLocal: false,
      }
    }

    if (err instanceof StoreApiError) {
      const nonRetryable =
        err.status === 404 || err.code === 'INVALID_PAYMENT_REFERENCE'
      return {
        kind: 'error',
        message: describeStoreError(err, { phase: 'capture' }),
        canRetry: !nonRetryable,
      }
    }

    return {
      kind: 'error',
      message: describeStoreError(err, { phase: 'capture' }),
      canRetry: true,
    }
  } finally {
    deps.onRetryingChange?.(false)
  }
}

export type CaptureAuth = { kind: 'card'; cardToken: string }

/**
 * Verifies and settles an anonymous payment card intent strictly via card token
 * + publishable key (never customer Bearer JWT).
 * Signed-in single-order captures use `captureBffOrderPaymentIntent` via `/account/api/*`.
 */
export async function capturePaymentIntent(
  intentId: string,
  auth: CaptureAuth,
  fetchImpl?: typeof fetch
): Promise<CardCaptureReceiptResponse> {
  return captureCardPaymentIntent(auth.cardToken, intentId, fetchImpl)
}

export interface OceanCheckoutFormOptions {
  mode?: string
  actionUrl?: string
}

/**
 * Helper to submit Oceanpayment Hosted Page form parameters via POST
 * to strictly allowlisted Oceanpayment endpoints, preserving field names and casing.
 * Strictly requires `mode === 'hosted'` and an explicit allowlisted `actionUrl`.
 */
export function submitOceanCheckoutForm(
  fields: Record<string, string>,
  options: OceanCheckoutFormOptions
): void {
  if (options.mode !== 'hosted') {
    throw new Error(
      'Unsupported Oceanpayment checkout session mode; hosted mode is required.'
    )
  }

  const actionUrl = options.actionUrl?.trim() ?? ''
  if (!actionUrl || !isAllowedOceanEndpoint(actionUrl)) {
    throw new Error('Blocked unverified or missing Oceanpayment checkout endpoint')
  }

  const form = document.createElement('form')
  form.method = 'POST'
  form.action = actionUrl
  form.style.display = 'none'
  for (const [key, value] of Object.entries(fields)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = key
    input.value = String(value)
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
}
