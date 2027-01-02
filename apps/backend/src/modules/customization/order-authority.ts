import { orderCenterQuery, type OrderAccess } from '../../adapters/order-center-query'
import { hasUnifiedPayments } from '../payment-shared/target'
import { ContractValidationError, type CustomRefundAuthorization } from '../../shared/contracts'
import { assertNoPending } from './card-recovery'
import { differenceLimit, summary } from './order-center'
import { conflict, type Connection, type CustomOrder, type Row } from './store'

export const internalAccess: OrderAccess = {customerId:null,kinds:['custom','standard','invoice'],finance:true,manage:true,nativeAdmin:true}

export async function authoritativeOrder(db: Connection,id: string,access: OrderAccess,exceptIntent?: string) {
  const {sql,params}=orderCenterQuery(access,{limit:1,offset:0},id,exceptIntent,await hasUnifiedPayments(db))
  const {rows}=await db.query(sql,params)
  if (!rows.length) throw new ContractValidationError('ORDER_NOT_FOUND','Order not found')
  if (rows.length!==1) conflict('Ambiguous order identity')
  return rows[0]
}

export function assertRefundLimit(row: Row,amount: number) {
  const limit=row.order_kind==='custom'
    ? differenceLimit(row) : Number(row.net)-Number(row.reserved)
  if (!row.priced || amount>limit || amount<=0) conflict('Refund exceeds approved amount')
}

// Used by specialist endpoints as well as the center. These callers already
// hold the custom row lock. A verified receipt may still need posting after
// closure and uses the existing captured/unallocated recovery workflow.
export async function checkCustomOrder(db: Connection,order: CustomOrder,action: string,amount?: number,
  exceptIntent?: string,ownAction?: string): Promise<void | CustomRefundAuthorization> {
  if (order.status==='draft' && !order.medusa_order_id && !order.promoted_at) {
    if (['pay','capture','record_payment'].includes(action)) await assertNoPending(db,null,[order.id],exceptIntent)
    return
  }
  const authoritativeId = order.medusa_order_id ?? (order.promoted_at ? order.id : null)
  if (!authoritativeId) conflict('Missing native order')
  const row=await authoritativeOrder(db,authoritativeId,internalAccess,exceptIntent)
  if (row.custom_id!==order.id || !row.valid_owner || !row.priced || row.bad_currency)
    conflict('Order requires reconciliation')
  // The provider has already captured this principal. Never authorize a new
  // withdrawal here, or use the checkout's old version as an allocation test.
  if (action==='post_capture') {
    if (row.order_status!=='active' || row.custom_status!=='active' || row.reasons.includes('NATIVE_CONFLICT'))
      conflict('Captured payment requires allocation review')
    return
  }
  if (row.busy_id && row.busy_id!==ownAction) conflict('Order requires reconciliation')
  if (row.busy_id===ownAction) row.busy_id=null
  if (action==='quote_total') {
    if (Number(amount)>Number(row.net) && (row.uncertain || Number(row.reserved)>0 ||
      (Number(row.refunded)>0 && !row.reductions_only))) conflict('Quote requires refund review')
    return
  }
  if (action==='after_sales') {
    if (row.order_status!=='active' || row.custom_status!=='active' || row.risk_status!=='clear' ||
        row.payment_status==='overpaid' || Number(amount)>Number(row.net)) conflict('After-sales approval unavailable')
    return
  }
  if (action==='refund') {
    if (row.reserved>0 || row.uncertain || row.reasons.some((r:string)=>r!=='OVERPAID' && r!=='BALANCE_REVIEW'))
      conflict('Refund requires reconciliation')
    assertRefundLimit(row,amount!)
    const limit_minor=differenceLimit(row)
    return row.order_status==='cancelled'
      ? {purpose:'cancellation',retained_minor:Number(row.total),limit_minor}
      : {purpose:'confirmed_reduction',revision:row.quote_revision,limit_minor}
  }
  if (action==='advance') {
    if (row.reasons.some((r:string)=>r!=='BALANCE_REVIEW')) conflict('Order requires reconciliation')
    return
  }
  if (action==='capture' || action==='record_payment' || action==='pay') {
    // Native balances alone don't include unpublished sessions or unresolved expiry.
    await assertNoPending(db,null,[order.id],exceptIntent)
    if (row.risk_status!=='clear' || row.order_status!=='active' || (row.refunded>0 && !row.reductions_only) || row.custom_status!=='active'
        || Number(row.total)-Number(row.net)<(amount??1)) conflict('Payment requires reconciliation')
    return
  }
  if (!summary(row,internalAccess).allowed_actions.some(a=>a===action)) conflict('Order action is blocked')
}
