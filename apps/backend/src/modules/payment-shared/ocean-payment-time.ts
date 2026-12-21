import type { Connection } from '../customization/store'
import { boundInstallmentSql, oceanSaleSql } from './ocean-finality'

// Only time an existing, verified invoice receipt. Audit timestamps come
// from the receiving database; receipt.updated_at moves on every retry.
const oceanTimeStart = `timestamptz '2026-12-20 00:00:00+08'`
const firstNotice = (row: 's' | 'p', status: '1' | '-1') => `(
  SELECT min(a.occurred_at) FROM d4u_invoice_audit a
  WHERE a.invoice_number=${row}.data->>'invoice_number'
    AND a.source='ocean_receipt' AND a.provenance='recorded' AND a.operation IN ('INSERT','UPDATE')
    AND a.after_value->>'payment_id'=r.payload->>'payment_id'
    AND a.after_value->>'order_number'=r.payload->>'order_number'
    AND a.after_value->>'payment_status'='${status}'
    AND a.before_value->>'payment_status' IS DISTINCT FROM '${status}'
  HAVING min(a.occurred_at)>=${oceanTimeStart})`

export const oceanHeldTimeSql = (row: 's' | 'p') => `CASE WHEN
  r.payload->>'payment_status' IN ('-1','1')
  AND ${boundInstallmentSql('r.payload',row,row==='s'?'s.id':'p.payment_session_id')}
  THEN ${firstNotice(row,'-1')} END`

export const oceanPaidTimeSql = `CASE WHEN p.captured_at IS NOT NULL
  AND p.deleted_at IS NULL AND p.canceled_at IS NULL
  AND p.captured_at >= ${oceanTimeStart}
  AND r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL
  AND r.payload->>'response_type'='1' AND r.payload->>'notice_type'='transaction'
  AND r.payload->>'payment_status'='1'
  AND nullif(p.data->>'ocean_payment_id','')=r.payload->>'payment_id'
  AND p.data->'binding'->>'session_id'=p.payment_session_id
  AND coalesce(p.data->'binding'->>'order_number',p.payment_session_id)=r.payload->>'order_number'
  AND lower(r.payload->>'order_currency')=lower(p.currency_code)
  AND CASE WHEN r.payload->>'order_amount' ~ '^[0-9]{1,18}([.][0-9]{1,8})?$'
    THEN (r.payload->>'order_amount')::numeric END=p.amount
  AND ((p.provider_id IN ('pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment')
    AND ${oceanSaleSql('r.payload')}) OR ${boundInstallmentSql('r.payload','p','p.payment_session_id')})
  THEN ${firstNotice('p','1')} END`

type Payment = { id?: string; provider_id?: string; captured_at?: unknown; deleted_at?: unknown }
export type OceanTimes = { paidAt: Date; heldAt?: Date }
export async function oceanPaidTimes(db: Connection, payments: Payment[]) {
  const ids = payments.filter(p => p.id && p.provider_id?.startsWith('pp_oceanpayment') &&
    p.captured_at && !p.deleted_at).map(p => p.id)
  const result = new Map<string, OceanTimes>()
  if (!ids.length) return result
  const { rows } = await db.query(`SELECT p.id,${oceanPaidTimeSql} AS callback_at,
    ${oceanHeldTimeSql('p')} AS held_at FROM payment p
    JOIN d4u_content_record r ON r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL
    WHERE p.id=ANY($1::text[])`, [ids])
  for (const row of rows) if (row.callback_at) result.set(row.id, {
    paidAt: new Date(row.callback_at),
    heldAt: row.held_at && new Date(row.held_at)<new Date(row.callback_at) ? new Date(row.held_at) : undefined,
  })
  return result
}
