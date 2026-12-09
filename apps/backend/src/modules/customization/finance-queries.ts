import { CustomizationError, requireFinance, type CustomizationRuntime } from './store'
import type { Command } from '../../workflows/customization/orders'

const queries = {
  payment_intents: { table: 'd4u_custom_payment_intent', filters: ['status','custom_order_id','payment_card_id'],
    columns: 'id,intent_no,target_type,custom_order_id,payment_card_id,customer_id,currency_code,amount_cents,payment_provider,payment_method,payment_config_version,provider_session_id,provider_payment_id,source_intent_no,captured_at,status,failure_code,failure_reason,created_at,expires_at,settled_at' },
  events: { table: 'd4u_custom_outbox_event', filters: ['status','event_type','aggregate_id'],
    columns: 'id,event_key,aggregate_type,aggregate_id,event_type,schema_version,status,attempts,max_attempts,next_retry_at,last_error,delivered_at,locked_at,created_at' },
}
export function listFinancialRecords(collection: keyof typeof queries) {
  return async (rt: CustomizationRuntime, { actor, body }: Command) => {
    requireFinance(actor)
    const { table, filters, columns } = queries[collection]
    const params: (number|string)[] = []
    const where = ['deleted_at IS NULL']
    for (const key of filters) {
      if (body[key] === undefined) continue
      if (typeof body[key] !== 'string') throw new CustomizationError(400, 'INVALID_FILTER', 'Invalid filter')
      params.push(body[key])
      where.push(key + '=$' + params.length)
    }
    const limit = Number(body.limit ?? 50), offset = Number(body.offset ?? 0)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
      throw new CustomizationError(400, 'INVALID_PAGE', 'Invalid page')
    const rows = await rt.reader.query(`SELECT ${columns} FROM ${table} WHERE ${where.join(' AND ')} ORDER BY created_at DESC,id
      LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params,limit,offset])
    return { [collection]: rows.rows.map(row => collection === 'payment_intents' ? { ...row, amount_cents: Number(row.amount_cents) } : row), limit, offset }
  }
}
