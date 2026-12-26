import type { PaymentIntent, VerifiedCapture } from '../../adapters/custom-payment-gateway'
import { paymentTargetId } from '../../shared/contracts'
import { blockedByUnified, customKeys } from '../payment-shared/target'
import { sha256 } from '../payment-shared/security'
import { CustomizationError, type Connection, type PaymentCard } from './store'
import { isOceanInstallment } from './payment-provider'

export type Classification = 'captured' | 'in_flight_or_authorized' | 'confirmed_failed_or_closed' |
  'signed_no_order' | 'incomplete_or_empty' | 'gateway_or_sig_error' | 'unapproved' | 'paypal_not_found'

export type Observation = {
  classification: Classification
  capture?: VerifiedCapture
  closableTrade?: string
  authorized?: boolean
  authorizedTrades?: string[]
  closedTrades?: string[]
  declined?: boolean
}

export type Recovery = {
  classification?: Classification
  next_recovery_at?: string
  rounds?: number
  manual_review?: boolean
  close_requested?: boolean
  closable?: boolean
  authorized?: boolean
  webhook_seen?: boolean
  prepared?: boolean
  dispatched?: boolean
  authorized_trades?: string[]
  clearing_until?: string
  retired?: boolean
}

export const recovery = (i: PaymentIntent): Recovery => i.gateway_session_json?.recovery ?? {}
export const closed = (i: PaymentIntent) => i.status === 'cancelled' ||
  (i.status === 'failed' && i.failure_code === 'PAYMENT_FAILED') || (i.status === 'expired' && recovery(i).retired === true)
export const paid = (i: PaymentIntent) => !!(i.provider_payment_id || i.captured_at || i.verified_capture_json || i.settlement_receipt_json)

export function canCancel(i: PaymentIntent, verifiedTrade = false) {
  const r = recovery(i)
  return ['pending_gateway','expired'].includes(i.status) && !!i.provider_session_id && !closed(i) &&
    !paid(i) && !i.capture_lease_until && !r.close_requested && !r.authorized && !r.manual_review &&
    !!(verifiedTrade || r.prepared || r.closable || r.classification === 'unapproved' || r.classification === 'signed_no_order')
}

export function recoveryView(i: PaymentIntent, safe = false) {
  const r = recovery(i)
  const manual = !!r.manual_review || i.status === 'unallocated_needs_refund'
  const method = isOceanInstallment(i.payment_method) ? i.payment_method : i.payment_provider
  return { intent_id:i.id, method, safe_to_retry:safe, can_request_cancel:canCancel(i),
    status_classification:paid(i) ? 'captured' : r.classification ?? (closed(i) ? 'confirmed_failed_or_closed' : 'incomplete_or_empty'),
    manual_review:manual, retry_after_seconds: manual || safe ? 0 : Math.min(60, 5 * (2 ** Math.min(4,r.rounds ?? 0))) }
}

// Readers project only the current card's opaque intent ID, never another card's credentials.
// Writers hold the card and selected order/bill locks across this read and the insert.
export async function pendingIntent(db: Connection, cardId: string | null, ids: string[], except?: string) {
  if (await blockedByUnified(db,customKeys(cardId,ids),except)) return {unified:true as const,payment_card_id:null}
  return (await db.query<PaymentIntent>(`SELECT * FROM d4u_custom_payment_intent i
    WHERE i.deleted_at IS NULL AND i.id IS DISTINCT FROM $3 AND
      (i.payment_card_id=$1 OR i.custom_order_id=ANY($2::text[]) OR i.selected_order_ids_json ?| $2::text[])
      AND (i.status IN ('created','pending_gateway','captured_pending_allocation','unallocated_needs_refund')
        OR (i.status='failed' AND i.failure_code IS DISTINCT FROM 'PAYMENT_FAILED' AND i.failure_code IS DISTINCT FROM 'SESSION_LOCAL_FAILED')
        OR (i.status='expired' AND i.provider_session_id IS NOT NULL AND i.gateway_session_json#>>'{recovery,retired}' IS DISTINCT FROM 'true'))
      AND NOT (
        i.payment_card_id IS NOT NULL AND i.payment_card_id IS DISTINCT FROM $1
        AND i.status IN ('expired','failed','cancelled')
        AND i.provider_payment_id IS NULL AND i.capture_lease_until IS NULL AND i.captured_at IS NULL
        AND i.verified_capture_json IS NULL AND i.settlement_receipt_json IS NULL
        AND i.gateway_session_json#>>'{recovery,authorized}' IS DISTINCT FROM 'true'
        AND i.gateway_session_json#>>'{recovery,manual_review}' IS DISTINCT FROM 'true'
        AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.session_id=i.intent_no)
        AND NOT EXISTS (SELECT 1 FROM d4u_custom_refund r WHERE r.payment_intent_id=i.id)
        AND EXISTS (SELECT 1 FROM d4u_custom_payment_card paid_card WHERE paid_card.id=i.payment_card_id AND paid_card.status='paid')
      )
    ORDER BY (i.payment_card_id=$1) DESC NULLS LAST, i.provider_payment_id IS NOT NULL DESC, i.created_at DESC LIMIT 1`,
  [cardId,ids,except ?? null])).rows[0]
}

export async function assertNoPending(db: Connection, cardId: string | null, ids: string[], except?: string) {
  if (await pendingIntent(db,cardId,ids,except))
    throw new CustomizationError(409,'PAYMENT_PENDING','Please check the previous payment first.')
}

// PayPal's legacy /capture accepts a real intent ID. A cross-device read must never grant that ability.
export const probeId = (id:string) => 'probe_' + sha256('card-status:' + id)

export async function cardPendingView(db: Connection, card: PaymentCard) {
  if (card.status !== 'open') return
  const i = await pendingIntent(db,card.id,card.items_json.map(paymentTargetId))
  if (!i) return
  if ('unified' in i || i.payment_card_id !== card.id) return { intent_id:undefined,status:'pending', safe_to_retry:false, can_request_cancel:false,
    retry_after_seconds:30, manual_review:true }
  return { ...recoveryView(i), status:i.status,
    ...(i.payment_provider.startsWith('paypal_') && {intent_id:probeId(i.id)}) }
}

export function logRecovery(i: PaymentIntent, event:string, extra: {
  classification?: Classification; verified?:boolean; elapsed_ms?:number; close_verified?:boolean; round?:number; sdk_event?:string
} = {}) {
  const entry = { event, correlation:sha256(i.id).slice(0,16), ...extra,
    overdue_ms:Math.max(0,Date.now()-new Date(i.expires_at).getTime()) }
  if (event === 'card_payment_manual_review') console.warn(JSON.stringify(entry))
  else console.info(JSON.stringify(entry))
}
