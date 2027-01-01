import type { StartTrace } from '../payment-shared/start-trace'
import type { GatewayNotification, GatewaySession, VerifiedCapture } from '../../adapters/custom-payment-gateway'
import type { UnifiedCreate, UnifiedResolve, UnifiedInvoiceSummary, UnifiedCardSummary, UnifiedChannelLabels, UnifiedIntentStatus, UnifiedPaymentChannel, UnifiedTargetType,
  UnifiedPaymentNextAction, UnifiedPaymentIntentResponse } from '../../shared/contracts'
import type { Connection, Row } from '../customization/store'
import type { installmentItems } from '../oceanpayment/installments'

export type Quote = {
  type:UnifiedTargetType; id:string; display:string; revision:string; cents:number; currency:string
  owner?:string|null; customer?:string|null; resources:string[]; plan:Row
  contact?:{email:string; shipping_address:Row; billing_address:Row; same_address:boolean}
  items?:ReturnType<typeof installmentItems>; cart?:Row; expires?:Date; available?:string[]
  paid?:boolean; card?:UnifiedCardSummary; depositCardToken?:string; invoice?:UnifiedInvoiceSummary; market?:UnifiedResolve['market']
}

export type Intent = {
  id:string; business_env:string; intent_no:string; gateway_order_no:string|null; target_type:UnifiedTargetType; target_id:string
  target_display_ref:string; target_revision:string; amount_cents:string; currency_code:string
  resource_keys:string[]; plan_json:Row; customer_id:string|null; owner_email:string|null; payer_email:string
  channel:UnifiedPaymentChannel; provider_id:string; status:UnifiedIntentStatus; platform:UnifiedCreate['platform']
  clearing_kind:UnifiedPaymentIntentResponse['clearing_kind']; clearing_until:Date|null; authorized_trade:string|null; authorized_at?:Date|null
  idempotency_key:string; request_fingerprint:string; payment_config_version:number; environment_config_json:Row|null
  provider_session_id:string|null; provider_payment_id:string|null; gateway_session_json:GatewaySession|null
  verified_capture_json:VerifiedCapture|null; capture_seq:number; capture_lease_until:Date|null; capture_lease_token:string|null
  posting_collection_id:string|null; posting_session_id:string|null; fulfilled_order_id:string|null
  settlement_receipt_json:UnifiedPaymentIntentResponse['receipt']; recovery_lease_token:string|null; recovery_attempts:number
  return_token_hash:string; capability_hash:string; action_ciphertext:string|null; cancel_path:string|null
  failure_code:string|null; expires_at:Date; captured_at:Date|null; version:number; created_at:Date
}
export type Result = {orderId?:string; display:string}
export interface FulfillmentAdapter {
  resolve(input:UnifiedResolve, create?:UnifiedCreate):Promise<Quote>
  validate(intent:Intent):Promise<void>
  retireSessions?(sessions:Row[]):Promise<void>
  claimDeposit?<T>(input:UnifiedCreate,preview:Quote,claim:(db:Connection,q:Quote)=>Promise<T>):Promise<T>
  reserve?(db:Connection,quote:Quote,intent:Intent):Promise<void>
  fulfill(intent:Intent):Promise<Result>
}
export type Observation =
  | {kind:'unpaid'|'cancelled'|'unknown'|'declined'|'approved'|'adjustment'}
  | {kind:'unconfirmed_unpaid'; reason:string}
  | {kind:'pending'; trade:string}
  | {kind:'captured'; capture:VerifiedCapture}
export interface Psp {
  channels(q:Quote):Promise<UnifiedPaymentChannel[]>
  channelLabels?():Promise<UnifiedChannelLabels>
  resolveChannels?(q:Quote):Promise<{channels:UnifiedPaymentChannel[];channel_labels?:UnifiedChannelLabels}>
  config(channel:UnifiedPaymentChannel):Promise<{version:number;environmentSnapshot?:unknown}>
  start(i:Intent,q:Quote,token:string,trace?:StartTrace):Promise<{session:GatewaySession;action:UnifiedPaymentNextAction}>
  inspect(i:Intent,opts:{notice?:GatewayNotification;onTradeObserved?:()=>void;beforeCapture?:()=>Promise<void>;close?:boolean}):Promise<Observation>
}
export class PaymentError extends Error {
  constructor(readonly code:string,readonly status=409) {super(code)}
}
export function changed():never {throw new PaymentError('TARGET_AMOUNT_CHANGED')}
export function absent():never {throw new PaymentError('PAYMENT_NOT_FOUND',404)}
export function isCustom(type:UnifiedTargetType) {return type==='payment_card'||type==='custom_order'}
export function isPlan(channel:UnifiedPaymentChannel) {return channel==='klarna'||channel==='afterpay'}
export function provider(channel:UnifiedPaymentChannel) {
  return channel==='paypal'?'paypal_ppcp':channel==='applepay_hosted'?'ocean_applepay':channel
}
export function enabled(kind:UnifiedResolve['target']['kind'],env=process.env) {
  const flag=kind==='cart'?env.UNIFIED_PAYMENT_CART_ENABLED:
    kind==='invoice'||kind==='legacy_invoice'?env.UNIFIED_PAYMENT_INVOICE_ENABLED:env.UNIFIED_PAYMENT_CARD_ENABLED
  return flag==='true'
}
export function retryable(i:Pick<Intent,'status'|'capture_lease_until'>) {
  return ['failed','cancelled','expired','created','awaiting_customer'].includes(i.status) ||
    (i.status==='capturing' && !!i.capture_lease_until && i.capture_lease_until.getTime()<=Date.now())
}
