import { connect, type ChannelModel, type SocketOptions } from 'amqplib'
import type { CustomAmqpEventType, CustomOutboxEvent } from '../shared/contracts'

// Publish only integration fields. Freeform CRM evidence, financial controls and staff IDs stay in the ledger.
const amqpPayloadFields: Record<CustomOutboxEvent['event_type'], string[]> = {
  'custom_order.promoted': ['previous_status','new_status','first_payment_tranche_id','first_payment_amount_cents','total_paid_cents','grand_total_cents','currency_code'],
  'custom_order.payment_recorded': ['payment_tranche_id','batch_payment_id','amount_cents','currency_code','payment_mode','payment_provider','total_paid_cents','grand_total_cents','remaining_balance_cents','paid_ratio_bps','is_fully_paid'],
  'custom_order.stage_unlocked': ['unlocked_stage_no','unlocked_stage_code','new_order_status','total_paid_cents'],
  'custom_order.quote_revised': ['revision_id','revision_no','new_product_total_cents','new_shipping_fee_cents','new_grand_total_cents','total_paid_cents','remaining_balance_cents'],
  'custom_order.fully_paid': ['grand_total_cents','total_paid_cents','currency_code'],
  'custom_order.cancelled': ['cancelled_by_actor','total_paid_cents','highest_started_stage_no','approved_refund_cents'],
  'custom_order.refund_recorded': ['refund_id','tranche_id','amount_cents','currency_code'],
  'custom_order.artifact_reviewed': ['artifact_id','stage_no','decision','review_channel','reviewed_at'],
  'custom_order.shipped': ['order_id','order_no','shipping_carrier','tracking_number','tracking_url','shipped_at'],
  'custom_order.completed': ['order_id','order_no','completed_at'],
  'custom_payment_intent.unallocated_needs_refund': ['intent_no','amount_cents','currency_code'],
  'custom_payment_intent.refund_recorded': ['refund_id','shipping_fee_bill_id','amount_cents','refunded_cents','currency_code'],
  'custom_payment_card.settled': ['total_charged_cents','currency_code','shipping_fee_cents'],
}

export function amqpEvent(event: CustomOutboxEvent) {
  const event_type: CustomAmqpEventType = event.event_type === 'custom_order.stage_unlocked' ? 'custom_order.stage_advanced' : event.event_type
  const payload = Object.fromEntries(Object.entries(event.payload).filter(([key]) => amqpPayloadFields[event.event_type].includes(key)))
  return { event_id: event.event_id, event_type, event_schema_version: event.event_schema_version, occurred_at: event.occurred_at,
    idempotency_key: event.idempotency_key, ...('custom_order_id' in event
      ? { aggregate_type: 'custom_order', aggregate_id: event.custom_order_id, custom_order_id: event.custom_order_id, custom_order_no: event.custom_order_no }
      : { aggregate_type: event.aggregate_type, aggregate_id: event.aggregate_id }), payload }
}

type Connect = (url: string, options: SocketOptions) => Promise<ChannelModel>

export function normalizeQueue(name?:string) {
  return name?.normalize('NFKC').trim()
}

export class PublishUnknown extends Error {}

export function customAmqpSender(env: NodeJS.ProcessEnv = process.env, open: Connect = connect) {
  const queue = normalizeQueue(env.CUSTOM_ORDER_AMQP_QUEUE)
  if (!queue) return null
  if (/^order_paid(?:[._:-]|$)/i.test(queue) || queue.toLowerCase() === normalizeQueue(env.PAID_QUEUE_NAME)?.toLowerCase())
    throw new Error('FORBIDDEN_LEGACY_QUEUE')
  if (!env.CUSTOM_ORDER_AMQP_URL) return null
  const endpoint = URL.canParse(env.CUSTOM_ORDER_AMQP_URL) ? new URL(env.CUSTOM_ORDER_AMQP_URL) : null
  if (endpoint?.protocol !== 'amqps:') throw new Error('CUSTOM_ORDER_AMQP_URL requires AMQPS')
  return async (event: ReturnType<typeof amqpEvent> | import('../shared/contracts').OrderCenterEvent) => {
    // Applies to TLS, channel creation, broker confirmation and socket cleanup.
    const signal = AbortSignal.timeout(20000)
    const options = { timeout: 8000, signal, rejectUnauthorized: true }
    const connection = await open(endpoint.href, options)
    connection.on('error', () => { /* Pending channel operations reject with the connection error. */ })
    try {
      const channel = await connection.createConfirmChannel()
      channel.on('error', () => { /* waitForConfirms rejects on channel failure. */ })
      let returned = false
      channel.on('return', () => { returned = true })
      await channel.assertQueue(queue, { durable: true })
      channel.sendToQueue(queue, Buffer.from(JSON.stringify(event)), { persistent: true, mandatory: true,
        contentType: 'application/json', messageId: event.event_id, type: event.event_type })
      try {
        await channel.waitForConfirms()
      } catch (error) {
        // An explicit nack/return is retryable. A lost confirm after publish
        // leaves the outcome unknown even if the connection is now closed.
        if (!returned && !(error instanceof Error && /\bnack(?:ed)?\b/i.test(error.message)))
          throw new PublishUnknown('AMQP_CONFIRM_UNKNOWN')
        throw error
      }
      if (returned) throw new Error('AMQP_UNROUTABLE')
    } finally {
      // Closing the connection also closes its confirm channel.
      await connection.close().catch(() => {})
    }
  }
}
