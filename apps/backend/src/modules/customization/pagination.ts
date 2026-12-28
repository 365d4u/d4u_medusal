import { crmCustomerFilter } from './crm'
import { resolveCustomOrderId, type CustomizationRuntime, type Row } from './store'

// Source, columns and filter keys are chosen by the handler. Only bound values come from requests.
export function readRecordPage<T extends Row>(rt: CustomizationRuntime, source: string, columns: string,
  filters: Record<string, string>, limit: number, offset: number, bindings:string[]=[]) {
  return rt.reader.snapshot(async db => {
    const params: string[] = [...bindings]
    const where = ['deleted_at IS NULL']
    for (const [key, value] of Object.entries(filters)) {
      params.push(key === 'custom_order_id' ? await resolveCustomOrderId(db, value) : value)
      where.push(key === 'crm_contact_id' ? crmCustomerFilter(params.length) : key + '=$' + params.length)
    }
    const from = ' FROM ' + source + ' WHERE ' + where.join(' AND ')
    const count = Number((await db.query('SELECT count(*) AS count' + from, params)).rows[0].count)
    const { rows } = await db.query<T>('SELECT ' + columns + from + ` ORDER BY created_at DESC,id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset])
    return { rows, count, limit, offset }
  })
}
