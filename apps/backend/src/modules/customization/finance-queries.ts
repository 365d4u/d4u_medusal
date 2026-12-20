import { CustomizationError, requireFinance, type CustomizationRuntime, type Row } from './store'
import { readRecordPage } from './pagination'
import { intentProviderSql } from './payment-provider'
import type { Command } from '../../workflows/customization/orders'

const queries = {
  payment_intents: { table: 'd4u_custom_payment_intent', filters: ['status','custom_order_id','payment_card_id'],
    columns: `id,intent_no,target_type,custom_order_id,payment_card_id,customer_id,currency_code,amount_cents,${intentProviderSql} AS payment_provider,payment_method,payment_config_version,provider_session_id,provider_payment_id,source_intent_no,captured_at,status,failure_code,failure_reason,created_at,expires_at,settled_at` },
  events: { table: 'd4u_custom_outbox_event', filters: ['status','event_type','aggregate_id','delivery_channel'],
    columns: 'id,delivery_channel,event_key,aggregate_type,aggregate_id,event_type,schema_version,status,attempts,max_attempts,next_retry_at,last_error,delivered_at,locked_at,created_at' },
}
export function listFinancialRecords<K extends keyof typeof queries>(collection: K) {
  return async (rt: CustomizationRuntime, { actor, body }: Command) => {
    requireFinance(actor)
    const { table, filters, columns } = queries[collection]
    const values: Record<string, string> = {}
    for (const key of filters) {
      if (body[key] === undefined) continue
      if (typeof body[key] !== 'string') throw new CustomizationError(400, 'INVALID_FILTER', 'Invalid filter')
      values[key] = body[key]
    }
    const limit = Number(body.limit ?? 50), offset = Number(body.offset ?? 0)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
      throw new CustomizationError(400, 'INVALID_PAGE', 'Invalid page')
    const { rows, ...page } = await readRecordPage(rt, table, columns, values, limit, offset)
    const records = collection === 'payment_intents' ? rows.map(row => ({ ...row, amount_cents: Number(row.amount_cents) })) : rows
    return { ...page, ...({ [collection]: records } as Record<K, Row[]>) }
  }
}
